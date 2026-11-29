import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchLocationRequests, REQUEST_PENDING, type LocationRequest } from './accountLocation';
import { fetchMyAdminStatus } from './collectionRoles';
import { useCurrentUser } from './useCurrentUser';

const REFRESH_MS = 2 * 60 * 1000;

export interface ApprovalsState {
  loading: boolean;
  error: string;
  requests: LocationRequest[];
  /** Pending requests this user can approve or reject right now. */
  waitingOnMe: LocationRequest[];
  /** Pending requests this user submitted (waiting on someone else). */
  myPending: LocationRequest[];
  isSupervisor: boolean;
  isAdmin: boolean;
  mySystemUserId: string;
  reload: () => void;
}

const sameId = (a: string, b: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * Location approvals for the signed-in user — drives the Approvals page, its
 * sidebar badge and the "waiting for your approval" notice. Refreshes every
 * couple of minutes, on window focus and whenever the user changes page, so a
 * request handled anywhere in the app drops off the badge quickly.
 */
export function useApprovals(page: string): ApprovalsState {
  const userCtx = useCurrentUser();
  const [admin, setAdmin] = useState({ systemUserId: '', isAdmin: false });
  const [requests, setRequests] = useState<LocationRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    fetchMyAdminStatus()
      .then(setAdmin)
      .catch(() => {});
    const id = setInterval(reload, REFRESH_MS);
    window.addEventListener('focus', reload);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', reload);
    };
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    fetchLocationRequests()
      .then((rows) => {
        if (cancelled) return;
        setRequests(rows);
        setError('');
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tick, page]);

  const isAdmin = admin.isAdmin;
  const isSupervisor = isAdmin || (!!userCtx.user && userCtx.user.visibleEmployeeIds === null);
  const mySystemUserId = userCtx.user?.systemUserId || admin.systemUserId;

  return useMemo(() => {
    const pending = requests.filter((r) => r.status === REQUEST_PENDING);
    return {
      loading: loading || userCtx.loading,
      error,
      requests,
      waitingOnMe: isSupervisor ? pending.filter((r) => isAdmin || !sameId(r.createdById, mySystemUserId)) : [],
      myPending: pending.filter((r) => sameId(r.createdById, mySystemUserId)),
      isSupervisor,
      isAdmin,
      mySystemUserId,
      reload,
    };
  }, [requests, loading, userCtx.loading, error, isSupervisor, isAdmin, mySystemUserId, reload]);
}
