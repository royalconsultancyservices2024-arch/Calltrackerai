import React, { useEffect, useRef, useState } from 'react';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  InfoWindow,
  useMap,
} from '@vis.gl/react-google-maps';
import { Navigation, Square, RefreshCw, Route, MapPin } from 'lucide-react';
import { apiRequest, todayIsoDate } from '../lib/api.ts';
import type { AuthUser, FleetMember, LocationPoint } from '../types.ts';
import {
  Button,
  Input,
  PageHeader,
  Select,
  StatusText,
  Surface,
} from './ui/Primitives.tsx';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string) || '';

interface PolylineHandle {
  setMap: (map: unknown) => void;
}

function RoutePolylineOverlay({ points }: { points: LocationPoint[] }) {
  const map = useMap();
  const polyRef = useRef<PolylineHandle | null>(null);

  useEffect(() => {
    const gMaps = (
      window as unknown as {
        google?: {
          maps?: {
            Polyline: new (opts: Record<string, unknown>) => PolylineHandle;
            LatLngBounds: new () => { extend: (pt: { lat: number; lng: number }) => void };
          };
        };
      }
    ).google?.maps;
    if (!map || !gMaps) return;
    if (polyRef.current) {
      polyRef.current.setMap(null);
      polyRef.current = null;
    }
    if (points.length < 2) return;

    const path = points.map((p) => ({ lat: p.latitude, lng: p.longitude }));
    polyRef.current = new gMaps.Polyline({
      path,
      strokeColor: '#1d4ed8',
      strokeOpacity: 0.9,
      strokeWeight: 4,
      map,
    });

    const bounds = new gMaps.LatLngBounds();
    path.forEach((pt) => bounds.extend(pt));
    map.fitBounds(bounds as unknown as Parameters<typeof map.fitBounds>[0], 48);

    return () => {
      polyRef.current?.setMap(null);
      polyRef.current = null;
    };
  }, [map, points]);

  return null;
}

