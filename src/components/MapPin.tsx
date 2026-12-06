import { useEffect, useRef, useState } from 'react';
import type { Map as LeafletMap, Marker } from 'leaflet';

export interface LatLng {
  lat: number;
  lng: number;
}

interface MapPinProps {
  /** Where the map opens. The pin starts there too, but only counts once the user moves it. */
  start: LatLng;
  /** Zoom to open at — close in when the start point is a real place, wide for a default city. */
  startZoom: number;
  /** Move the map and the pin here (e.g. a search result). Change `seq` to repeat the same point. */
  focus: (LatLng & { seq: number }) | null;
  /** Called when the user taps the map or drags the pin. */
  onMove: (p: LatLng) => void;
}

/**
 * A small OpenStreetMap map with one draggable pin. Leaflet is loaded on demand so it
 * isn't in the main bundle for people who never open the map.
 */
export default function MapPin({ start, startZoom, focus, onMove }: MapPinProps) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const onMoveRef = useRef(onMove);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    onMoveRef.current = onMove;
  }, [onMove]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const L = (await import('leaflet')).default;
        await import('leaflet/dist/leaflet.css');
        if (cancelled || !el.current) return;
        const map = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([start.lat, start.lng], startZoom);
        const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '© OpenStreetMap',
        }).addTo(map);
        // If tiles never load (blocked network or host policy), say so instead of a grey box.
        let loaded = 0;
        let failed = 0;
        tiles.on('tileload', () => {
          loaded++;
        });
        tiles.on('tileerror', () => {
          failed++;
          if (failed >= 4 && loaded === 0 && !cancelled) setState('failed');
        });
        const icon = L.divIcon({ className: 'lp-pin', html: '<span></span>', iconSize: [30, 40], iconAnchor: [15, 38] });
        const marker = L.marker([start.lat, start.lng], { draggable: true, icon, autoPan: true }).addTo(map);
        marker.on('dragend', () => {
          const p = marker.getLatLng();
          onMoveRef.current({ lat: p.lat, lng: p.lng });
        });
        map.on('click', (e) => {
          marker.setLatLng(e.latlng);
          onMoveRef.current({ lat: e.latlng.lat, lng: e.latlng.lng });
        });
        mapRef.current = map;
        markerRef.current = marker;
        setState('ready');
        // Drawers animate open — re-measure once they've settled.
        setTimeout(() => map.invalidateSize(), 250);
      } catch {
        if (!cancelled) setState('failed');
      }
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // The map is created once; later moves go through `focus`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!focus || !mapRef.current || !markerRef.current) return;
    markerRef.current.setLatLng([focus.lat, focus.lng]);
    mapRef.current.setView([focus.lat, focus.lng], Math.max(mapRef.current.getZoom(), 17));
  }, [focus]);

  return (
    <div className="lp-map-wrap">
      <div ref={el} className="lp-map" />
      {state === 'loading' && <div className="lp-map-msg">Loading map…</div>}
      {state === 'failed' && <div className="lp-map-msg">The map couldn't load here. Paste a Google Maps link or coordinates instead.</div>}
    </div>
  );
}
