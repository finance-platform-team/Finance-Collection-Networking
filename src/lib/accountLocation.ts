import { getClient } from '@microsoft/power-apps/data';
import { dataSourcesInfo } from '../../.power/schemas/appschemas/dataSourcesInfo';
import { Cfm_accountlocationrequestsService } from '../generated/services/Cfm_accountlocationrequestsService';
import { Cr301_accountsService } from '../generated/services/Cr301_accountsService';
import type {
  Cfm_accountlocationrequestsBase,
  Cfm_accountlocationrequestscfm_requesttype,
  Cfm_accountlocationrequestscfm_status,
} from '../generated/models/Cfm_accountlocationrequestsModel';
import type { Cr301_accountsBase } from '../generated/models/Cr301_accountsModel';
import { operationErrorMessage } from './errors';
import { fetchAll } from './dataverse';

/**
 * Account location approval — an account's approved ("effective") location lives on
 * cr301_accounts (cr18c_latitude / cr18c_longitude / cfm_locationversion). Any new or
 * changed location goes through a cfm_accountlocationrequest row first and only reaches
 * the account once a Collection Supervisor who did NOT submit it approves it. Requests
 * are never deleted, so the table doubles as the account's approval history.
 */

export const REQUEST_TYPE_INITIAL: Cfm_accountlocationrequestscfm_requesttype = 766340000;
export const REQUEST_TYPE_CHANGE: Cfm_accountlocationrequestscfm_requesttype = 766340001;
export const REQUEST_PENDING: Cfm_accountlocationrequestscfm_status = 0;
export const REQUEST_APPROVED: Cfm_accountlocationrequestscfm_status = 1;
export const REQUEST_REJECTED: Cfm_accountlocationrequestscfm_status = 2;

const REQUESTS_TABLE = 'cfm_accountlocationrequests';
const ACCOUNTS_TABLE = 'cr301_accounts';
const REVIEWED_BY_NAV = 'cfm_Reviewedby';
const SOURCE_VISIT_NAV = 'cfm_SourceVisit';

export interface EffectiveLocation {
  lat: number;
  lng: number;
  version: number;
}

export interface LocationRequest {
  id: string;
  name: string;
  accountId: string;
  accountName: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  type: number;
  status: number;
  rejectReason: string;
  reviewedById: string;
  reviewedBy: string;
  reviewedOn: string;
  createdById: string;
  createdBy: string;
  createdOn: string;
  sourceVisitId: string;
}

function fmtVal(record: unknown, attribute: string): string {
  const raw = (record as Record<string, unknown>)[`${attribute}@OData.Community.Display.V1.FormattedValue`];
  return typeof raw === 'string' ? raw : '';
}

/** Reads an account's approved location — null when either coordinate is unset. */
export function effectiveLocationOf(r: { cr18c_latitude?: number | null; cr18c_longitude?: number | null; cfm_locationversion?: number | null }): EffectiveLocation | null {
  if (r.cr18c_latitude == null || r.cr18c_longitude == null) return null;
  return { lat: Number(r.cr18c_latitude), lng: Number(r.cr18c_longitude), version: Number(r.cfm_locationversion) || 1 };
}

/** Every request, newest first — the app needs both the pending ones and the history. */
export async function fetchLocationRequests(): Promise<LocationRequest[]> {
  const rows = await fetchAll((skipToken) =>
    Cfm_accountlocationrequestsService.getAll({
      select: [
        'cfm_accountlocationrequestid',
        'cfm_name',
        '_cfm_account_value',
        'cfm_latitude',
        'cfm_longitude',
        'cfm_accuracy',
        'cfm_requesttype',
        'cfm_status',
        'cfm_rejectreason',
        '_cfm_reviewedby_value',
        'cfm_reviewedon',
        '_createdby_value',
        'createdon',
        '_cfm_sourcevisit_value',
      ],
      filter: 'statecode eq 0',
      orderBy: ['createdon desc'],
      maxPageSize: 5000,
      skipToken,
    }),
  'Could not load location requests.');
  return rows.map((r) => ({
    id: r.cfm_accountlocationrequestid,
    name: r.cfm_name || '',
    accountId: r._cfm_account_value || '',
    accountName: fmtVal(r, '_cfm_account_value'),
    lat: Number(r.cfm_latitude),
    lng: Number(r.cfm_longitude),
    accuracy: r.cfm_accuracy == null ? null : Number(r.cfm_accuracy),
    type: Number(r.cfm_requesttype ?? REQUEST_TYPE_INITIAL),
    status: Number(r.cfm_status ?? REQUEST_PENDING),
    rejectReason: r.cfm_rejectreason || '',
    reviewedById: r._cfm_reviewedby_value || '',
    reviewedBy: fmtVal(r, '_cfm_reviewedby_value'),
    reviewedOn: r.cfm_reviewedon || '',
    createdById: r._createdby_value || '',
    createdBy: fmtVal(r, '_createdby_value'),
    createdOn: r.createdon || '',
    sourceVisitId: r._cfm_sourcevisit_value || '',
  }));
}

