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
  /** How the coordinates were captured — stored as the request's name. */
  source: LocationSource;
}

/**
 * How a proposed location was captured. Saved as the request's primary name (cfm_name)
 * so the reviewer can weigh it: a GPS reading shows someone stood there, a Maps link or
 * a map pin only says where the submitter believes the account is.
 */
export type LocationSource = 'gps' | 'maps-link' | 'map-pin' | 'manual';
export const LOCATION_SOURCE_LABEL: Record<LocationSource, string> = {
  gps: 'Device GPS',
  'maps-link': 'Google Maps link',
  'map-pin': 'Picked on map',
  manual: 'Entered by hand',
};
export const LOCATION_SOURCE_ICON: Record<LocationSource, string> = {
  gps: 'fa-location-crosshairs',
  'maps-link': 'fa-link',
  'map-pin': 'fa-map-location-dot',
  manual: 'fa-pen',
};

/** Requests made before the source was recorded have no name: GPS if they carry an accuracy. */
function sourceOf(name: string, accuracy: number | null): LocationSource {
  const hit = (Object.keys(LOCATION_SOURCE_LABEL) as LocationSource[]).find((k) => LOCATION_SOURCE_LABEL[k] === name);
  return hit || (accuracy != null ? 'gps' : 'manual');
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
    source: sourceOf(r.cfm_name || '', r.cfm_accuracy == null ? null : Number(r.cfm_accuracy)),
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
  /** Defaults to GPS when an accuracy is given, otherwise hand-entered. */
  source?: LocationSource;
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
  const source: LocationSource = input.source || (input.accuracy != null ? 'gps' : 'manual');
  const body = {
    cfm_name: LOCATION_SOURCE_LABEL[source],
    'cfm_Account@odata.bind': `/${ACCOUNTS_TABLE}(${input.accountId})`,
    cfm_latitude: input.lat,
    cfm_longitude: input.lng,
    // Only a GPS reading has a real accuracy — a link or a pin has none to report.
    cfm_accuracy: source !== 'gps' || input.accuracy == null ? null : Math.round(input.accuracy),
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

function getPosition(options: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, options));
}

/**
 * Watches the GPS for up to maxWaitMs and keeps the most accurate fix — the first fix a
 * phone reports is often a rough Wi-Fi/cell guess that tightens over the next seconds.
 * Stops as soon as a fix is good enough. Resolves null when no fix came at all; rejects
 * only on a permission error.
 */
function watchBest(maxWaitMs: number, goodEnoughM: number): Promise<GeolocationPosition | null> {
  return new Promise((resolve, reject) => {
    let best: GeolocationPosition | null = null;
    let done = false;
    let watchId = -1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      done = true;
      if (watchId !== -1) navigator.geolocation.clearWatch(watchId);
      if (timer) clearTimeout(timer);
    };
    const finish = () => {
      if (done) return;
      stop();
      resolve(best);
    };
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!best || pos.coords.accuracy < best.coords.accuracy) best = pos;
        if (pos.coords.accuracy <= goodEnoughM) finish();
      },
      (err) => {
        if (done) return;
        if (err.code === err.PERMISSION_DENIED) {
          stop();
          reject(err);
        } else if (err.code !== err.TIMEOUT || best) {
          // iOS reports "position unavailable" at once indoors — hand over to the fallback.
          finish();
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs }
    );
    if (done) navigator.geolocation.clearWatch(watchId);
    else timer = setTimeout(finish, maxWaitMs);
  });
}

export interface ReadOptions {
  /** Longest time to keep improving the fix. */
  maxWaitMs?: number;
  /** Stop early once the fix is at least this accurate (metres). */
  goodEnoughM?: number;
}

/** Longer, tighter read for registering an account's location (vs. a quick Check In). */
export const REGISTER_READ: ReadOptions = { maxWaitMs: 20000, goodEnoughM: 15 };

