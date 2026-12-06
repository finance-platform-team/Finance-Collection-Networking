import { useState, type ReactNode } from 'react';
import Icon from './Icon';
import LocationRadar from './LocationRadar';
import LocationPicker from './LocationPicker';
import './CheckInSection.css';
import {
  type EffectiveLocation,
  type GpsReading,
  type LocationRequest,
  type LocationSource,
  directionsUrl,
  fmtCoords,
  fmtDistance,
  mapsUrl,
  readCurrentPosition,
  submitLocationRequest,
} from '../lib/accountLocation';
import {
  AWAY_REASONS,
  CHECKIN_MATCHED_M,
  CHECKIN_MAX_ACCURACY_M,
  CHECKIN_RADIUS_M,
  REGISTER_MAX_ACCURACY_M,
  LOW_ACCURACY_REASONS,
  NO_LOCATION_REASONS,
  PROXIMITY_AWAY,
  PROXIMITY_FIRST_LOCATION,
  PROXIMITY_MATCHED,
  PROXIMITY_WITHIN,
  type CheckInProximity,
  distanceMeters,
  proximityFor,
} from '../lib/checkInRules';

/** What a confirmed Check In hands back to the activity form for saving. */
export interface CheckInResult {
  /** null = the agent continued without any location (with a reason). */
  gps: GpsReading | null;
  /** The account's approved location at the moment of Check In (null = first location). */
  snapshot: EffectiveLocation | null;
  distance: number | null;
  /** null when there was nothing reliable to compare: no location, low accuracy or first location. */
  proximity: CheckInProximity | null;
  reason: string;
  confirmedAt: string;
  /** Pending location request for the account, if any — linked to the activity on save. */
  requestId: string;
}

export interface CheckInAccount {
  id: string;
  name: string;
  location: EffectiveLocation | null;
}

interface CheckInSectionProps {
  account: CheckInAccount | null;
  pendingRequest: LocationRequest | null;
  confirmed: CheckInResult | null;
  onConfirm: (result: CheckInResult) => void;
  onRedo: () => void;
  /** Called after this agent proposes the account's first location. */
  onRequestSubmitted: (requestId: string) => void;
}

/* ---------------------------------------------------------------- badges */

function withReason(badge: ReactNode, reason?: string) {
  if (!reason) return badge;
  return (
    <span className="ci-badge-wrap">
      {badge}
      <span className="ci-badge-reason" title={reason}>
        {reason}
      </span>
    </span>
  );
}

export function ProximityBadge({ proximity, reason }: { proximity: number | null; reason?: string }) {
  if (proximity === PROXIMITY_MATCHED)
    return (
      <span className="ci-badge ci-ok">
        <Icon className="fa-solid fa-circle-check" /> Matched
      </span>
    );
  if (proximity === PROXIMITY_WITHIN)
    return (
      <span className="ci-badge ci-info">
        <Icon className="fa-solid fa-circle-dot" /> Within range
      </span>
    );
  if (proximity === PROXIMITY_AWAY)
    return withReason(
      <span className="ci-badge ci-warn">
        <Icon className="fa-solid fa-triangle-exclamation" /> Away
      </span>,
      reason
    );
  if (proximity === PROXIMITY_FIRST_LOCATION)
    return (
      <span className="ci-badge ci-plain">
        <Icon className="fa-solid fa-map-pin" /> First location
      </span>
    );
  return <span className="vis-muted">—</span>;
}

/**
 * A saved Check In's badge. Agents are never stopped from saving, so besides the
 * proximity result a Check In can be flagged "No location" (no reading at all) or
 * "Low accuracy" (reading worse than CHECKIN_MAX_ACCURACY_M) — both carry a reason.
 */
