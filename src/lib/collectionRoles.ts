import { getContext } from '@microsoft/power-apps/app';
import { SystemusersService } from '../generated/services/SystemusersService';
import { fetchAll } from './dataverse';

/** Security roles (Dataverse `role` table) that make a user a collection
 *  manager — they replace the old cr301_agents.cfm_ismanager flag. Dataverse
 *  string comparison is case-insensitive, so casing here doesn't matter. */
export const COLLECTION_MANAGER_ROLES = ['Collection - Supervisor', 'Collection - Admin'];

let shared: Promise<Set<string>> | null = null;

/** systemuser ids holding one of COLLECTION_MANAGER_ROLES directly (via
 *  systemuserroles). Loaded once per app session; a failed load is retried. */
export function fetchCollectionManagerUserIds(): Promise<Set<string>> {
  if (!shared) {
    const roleFilter = COLLECTION_MANAGER_ROLES.map((n) => `r/name eq '${n.replace(/'/g, "''")}'`).join(' or ');
    shared = fetchAll<{ systemuserid: string }>(
      (skipToken) =>
        SystemusersService.getAll({
          select: ['systemuserid'],
          filter: `isdisabled eq false and systemuserroles_association/any(r:${roleFilter})`,
          maxPageSize: 5000,
          skipToken,
        }),
      'Could not load collection security roles.'
    ).then((rows) => new Set(rows.map((u) => u.systemuserid)));
    shared.catch(() => {
      shared = null;
    });
  }
  return shared;
}

/** Roles that may review ANY account location request — including one they
 *  submitted themselves, which a Collection - Supervisor cannot. */
export const LOCATION_ADMIN_ROLES = ['Collection - Admin', 'System Administrator'];

export interface MyAdminStatus {
  systemUserId: string;
  isAdmin: boolean;
}

let sharedAdmin: Promise<MyAdminStatus> | null = null;

/** The signed-in user's systemuser id and whether they hold a LOCATION_ADMIN_ROLES
 *  role directly. Works even for an admin with no agent/employee record. */
export function fetchMyAdminStatus(): Promise<MyAdminStatus> {
  if (!sharedAdmin) {
    sharedAdmin = (async () => {
      const ctx = await getContext().catch(() => null);
      const objectId = ctx?.user?.objectId || '';
      if (!objectId) return { systemUserId: '', isAdmin: false };
      const me = await SystemusersService.getAll({ select: ['systemuserid'], filter: `azureactivedirectoryobjectid eq ${objectId}`, top: 1 });
      const systemUserId = (me.success && me.data?.[0]?.systemuserid) || '';
      if (!systemUserId) return { systemUserId: '', isAdmin: false };
      const roleFilter = LOCATION_ADMIN_ROLES.map((n) => `r/name eq '${n.replace(/'/g, "''")}'`).join(' or ');
      const admin = await SystemusersService.getAll({
        select: ['systemuserid'],
        filter: `systemuserid eq ${systemUserId} and systemuserroles_association/any(r:${roleFilter})`,
        top: 1,
      });
      return { systemUserId, isAdmin: !!admin.success && !!admin.data?.length };
    })();
    sharedAdmin.catch(() => {
      sharedAdmin = null;
    });
  }
  return sharedAdmin;
}
