/**
 * "Rewrite where possible": connector operations that have a reasonable
 * Dataverse equivalent are answered from Dataverse instead of failing.
 *
 * Every adapted call is a BEHAVIOUR CHANGE (the data comes from Dataverse, not
 * from the original service) and must be listed in MIGRATION-REPORT.md.
 * Set ENABLED = false to go back to "stub + flag" for all connectors.
 *
 * Office 365 Users -> systemuser (users are synced from Entra ID into Dataverse):
 *   MyProfile(_V2), UserProfile(_V2), Manager(_V2), DirectReports(_V2),
 *   SearchUser(V2), UserPhoto(_V2), UserPhotoMetadata
 * Fields with no systemuser column (department, officeLocation, …) come back
 * undefined; the manager is Dataverse's "Manager" (parentsystemuserid), which
 * is only filled in if the organization maintains it.
 */
import { webApi } from './webApi';
import type { IOperationResult } from './power-apps-data';

export const ENABLED = true;

const USER_SELECT =
  'systemuserid,fullname,firstname,lastname,internalemailaddress,domainname,title,mobilephone,address1_telephone1,address1_city,address1_country,azureactivedirectoryobjectid,_parentsystemuserid_value,_businessunitid_value';

type SysUser = Record<string, unknown>;
const noted = new Set<string>();

function note(op: string) {
  if (noted.has(op)) return;
  noted.add(op);
  console.info(`[webresource:adapted] ${op} is answered from the Dataverse systemuser table (see MIGRATION-REPORT.md).`);
}

/** Graph-style user object, in both casings used by the connector's V1/V2 operations. */
function toGraphUser(u: SysUser | null | undefined): Record<string, unknown> | null {
  if (!u) return null;
  const camel = {
    id: u.azureactivedirectoryobjectid as string | undefined,
    displayName: u.fullname,
    givenName: u.firstname,
    surname: u.lastname,
    mail: u.internalemailaddress,
    userPrincipalName: u.domainname,
    jobTitle: u.title,
    mobilePhone: u.mobilephone,
    businessPhones: u.address1_telephone1 ? [u.address1_telephone1] : [],
    city: u.address1_city,
    country: u.address1_country,
    department: undefined,
    officeLocation: undefined,
    accountEnabled: true,
  };
  const pascal: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(camel)) pascal[k[0].toUpperCase() + k.slice(1)] = v;
  pascal.Id = camel.id;
  pascal.Mail = camel.mail;
  pascal.Department = undefined;
  return { ...pascal, ...camel };
}

const ok = <T>(data: T): IOperationResult<T> => ({ success: true, data });
const fail = <T>(message: string, error?: Error): IOperationResult<T> => ({ success: false, data: null as T, error: error ?? new Error(message) });

async function me(): Promise<SysUser | null> {
  const who = await webApi<{ UserId: string }>('GET', 'WhoAmI()');
  if (!who.ok) return null;
  const r = await webApi<SysUser>('GET', `systemusers(${who.data.UserId})?$select=${USER_SELECT}`);
  return r.ok ? r.data : null;
}