export function CheckInBadge({ proximity, accuracy, located, reason }: { proximity: number | null; accuracy: number | null; located: boolean; reason?: string }) {
  if (!located)
    return withReason(
      <span className="ci-badge ci-bad">
        <Icon className="fa-solid fa-location-pin-lock" /> No location
      </span>,
      reason
    );
  if (accuracy != null && accuracy > CHECKIN_MAX_ACCURACY_M)
    return withReason(
      <span className="ci-badge ci-warn">
        <Icon className="fa-solid fa-signal" /> Low accuracy
      </span>,
      reason
    );
  return <ProximityBadge proximity={proximity} reason={reason} />;
}

function proximityValue(p: CheckInProximity | null, hasSnapshot: boolean): number | null {
  if (p === 'matched') return PROXIMITY_MATCHED;
  if (p === 'within') return PROXIMITY_WITHIN;
  if (p === 'away') return PROXIMITY_AWAY;
  return hasSnapshot ? null : PROXIMITY_FIRST_LOCATION;
}

/* ---------------------------------------------------------------- small pieces */

/** Opens the device's maps app with directions to the account's approved location. */
export function NavigateLink({ location, label = 'Navigate' }: { location: EffectiveLocation; label?: string }) {
  return (
    <a className="ci-nav" href={directionsUrl(location.lat, location.lng)} target="_blank" rel="noreferrer">
      <Icon className="fa-solid fa-diamond-turn-right" /> {label}
    </a>
  );
}

/** GPS quality in words + a 4-step bar, so "±37 m" means something at a glance. */
export function AccuracyMeter({ accuracy }: { accuracy: number }) {
  const level = accuracy <= 20 ? 4 : accuracy <= 50 ? 3 : accuracy <= CHECKIN_MAX_ACCURACY_M ? 2 : 1;
  const label = ['Poor', 'Fair', 'Good', 'Excellent'][level - 1];
  const tone = level >= 3 ? 'ok' : level === 2 ? 'info' : 'bad';
  return (
    <span className={`ci-meter ci-meter-${tone}`} title={`GPS accuracy ±${accuracy} m`}>
      <span className="ci-meter-bars" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <i key={i} className={i <= level ? 'on' : ''} />
        ))}
      </span>
      {label} · ±{accuracy >= 1000 ? `${(accuracy / 1000).toFixed(0)} km` : `${accuracy} m`}
    </span>
  );
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** Tap-to-pick reason chips + "Other" text, shared by the away / low-accuracy / no-location cases. */
function ReasonPicker({ label, options, value, other, onValue, onOther }: { label: string; options: string[]; value: string; other: string; onValue: (v: string) => void; onOther: (v: string) => void }) {
  return (
    <div className="ci-reason">
      <div className="ci-reason-label">
        {label} <span className="dm-req">*</span>
      </div>
      <div className="ci-chips" role="radiogroup">
        {options.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={value === r} className={`ci-chip${value === r ? ' on' : ''}`} onClick={() => onValue(value === r ? '' : r)}>
            {r}
          </button>
        ))}
      </div>
      {value === 'Other' && <textarea placeholder="Describe the reason…" maxLength={500} value={other} onChange={(e) => onOther(e.target.value)} autoFocus />}
    </div>
  );
}

function CoordRow({ icon, label, lat, lng, extra }: { icon: string; label: string; lat: number; lng: number; extra?: ReactNode }) {
  return (
    <div className="ci-coord">
      <span className="ci-coord-icon">
        <Icon className={icon} />
      </span>
      <span className="ci-coord-label">{label}</span>
      <a className="ci-coord-value" href={mapsUrl(lat, lng)} target="_blank" rel="noreferrer">
        {fmtCoords(lat, lng)}
      </a>
      {extra}
    </div>
  );
}

const STATUS_COPY: Record<string, { title: string; icon: string }> = {
  matched: { title: 'You are at the account', icon: 'fa-circle-check' },
  within: { title: 'Within range', icon: 'fa-circle-dot' },
  away: { title: 'Away from the account', icon: 'fa-triangle-exclamation' },
  low: { title: 'Low GPS accuracy', icon: 'fa-signal' },
  first: { title: 'First location visit', icon: 'fa-map-pin' },
};

