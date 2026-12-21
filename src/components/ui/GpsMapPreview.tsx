import React, { useMemo, useState } from 'react';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  InfoWindow,
} from '@vis.gl/react-google-maps';
import { MapPin, ExternalLink } from 'lucide-react';

export interface GpsPin {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  color: 'blue' | 'emerald' | 'amber';
  subtitle?: string;
}

const MAPS_API_KEY = String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '');

const PIN_BG: Record<GpsPin['color'], string> = {
  blue: 'bg-blue-700',
  emerald: 'bg-emerald-700',
  amber: 'bg-amber-600',
};

export function GpsMapPreview({
  pins,
  heightClass = 'h-60',
}: {
  pins: GpsPin[];
  heightClass?: string;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(pins[0]?.id ?? null);

  const validPins = useMemo(
    () =>
      pins.filter(
        (p) =>
          typeof p.latitude === 'number' &&
          typeof p.longitude === 'number' &&
          !Number.isNaN(p.latitude) &&
          !Number.isNaN(p.longitude),
      ),
    [pins],
  );

  if (validPins.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-4 text-xs text-slate-500 text-center">
        No GPS coordinates recorded for this visit yet.
      </div>
    );
  }

  const centerLat = validPins.reduce((s, p) => s + p.latitude, 0) / validPins.length;
  const centerLng = validPins.reduce((s, p) => s + p.longitude, 0) / validPins.length;
  const activePin = validPins.find((p) => p.id === selectedId) ?? null;

  if (!MAPS_API_KEY) {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4 space-y-2 text-xs">
        {validPins.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-slate-700 dark:text-slate-200">
              <span className={`w-2.5 h-2.5 rounded-full ${PIN_BG[p.color]}`} />
              <span className="font-semibold">{p.label}</span>
              <span className="font-mono tabular-nums text-slate-500">
                {p.latitude.toFixed(6)}, {p.longitude.toFixed(6)}
                {typeof p.accuracy === 'number' ? ` (±${p.accuracy}m)` : ''}
              </span>
            </div>
            <a
              href={`https://www.google.com/maps?q=${encodeURIComponent(`${p.latitude},${p.longitude}`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline"
            >
              Google Maps
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className={`${heightClass} w-full rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800`}>
        <APIProvider apiKey={MAPS_API_KEY} language="en" region="IN">
          <GoogleMap
            mapId="DEMO_MAP_ID"
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            defaultCenter={{ lat: centerLat, lng: centerLng }}
            defaultZoom={validPins.length > 1 ? 14 : 16}
            gestureHandling="cooperative"
            style={{ width: '100%', height: '100%' }}
          >
            {validPins.map((pin) => (
              <AdvancedMarker
                key={pin.id}
                position={{ lat: pin.latitude, lng: pin.longitude }}
                title={pin.label}
                onClick={() => setSelectedId((cur) => (cur === pin.id ? null : pin.id))}
              >
                <div
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold text-white shadow-md border border-white/80 whitespace-nowrap flex items-center gap-1 ${PIN_BG[pin.color]}`}
                >
                  <MapPin className="w-3 h-3" />
                  {pin.label}
                </div>
              </AdvancedMarker>
            ))}
            {activePin && (
              <InfoWindow
                position={{ lat: activePin.latitude, lng: activePin.longitude }}
                onCloseClick={() => setSelectedId(null)}
              >
                <div className="text-xs text-slate-800 max-w-[220px] space-y-0.5">
                  <div className="font-semibold">{activePin.label}</div>
                  {activePin.subtitle && <div className="text-slate-600">{activePin.subtitle}</div>}
                  <div className="font-mono text-[11px] text-slate-500">
                    {activePin.latitude.toFixed(6)}, {activePin.longitude.toFixed(6)}
                    {typeof activePin.accuracy === 'number' ? ` (±${activePin.accuracy}m)` : ''}
                  </div>
                </div>
              </InfoWindow>
            )}
          </GoogleMap>
        </APIProvider>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        {validPins.map((p) => (
          <a
            key={p.id}
            href={`https://www.google.com/maps?q=${encodeURIComponent(`${p.latitude},${p.longitude}`)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 hover:text-blue-700 dark:hover:text-blue-400"
          >
            <span className={`w-2 h-2 rounded-full ${PIN_BG[p.color]}`} />
            <span>{p.label}</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        ))}
      </div>
    </div>
  );
}
