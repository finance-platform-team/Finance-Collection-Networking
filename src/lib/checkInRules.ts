/**
 * Activity Check In thresholds — fixed in code on purpose: change the value and
 * redeploy (`pac code push`). Each saved activity stores its own distance and
 * proximity result, so changing these later never rewrites past check-ins.
 * Move to per-region settings only if field testing shows one value doesn't fit both.
 */

/** Beyond this distance from the account's location, the agent must give a reason. */
export const CHECKIN_RADIUS_M = 500;

/** At or under this distance the check-in counts as "Location matched". */
export const CHECKIN_MATCHED_M = 50;

/**
 * Check In: a reading less accurate than this is "Low accuracy" — the agent gives a
 * reason and the activity is flagged. Loose on purpose so a rough Wi-Fi fix still counts.
 */
export const CHECKIN_MAX_ACCURACY_M = 500;

/**
 * Registering an account's location from GPS needs a tighter reading than a Check In:
 * an approved location is what every later check-in is measured against.
 */
export const REGISTER_MAX_ACCURACY_M = 100;

/** Reasons an agent can give for checking in beyond CHECKIN_RADIUS_M ("Other" needs a description). */
export const AWAY_REASONS = ['No network coverage', 'Location was saved wrong', 'Other'];

/** Reasons for confirming with a reading worse than CHECKIN_MAX_ACCURACY_M — allowed, but flagged. */
export const LOW_ACCURACY_REASONS = ['Using a computer (no GPS)', 'Weak GPS signal / indoors', 'Other'];

/** Reasons for saving the activity with no location at all — allowed, but flagged. */
export const NO_LOCATION_REASONS = ['Location permission is blocked', 'Device has no GPS / location is off', 'Other'];

export type CheckInProximity = 'matched' | 'within' | 'away';

/** cr301_visits.cfm_checkinproximity choice values. */
export const PROXIMITY_MATCHED = 766340000;
export const PROXIMITY_WITHIN = 766340001;
export const PROXIMITY_AWAY = 766340002;
/** The account had no approved location, so there was nothing to measure against. */
export const PROXIMITY_FIRST_LOCATION = 766340003;

export const PROXIMITY_VALUE: Record<CheckInProximity, number> = {
  matched: PROXIMITY_MATCHED,
  within: PROXIMITY_WITHIN,
  away: PROXIMITY_AWAY,
};

export function proximityFor(distanceM: number): CheckInProximity {
  if (distanceM <= CHECKIN_MATCHED_M) return 'matched';
  if (distanceM <= CHECKIN_RADIUS_M) return 'within';
  return 'away';
}

/** Great-circle distance in metres between two lat/lng points (haversine). */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