/**
 * A fresh GPS reading. Throws a message the agent can act on.
 * Keeps the best high-accuracy fix over a few seconds. When none comes (iOS often fails
 * high accuracy indoors even with location on) it falls back to a normal-accuracy
 * reading (Wi-Fi/cell, may be a minute old). A rough fix is still rated and flagged by
 * the check-in rules, and the agent can Refresh for a better one.
 */
export async function readCurrentPosition({ maxWaitMs = 10000, goodEnoughM = 20 }: ReadOptions = {}): Promise<GpsReading> {
  if (!('geolocation' in navigator)) throw new Error('This device or browser does not support location.');
  let pos: GeolocationPosition | null;
  try {
    pos = await watchBest(maxWaitMs, goodEnoughM);
  } catch {
    throw new Error(await deniedMessage());
  }
  if (!pos) {
    try {
      pos = await getPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
    } catch (second) {
      const e = second as GeolocationPositionError;
      if (e.code === e.PERMISSION_DENIED) throw new Error(await deniedMessage());
      if (e.code === e.TIMEOUT) throw new Error('Your location could not be read in time. Move to an open area and try again.');
      throw new Error(
        'Your location is not available right now. Check that location is on for the phone and allowed for the app you opened this in (Power Apps, Safari or Chrome), then try again.'
      );
    }
  }
  return {
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    accuracy: Math.round(pos.coords.accuracy),
    at: new Date().toISOString(),
  };
}

export type ParsedLocation = { ok: true; lat: number; lng: number } | { ok: false; reason: 'empty' | 'short-link' | 'invalid' };

function validPoint(lat: number, lng: number): ParsedLocation {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, lat, lng };
}

const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const LINK_PATTERNS = [
  // The exact place pin in a Google Maps URL — preferred over the viewport centre (@).
  new RegExp(String.raw`!3d${NUM}!4d${NUM}`),
  new RegExp(String.raw`[?&](?:q|query|ll|sll|destination|daddr|center|coordinate)=(?:loc:)?\s*${NUM}\s*,\s*\+?${NUM}`),
  new RegExp(String.raw`/(?:place|search|dir)/(?:[^/]*/)?${NUM}\s*,\s*\+?${NUM}`),
  new RegExp(String.raw`@${NUM},${NUM}`),
];
const DMS = /(\d{1,3})°\s*(\d{1,2})['′]\s*([\d.]+)["″]?\s*([NS])[\s,]+(\d{1,3})°\s*(\d{1,2})['′]\s*([\d.]+)["″]?\s*([EW])/i;
const PLAIN = new RegExp(String.raw`^\(?\s*${NUM}\s*[,;\s]\s*${NUM}\s*\)?$`);
const SHORT_LINK = /(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)/i;

/**
 * Reads coordinates out of whatever an agent pastes: a full Google Maps / Apple Maps URL,
 * plain "30.0444, 31.2357", or degrees-minutes-seconds (30°02'39.9"N 31°14'08.6"E).
 * Short share links (maps.app.goo.gl) carry no coordinates and the browser can't expand
 * them (cross-origin), so they're reported separately with their own hint.
 */
export function parseLocationInput(text: string): ParsedLocation {
  const raw = text.trim();
  if (!raw) return { ok: false, reason: 'empty' };
  let t = raw;
  try {
    t = decodeURIComponent(raw);
  } catch {
    /* not URL-encoded */
  }
  for (const re of LINK_PATTERNS) {
    const m = t.match(re);
    if (m) return validPoint(Number(m[1]), Number(m[2]));
  }
  const dms = t.match(DMS);
  if (dms) {
    const lat = (Number(dms[1]) + Number(dms[2]) / 60 + Number(dms[3]) / 3600) * (/s/i.test(dms[4]) ? -1 : 1);
    const lng = (Number(dms[5]) + Number(dms[6]) / 60 + Number(dms[7]) / 3600) * (/w/i.test(dms[8]) ? -1 : 1);
    return validPoint(lat, lng);
  }
  const plain = t.match(PLAIN);
  if (plain) return validPoint(Number(plain[1]), Number(plain[2]));
  if (SHORT_LINK.test(raw)) return { ok: false, reason: 'short-link' };
  return { ok: false, reason: 'invalid' };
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
