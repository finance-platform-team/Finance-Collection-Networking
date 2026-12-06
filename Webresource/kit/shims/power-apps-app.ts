/**
 * Drop-in replacement for `@microsoft/power-apps/app` when a Code App is built
 * as a Dataverse web resource. The Code App host (apps.powerapps.com player)
 * is not present, so the context is rebuilt from the Dataverse session the
 * web resource already runs in.
 */
import { webApi } from './webApi';

export interface IUserContext {
  fullName?: string;
  objectId?: string;
  tenantId?: string;
  userPrincipalName?: string;
}
export interface IAppContext {
  appId: string;
  appSettings: object;
  environmentId: string;
  queryParams: Record<string, string>;
  dataverseOrgUrl?: string;
}
export interface IHostContext {
  sessionId: string;
}
export interface IContext {
  app: IAppContext;
  host: IHostContext;
  user: IUserContext;
}
export interface IConfig {
  logger?: unknown;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function xrm(): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    return w.Xrm ?? w.parent?.Xrm ?? undefined;
  } catch {
    return undefined; // cross-origin parent
  }
}

function queryParams(): Record<string, string> {
  const out: Record<string, string> = {};
  const search = new URLSearchParams(window.location.search);
  search.forEach((v, k) => (out[k] = v));
  // Web resources receive custom parameters through the single "data" parameter.
  const data = search.get('data');
  if (data) new URLSearchParams(data).forEach((v, k) => (out[k] ??= v));
  return out;
}

let contextPromise: Promise<IContext> | null = null;

export function getContext(): Promise<IContext> {
  if (!contextPromise) {
    contextPromise = (async () => {
      const who = await webApi<{ UserId: string; OrganizationId: string }>('GET', 'WhoAmI()');
      if (!who.ok) throw who.error ?? new Error('Unable to resolve the signed-in user.');
      const user = await webApi<{ fullname?: string; azureactivedirectoryobjectid?: string; domainname?: string; internalemailaddress?: string }>(
        'GET',
        `systemusers(${who.data.UserId})?$select=fullname,azureactivedirectoryobjectid,domainname,internalemailaddress`
      );
      const g = xrm()?.Utility?.getGlobalContext?.();
      const org = g?.organizationSettings;
      return {
        app: {
          appId: '',
          appSettings: {},
          environmentId: org?.bapEnvironmentId ?? '',
          queryParams: queryParams(),
          dataverseOrgUrl: window.location.origin,
        },
        host: { sessionId: crypto?.randomUUID?.() ?? String(Date.now()) },
        user: {
          fullName: user.data?.fullname,
          objectId: user.data?.azureactivedirectoryobjectid,
          tenantId: org?.organizationTenant ?? org?.tenantId ?? undefined,
          userPrincipalName: user.data?.domainname ?? user.data?.internalemailaddress,
        },
      } satisfies IContext;
    })().catch((e) => {
      contextPromise = null;
      throw e;
    });
  }
  return contextPromise;
}

export function setConfig(_config: IConfig): void {
  /* no-op outside the Code App host */
}
