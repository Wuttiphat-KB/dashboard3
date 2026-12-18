/**
 * New controller's fault topics → the same storage as CP.py FaultStatus (DB "Station"):
 *
 *   <STATION>/fault/event    → _fault_status_log            (raised only, while /fault/status is seen)
 *   <STATION>/fault/status   → _fault_status + _fault_status_log (like OCPP/<STATION>/FaultStatus/<n>)
 *   raw messages             → _controller_fault_raw (30 days; on change, else every 10 min) — to check the mapping
 *   The status topic is a full snapshot every few seconds: only changes are passed on (ControllerFaultState).
 *
 * <STATION> comes from the station's heartbeat topic (server/index.ts). Payload mapping: lib/controllerFaults.ts.
 */

import { getStationDb } from '../mongo';
import { onMessage } from '../mqtt';
import { ingestFaultPayload } from './faultStatus';
import {
  COL_CONTROLLER_FAULT_RAW,
  ControllerEventGate,
  ControllerFaultState,
  payloadTime,
  CONTROLLER_FAULT_EVENT_KEY,
  CONTROLLER_FAULT_STATUS_KEY,
  controllerFaultRawIndexes,
  normalizeControllerFault,
} from '../../lib/controllerFaults';

const state = new ControllerFaultState();
const events = new ControllerEventGate();
const lastWarn = new Map<string, number>();
/** Raw copies: kept when something changed, else at most every 10 min per topic (the status topic repeats every few s). */
const RAW_EVERY_MS = 10 * 60_000;
const lastRaw = new Map<string, number>();

function keepRaw(stationId: string, topic: string, kind: string, payload: unknown, changed: boolean, now: Date): void {
  const k = `${stationId}|${topic}`;
  if (!changed && now.getTime() - (lastRaw.get(k) ?? 0) < RAW_EVERY_MS) return;
  lastRaw.set(k, now.getTime());
  getStationDb().collection(COL_CONTROLLER_FAULT_RAW)
    .insertOne({ stationId, topic, kind, payload, receivedAt: now })
    .catch(err => console.error(`[controller-fault] raw write failed (${stationId}):`, err instanceof Error ? err.message : err));
}

function handle(stationId: string, topic: string, payload: unknown, kind: 'event' | 'status'): void {
  const now = new Date();
  const faults = normalizeControllerFault(payload, kind, now);
  // An object with nothing to store (status with no faults, alarm event) is fine; only non-objects are unreadable.
  const readable = faults.length > 0 || (payload !== null && typeof payload === 'object' && !Array.isArray(payload));
  if (!readable) {
    keepRaw(stationId, topic, kind, payload, true, now);
    const k = `${stationId}|${topic}`;
    if (Date.now() - (lastWarn.get(k) ?? 0) > 10 * 60_000) {
      lastWarn.set(k, Date.now());
      console.warn(`[controller-fault] ${stationId}: could not read a fault from ${topic} — raw kept in ${COL_CONTROLLER_FAULT_RAW}: ${JSON.stringify(payload).slice(0, 300)}`);
    }
    return;
  }
  // status = full picture → only what changed; event = one code raised / cleared (see ControllerEventGate).
  const send = kind === 'status'
    ? state.changes(stationId, faults, payloadTime(payload, now))
    : events.filter(stationId, faults, state.seen(stationId));
  keepRaw(stationId, topic, kind, payload, send.length > 0, now);
  for (const f of send) ingestFaultPayload(stationId, topic, f, kind === 'status' ? 'retained' : 'event');
}

/** Register the handlers. Topics are registered per station in server/index.ts (registerStationConfig). */
export function initControllerFaultHandlers(): void {
  const db = getStationDb();
  for (const spec of controllerFaultRawIndexes()) {
    db.collection(spec.collection).createIndex(spec.keys, spec.options)
      .catch(err => console.error(`[controller-fault] index ${spec.options.name} failed:`, err instanceof Error ? err.message : err));
  }
  onMessage(CONTROLLER_FAULT_EVENT_KEY, (stationId, topic, payload) => handle(stationId, topic, payload, 'event'));
  onMessage(CONTROLLER_FAULT_STATUS_KEY, (stationId, topic, payload) => handle(stationId, topic, payload, 'status'));
}
