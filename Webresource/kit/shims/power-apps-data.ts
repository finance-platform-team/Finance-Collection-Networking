/**
 * Drop-in replacement for `@microsoft/power-apps/data` when a Code App is built
 * as a Dataverse web resource.
 *
 * - Native Dataverse tables (dataSourceType "Dataverse")  -> Web API, same environment.
 * - The Microsoft Dataverse connector (shared_commondataserviceforapps), including
 *   every "...WithOrganization" (cross-environment) operation -> Web API, same
 *   environment. The `organization` parameter is ignored on purpose.
 * - Dataverse custom APIs (dataverseRequest.action === 'customapi') -> Web API.
 * - Any other connector (Office 365 Users, SQL, SharePoint, …) cannot run inside a
 *   web resource. When connector-adapters.ts has a Dataverse equivalent (e.g.
 *   Office 365 Users -> systemuser) the call is answered from Dataverse;
 *   otherwise it resolves with success:false and a clear error, logged once to
 *   the console with the prefix [webresource].
 */
import {
  webApi,
  buildQuery,
  extractSkipToken,
  toSameEnvironmentPath,
  type WebApiResponse,
} from './webApi';
import { adaptConnector } from './connector-adapters';

// ---- Types kept compatible with the SDK so generated code type-checks -------
export interface IOperationOptions {
  maxPageSize?: number;
  select?: string[];
  filter?: string;
  orderBy?: string[];
  top?: number;
  skip?: number;
  count?: boolean;
  skipToken?: string;
}
export interface IOperationResult<TResponse> {
  success: boolean;
  data: TResponse;
  error?: Error;
  skipToken?: string;
  count?: number;
  fileName?: string;
}
interface IConnectorOperation<T> {
  tableName: string;
  operationName: string;
  parameters?: T;
}
interface IDataverseRequest {
  action: string;
  parameters?: Record<string, unknown>;
}
export interface IDataOperation<T> {
  dataverseRequest?: IDataverseRequest;
  connectorOperation?: IConnectorOperation<T>;
}
export type DataClient = ReturnType<typeof getClient>;

type DataSourcesInfo = Record<string, { dataSourceType?: string; primaryKey?: string; apis?: Record<string, ApiDef>; entitySetName?: string }>;
interface ApiDef {
  path: string;
  method: string;
  parameters: { name: string; in: string; type?: string }[];
}

const DATAVERSE_CONNECTOR_KEYS = new Set(['commondataserviceforapps', 'shared_commondataserviceforapps']);
const DEFAULT_PREFER = 'odata.include-annotations="*"';
const warned = new Set<string>();

function fail<T>(message: string, error?: Error): IOperationResult<T> {
  return { success: false, data: null as T, error: error ?? new Error(message) };
}
function fromResponse<T>(r: WebApiResponse<unknown>, data?: T): IOperationResult<T> {
  return r.ok ? { success: true, data: (data ?? r.data) as T } : fail<T>('', r.error);
}
function unsupported<T>(what: string): IOperationResult<T> {
  if (!warned.has(what)) {
    warned.add(what);
    console.error(`[webresource] ${what} is not available in a Dataverse web resource. See MIGRATION-REPORT.md.`);
  }
  return fail<T>(`${what} is not available when this app runs as a Dataverse web resource.`);
}

/** Splits a combined Prefer string and makes sure annotations are requested. */
function prefer(...parts: (string | undefined)[]): string {
  const set = new Set<string>();
  for (const p of parts) for (const s of (p ?? '').split(',')) if (s.trim()) set.add(s.trim());
  return [...set].join(',');
}

