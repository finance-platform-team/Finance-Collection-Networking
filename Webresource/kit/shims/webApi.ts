/**
 * Minimal Dataverse Web API client for code running as a web resource.
 *
 * A web resource is served from the Dataverse org itself
 * (https://<org>.crm*.dynamics.com/WebResources/<name>), so every call goes to
 * the SAME environment through a relative URL and the user's existing session
 * cookie. There is no connector, no connection reference and no
 * cross-environment hop.
 */

export const API_VERSION = 'v9.2';

export interface WebApiResponse<T = unknown> {
  ok: boolean;
  status: number;
  data: T;
  headers: Headers;
  error?: Error;
}

export function apiBase(): string {
  return `${window.location.origin}/api/data/${API_VERSION}/`;
}

/**
 * Any absolute Dataverse URL (another org, or this one) becomes a path in THIS
 * environment. This is what turns cross-environment references such as
 * "https://orgX.crm4.dynamics.com/api/data/v9.0/accounts(…)" into same-environment ones.
 */
export function toSameEnvironmentPath(url: string): string {
  const m = /^https?:\/\/[^/]+\/api\/data\/v\d+(?:\.\d+)?\/(.*)$/i.exec(url);
  return m ? m[1] : url.replace(/^\//, '');
}

/** Rewrites absolute @odata.bind / @odata.id values in a request body to same-environment paths. */
export function rewriteBindings<T>(body: T): T {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === 'string' && (k.endsWith('@odata.bind') || k === '@odata.id') && /^https?:\/\//i.test(v)) {
      out[k] = (k === '@odata.id' ? apiBase() : '/') + toSameEnvironmentPath(v);
    }
  }
  return out as T;
}

export async function webApi<T = unknown>(
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string | undefined>; raw?: boolean } = {}
): Promise<WebApiResponse<T>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
  };
  if (options.body !== undefined && !options.raw) headers['Content-Type'] = 'application/json; charset=utf-8';
  for (const [k, v] of Object.entries(options.headers ?? {})) if (v !== undefined && v !== '') headers[k] = v;

  const url = /^https?:\/\//i.test(path) ? apiBase() + toSameEnvironmentPath(path) : apiBase() + path.replace(/^\//, '');

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body:
        options.body === undefined
          ? undefined
          : options.raw
            ? (options.body as BodyInit)
            : JSON.stringify(rewriteBindings(options.body)),
    });
  } catch (e) {
    return { ok: false, status: 0, data: null as T, headers: new Headers(), error: e instanceof Error ? e : new Error(String(e)) };
  }

  let data: unknown = null;
  const type = res.headers.get('content-type') ?? '';
  if (res.status !== 204) {
    if (type.includes('json')) data = await res.json().catch(() => null);
    else if (type.includes('octet-stream') || type.startsWith('image/')) data = new Uint8Array(await res.arrayBuffer());
    else data = await res.text().catch(() => null);
  }

  if (!res.ok) {
    const msg =
      (data as { error?: { message?: string } } | null)?.error?.message ??
      (typeof data === 'string' && data ? data : `${method} ${path} failed with HTTP ${res.status}`);
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    return { ok: false, status: res.status, data: null as T, headers: res.headers, error: err };
  }
  return { ok: true, status: res.status, data: data as T, headers: res.headers };
}

/** Same encoding the Power Apps SDK uses for IOperationOptions. */
export function buildQuery(options?: {
  select?: string[];
  filter?: string;
  orderBy?: string[];
  expand?: string;
  top?: number;
  skip?: number;
  count?: boolean;
  skipToken?: string;
}): string {
  if (!options) return '';
  const parts: string[] = [];
  const enc = (s: string) => encodeURIComponent(s.trim()).replace(/%20/g, '+').replace(/'/g, '%27');
  if (options.select?.length) parts.push(`$select=${enc(options.select.join(','))}`);
  if (options.filter) parts.push(`$filter=${enc(options.filter)}`);
  if (options.orderBy?.length) parts.push(`$orderby=${enc(options.orderBy.join(','))}`);
  if (options.expand) parts.push(`$expand=${enc(options.expand)}`);
  if (options.top !== undefined && options.top !== null) parts.push(`$top=${options.top}`);
  if (options.skip !== undefined && options.skip !== null) parts.push(`$skip=${options.skip}`);
  if (options.count !== undefined && options.count !== null) parts.push(`$count=${options.count}`);
  if (options.skipToken && options.skipToken.trim()) parts.push(`$skiptoken=${encodeURIComponent(options.skipToken.trim())}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

export function extractSkipToken(nextLink?: string): string | undefined {
  if (!nextLink) return undefined;
  const m = /[?&]\$?skiptoken=([^&#]+)/i.exec(nextLink);
  return m ? decodeURIComponent(m[1]) : undefined;
}
