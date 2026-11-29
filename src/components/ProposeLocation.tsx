import { useState } from 'react';
import Icon from './Icon';
import { AccuracyMeter } from './CheckInSection';
import './CheckInSection.css';
import { type EffectiveLocation, type GpsReading, type LocationRequest, fmtCoords, mapsUrl, readCurrentPosition, submitLocationRequest } from '../lib/accountLocation';
import { CHECKIN_MAX_ACCURACY_M } from '../lib/checkInRules';

interface ProposeLocationProps {
  account: { id: string; name: string; location: EffectiveLocation | null };
  pendingRequest: LocationRequest | null;
  /** Called with the new request id once it's submitted. */
  onSubmitted: (requestId: string) => void;
}

/**
 * "Register / update this account's location" from the device GPS — for an agent
 * coming back to an already-saved activity. Submits a Pending request (never writes
 * the account directly); only an accurate reading can be submitted.
 */
export default function ProposeLocation({ account, pendingRequest, onSubmitted }: ProposeLocationProps) {
  const [gps, setGps] = useState<GpsReading | null>(null);
  const [reading, setReading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [sentId, setSentId] = useState('');

  if (pendingRequest) {
    return (
      <div className="ci-first">
        <span className="ci-first-icon">
          <Icon className="fa-solid fa-hourglass-half" />
        </span>
        <div className="ci-first-body">
          <div className="ci-first-title">{pendingRequest.id === sentId ? 'Location sent for approval' : 'Location pending approval'}</div>
          <div className="ci-first-sub">
            {pendingRequest.id === sentId ? 'A Collection Supervisor will review it.' : `A location for ${account.name} is already waiting for a supervisor's review.`}
          </div>
        </div>
      </div>
    );
  }

  async function read() {
    setReading(true);
    setError('');
    try {
      setGps(await readCurrentPosition());
    } catch (e) {
      setGps(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  }

  async function submit() {
    if (!gps) return;
    setSubmitting(true);
    setError('');
    try {
      const id = await submitLocationRequest({ accountId: account.id, lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy, isChange: !!account.location });
      setSentId(id);
      onSubmitted(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  }

  const lowAccuracy = !!gps && gps.accuracy > CHECKIN_MAX_ACCURACY_M;

  return (
    <div className="ci-first ci-first-stack">
      <div className="ci-first-head">
        <span className="ci-first-icon">
          <Icon className="fa-solid fa-map-location-dot" />
        </span>
        <div className="ci-first-body">
          <div className="ci-first-title">{account.location ? `Update ${account.name}'s location` : `Register ${account.name}'s location`}</div>
          <div className="ci-first-sub">
            Stand at the account and share where you are — a supervisor approves it
            {account.location ? `; version ${account.location.version} stays in use until then.` : '.'}
          </div>
        </div>
      </div>
      {error && <div className="ci-alert">{error}</div>}
      {gps && (
        <div className="ci-first-reading">
          <a href={mapsUrl(gps.lat, gps.lng)} target="_blank" rel="noreferrer">
            {fmtCoords(gps.lat, gps.lng)}
          </a>
          <AccuracyMeter accuracy={gps.accuracy} />
        </div>
      )}
      {lowAccuracy && <div className="ci-note ci-note-warn">Too rough to register — needs ±{CHECKIN_MAX_ACCURACY_M} m or better. Turn on GPS, step outside and read again.</div>}
      <div className="ci-actions">
        <button type="button" className="acc-btn" disabled={reading || submitting} onClick={read}>
          {reading ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-location-crosshairs" />} {gps ? 'Read again' : 'Use my location'}
        </button>
        {gps && (
          <button type="button" className="acc-btn acc-btn-primary" disabled={lowAccuracy || submitting} onClick={submit}>
            {submitting ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-paper-plane" />} Send for approval
          </button>
        )}
      </div>
    </div>
  );
}
