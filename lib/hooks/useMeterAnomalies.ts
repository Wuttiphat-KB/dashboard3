'use client';

import { useCallback, useEffect, useState } from 'react';
import type { HeadReading, MeterFinding } from '@/lib/meterAnomaly';

/**
 * /api/meter-anomalies on the client: a small module-level cache per URL (survives navigation,
 * shared by every component that asks for the same URL) plus polling while mounted.
 */

export interface FleetMeterAnomalies {
  generatedAt: string;
  checked: number;
  failed: number;
  findings: MeterFinding[];
}

export interface StationMeterAnomalies {
  generatedAt: string;
  stationId: string;
  heads: number;
  periodic: boolean;
  docsChecked: number;
  lastMessageAt: string | null;
  findings: MeterFinding[];
  readings: { 1: HeadReading[]; 2: HeadReading[] };
}

interface Entry {
  data: unknown;
  at: number;
  error: string | null;
  promise: Promise<void> | null;
  subs: Set<() => void>;
}

const FLEET_URL = '/api/meter-anomalies';
const stationUrl = (id: string) => `/api/meter-anomalies?stationId=${encodeURIComponent(id)}`;
const STALE_MS = 30_000;
const entries = new Map<string, Entry>();

function entryFor(url: string): Entry {
  let e = entries.get(url);
  if (!e) { e = { data: null, at: 0, error: null, promise: null, subs: new Set() }; entries.set(url, e); }
  return e;
}

function notify(e: Entry) {
  queueMicrotask(() => { for (const fn of e.subs) fn(); });
}

function load(url: string): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const e = entryFor(url);
  if (e.promise) return e.promise;
  e.promise = (async () => {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `API ${res.status}`);
      e.data = body;
      e.at = Date.now();
      e.error = null;
    } catch (err) {
      e.error = err instanceof Error ? err.message : String(err);
    } finally {
      e.promise = null;
      notify(e);
    }
  })();
  notify(e);
  return e.promise;
}

function useAnomalies<T>(url: string | null, pollMs: number) {
  const [, rerender] = useState(0);
  useEffect(() => {
    if (!url) return;
    const e = entryFor(url);
    const fn = () => rerender(n => n + 1);
    e.subs.add(fn);
    if (e.data == null || Date.now() - e.at > STALE_MS) void load(url);
    const timer = setInterval(() => { void load(url); }, pollMs);
    return () => { e.subs.delete(fn); clearInterval(timer); };
  }, [url, pollMs]);
  const e = url ? entries.get(url) : undefined;
  const refresh = useCallback(() => (url ? load(url) : Promise.resolve()), [url]);
  return {
    data: (e?.data ?? null) as T | null,
    error: e?.error ?? null,
    loading: !!e?.promise && e?.data == null,
    refresh,
  };
}

export function useFleetMeterAnomalies(enabled = true) {
  return useAnomalies<FleetMeterAnomalies>(enabled ? FLEET_URL : null, 60_000);
}

export function useStationMeterAnomalies(stationId: string | null | undefined) {
  return useAnomalies<StationMeterAnomalies>(stationId ? stationUrl(stationId) : null, 30_000);
}

/** Acknowledge an event (decrease / jump) up to its time; refreshes the station and fleet lists. */
export async function acknowledgeMeterEvent(f: MeterFinding): Promise<void> {
  const res = await fetch('/api/meter-anomalies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stationId: f.stationId, rule: f.rule, head: f.head, upTo: f.at }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error || `API ${res.status}`);
  }
  await Promise.all([load(stationUrl(f.stationId)), entries.has(FLEET_URL) ? load(FLEET_URL) : Promise.resolve()]);
}