export function TrackingView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [fleet, setFleet] = useState<FleetMember[]>([]);
  const [staleMinutes, setStaleMinutes] = useState(10);
  const [intervalSec, setIntervalSec] = useState(60);
  const [loading, setLoading] = useState(true);
  const [selectedEmpId, setSelectedEmpId] = useState<number | null>(null);
  const [routeDate, setRouteDate] = useState(todayIsoDate());
  const [routePoints, setRoutePoints] = useState<LocationPoint[]>([]);
  const [routeDistanceKm, setRouteDistanceKm] = useState(0);
  const [infoMarker, setInfoMarker] = useState<FleetMember | null>(null);

  // Explicit employee consent & live browser tracking
  const [consentChecked, setConsentChecked] = useState(false);
  const [isTracking, setIsTracking] = useState(false);
  const [trackingEmpId, setTrackingEmpId] = useState<string>(
    user.userType === 'employee' ? String(user.id) : '',
  );
  const timerRef = useRef<number | null>(null);

  async function loadFleet() {
    setLoading(true);
    try {
      const res = await apiRequest<{
        fleet: FleetMember[];
        staleThresholdMinutes: number;
        updateIntervalSeconds: number;
      }>('/api/locations/live');
      setFleet(res.fleet);
      setStaleMinutes(res.staleThresholdMinutes);
      setIntervalSec(res.updateIntervalSeconds);
      if (!trackingEmpId && res.fleet.length > 0 && user.userType === 'admin') {
        setTrackingEmpId(String(res.fleet[0].employee.id));
      }
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load live locations.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadFleet();
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  async function loadRouteHistory(empId: number, dateStr: string) {
    try {
      const res = await apiRequest<{ points: LocationPoint[]; totalDistanceKm: number }>(
        `/api/locations/history/${empId}?date=${encodeURIComponent(dateStr)}`,
      );
      setRoutePoints(res.points);
      setRouteDistanceKm(res.totalDistanceKm);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load route history.');
    }
  }

  useEffect(() => {
    if (selectedEmpId) {
      void loadRouteHistory(selectedEmpId, routeDate);
    } else {
      setRoutePoints([]);
      setRouteDistanceKm(0);
    }
  }, [selectedEmpId, routeDate]);

  async function pushSingleLocation() {
    if (!navigator.geolocation) {
      onNotify('error', 'Geolocation is not supported by this browser.');
      return;
    }
    const targetEmpId = user.userType === 'employee' ? user.id : Number(trackingEmpId);
    if (!targetEmpId) {
      onNotify('error', 'Select an employee record before starting tracking.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await apiRequest('/api/locations', {
            method: 'POST',
            body: JSON.stringify({
              employeeId: targetEmpId,
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? null,
              speed: pos.coords.speed ?? null,
              heading: pos.coords.heading ?? null,
              isTracking: true,
              addressLabel: 'Live Web Check-In',
            }),
          });
          await loadFleet();
        } catch (err: unknown) {
          onNotify('error', err instanceof Error ? err.message : 'Failed to upload GPS location.');
        }
      },
      (err) => {
        onNotify('error', `GPS permission denied or unavailable: ${err.message}`);
        stopTracking();
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  function startTracking() {
    if (!consentChecked) {
      onNotify('info', 'Please confirm location sharing consent before starting.');
      return;
    }
    setIsTracking(true);
    void pushSingleLocation();
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      void pushSingleLocation();
    }, Math.max(15, intervalSec) * 1000);
    onNotify('success', 'Transparent GPS sharing started.');
  }

  function stopTracking() {
    setIsTracking(false);
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    onNotify('info', 'GPS tracking stopped.');
  }

  const withCoords = fleet.filter((f) => f.latestLocation != null);
  const defaultCenter = withCoords.length
    ? {
        lat: withCoords[0].latestLocation!.latitude,
        lng: withCoords[0].latestLocation!.longitude,
      }
    : { lat: 19.076, lng: 72.8777 };

  const onlineCount = fleet.filter((f) => f.liveStatus === 'online').length;
  const staleCount = fleet.filter((f) => f.liveStatus === 'stale').length;
  const offlineCount = fleet.filter((f) => f.liveStatus === 'offline').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live GPS Location Tracking"
        subtitle={`Real-time employee positions, route history, and distance calculation. Updates older than ${staleMinutes} min are flagged Stale.`}
        actions={
          <Button variant="secondary" size="sm" onClick={loadFleet} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Map
          </Button>
        }
      />

      {/* Transparent Consent & Tracking Controls */}
      <Surface className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <div className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
            Employee Location Sharing
          </div>
          <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>
              I consent to sharing my device GPS coordinates during working hours for field attendance and visit verification. You can stop sharing at any time.
            </span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {user.userType === 'admin' && fleet.length > 0 && (
            <Select
              value={trackingEmpId}
              onChange={(e) => setTrackingEmpId(e.target.value)}
              className="w-44"
              disabled={isTracking}
            >
              {fleet.map((f) => (
                <option key={f.employee.id} value={f.employee.id}>
                  {f.employee.name}
                </option>
              ))}
            </Select>
          )}
          {!isTracking ? (
            <Button size="sm" onClick={startTracking} disabled={!consentChecked}>
              <Navigation className="w-3.5 h-3.5" />
              Start Tracking
            </Button>
          ) : (
            <Button size="sm" variant="danger" onClick={stopTracking}>
              <Square className="w-3.5 h-3.5" />
              Stop Tracking
            </Button>
          )}
        </div>
      </Surface>

      {/* Summary Strip */}
      <Surface className="grid grid-cols-3 divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <div className="text-xs text-slate-500">Online (Fresh)</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-emerald-700 dark:text-emerald-400">
            {onlineCount}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">Stale (&gt;{staleMinutes}m)</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-amber-700 dark:text-amber-400">
            {staleCount}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500">Offline / No GPS</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-slate-700 dark:text-slate-300">
            {offlineCount}
          </div>
        </div>
      </Surface>

      {/* Map + Fleet List */}
      <div className="grid lg:grid-cols-12 gap-6 items-stretch">
        <Surface className="lg:col-span-8 overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-blue-600" />
              Interactive Map · Interval: {intervalSec}s
            </span>
            {selectedEmpId && (
              <div className="flex items-center gap-2">
                <Route className="w-3.5 h-3.5 text-blue-600" />
                <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                  {routeDistanceKm.toFixed(2)} km · {routePoints.length} points
                </span>
                <Input
                  type="date"
                  value={routeDate}
                  onChange={(e) => setRouteDate(e.target.value)}
                  className="py-1 text-xs"
                />
              </div>
            )}
          </div>

          <div className="h-[460px] w-full relative bg-slate-100 dark:bg-slate-800">
            {MAPS_API_KEY ? (
              <APIProvider apiKey={MAPS_API_KEY} language="en" region="IN">
                <GoogleMap
                  mapId="DEMO_MAP_ID"
                  internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                  defaultCenter={defaultCenter}
                  defaultZoom={withCoords.length ? 12 : 5}
                  gestureHandling="greedy"
                  style={{ width: '100%', height: '100%' }}
                >
                  {withCoords.map((member) => {
                    const loc = member.latestLocation!;
                    const color =
                      member.liveStatus === 'online'
                        ? 'bg-emerald-600'
                        : 'bg-amber-600';
                    return (
                      <AdvancedMarker
                        key={member.employee.id}
                        position={{ lat: loc.latitude, lng: loc.longitude }}
                        title={`${member.employee.name} (${member.liveStatus})`}
                        onClick={() => {
                          setInfoMarker(member);
                          setSelectedEmpId(member.employee.id);
                        }}
                      >
                        <div
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold text-white shadow-md border border-white/80 whitespace-nowrap ${color}`}
                        >
                          {member.employee.name.split(' ')[0]}
                        </div>
                      </AdvancedMarker>
                    );
                  })}

                  {infoMarker && infoMarker.latestLocation && (
                    <InfoWindow
                      position={{
                        lat: infoMarker.latestLocation.latitude,
                        lng: infoMarker.latestLocation.longitude,
                      }}
                      onCloseClick={() => setInfoMarker(null)}
                    >
                      <div className="text-xs text-slate-900 space-y-1 p-1">
                        <div className="font-semibold">{infoMarker.employee.name}</div>
                        <div className="text-slate-600">
                          Status: {infoMarker.liveStatus.toUpperCase()}
                        </div>
                        <div className="font-mono">
                          {infoMarker.latestLocation.latitude.toFixed(5)},{' '}
                          {infoMarker.latestLocation.longitude.toFixed(5)}
                        </div>
                        <div className="text-slate-500">
                          Last update:{' '}
                          {new Date(infoMarker.latestLocation.recordedAt).toLocaleString()}
                        </div>
                      </div>
                    </InfoWindow>
                  )}

                  <RoutePolylineOverlay points={routePoints} />
                </GoogleMap>
              </APIProvider>
            ) : (
              <div className="h-full flex items-center justify-center p-6 text-center text-sm text-slate-500">
                Google Maps API key is not configured in this environment. Set VITE_GOOGLE_MAPS_API_KEY to enable the interactive map.
              </div>
            )}
          </div>
        </Surface>

        <Surface className="lg:col-span-4 flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold font-display">
            Employee Status & Routes
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 overflow-y-auto max-h-[460px]">
            {fleet.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Add employees to monitor live GPS check-ins and daily route history.
              </div>
            ) : (
              fleet.map((m) => (
                <button
                  key={m.employee.id}
                  type="button"
                  onClick={() => setSelectedEmpId(m.employee.id)}
                  className={`w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors ${
                    selectedEmpId === m.employee.id ? 'bg-blue-50/70 dark:bg-blue-950/30' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {m.employee.name}
                    </span>
                    <StatusText status={m.liveStatus} />
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    {m.employee.employeeCode} · {m.employee.department}
                  </div>
                  {m.latestLocation ? (
                    <div className="mt-1 text-[11px] font-mono text-slate-500 tabular-nums">
                      {m.latestLocation.latitude.toFixed(4)}, {m.latestLocation.longitude.toFixed(4)} ·{' '}
                      {new Date(m.latestLocation.recordedAt).toLocaleTimeString()}
                    </div>
                  ) : (
                    <div className="mt-1 text-[11px] text-slate-400">No location reported yet</div>
                  )}
                </button>
              ))
            )}
          </div>
        </Surface>
      </div>
    </div>
  );
}