// ---- getClient -------------------------------------------------------------
export function getClient(dataSourcesInfo: DataSourcesInfo) {
  const setName = (tableName: string) => dataSourcesInfo?.[tableName]?.entitySetName ?? tableName;

  return {
    async createRecordAsync<TInput, TResult>(tableName: string, record: TInput): Promise<IOperationResult<TResult>> {
      const r = await webApi(`POST`, setName(tableName), {
        body: record,
        headers: { Prefer: prefer('return=representation', DEFAULT_PREFER) },
      });
      return fromResponse<TResult>(r);
    },

    async updateRecordAsync<TInput, TResult>(tableName: string, id: string, changes: TInput): Promise<IOperationResult<TResult>> {
      const r = await webApi('PATCH', `${setName(tableName)}(${id})`, {
        body: changes,
        headers: { Prefer: prefer('return=representation', DEFAULT_PREFER), 'If-Match': '*' },
      });
      return fromResponse<TResult>(r);
    },

    async deleteRecordAsync(tableName: string, id: string): Promise<IOperationResult<void>> {
      return fromResponse<void>(await webApi('DELETE', `${setName(tableName)}(${id})`));
    },

    async retrieveRecordAsync<TResult>(tableName: string, id: string, options?: IOperationOptions): Promise<IOperationResult<TResult>> {
      const { maxPageSize: _m, ...rest } = options ?? {};
      const r = await webApi('GET', `${setName(tableName)}(${id})${buildQuery(rest)}`, {
        headers: { Prefer: DEFAULT_PREFER },
      });
      return fromResponse<TResult>(r);
    },

    async retrieveMultipleRecordsAsync<TResult>(tableName: string, options?: IOperationOptions): Promise<IOperationResult<TResult[]>> {
      const { maxPageSize = 500, ...rest } = options ?? {};
      const r = await webApi<Record<string, unknown>>('GET', `${setName(tableName)}${buildQuery(rest)}`, {
        headers: { Prefer: prefer(`odata.maxpagesize=${maxPageSize}`, DEFAULT_PREFER) },
      });
      if (!r.ok) return fail<TResult[]>('', r.error);
      const body = r.data ?? {};
      return {
        success: true,
        data: ((body.value as TResult[]) ?? []),
        skipToken: extractSkipToken(body['@odata.nextLink'] as string | undefined),
        count: body['@odata.count'] as number | undefined,
      };
    },

    async uploadFileToRecord(tableName: string, id: string, columnName: string, fileName: string, data: string | Uint8Array | ArrayBuffer | Blob): Promise<IOperationResult<void>> {
      const r = await webApi('PATCH', `${setName(tableName)}(${id})/${columnName}`, {
        body: data as BodyInit,
        raw: true,
        headers: { 'Content-Type': 'application/octet-stream', 'x-ms-file-name': fileName },
      });
      return fromResponse<void>(r);
    },

    async downloadFileFromRecord(tableName: string, id: string, columnName: string): Promise<IOperationResult<Uint8Array>> {
      const r = await webApi<Uint8Array>('GET', `${setName(tableName)}(${id})/${columnName}/$value`, {
        headers: { Accept: 'application/octet-stream' },
      });
      return r.ok ? { success: true, data: r.data, fileName: r.headers.get('x-ms-file-name') ?? undefined } : fail('', r.error);
    },

    async downloadImageFromRecord(tableName: string, id: string, columnName: string, fullSize = false): Promise<IOperationResult<Uint8Array>> {
      const r = await webApi<Uint8Array>('GET', `${setName(tableName)}(${id})/${columnName}/$value${fullSize ? '?size=full' : ''}`, {
        headers: { Accept: 'application/octet-stream' },
      });
      return r.ok ? { success: true, data: r.data, fileName: columnName } : fail('', r.error);
    },

    async deleteFileOrImageFromRecord(tableName: string, id: string, columnName: string): Promise<IOperationResult<void>> {
      return fromResponse<void>(await webApi('DELETE', `${setName(tableName)}(${id})/${columnName}`));
    },

    async executeAsync<TRequest, TResult>(operation: IDataOperation<TRequest>): Promise<IOperationResult<TResult>> {
      if (operation.dataverseRequest) return executeDataverseRequest<TResult>(dataSourcesInfo, operation.dataverseRequest);
      const op = operation.connectorOperation;
      if (!op) return fail<TResult>('No operation supplied.');
      if (DATAVERSE_CONNECTOR_KEYS.has(op.tableName)) {
        return executeDataverseConnector<TResult>(op.operationName, (op.parameters ?? {}) as Record<string, unknown>);
      }
      const adapted = await adaptConnector<TResult>(op.tableName, op.operationName, (op.parameters ?? {}) as Record<string, unknown>);
      if (adapted) return adapted;
      return unsupported<TResult>(`Connector "${op.tableName}" operation "${op.operationName}"`);
    },
  };
}

