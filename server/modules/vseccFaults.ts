/**
 * Vector controller (vSECC) faults — vectorState snapshot → MongoDB `Station._vsecc_faults` (1 doc per Faulted period).
 *
 * Second handler on the `vectorState` key (server/modules/vector.ts keeps writing the live caches as before).
 * What counts as a fault and when a period opens / closes: lib/vseccFaults.ts.
 * Doc: { stationId, connectorId (0 = whole cabinet), kind, code, key, start, end, open, endUnknown, lastSeenAt, updatedAt }.
 * Open periods are re-loaded at startup so a restart neither duplicates nor loses them.
 */

import { getStationDb } from '../mongo';
import { onMessage } from '../mqtt';
import { KeyedQueue } from '../../lib/chargerFaults';
import {
  COL_VSECC_FAULTS,
  VseccFaultTracker,
  conditionKey,
  vseccConditions,
  vseccFaultIndexes,
  type VseccClosed,
  type VseccCondition,
  type VseccOpened,
} from '../../lib/vseccFaults';

const tracker = new VseccFaultTracker();
const queue = new KeyedQueue();
let ready: Promise<void> = Promise.resolve();

/** Open periods get `lastSeenAt` refreshed at most this often (used for "end unknown" after a restart). */
const TOUCH_EVERY_MS = 5 * 60_000;
const lastTouch = new Map<string, number>();

async function seed(): Promise<void> {
  const db = getStationDb();
  for (const spec of vseccFaultIndexes()) {
    try {
      await db.collection(spec.collection).createIndex(spec.keys, spec.options);
    } catch (err) {
      console.error(`[vsecc-fault] index ${spec.options.name} failed:`, err instanceof Error ? err.message : err);
    }
  }
  const open = await db.collection(COL_VSECC_FAULTS).find({ open: true }, { maxTimeMS: 20_000 }).toArray();
  for (const d of open) {
    if (typeof d.stationId !== 'string' || typeof d.connectorId !== 'number' || typeof d.kind !== 'string' || typeof d.code !== 'string') continue;
    if (!(d.start instanceof Date)) continue;
    const cond = { connectorId: d.connectorId, kind: d.kind, code: d.code } as VseccCondition;
    tracker.seedOpen(d.stationId, cond, d.start, d.lastSeenAt instanceof Date ? d.lastSeenAt : d.start);
  }
  console.log(`[vsecc-fault] restored ${open.length} open vSECC fault period(s) from ${COL_VSECC_FAULTS}`);
}

async function persist(stationId: string, opened: VseccOpened[], closed: VseccClosed[], touch: string[], now: Date): Promise<void> {
  const col = getStationDb().collection(COL_VSECC_FAULTS);
  for (const c of closed) {
    const key = conditionKey(c.cond);
    await col.updateOne(
      { stationId, key, open: true },
      { $set: { open: false, end: c.end, endUnknown: c.endUnknown, updatedAt: now } },
    );
    lastTouch.delete(`${stationId}|${key}`);
    console.log(`[vsecc-fault] ${stationId} connector ${c.cond.connectorId} cleared ${c.cond.code}`);
  }
  for (const o of opened) {
    const key = conditionKey(o.cond);
    try {
      await col.insertOne({
        stationId, ...o.cond, key, start: o.start, end: null, open: true, endUnknown: false, lastSeenAt: now, updatedAt: now,
      });
      lastTouch.set(`${stationId}|${key}`, now.getTime());
      console.log(`[vsecc-fault] ${stationId} connector ${o.cond.connectorId} FAULT ${o.cond.code}`);
    } catch (err) {
      // 11000 = an open period with this key is already stored (kept as is).
      if ((err as { code?: number })?.code !== 11000) throw err;
    }
  }
  for (const key of touch) {
    await col.updateOne({ stationId, key, open: true }, { $set: { lastSeenAt: now } });
  }
}

function handle(stationId: string, payload: unknown, receivedMs: number): void {
  // Judged in arrival order (each call chains on `ready` in the order the messages came); writes queued per station.
  const conds = vseccConditions(payload);
  const { opened, closed } = tracker.update(stationId, conds, receivedMs);
  const touch: string[] = [];
  for (const key of tracker.openKeys(stationId)) {
    const k = `${stationId}|${key}`;
    if (receivedMs - (lastTouch.get(k) ?? 0) >= TOUCH_EVERY_MS && !opened.some(o => conditionKey(o.cond) === key)) {
      lastTouch.set(k, receivedMs);
      touch.push(key);
    }
  }
  if (!opened.length && !closed.length && !touch.length) return;
  queue.run(stationId, () => persist(stationId, opened, closed, touch, new Date(receivedMs)))
    .catch(err => console.error(`[vsecc-fault] write failed (${stationId}):`, err instanceof Error ? err.message : err));
}

/** Register the second vectorState handler. Topics are registered per station in server/index.ts. */
export function initVseccFaultHandler(): void {
  ready = seed().catch(err => console.error('[vsecc-fault] seed failed:', err instanceof Error ? err.message : err));
  onMessage('vectorState', (stationId, _topic, payload) => {
    const receivedMs = Date.now();
    void ready.then(() => handle(stationId, payload, receivedMs));
  });
}