/** id may be an Entra object id, a UPN/email, or a systemuserid. */
async function findUser(id: string): Promise<SysUser | null> {
  const v = String(id ?? '').trim();
  if (!v) return me();
  const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const esc = v.replace(/'/g, "''");
  const filter = isGuid
    ? `azureactivedirectoryobjectid eq ${v} or systemuserid eq ${v}`
    : `domainname eq '${esc}' or internalemailaddress eq '${esc}'`;
  const r = await webApi<{ value: SysUser[] }>('GET', `systemusers?$select=${USER_SELECT}&$filter=${encodeURIComponent(filter)}&$top=1`);
  return r.ok ? r.data.value?.[0] ?? null : null;
}

async function office365users<T>(op: string, p: Record<string, unknown>): Promise<IOperationResult<T> | undefined> {
  const base = op.replace(/_?V\d+$/, '');
  const v2 = /V\d+$/.test(op);
  switch (base) {
    case 'MyProfile': {
      note(op);
      const u = await me();
      return u ? ok(toGraphUser(u) as T) : fail('Could not read the signed-in user from Dataverse.');
    }
    case 'UserProfile': {
      note(op);
      const u = await findUser(String(p.id ?? p.userId ?? ''));
      return u ? ok(toGraphUser(u) as T) : fail(`User "${p.id}" was not found in Dataverse.`);
    }
    case 'Manager': {
      note(op);
      const u = await findUser(String(p.id ?? p.userId ?? ''));
      const mgrId = u?._parentsystemuserid_value as string | undefined;
      if (!mgrId) return fail('No manager is set for this user in Dataverse (systemuser.parentsystemuserid).');
      const m = await webApi<SysUser>('GET', `systemusers(${mgrId})?$select=${USER_SELECT}`);
      return m.ok ? ok(toGraphUser(m.data) as T) : fail('', m.error);
    }
    case 'DirectReports': {
      note(op);
      const u = await findUser(String(p.id ?? p.userId ?? ''));
      if (!u) return fail(`User "${p.id}" was not found in Dataverse.`);
      const r = await webApi<{ value: SysUser[] }>('GET', `systemusers?$select=${USER_SELECT}&$filter=_parentsystemuserid_value eq ${u.systemuserid} and isdisabled eq false`);
      if (!r.ok) return fail('', r.error);
      const list = (r.data.value ?? []).map(toGraphUser);
      return ok((v2 ? { value: list } : list) as T);
    }
    case 'SearchUser':
    case 'SearchUserV': {
      note(op);
      const term = String(p.searchTerm ?? '').replace(/'/g, "''");
      const top = Number(p.top ?? 25) || 25;
      const filter = term
        ? `isdisabled eq false and (contains(fullname,'${term}') or contains(internalemailaddress,'${term}') or contains(domainname,'${term}'))`
        : 'isdisabled eq false';
      const r = await webApi<{ value: SysUser[] }>('GET', `systemusers?$select=${USER_SELECT}&$filter=${encodeURIComponent(filter)}&$top=${top}`);
      if (!r.ok) return fail('', r.error);
      const list = (r.data.value ?? []).map(toGraphUser);
      return ok((v2 || base === 'SearchUserV' ? { value: list } : list) as T);
    }
    case 'UserPhoto': {
      note(op);
      const u = await findUser(String(p.id ?? p.userId ?? ''));
      if (!u) return fail(`User "${p.id}" was not found in Dataverse.`);
      const r = await webApi<{ entityimage?: string | null }>('GET', `systemusers(${u.systemuserid})?$select=entityimage`);
      if (!r.ok) return fail('', r.error);
      // Base64 image (Dataverse thumbnail, up to 144x144) — the connector returned binary.
      return r.data.entityimage ? ok(r.data.entityimage as T) : fail('This user has no photo in Dataverse.');
    }
    case 'UserPhotoMetadata': {
      note(op);
      const u = await findUser(String(p.id ?? p.userId ?? ''));
      const r = u ? await webApi<{ entityimage_url?: string }>('GET', `systemusers(${u.systemuserid})?$select=entityimage_url`) : null;
      return ok({ HasPhoto: !!r?.data?.entityimage_url, Width: 144, Height: 144, ContentType: 'image/jpeg' } as T);
    }
    default:
      return undefined;
  }
}

/** Returns a result when an adapter handles the call, undefined to fall back to stub + flag. */
export async function adaptConnector<T>(dataSource: string, operationName: string, parameters: Record<string, unknown>): Promise<IOperationResult<T> | undefined> {
  if (!ENABLED) return undefined;
  const ds = dataSource.toLowerCase();
  if (ds.includes('office365users')) return office365users<T>(operationName, parameters ?? {});
  return undefined;
}
