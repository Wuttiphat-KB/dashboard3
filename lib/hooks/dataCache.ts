/**
 * Module-level cache for API responses.
 * Survives component unmounts — pages don't re-show "Loading..." on navigation.
 * Background refresh keeps data fresh.
 */

import { Station } from '@/lib/types';
import type { ChargingStation } from '@/lib/charging';
import { FleetStation } from './useFleet';
import { buildPlcView } from '@/lib/plcView';

interface CacheEntry<T> {
  data: T | null;
  timestamp: number;
  loading: boolean;
  error: string | null;
  promise: Promise<T> | null;
  subscribers: Set<() => void>;
}

const STALE_MS = 10_000;  // Background refresh after 10s

function makeCache<T>(): CacheEntry<T> {
  return { data: null, timestamp: 0, loading: false, error: null, promise: null, subscribers: new Set() };
}

const stationsCache = makeCache<Station[]>();
const fleetCache    = makeCache<FleetStation[]>();
const chargingCache = makeCache<ChargingStation[]>();
const dashboardCache = new Map<string, CacheEntry<any>>();

function notify<T>(c: CacheEntry<T>) {
  // Defer to avoid setState-during-render: subscribers may be React force-update fns
  queueMicrotask(() => {
    for (const fn of c.subscribers) fn();
  });
}