/* ---------------------------------------------------------------- component */

/**
 * Section 4 of New Activity: capture GPS, compare it with the account's approved
 * location and confirm. The agent is never stopped from saving: being far away, a
 * low-accuracy reading (e.g. a computer with no GPS) or no reading at all each only
 * require a reason, and the saved activity is flagged so supervisors can see it. When
 * the account has no approved location the agent can propose the current one for
 * approval (only from an accurate reading).
 * Mount it with key={accountId} so a company change starts a fresh Check In.
 */
export default function CheckInSection({ account, pendingRequest, confirmed, onConfirm, onRedo, onRequestSubmitted }: CheckInSectionProps) {
  const [phase, setPhase] = useState<'idle' | 'reading' | 'ready' | 'error'>('idle');
  const [gps, setGps] = useState<GpsReading | null>(null);
  const [gpsError, setGpsError] = useState('');
  const [reason, setReason] = useState('');
  const [reasonOther, setReasonOther] = useState('');
  const [proposing, setProposing] = useState(false);
  const [proposeError, setProposeError] = useState('');
  const [proposedId, setProposedId] = useState('');
  const [picking, setPicking] = useState(false);

  /** Sends the account's first location for approval — from GPS, a Maps link or a map pin. */
  async function proposeAt(lat: number, lng: number, accuracy: number | null, source: LocationSource) {
    if (!account) return;
    setProposing(true);
    setProposeError('');
    try {
      const id = await submitLocationRequest({ accountId: account.id, lat, lng, accuracy, isChange: false, source });
      setProposedId(id);
      setPicking(false);
      onRequestSubmitted(id);
    } catch (e) {
      setProposeError(e instanceof Error ? e.message : String(e));
    } finally {
      setProposing(false);
    }
  }

  /** The paste-a-link / pick-on-map panel, while the agent has it open. */
  function picker(near: { lat: number; lng: number } | null) {
    if (!picking || !account || account.location || pendingRequest) return null;
    return (
      <LocationPicker
        near={near}
        busy={proposing}
        error={proposeError}
        onCancel={() => {
          setPicking(false);
          setProposeError('');
        }}
        onSubmit={(p) => proposeAt(p.lat, p.lng, null, p.source)}
      />
    );
  }

  const reasonText = reason === 'Other' ? (reasonOther.trim() ? `Other: ${reasonOther.trim()}` : '') : reason;

  async function capture() {
    setPhase('reading');
    setGpsError('');
    setReason('');
    setReasonOther('');
    try {
      setGps(await readCurrentPosition());
      setPhase('ready');
    } catch (e) {
      setGps(null);
      setGpsError(e instanceof Error ? e.message : String(e));
      setPhase('error');
    }
  }

  if (!account) {
    return (
      <div className="ci-hero ci-hero-muted">
        <span className="ci-hero-icon">
          <Icon className="fa-solid fa-location-crosshairs" />
        </span>
        <div className="ci-hero-text">
          <div className="ci-hero-title">Check In</div>
          <div className="ci-hero-sub">Pick a company first — Check In compares where you are with its location.</div>
        </div>
      </div>
    );
  }

  /* ---- confirmed */
  if (confirmed) {
    const located = !!confirmed.gps;
    const flagged = !located || confirmed.gps!.accuracy > CHECKIN_MAX_ACCURACY_M || confirmed.proximity === 'away';
    return (
      <div className={`ci-done${flagged ? ' ci-done-flagged' : ''}`}>
        <span className="ci-done-icon">
          <Icon className={`fa-solid ${flagged ? 'fa-flag' : 'fa-check'}`} />
        </span>
        <div className="ci-done-body">
          <div className="ci-done-title">Checked in · {fmtTime(confirmed.confirmedAt)}</div>
          <div className="ci-done-sub">
            {!located
              ? 'Saved without a location'
              : confirmed.distance != null
                ? `${fmtDistance(confirmed.distance)} from ${account.name}`
                : `First visit with a location for ${account.name}`}
          </div>
          <div className="ci-done-meta">
            <CheckInBadge proximity={proximityValue(confirmed.proximity, !!confirmed.snapshot)} accuracy={confirmed.gps?.accuracy ?? null} located={located} reason={confirmed.reason} />
            {confirmed.gps && <AccuracyMeter accuracy={confirmed.gps.accuracy} />}
          </div>
        </div>
        <button type="button" className="ci-link" onClick={onRedo}>
          <Icon className="fa-solid fa-rotate-right" /> Redo
        </button>
      </div>
    );
  }

  /* ---- idle */
  if (phase === 'idle') {
    return (
      <div className="ci-hero">
        <span className="ci-hero-icon">
          <Icon className="fa-solid fa-location-crosshairs" />
        </span>
        <div className="ci-hero-text">
          <div className="ci-hero-title">Check in at {account.name}</div>
          <div className="ci-hero-sub">
            {account.location ? (
              <>
                <span className="ci-badge ci-ok">
                  <Icon className="fa-solid fa-location-dot" /> Location approved · v{account.location.version}
                </span>{' '}
                Your GPS is compared with it.
              </>
            ) : (
              <>
                <span className="ci-badge ci-warn">
                  <Icon className="fa-solid fa-map-pin" /> No location yet
                </span>{' '}
                You can register it during Check In.
              </>
            )}
          </div>
        </div>
        <div className="ci-hero-actions">
          <button type="button" className="acc-btn acc-btn-primary ci-cta" onClick={capture}>
            <Icon className="fa-solid fa-location-crosshairs" /> Check in now
          </button>
          {account.location && <NavigateLink location={account.location} />}
        </div>
      </div>
    );
  }

  /* ---- reading */
  if (phase === 'reading') {
    return (
      <div className="ci-hero ci-locating">
        <span className="ci-scan" aria-hidden="true">
          <i />
          <i />
          <Icon className="fa-solid fa-location-crosshairs" />
        </span>
        <div className="ci-hero-text">
          <div className="ci-hero-title">Locating you…</div>
          <div className="ci-hero-sub">Getting a precise GPS fix can take a few seconds outdoors.</div>
        </div>
      </div>
    );
  }

  /* ---- error: no reading at all */
  if (phase === 'error' || !gps) {
    return (
      <div className="ci-panel">
        <div className="ci-hero ci-hero-bad ci-hero-flat">
          <span className="ci-hero-icon">
            <Icon className="fa-solid fa-location-pin-lock" />
          </span>
          <div className="ci-hero-text">
            <div className="ci-hero-title">We couldn't get your location</div>
            <div className="ci-hero-sub">{gpsError || 'Location not available.'}</div>
          </div>
          <div className="ci-hero-actions">
            <button type="button" className="acc-btn" onClick={capture}>
              <Icon className="fa-solid fa-rotate-right" /> Try again
            </button>
          </div>
        </div>
        {!account.location && (pendingRequest || !picking) && (
          <div className="ci-first">
            <span className="ci-first-icon">
              <Icon className={`fa-solid ${pendingRequest ? 'fa-hourglass-half' : 'fa-map-pin'}`} />
            </span>
            <div className="ci-first-body">
              {pendingRequest ? (
                <>
                  <div className="ci-first-title">{pendingRequest.id === proposedId ? 'Location sent for approval' : 'A location is already pending approval'}</div>
                  <div className="ci-first-sub">A Collection Supervisor will review it.</div>
                </>
              ) : (
                <>
                  <div className="ci-first-title">Register {account.name}'s location</div>
                  <div className="ci-first-sub">No GPS? Paste a Google Maps link or pick the building on a map — a supervisor approves it.</div>
                </>
              )}
            </div>
            {!pendingRequest && (
              <button type="button" className="acc-btn" onClick={() => setPicking(true)}>
                <Icon className="fa-solid fa-link" /> Link or map
              </button>
            )}
          </div>
        )}
        {picker(null)}
        <div className="ci-divider">
          <span>or continue without location</span>
        </div>
        <ReasonPicker label="Why can't you share your location?" options={NO_LOCATION_REASONS} value={reason} other={reasonOther} onValue={setReason} onOther={setReasonOther} />
        <div className="ci-foot-row">
          <span className="ci-foot">The activity is saved and flagged "No location" for your supervisor.</span>
          <button
            type="button"
            className="acc-btn acc-btn-primary"
            disabled={!reasonText}
            onClick={() =>
              onConfirm({
                gps: null,
                snapshot: account.location,
                distance: null,
                proximity: null,
                reason: `No location: ${reasonText}`,
                confirmedAt: new Date().toISOString(),
                requestId: pendingRequest?.id || '',
              })
            }
          >
            Continue <Icon className="fa-solid fa-arrow-right" />
          </button>
        </div>
      </div>
    );
  }

  /* ---- ready: reading in hand */
  const eff = account.location;
  const distance = eff ? distanceMeters(gps, eff) : null;
  const lowAccuracy = gps.accuracy > CHECKIN_MAX_ACCURACY_M;
  const tooRoughToRegister = gps.accuracy > REGISTER_MAX_ACCURACY_M;
  // A low-accuracy distance can be off by kilometres — don't judge proximity from it.
  const proximity = distance != null && !lowAccuracy ? proximityFor(distance) : null;
  const away = proximity === 'away';
  const needsReason = lowAccuracy || away;
  const canConfirm = !needsReason || !!reasonText;
  const pending = pendingRequest;
  const pendingIsMine = !!pending && pending.id === proposedId;
  const statusKey = lowAccuracy ? 'low' : proximity || 'first';
  const status = STATUS_COPY[statusKey];
  const tone = statusKey === 'matched' ? 'ok' : statusKey === 'within' ? 'info' : statusKey === 'first' ? 'plain' : 'warn';

  function propose() {
    if (gps) proposeAt(gps.lat, gps.lng, gps.accuracy, 'gps');
  }

  return (
    <div className="ci-panel">
      <div className="ci-summary">
        <LocationRadar account={eff} agent={{ lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy }} proximity={proximity} lowAccuracy={lowAccuracy} distance={distance} />
        <div className="ci-summary-body">
          <span className={`ci-status ci-status-${tone}`}>
            <Icon className={`fa-solid ${status.icon}`} /> {status.title}
          </span>
          <div className="ci-distance">
            {distance != null ? (
              <>
                <span className="ci-distance-value">{fmtDistance(distance)}</span>
                <span className="ci-distance-label">from {account.name}</span>
              </>
            ) : (
              <span className="ci-distance-label">No approved location to measure against yet</span>
            )}
          </div>
          <AccuracyMeter accuracy={gps.accuracy} />
          <div className="ci-read-at">
            Read at {fmtTime(gps.at)} ·{' '}
            <button type="button" className="ci-link" onClick={capture}>
              <Icon className="fa-solid fa-rotate-right" /> Refresh
            </button>
          </div>
        </div>
      </div>

      <div className="ci-coords">
        <CoordRow icon="fa-solid fa-person-walking" label="You" lat={gps.lat} lng={gps.lng} />
        {eff && (
          <CoordRow
            icon="fa-solid fa-building"
            label={`Account · v${eff.version}`}
            lat={eff.lat}
            lng={eff.lng}
            extra={
              <a className="ci-coord-nav" href={directionsUrl(eff.lat, eff.lng)} target="_blank" rel="noreferrer" title="Directions">
                <Icon className="fa-solid fa-diamond-turn-right" />
              </a>
            }
          />
        )}
      </div>

      {lowAccuracy && (
        <div className="ci-note ci-note-warn">
          <Icon className="fa-solid fa-signal" />
          <span>
            Accuracy is ±{gps.accuracy >= 1000 ? `${Math.round(gps.accuracy / 1000)} km` : `${gps.accuracy} m`} — the distance can't be trusted. Refresh outdoors with GPS on, or give a reason below and
            continue; the activity is flagged "Low accuracy".
          </span>
        </div>
      )}
      {eff && pending && (
        <div className="ci-note">
          <Icon className="fa-solid fa-hourglass-half" />
          <span>A location change is pending approval — version {eff.version} is still used.</span>
        </div>
      )}

      {lowAccuracy ? (
        <ReasonPicker label="Why is the accuracy low?" options={LOW_ACCURACY_REASONS} value={reason} other={reasonOther} onValue={setReason} onOther={setReasonOther} />
      ) : (
        away && <ReasonPicker label={`Why are you ${fmtDistance(distance!)} away?`} options={AWAY_REASONS} value={reason} other={reasonOther} onValue={setReason} onOther={setReasonOther} />
      )}

      {!eff && (
        <div className="ci-first">
          <span className="ci-first-icon">
            <Icon className={`fa-solid ${pending ? 'fa-hourglass-half' : 'fa-map-pin'}`} />
          </span>
          <div className="ci-first-body">
            {pending ? (
              <>
                <div className="ci-first-title">{pendingIsMine ? 'Location sent for approval' : 'A location is already pending approval'}</div>
                <div className="ci-first-sub">
                  {pendingIsMine ? 'A Collection Supervisor will review it. You can save the activity now.' : `Someone already proposed ${account.name}'s location — no need to send another.`}
                </div>
              </>
            ) : (
              <>
                <div className="ci-first-title">Register {account.name}'s location</div>
                <div className="ci-first-sub">
                  {tooRoughToRegister
                    ? `Your reading is too rough (±${gps.accuracy} m) to register. Refresh with GPS on, or paste a Maps link / pick it on the map.`
                    : "You're the first to visit with a location. Propose where you are — it goes to a supervisor and stays pending even if you cancel this activity."}
                </div>
                {proposeError && !picking && <div className="vis-ferr">{proposeError}</div>}
              </>
            )}
          </div>
          {!pending && !picking && (
            <div className="ci-first-btns">
              {!tooRoughToRegister && (
                <button type="button" className="acc-btn" disabled={proposing} onClick={propose}>
                  {proposing ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-paper-plane" />} {proposing ? 'Sending…' : 'Propose'}
                </button>
              )}
              <button type="button" className="acc-btn" disabled={proposing} onClick={() => setPicking(true)}>
                <Icon className="fa-solid fa-link" /> Link or map
              </button>
            </div>
          )}
        </div>
      )}
      {picker(gps)}

      <div className="ci-foot-row">
        <span className="ci-foot">
          {needsReason && !reasonText ? 'Pick a reason to confirm.' : `Matched ≤ ${CHECKIN_MATCHED_M} m · range ${CHECKIN_RADIUS_M} m. GPS indicates, it doesn't prove, presence.`}
        </span>
        <button
          type="button"
          className="acc-btn acc-btn-primary ci-cta"
          disabled={!canConfirm}
          onClick={() =>
            onConfirm({
              gps,
              snapshot: eff,
              distance,
              proximity,
              reason: lowAccuracy ? `Low accuracy (±${gps.accuracy} m): ${reasonText}` : away ? reasonText : '',
              confirmedAt: new Date().toISOString(),
              requestId: pending?.id || '',
            })
          }
        >
          <Icon className="fa-solid fa-check" /> Confirm Check In
        </button>
      </div>
    </div>
  );
}
