'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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

export interface Polled<T> {
  /**
   * Data of the current URL. While a new URL of the same endpoint loads for the first time (e.g. another
   * range of the same station), the previous URL's data is kept here so the page does not go blank —
   * `loading` is true then.
   */
  data: T | null;
  error: string | null;
  /** No data for the current URL yet (first load, or a new range not loaded before). */
  loading: boolean;
  /** A request for the current URL is running (first load or a refresh). */
  refreshing: boolean;
  /** When the current URL's data was received (ms since epoch), null when there is none yet. */
  updatedAt: number | null;
  /** Fetch now (refresh button). Does nothing while a request is already running. */
  refresh: () => void;
}

/** A request that has not answered by then is given up (shown as an error; the next poll tries again). */
const REQUEST_TIMEOUT_MS = 90_000;

/** Last good response per URL, kept for the browser session so a page shows data at once when re-opened. */
const lastGood = new Map<string, { body: unknown; at: number }>();

/**
 * Requests running now, per URL. Shared by every component and kept running when the page that started
 * it unmounts: leaving the page and coming back joins the same request instead of starting another one.
 */
const inflight = new Map<string, Promise<unknown>>();

function fetchJson(url: string): Promise<unknown> {
  const running = inflight.get(url);
  if (running) return running;
  const p = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      lastGood.set(url, { body, at: Date.now() });
      return body;
    } catch (err) {
      if (ctrl.signal.aborted) throw new Error(`เซิร์ฟเวอร์ไม่ตอบภายใน ${REQUEST_TIMEOUT_MS / 1000} วินาที`);
      throw err;
    } finally {
      clearTimeout(timer);
      inflight.delete(url);
    }
  })();
  inflight.set(url, p);
  return p;
}

const pathOf = (url: string) => url.split('?')[0];

interface PollState<T> {
  /** Last data received by this hook (may belong to an earlier URL). */
  shown: { url: string; body: T; at: number } | null;
  error: { url: string; message: string } | null;
  busyUrl: string | null;
}

interface PollOptions<T> {
  /**
   * After a response: poll again after this many ms instead of `intervalMs` (null = normal interval).
   * Must be a stable function (module level).
   */
  nextDelayMs?: (body: T) => number | null;
}

/**
 * Polls a JSON endpoint while mounted; keeps the last good data on errors.
 * One request at a time (the next poll is scheduled when the previous one has answered), paused while
 * the browser tab is hidden and refreshed when it is shown again.
 */
function usePolled<T>(url: string | null, intervalMs: number, { nextDelayMs }: PollOptions<T> = {}): Polled<T> {
  const [state, setState] = useState<PollState<T>>(() => {
    const hit = url ? lastGood.get(url) : undefined;
    return { shown: url && hit ? { url, body: hit.body as T, at: hit.at } : null, error: null, busyUrl: null };
  });
  const refreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!url) return;
    let alive = true;
    let busy = false;
    let lastDone = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, Math.max(0, ms));
    };

    const load = async () => {
      if (!alive || busy) return;
      if (timer) { clearTimeout(timer); timer = null; }
      if (document.hidden) return;   // paused; onVisible starts it again
      busy = true;
      setState(s => ({ ...s, busyUrl: url }));
      let next = intervalMs;
      try {
        const body = (await fetchJson(url)) as T;
        const at = lastGood.get(url)?.at ?? Date.now();
        if (alive) setState({ shown: { url, body, at }, error: null, busyUrl: null });
        next = nextDelayMs?.(body) ?? intervalMs;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Load failed';
        if (alive) setState(s => ({ ...s, error: { url, message }, busyUrl: s.busyUrl === url ? null : s.busyUrl }));
      } finally {
        busy = false;
        lastDone = Date.now();
        if (alive) schedule(next);
      }
    };

    const onVisible = () => {
      if (document.hidden || busy) return;
      schedule(intervalMs - (Date.now() - lastDone));   // overdue → now
    };

    refreshRef.current = () => { void load(); };
    document.addEventListener('visibilitychange', onVisible);
    schedule(0);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      refreshRef.current = null;
    };
  }, [url, intervalMs, nextDelayMs]);

  const refresh = useCallback(() => { refreshRef.current?.(); }, []);

  // Data of this URL: what this hook received, or a newer copy another page left in the session cache.
  const cached = url ? lastGood.get(url) : undefined;
  let current = state.shown && state.shown.url === url ? state.shown : null;
  if (url && cached && (!current || cached.at > current.at)) current = { url, body: cached.body as T, at: cached.at };
  // Nothing for this URL yet: keep showing the previous range of the same endpoint (never another station's).
  const placeholder = !current && url && state.shown && pathOf(state.shown.url) === pathOf(url) ? state.shown.body : null;

  return {
    data: current ? current.body : placeholder,
    error: state.error && state.error.url === url ? state.error.message : null,
    loading: !!url && !current,
    refreshing: !!url && state.busyUrl === url,
    updatedAt: current ? current.at : null,
    refresh,
  };
}

/** Fleet fault summary for the Overview (/api/faults), refreshed every 30 s. */
export function useFleetFaults() {
  return usePolled<FleetFaultSummary>('/api/faults', 30_000);
}

/** Window of the station Fault tab: the last `days` days, or `from`–`to` (YYYY-MM-DD, Bangkok, both included). */
export type FaultRange = { days: number } | { from: string; to: string };

/** Head states still loading on the server → ask again soon so they fill in. */
const stationFaultsNextDelay = (body: StationFaultDetail) => (body?.headState?.pending ? 3_000 : null);

/** One station's Fault tab data (/api/faults/<id>?days=…), refreshed every 30 s. */
export function useStationFaults(stationId: string | null, range: FaultRange = { days: 7 }) {
  const q = 'days' in range ? `days=${range.days}` : `from=${range.from}&to=${range.to}`;
  return usePolled<StationFaultDetail>(
    stationId ? `/api/faults/${encodeURIComponent(stationId)}?${q}` : null,
    30_000,
    { nextDelayMs: stationFaultsNextDelay },
  );
}

/** Latest rows of `_alerts` (/api/alerts), refreshed every 30 s. */
export function useLatestAlerts() {
  return usePolled<AlertRow[]>('/api/alerts?limit=10', 30_000);   // the Overview shows the newest few
}