async function fetchAndCache<T>(c: CacheEntry<T>, url: string): Promise<T> {
  // Skip during SSR — fetch with relative URL has no base on the server, and we
  // don't want to call our own API from inside Next.js at render time anyway.
  if (typeof window === 'undefined') return c.data as T;
  if (c.promise) return c.promise;
  c.loading = true;
  c.error = null;
  notify(c);

  c.promise = (async () => {
    try {
      // 60s client timeout — the deployment Mongo is slow on first-load; cached
      // requests come back in <1s but the initial cold fetch can take 30-60s.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      let res: Response;
      try {
        res = await fetch(url, { signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
      if (!res.ok) {
        let detail = '';
        try {
          const body = await res.json();
          detail = body?.error ? ` — ${body.error}` : '';
        } catch {}
        throw new Error(`API ${res.status}${detail}`);
      }
      const data = await res.json();
      c.data = data;
      c.timestamp = Date.now();
      c.error = null;
      return data as T;
    } catch (err: any) {
      const msg = err?.name === 'AbortError' ? 'request timed out after 60s' : (err?.message || String(err));
      c.error = `${url}: ${msg}`;
      console.error('[dataCache]', c.error);
      throw err;
    } finally {
      c.loading = false;
      c.promise = null;
      notify(c);
    }
  })();
  return c.promise;
}

// ── Invalidation API (called by WebSocket listener for realtime updates) ──
// AppShell calls invalidateFleet() on EVERY WS message, and ~200 stations push
// heartbeat/meter/PM/PLC traffic continuously — so this throttle is really "how
// often does each open tab refetch the whole fleet, forever". At the old 1.5s,
// 17 connected tabs kept ~17 rebuilds of /api/fleet permanently in flight and
// buried Mongo. These intervals are matched to how fast the data behind each
// endpoint actually changes; /api/fleet is additionally cached server-side for
// 10s (lib/apiCache), so a refetch inside that window costs no Mongo work.
const FLEET_THROTTLE_MS     = 10_000;
const DASHBOARD_THROTTLE_MS = 4_000;
const STATIONS_THROTTLE_MS  = 60_000;   // station configs change only on save
const CHARGING_THROTTLE_MS  = 5_000;    // matches /api/charging's 5s server cache
const lastInvalidate: { fleet: number; stations: number; charging: number; dashboard: Map<string, number> } = {
  fleet: 0,
  stations: 0,
  charging: 0,
  dashboard: new Map(),
};

export function invalidateFleet(): void {
  const now = Date.now();
  if (now - lastInvalidate.fleet < FLEET_THROTTLE_MS) return;
  lastInvalidate.fleet = now;
  fleetCache.timestamp = 0;
  fetchAndCache<FleetStation[]>(fleetCache, '/api/fleet').catch(() => {});
}

export function invalidateDashboard(stationId: string): void {
  const now = Date.now();
  const prev = lastInvalidate.dashboard.get(stationId) || 0;
  if (now - prev < DASHBOARD_THROTTLE_MS) return;
  lastInvalidate.dashboard.set(stationId, now);
  const c = dashboardCache.get(stationId);
  if (!c) return;
  c.timestamp = 0;
  fetchAndCache<any>(c, `/api/dashboard/${stationId}`).catch(() => {});
}

export function invalidateCharging(): void {
  // Only while the Charging page is mounted — no other page needs this data.
  if (chargingCache.subscribers.size === 0) return;
  const now = Date.now();
  if (now - lastInvalidate.charging < CHARGING_THROTTLE_MS) return;
  lastInvalidate.charging = now;
  chargingCache.timestamp = 0;
  fetchAndCache<ChargingStation[]>(chargingCache, '/api/charging').catch(() => {});
}

export function invalidateStations(): void {
  const now = Date.now();
  if (now - lastInvalidate.stations < STATIONS_THROTTLE_MS) return;
  lastInvalidate.stations = now;
  stationsCache.timestamp = 0;
  fetchAndCache<Station[]>(stationsCache, '/api/stations').catch(() => {});
}

/** Get cached data; trigger fetch if stale or missing */
export function getStations() {
  const c = stationsCache;
  const isStale = Date.now() - c.timestamp > STALE_MS;
  if (!c.data || isStale) {
    fetchAndCache<Station[]>(c, '/api/stations').then(data => {
      c.data = data.map((s: any) => ({ ...s, displayName: s.displayName || s.name || s.id }));
      notify(c);
    }).catch(() => {});
  }
  return c;
}

export function getFleet() {
  const c = fleetCache;
  const isStale = Date.now() - c.timestamp > STALE_MS;
  if (!c.data || isStale) {
    fetchAndCache<FleetStation[]>(c, '/api/fleet').catch(() => {});
  }
  return c;
}

export function getCharging() {
  const c = chargingCache;
  const isStale = Date.now() - c.timestamp > STALE_MS;
  if (!c.data || isStale) {
    fetchAndCache<ChargingStation[]>(c, '/api/charging').catch(() => {});
  }
  return c;
}

export function getDashboard(stationId: string) {
  let c = dashboardCache.get(stationId);
  if (!c) {
    c = makeCache<any>();
    dashboardCache.set(stationId, c);
  }
  const isStale = Date.now() - c.timestamp > STALE_MS;
  if (!c.data || isStale) {
    fetchAndCache<any>(c, `/api/dashboard/${stationId}`).catch(() => {});
  }
  return c;
}

// ── Live PLC (WebSocket 'plc' messages → the open station page, no API round trip) ──
// /api/dashboard is cached 5 s server-side and refetched at most every 4 s, so PLC values on the
// station page used to lag 5–30 s. Each 'plc' WS message carries the whole payload; it is mapped
// with the same buildPlcView() as the API and shown at once. Only stations with an open page are
// kept. A live value wins over the API's plcData for LIVE_PLC_HOLD_MS after the last message.
export const LIVE_PLC_HOLD_MS = 20_000;
export interface LivePlc { view: ReturnType<typeof buildPlcView>; at: number; intervalMs: number | null }
const livePlc = new Map<string, LivePlc>();
const livePlcSubs = new Map<string, Set<() => void>>();

export function pushLivePlc(stationId: string, payload: unknown): void {
  const subs = livePlcSubs.get(stationId);
  if (!subs || subs.size === 0) return;                 // nobody is looking at this station
  if (!payload || typeof payload !== 'object') return;
  const now = Date.now();
  const prev = livePlc.get(stationId);
  livePlc.set(stationId, {
    view: buildPlcView(payload, null),
    at: now,
    intervalMs: prev && now - prev.at < 120_000 ? now - prev.at : prev?.intervalMs ?? null,
  });
  queueMicrotask(() => { for (const fn of subs) fn(); });
}

/** Latest live PLC view of a station, or null when none arrived in the last LIVE_PLC_HOLD_MS. */
export function getLivePlc(stationId: string): LivePlc | null {
  const l = livePlc.get(stationId);
  return l && Date.now() - l.at < LIVE_PLC_HOLD_MS ? l : null;
}

export function subscribeLivePlc(stationId: string, fn: () => void): () => void {
  let subs = livePlcSubs.get(stationId);
  if (!subs) { subs = new Set(); livePlcSubs.set(stationId, subs); }
  subs.add(fn);
  return () => {
    subs!.delete(fn);
    if (subs!.size === 0) { livePlcSubs.delete(stationId); livePlc.delete(stationId); }
  };
}

export function subscribe<T>(c: CacheEntry<T>, fn: () => void): () => void {
  c.subscribers.add(fn);
  return () => { c.subscribers.delete(fn); };
}
