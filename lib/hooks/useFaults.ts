'use client';

import { useEffect, useState } from 'react';
import type { FleetFaultSummary, StationFaultDetail } from '@/lib/faultSummary';

/** The fields of an `_alerts` doc the Overview uses (see lib/types.ts Alert). */
export interface AlertRow {
  id?: string;
  _id?: string;
  stationId: string;
  stationName?: string;
  type: string;
  severity: 'warning' | 'critical';
  message: string;
  timestamp: string;
}

interface State<T> { data: T | null; error: string | null; loading: boolean }

/** Last good response per URL, kept for the browser session so a page shows data at once when re-opened. */
const lastGood = new Map<string, unknown>();

/** Polls a JSON endpoint while mounted; keeps the last good data on errors. */
function usePolled<T>(url: string | null, intervalMs: number): State<T> {
  const [state, setState] = useState<State<T>>(() => ({
    data: url ? ((lastGood.get(url) as T | undefined) ?? null) : null,
    error: null,
    loading: !!url && !lastGood.has(url),
  }));

  useEffect(() => {
    if (!url) return;
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
        lastGood.set(url, body);
        if (alive) setState({ data: body as T, error: null, loading: false });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Load failed';
        if (alive) setState(s => ({ data: s.data, error: message, loading: false }));
      }
    };
    load();
    const timer = setInterval(load, intervalMs);
    return () => { alive = false; clearInterval(timer); };
  }, [url, intervalMs]);

  // URL changed (e.g. another range) and this session already has data for it: show that while loading.
  const cached = url ? (lastGood.get(url) as T | undefined) : undefined;
  if (cached !== undefined && state.data !== cached && state.loading) return { data: cached, error: null, loading: false };
  return state;
}

/** Fleet fault summary for the Overview (/api/faults), refreshed every 30 s. */
export function useFleetFaults() {
  return usePolled<FleetFaultSummary>('/api/faults', 30_000);
}

/** One station's Fault tab data (/api/faults/<id>?days=…), refreshed every 30 s. */
/** Window of the station Fault tab: the last `days` days, or `from`–`to` (YYYY-MM-DD, Bangkok, both included). */
export type FaultRange = { days: number } | { from: string; to: string };

export function useStationFaults(stationId: string | null, range: FaultRange = { days: 7 }) {
  const q = 'days' in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;
  return usePolled<StationFaultDetail>(stationId ? `/api/faults/${encodeURIComponent(stationId)}?${q}` : null, 30_000);
}

/** Latest rows of `_alerts` (/api/alerts), refreshed every 30 s. */
export function useLatestAlerts() {
  return usePolled<AlertRow[]>('/api/alerts?limit=10', 30_000);   // the Overview shows the newest few
}