/** The one Pending request per account, keyed by account id. */
export function pendingByAccount(requests: LocationRequest[]): Map<string, LocationRequest> {
  const map = new Map<string, LocationRequest>();
  requests.forEach((r) => {
    if (r.status === REQUEST_PENDING && r.accountId && !map.has(r.accountId)) map.set(r.accountId, r);
  });
  return map;
}

export interface NewLocationRequest {
  accountId: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  /** Change when the account already has an approved location. */
  isChange: boolean;
}

/**
 * Creates a Pending request. Re-checks the server first so two people can't both
 * open a request for the same account — only one may be pending at a time.
 * Returns the new request id.
 */
export async function submitLocationRequest(input: NewLocationRequest): Promise<string> {
  const existing = await Cfm_accountlocationrequestsService.getAll({
    select: ['cfm_accountlocationrequestid'],
    filter: `_cfm_account_value eq ${input.accountId} and cfm_status eq ${REQUEST_PENDING} and statecode eq 0`,
    top: 1,
  });
  if (existing.success && existing.data?.length) {
    throw new Error('A location request for this account is already pending approval.');
  }
  const body = {
    'cfm_Account@odata.bind': `/${ACCOUNTS_TABLE}(${input.accountId})`,
    cfm_latitude: input.lat,
    cfm_longitude: input.lng,
    cfm_accuracy: input.accuracy == null ? null : Math.round(input.accuracy),
    cfm_requesttype: input.isChange ? REQUEST_TYPE_CHANGE : REQUEST_TYPE_INITIAL,
    cfm_status: REQUEST_PENDING,
  };
  const result = await Cfm_accountlocationrequestsService.create(body as unknown as Omit<Cfm_accountlocationrequestsBase, 'cfm_accountlocationrequestid'>);
  if (!result.success) throw new Error(operationErrorMessage(result.error, 'Could not submit the location.'));
  return ((result.data as unknown as Record<string, unknown>)?.cfm_accountlocationrequestid as string) || '';
}

/** Links a request to the activity it was proposed from (best effort — the request stands on its own). */
export async function linkRequestToVisit(requestId: string, visitId: string): Promise<boolean> {
  try {
    const client = getClient(dataSourcesInfo);
    const res = await client.updateRecordAsync(REQUESTS_TABLE, requestId, { [`${SOURCE_VISIT_NAV}@odata.bind`]: `/cr301_visits(${visitId})` });
    return !!res.success;
  } catch {
    return false;
  }
}

/** Reviewer lookup bound on its own PATCH — mixing an extra @odata.bind into a typed update can drop it. */
async function bindReviewer(requestId: string, reviewerSystemUserId: string): Promise<void> {
  if (!reviewerSystemUserId) return;
  try {
    const client = getClient(dataSourcesInfo);
    await client.updateRecordAsync(REQUESTS_TABLE, requestId, { [`${REVIEWED_BY_NAV}@odata.bind`]: `/systemusers(${reviewerSystemUserId})` });
  } catch {
    /* who reviewed is also on the request's modifiedby — not worth failing the review over */
  }
}

/** A Collection - Supervisor can't review their own request; an admin (allowOwn) can. */
function assertNotSubmitter(req: LocationRequest, reviewerSystemUserId: string, allowOwn: boolean) {
  if (!allowOwn && reviewerSystemUserId && req.createdById.toLowerCase() === reviewerSystemUserId.toLowerCase()) {
    throw new Error('You cannot review your own submission — another Collection Supervisor has to review it.');
  }
}

/**
 * Approves a request: the account's location is written first (and becomes the next
 * version), then the request is closed — so a failure part-way leaves the request
 * Pending rather than marked Approved with the account unchanged.
 */
