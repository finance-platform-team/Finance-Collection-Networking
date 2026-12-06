import { useState } from 'react';
import Icon from './Icon';
import MapPin, { type LatLng } from './MapPin';
import { LOCATION_SOURCE_ICON, LOCATION_SOURCE_LABEL, type LocationSource, fmtCoords, mapsUrl, parseLocationInput } from '../lib/accountLocation';
import './LocationPicker.css';

/** Cairo — where the map opens when there's nothing better to start from. */
const DEFAULT_CENTER: LatLng = { lat: 30.0444, lng: 31.2357 };

interface SearchHit {
  lat: number;
  lng: number;
  label: string;
}

interface LocationPickerProps {
  /** A point to open the map at (the agent's rough reading, the current approved location…). */
  near?: LatLng | null;
  busy?: boolean;
  /** Shown above the buttons, e.g. a submit error. */
  error?: string;
  onSubmit: (p: LatLng & { source: LocationSource }) => void;
  onCancel?: () => void;
}

/**
 * The two ways to give an account's location without a good GPS fix: paste a Google
 * Maps link / coordinates, or drop a pin on a map. Both go to a supervisor like any
 * other request and are labelled with their source so the reviewer can weigh them.
 */
export default function LocationPicker({ near, busy, error, onSubmit, onCancel }: LocationPickerProps) {
  const [mode, setMode] = useState<'link' | 'map'>('link');
  const [text, setText] = useState('');
  const [pin, setPin] = useState<LatLng | null>(null);
  const [focus, setFocus] = useState<(LatLng & { seq: number }) | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searchError, setSearchError] = useState('');

  const parsed = parseLocationInput(text);
  const point: LatLng | null = mode === 'link' ? (parsed.ok ? { lat: parsed.lat, lng: parsed.lng } : null) : pin;

  async function search() {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchError('');
    setHits(null);
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=eg,sa&q=${encodeURIComponent(q)}`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(String(res.status));
      const rows = (await res.json()) as { lat: string; lon: string; display_name: string }[];
      setHits(rows.map((r) => ({ lat: Number(r.lat), lng: Number(r.lon), label: r.display_name })));
    } catch {
      setSearchError("Search isn't available right now — move the map and tap the building instead.");
    } finally {
      setSearching(false);
    }
  }

  function pickHit(h: SearchHit) {
    setPin({ lat: h.lat, lng: h.lng });
    setFocus((f) => ({ lat: h.lat, lng: h.lng, seq: (f?.seq ?? 0) + 1 }));
    setHits(null);
  }

  return (
    <div className="lp">
      <div className="lp-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={mode === 'link'} className={mode === 'link' ? 'on' : ''} onClick={() => setMode('link')}>
          <Icon className="fa-solid fa-link" /> Paste link
        </button>
        <button type="button" role="tab" aria-selected={mode === 'map'} className={mode === 'map' ? 'on' : ''} onClick={() => setMode('map')}>
          <Icon className="fa-solid fa-map-location-dot" /> Pick on map
        </button>
      </div>

      {mode === 'link' ? (
        <div className="lp-body">
          <textarea
            className="lp-input"
            rows={2}
            value={text}
            placeholder="Paste a Google Maps link or coordinates, e.g. 30.04442, 31.23571"
            onChange={(e) => setText(e.target.value)}
          />
          {parsed.ok ? (
            <div className="lp-found">
              <Icon className="fa-solid fa-circle-check" />
              <a href={mapsUrl(parsed.lat, parsed.lng)} target="_blank" rel="noreferrer">
                {fmtCoords(parsed.lat, parsed.lng)}
              </a>
              <span className="lp-found-hint">— open it to make sure it's the right building</span>
            </div>
          ) : parsed.reason === 'short-link' ? (
            <div className="lp-warn">
              This short link doesn't include the coordinates. Open it in Google Maps, press and hold on the pin, copy the numbers that appear (like 30.04442, 31.23571) and paste them here.
            </div>
          ) : parsed.reason === 'invalid' ? (
            <div className="lp-warn">No coordinates found. Paste the full Google Maps link from the browser, or the coordinates themselves.</div>
          ) : (
            <div className="lp-help">
              <b>From your phone:</b> open Google Maps, press and hold on the account's building, then tap the coordinates at the top to copy them.
              <br />
              <b>From a computer:</b> right-click the building in Google Maps and click the coordinates, or copy the page link.
            </div>
          )}
        </div>
      ) : (
        <div className="lp-body">
          <form
            className="lp-search"
            onSubmit={(e) => {
              e.preventDefault();
              search();
            }}
          >
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a place or street" />
            <button type="submit" className="acc-btn" disabled={searching || !query.trim()}>
              {searching ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-magnifying-glass" />}
            </button>
          </form>
          {searchError && <div className="lp-warn">{searchError}</div>}
          {hits && (
            <div className="lp-hits">
              {hits.length === 0 ? (
                <div className="lp-help">Nothing found — try a shorter name or the street.</div>
              ) : (
                hits.map((h) => (
                  <button type="button" key={`${h.lat},${h.lng}`} onClick={() => pickHit(h)}>
                    <Icon className="fa-solid fa-location-dot" /> {h.label}
                  </button>
                ))
              )}
            </div>
          )}
          <MapPin start={pin || near || DEFAULT_CENTER} startZoom={pin || near ? 17 : 11} focus={focus} onMove={setPin} />
          <div className="lp-help">
            {pin ? (
              <>
                Pin at{' '}
                <a href={mapsUrl(pin.lat, pin.lng)} target="_blank" rel="noreferrer">
                  {fmtCoords(pin.lat, pin.lng)}
                </a>{' '}
                — drag it to adjust.
              </>
            ) : (
              'Tap the account’s building on the map, or drag the pin onto it.'
            )}
          </div>
        </div>
      )}

      {error && <div className="vis-ferr">{error}</div>}
      <div className="lp-actions">
        {onCancel && (
          <button type="button" className="acc-btn acc-btn-ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="button"
          className="acc-btn acc-btn-primary"
          disabled={!point || busy}
          onClick={() => point && onSubmit({ ...point, source: mode === 'link' ? 'maps-link' : 'map-pin' })}
        >
          {busy ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-paper-plane" />} Send for approval
        </button>
      </div>
    </div>
  );
}

/** How a proposed location was captured — anything but GPS is flagged for the reviewer to check. */
export function LocationSourceTag({ source }: { source: LocationSource }) {
  return (
    <span
      className={`loc-source${source === 'gps' ? '' : ' loc-source-unverified'}`}
      title={source === 'gps' ? 'Read from the device GPS' : 'Not read on site, so check it on the map before approving'}
    >
      <Icon className={`fa-solid ${LOCATION_SOURCE_ICON[source]}`} /> {LOCATION_SOURCE_LABEL[source]}
    </span>
  );
}