// ---- Dataverse custom API / metadata ----------------------------------------
async function executeDataverseRequest<T>(info: DataSourcesInfo, req: IDataverseRequest): Promise<IOperationResult<T>> {
  const p = req.parameters ?? {};
  if (req.action === 'customapi') {
    const tableName = String(p.tableName ?? '');
    const operationName = String(p.operationName ?? '');
    const api = info?.[tableName]?.apis?.[operationName];
    if (!api) return fail<T>(`Operation '${operationName}' not found in data source '${tableName}'.`);
    const body = (p.body ?? {}) as Record<string, unknown>;
    let path = api.path;
    const reqBody: Record<string, unknown> = {};
    const fnParams: string[] = [];
    for (const prm of api.parameters ?? []) {
      if (prm.in === 'path') path = path.replace(`{${prm.name}}`, encodeURIComponent(String(body[prm.name] ?? '')));
      else if (prm.in === 'body' && prm.name in body) reqBody[prm.name] = body[prm.name];
      else if (prm.in === 'query' && prm.name in body) {
        const v = body[prm.name];
        fnParams.push(`${prm.name}=${typeof v === 'string' && prm.type !== 'guid' ? `'${v.replace(/'/g, "''")}'` : String(v)}`);
      }
    }
    if (fnParams.length) path += `(${fnParams.join(',')})`;
    const isGet = api.method.toUpperCase() === 'GET';
    const r = await webApi(isGet ? 'GET' : api.method.toUpperCase(), path.replace(/^\//, ''), isGet ? {} : { body: reqBody });
    return fromResponse<T>(r);
  }
  if (req.action === 'getEntityMetadata') {
    const name = String(p.tableName ?? '');
    const r = await webApi('GET', `EntityDefinitions(LogicalName='${name}')?$expand=Attributes`);
    return fromResponse<T>(r);
  }
  return unsupported<T>(`Dataverse request action "${req.action}"`);
}

// ---- Microsoft Dataverse connector -> Web API (same environment) -------------
function odataParams(p: Record<string, unknown>, keys: string[]): string {
  const parts: string[] = [];
  for (const k of keys) {
    const v = p[k];
    if (v === undefined || v === null || v === '') continue;
    const name = k === 'fetchXml' ? 'fetchXml' : k; // $select, $filter, …
    parts.push(`${name}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

async function executeDataverseConnector<T>(operationName: string, p: Record<string, unknown>): Promise<IOperationResult<T>> {
  // Cross-environment and same-environment variants behave identically here:
  // the web resource always talks to the environment that hosts it.
  const op = operationName.replace(/WithOrganization$/, '');
  const set = String(p.entityName ?? '');
  const id = String(p.recordId ?? '');
  const pref = (extra?: string) => prefer(extra, String(p.prefer ?? DEFAULT_PREFER));

  switch (op) {
    case 'ListRecords': {
      const q = odataParams(p, ['$select', '$filter', '$orderby', '$expand', 'fetchXml', '$top', '$skiptoken']);
      return fromResponse<T>(await webApi('GET', `${set}${q}`, { headers: { Prefer: pref() } }));
    }
    case 'GetNextPage': {
      return fromResponse<T>(await webApi('GET', toSameEnvironmentPath(String(p.next ?? '')), { headers: { Prefer: DEFAULT_PREFER } }));
    }
    case 'GetItem': {
      const q = odataParams(p, ['$select', '$expand']);
      return fromResponse<T>(await webApi('GET', `${set}(${id})${q}`, { headers: { Prefer: pref() } }));
    }
    case 'CreateRecord':
      return fromResponse<T>(await webApi('POST', set, { body: p.item, headers: { Prefer: pref('return=representation') } }));
    case 'UpdateRecord': // connector "Update a row" is an upsert (PATCH without If-Match)
      return fromResponse<T>(await webApi('PATCH', `${set}(${id})`, { body: p.item, headers: { Prefer: pref('return=representation') } }));
    case 'UpdateOnlyRecord':
      return fromResponse<T>(
        await webApi('PATCH', `${set}(${id})`, {
          body: p.item,
          headers: { Prefer: pref('return=representation'), 'If-Match': String(p['If-Match'] ?? '*') },
        })
      );
    case 'DeleteRecord':
      return fromResponse<T>(await webApi('DELETE', `${set}(${id})`));
    case 'AssociateEntities':
      return fromResponse<T>(await webApi('POST', `${set}(${id})/${p.associationEntityRelationship}/$ref`, { body: p.item }));
    case 'DisassociateEntities': {
      const ref = encodeURIComponent(String(p.$id ?? ''));
      return fromResponse<T>(await webApi('DELETE', `${set}(${id})/${p.associationEntityRelationship}/$ref?$id=${ref}`));
    }
    case 'PerformUnboundAction':
      return fromResponse<T>(await webApi('POST', String(p.actionName), { body: p.item ?? {} }));
    case 'PerformBoundAction': {
      const action = String(p.actionName);
      const qualified = action.includes('.') ? action : `Microsoft.Dynamics.CRM.${action}`;
      return fromResponse<T>(await webApi('POST', `${set}(${id})/${qualified}`, { body: p.item ?? {} }));
    }
    case 'GetEntityFileImageFieldContent': {
      const size = p.size ? `?size=${p.size}` : '';
      return fromResponse<T>(await webApi('GET', `${set}(${id})/${p.fileImageFieldName}/$value${size}`, { headers: { Accept: 'application/octet-stream' } }));
    }
    case 'UpdateEntityFileImageFieldContent':
      return fromResponse<T>(
        await webApi('PATCH', `${set}(${id})/${p.fileImageFieldName}`, {
          body: p.item as BodyInit,
          raw: true,
          headers: { 'Content-Type': String(p['content-type'] ?? 'application/octet-stream'), 'x-ms-file-name': String(p['x-ms-file-name'] ?? '') },
        })
      );
    default:
      // Metadata/trigger/AI/MCP operations return connector-specific shapes with no
      // 1:1 Web API equivalent. Flagged in the migration report.
      return unsupported<T>(`Dataverse connector operation "${operationName}"`);
  }
}

// ---- Helpers the real SDK also exports -----------------------------------------
export function serializeMultiSelectPicklistFields(record: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const copy = { ...record };
  for (const f of fields) {
    const v = copy[f];
    if (Array.isArray(v)) copy[f] = v.length ? v.join(',') : null;
  }
  return copy;
}
export function deserializeMultiSelectPicklistFields(record: Record<string, unknown>, fields: readonly string[]): void {
  for (const f of fields) {
    const v = record[f];
    if (typeof v === 'string') record[f] = v === '' ? [] : v.split(',').map((x) => Number(x));
  }
}