export async function approveLocationRequest(req: LocationRequest, reviewerSystemUserId: string, allowOwn = false): Promise<number> {
  assertNotSubmitter(req, reviewerSystemUserId, allowOwn);
  const current = await Cr301_accountsService.get(req.accountId, { select: ['cr18c_latitude', 'cr18c_longitude', 'cfm_locationversion'] });
  if (!current.success) throw new Error(operationErrorMessage(current.error, 'Could not read the account.'));
  const prev = current.data ? effectiveLocationOf(current.data) : null;
  const version = (prev?.version || 0) + 1;
  const acc = await Cr301_accountsService.update(req.accountId, {
    cr18c_latitude: req.lat,
    cr18c_longitude: req.lng,
    cfm_locationversion: version,
  } as Partial<Omit<Cr301_accountsBase, 'cr301_accountid'>>);
  if (!acc.success) throw new Error(operationErrorMessage(acc.error, 'Could not update the account location.'));
  const res = await Cfm_accountlocationrequestsService.update(req.id, {
    cfm_status: REQUEST_APPROVED,
    cfm_reviewedon: new Date().toISOString(),
  } as Partial<Omit<Cfm_accountlocationrequestsBase, 'cfm_accountlocationrequestid'>>);
  if (!res.success) throw new Error(operationErrorMessage(res.error, 'The account location was updated, but the request could not be closed.'));
  await bindReviewer(req.id, reviewerSystemUserId);
  return version;
}

/** Rejects a request — the account keeps whatever location it had. */
export async function rejectLocationRequest(req: LocationRequest, reviewerSystemUserId: string, reason: string, allowOwn = false): Promise<void> {
  assertNotSubmitter(req, reviewerSystemUserId, allowOwn);
  const res = await Cfm_accountlocationrequestsService.update(req.id, {
    cfm_status: REQUEST_REJECTED,
    cfm_rejectreason: reason,
    cfm_reviewedon: new Date().toISOString(),
  } as Partial<Omit<Cfm_accountlocationrequestsBase, 'cfm_accountlocationrequestid'>>);
  if (!res.success) throw new Error(operationErrorMessage(res.error, 'Could not reject the request.'));
  await bindReviewer(req.id, reviewerSystemUserId);
}

export interface GpsReading {
  lat: number;
  lng: number;
  accuracy: number;
  at: string;
}

/**
 * Why location was denied. The code app runs inside the Power Apps player's iframe, so
 * "denied" is either the host page not delegating geolocation to the iframe
 * (Permissions-Policy — the browser never even prompts) or the user/browser blocking it.
 */
async function deniedMessage(): Promise<string> {
  const policy = (document as unknown as { permissionsPolicy?: { allowsFeature(f: string): boolean }; featurePolicy?: { allowsFeature(f: string): boolean } });
  const pp = policy.permissionsPolicy || policy.featurePolicy;
  if (pp && !pp.allowsFeature('geolocation')) {
    return 'Location is blocked by the Power Apps host for this app (the browser never asks). Open the app from the Power Apps mobile app, or ask IT to allow location for code apps.';
  }
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
    if (status.state === 'denied') {
      return 'Location is blocked in this browser. Click the lock icon in the address bar → Site settings → Location → Allow, then reload the app and try again.';
    }
  } catch {
    /* Permissions API not available — fall through to the generic message */
  }
  return 'Location permission was denied. Allow location access for this app (and turn on location in your device settings), then try again.';
}

/** One fresh, high-accuracy GPS reading. Throws a message the agent can act on. */
export function readCurrentPosition(): Promise<GpsReading> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('This device or browser does not support location.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
          at: new Date().toISOString(),
        }),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) deniedMessage().then((m) => reject(new Error(m)));
        else if (err.code === err.TIMEOUT) reject(new Error('Your location could not be read in time. Move to an open area and try again.'));
        else reject(new Error('Your location is not available right now. Check that location (GPS) is on and try again.'));
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  });
}

export function fmtDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

export function fmtCoords(lat: number, lng: number): string {
  return `${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(5)}° ${lng >= 0 ? 'E' : 'W'}`;
}

export function mapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${lat},${lng}`;
}

/**
 * Turn-by-turn directions from wherever the device is to this point. Google's universal
 * Maps URL opens the installed Google Maps app on Android/iOS and the website elsewhere,
 * and the device's own location is used as the start — so it works even when the
 * Power Apps host won't hand location to this app.
 */
export function directionsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
}
