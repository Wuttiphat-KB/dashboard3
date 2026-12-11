/**
 * Legacy fault source: the `FaultStatus` database, one collection per station (named like the
 * station's `name`), written by the older stations' PLC fault monitor (Auto_reset_plc.py, outside
 * this repo). That script polls the PLC bit string `GV.Fault_Alarm_OCPP` every 3 s per head and, on a
 * **rising edge (bit 0 → 1) only**, writes one document, publishes MQTT and sends the Telegram message:
 *   { message: "Samutprakan5:Head 2: CP MEASURES ONLY 0V", timestamp: <Date> }
 *
 * So one document = one time a fault came on, exactly what Telegram shows. Nothing is written when the
 * bit goes back to 0, so the DB does not say when a fault ended or whether it is still on: legacy
 * events have no end, no duration and are never "Faulted now".
 * - Names: see CP_NAMES (bit 40 "INACTIVE" = "CP LOSS", a fault, counted).
 * - `timestamp` is `datetime.now()` (Thai local, naive) stored as if it were UTC, so it is 7 h ahead of
 *   the ObjectId time; the real instant is taken from the ObjectId when the two disagree by ~7 h.
 *   A script restart resets its edge state, so faults still on at that moment are written again.
 *
 * This file turns those events into the FaultEpisode shape lib/faultSummary.ts uses, so both sources
 * are counted and listed the same way. Pure functions only.
 */
import { faultLabel, type CurrentFault, type FaultEpisode } from './faultSummary';

export const LEGACY_FAULT_DB = 'FaultStatus';

/** Head status texts that are not faults (not counted). Compared upper-case, trimmed. */
export const LEGACY_CLEAR_TEXTS = new Set<string>();

/**
 * Bit names, the same as CP.py sends to the CSMS (name + EDS vendorErrorCode). Auto_reset_plc.py was
 * changed on 2026-12-10 to write these names; documents written before use the old names on the left,
 * which are translated here so old and new data read the same. Note: bit 40, written as "INACTIVE"
 * before, is "CP LOSS" (a fault) in CP.py.
 */
const CP_NAMES: [old: string, name: string, code: string | null][] = [
  ['SDP timeout', 'DISCOVERY PROTOCOL (SDP) TIMEOUT', 'EDS_0001'],
  ['supportedAppProtocol timeout', 'SUPPORTED APP PROTOCOL (SAP) TIMEOUT', 'EDS_0002'],
  ['SessionSetup timeout', 'SESSION SETUP TIMEOUT', 'EDS_0003'],
  ['ServiceDiscovery timeout', 'SERVICE DISCOVERY TIMEOUT', 'EDS_0004'],
  ['ServicePaymentSelection timeout', 'SERVICE PAYMENT SELECTION TIMEOUT', 'EDS_0005'],
  ['ContractAuthentication timeout', 'CONTRACT AUTHENTICATION TIMEOUT', 'EDS_0006'],
  ['ChargeParameterDiscovery timeout', 'CHARGE PARAMETER DISCOVERY TIMEOUT', 'EDS_0007'],
  ['CableCheck timeout', 'CABLE CHECK TIMEOUT', 'EDS_0008'],
  ['PreCharge timeout', 'PRE CHARGE TIMEOUT', 'EDS_0009'],
  ['PowerDelivery timeout', 'POWER DELIVERY TIMEOUT', 'EDS_0010'],
  ['INSULATION_FAULT', 'INSULATION FAULT', 'EDS_0011'],
  ['CAN COMMUNICATION ERROR', 'CAN COMMUNICATION ERROR', null],
  ['POWER UNITS NOT READY', 'ALL PMU NOT READY', 'EDS_0016'],
  ['NO. ACTIVE POWER MODULE', 'NO. ACTIVE POWER MODULE', 'EDS_0018'],
  ['POWER MODULE ERROR', 'PMU ERROR', 'EDS_0017'],
  ['OUTPUT SHORT CIRCUIT', 'PMU ERROR', 'EDS_0017'],
  ['INTERNAL COMMUNICATION LOSS', 'PMU ERROR', 'EDS_0017'],
  ['PFC CIRCUIT ABNORMAL', 'PMU ERROR', 'EDS_0017'],
  ['DISCHARGE ABNORMAL', 'PMU ERROR', 'EDS_0017'],
  ['POWER MODULE ERROR', 'PMU ERROR', 'EDS_0017'], // bit 19 (same old name as bit 14)
  ['MODULE PROTECTION', 'PMU ERROR', 'EDS_0017'],
  ['POWER MODULE FAN ERROR', 'PMU ERROR', 'EDS_0017'],
  ['OVER TEMPERATURE', 'PMU OVER TEMPERATURE', 'EDS_0019'],
  ['OUTPUT OVER VOLTAGE', 'PMU OUTPUT OVER VOLTAGE', 'EDS_0020'],
  ['CAN ERROR', 'PMU ERROR', 'EDS_0017'],
  ['DUPLICATE MODULE ID', 'PMU ERROR', 'EDS_0017'],
  ['LOAD DISTRIBUTION', 'PMU ERROR', 'EDS_0017'],
  ['INPUT PHASE LOST', 'PMU INPUT PHASE LOST', 'EDS_0021'],
  ['INPUT ASYMMETRIC', 'INPUT ASYMMETRIC', null],
  ['INPUT UNDER VOLTAGE', 'PMU INPUT UNDER VOLTAGE', 'EDS_0022'],
  ['PFC CIRCUIT DISABLED', 'PMU ERROR', 'EDS_0017'],
  ['USER ERROR SHUTDOWN', 'USER ERROR SHUTDOWN', null],
  ['EMERGENCY STOP ACTIVIVE', 'EMERGENCY STOP ACTIVIVE', null],
  ['IMD SELF CHECK', 'IMD NOT ACTIVE', 'EDS_0012'],
  ['NO ISOLATION FAULT', 'NO ISOLATION FAULT', null],
  ['ERROR', 'PLC ERROR', 'EDS_0023'],
  ['STUCK IN INITIALIZATION STATE', 'PLC ERROR', 'EDS_0023'],
  ['STUCK IN INITIALIZATION SECC OK', 'PLC ERROR', 'EDS_0023'],
  ['STUCK IN INITIALIZATION CONTRACT', 'PLC ERROR', 'EDS_0023'],
  ['CP MEASURES ONLY 0V', 'CP SHORT', 'EDS_0014'],
  ['INACTIVE', 'CP LOSS', 'EDS_0015'],
  ['EV CAN CURRENT RANGE', 'EV CAN CURRENT RANGE', null],
  ['PE CUT', 'PE LOSS', 'EDS_0013'],
  ['CHARGING CONNECTOR TEMPERATURE 1', 'CONNECTOR HIGH TEMP +', 'EDS_0024'],
  ['CHARGING CONNECTOR TEMPERATURE 2', 'CONNECTOR HIGH TEMP -', 'EDS_0025'],
];
// CP_NAMES is in bit order: CP_NAMES[bit] is that bit.
const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toUpperCase();
const clean = (t: string) => t.trim().replace(/\s+/g, ' ');
const CODE_BY_NAME = new Map(CP_NAMES.map(([, name, code]) => [norm(name), code]));

/**
 * CP.py names that cover several bits (PMU ERROR: 11 bits, PLC ERROR: 4 bits). The dashboard does not
 * show these shared names: every bit gets its own name (DISPLAY_NAMES) so no two faults look the same.
 */
const GROUPED = new Set(['PMU ERROR', 'PLC ERROR']);

/** One distinct dashboard name per bit: the CP.py name, or the bit's own name where CP.py groups bits. */
export const DISPLAY_NAMES: string[] = CP_NAMES.map(([old, name], bit) => {
  if (!GROUPED.has(norm(name))) return name;
  if (bit === 14) return 'PROTOCOL ERROR';                              // named by the team 2026-12-10 (old name: POWER MODULE ERROR, same as bit 19)
  if (bit === 35) return 'PLC ERROR';                                   // old name was just "ERROR"
  return clean(old);
});

/**
 * Old or new text (+ the `bit` field of new-format documents) → a distinct dashboard name and the EDS
 * code. Unknown texts are kept as they are.
 */
export function cpFaultName(text: string, bit?: number | null): { name: string; code: string | null } {
  const k = norm(text);
  if (typeof bit === 'number' && Number.isInteger(bit) && bit >= 0 && bit < CP_NAMES.length) {
    const [old, name, code] = CP_NAMES[bit];
    // Trust the bit only when the text belongs to it (old, CP.py or dashboard name).
    if (k === norm(name) || k === norm(old) || k === norm(DISPLAY_NAMES[bit])) return { name: DISPLAY_NAMES[bit], code };
  }
  // Old docs have no bit, and bits 14 and 19 were both written "POWER MODULE ERROR".
  if (k === 'POWER MODULE ERROR') return { name: 'POWER MODULE ERROR หรือ PROTOCOL ERROR (บิต 19 / 14)', code: 'EDS_0017' };
  const bitOfDisplay = DISPLAY_NAMES.findIndex(n => norm(n) === k);
  if (bitOfDisplay >= 0 && !GROUPED.has(k)) return { name: DISPLAY_NAMES[bitOfDisplay], code: CP_NAMES[bitOfDisplay][2] };
  const bitOfOld = CP_NAMES.findIndex(([old]) => norm(old) === k);
  if (bitOfOld >= 0) return { name: DISPLAY_NAMES[bitOfOld], code: CP_NAMES[bitOfOld][2] };
  const bitOfNew = CP_NAMES.findIndex(([, name]) => norm(name) === k);
  if (bitOfNew >= 0 && !GROUPED.has(k)) return { name: DISPLAY_NAMES[bitOfNew], code: CP_NAMES[bitOfNew][2] };
  return { name: clean(text), code: CODE_BY_NAME.get(k) ?? null };
}

export interface LegacyDoc {
  _id?: { getTimestamp?: () => Date } | unknown;
  message?: unknown;
  timestamp?: unknown;
  /** EDS vendorErrorCode and bit index, written by Auto_reset_plc.py from 2026-12-10. */
  code?: unknown;
  bit?: unknown;
  /**
   * Written by Auto_reset_plc.py from 2026-12-11: `fault` true (bit 0 → 1) / false (1 → 0, message ends
   * with " - CLEARED"), `event` "fault" | "clear" | "snapshot", `head`, and for a snapshot (one per head
   * when the script starts) `active_bits` = the bits that are on at that moment.
   */
  fault?: unknown;
  event?: unknown;
  head?: unknown;
  active_bits?: unknown;
}

export interface LegacyEvent {
  connectorId: number;
  /** CP.py name (old names translated). */
  text: string;
  /** EDS code, from the document or looked up from the name. */
  code: string | null;
  /** The fault went off (new script: fault:false). */
  clear: boolean;
  at: Date;
  /** Bit index when the document has one. */
  bit: number | null;
  /** Written by the new script (has `fault`): on and off are both recorded, so the state is known. */
  tracked: boolean;
  /** Snapshot event: bits that were on when the script started. */
  activeBits?: number[];
}

const SEVEN_H = 7 * 60 * 60 * 1000;

/** "Station:Head 2: PE CUT" → { head: 2, text: "PE CUT" }; no "Head n" → head 0 (whole cabinet). */
export function parseLegacyMessage(message: unknown): { connectorId: number; text: string } | null {
  if (typeof message !== 'string') return null;
  const m = message.match(/head\s*(\d+)\s*:\s*(.+)$/i);
  if (m) {
    const text = m[2].trim();
    return text ? { connectorId: Number(m[1]), text } : null;
  }
  // No head: "Station: TEXT" or just "TEXT"
  const parts = message.split(':');
  const text = (parts.length > 1 ? parts.slice(1).join(':') : message).trim();
  return text ? { connectorId: 0, text } : null;
}

function objectIdTime(id: unknown): Date | null {
  const fn = (id as { getTimestamp?: () => Date } | null)?.getTimestamp;
  if (typeof fn !== 'function') return null;
  const d = fn.call(id);
  return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
}

/**
 * The event's real instant. The string keeps milliseconds, the ObjectId only seconds, so the string is
 * preferred once corrected: if it is ~7 h ahead of the ObjectId it is Thai time labelled as UTC.
 */
export function legacyEventTime(doc: LegacyDoc): Date | null {
  const idTime = objectIdTime(doc._id);
  const raw = typeof doc.timestamp === 'string' ? new Date(doc.timestamp) : doc.timestamp instanceof Date ? doc.timestamp : null;
  const str = raw && !Number.isNaN(raw.getTime()) ? raw : null;
  if (!str) return idTime;
  if (!idTime) return str;
  const diff = str.getTime() - idTime.getTime();
  if (Math.abs(diff - SEVEN_H) < 5_000) return new Date(str.getTime() - SEVEN_H);
  if (Math.abs(diff) < 5_000) return str;
  return idTime;
}

const CLEARED_SUFFIX = /\s*-\s*CLEARED\s*$/i;

export function legacyEvents(docs: LegacyDoc[]): LegacyEvent[] {
  const out: LegacyEvent[] = [];
  for (const d of docs) {
    const at = legacyEventTime(d);
    if (!at) continue;
    if (d.event === 'snapshot') {
      const head = typeof d.head === 'number' ? d.head : parseLegacyMessage(d.message)?.connectorId;
      if (head === undefined || !Array.isArray(d.active_bits)) continue;
      const activeBits = d.active_bits.filter((b): b is number => typeof b === 'number');
      out.push({ connectorId: head, text: 'SNAPSHOT', code: null, clear: false, at, bit: null, tracked: true, activeBits });
      continue;
    }
    const p = parseLegacyMessage(d.message);
    if (!p) continue;
    const bit = typeof d.bit === 'number' ? d.bit : null;
    const cp = cpFaultName(p.text.replace(CLEARED_SUFFIX, ''), bit);
    const code = typeof d.code === 'string' && d.code.trim() ? d.code.trim() : cp.code;
    const tracked = typeof d.fault === 'boolean';
    const clear = tracked ? d.fault === false : LEGACY_CLEAR_TEXTS.has(norm(cp.name));
    out.push({ connectorId: p.connectorId, text: cp.name, code, clear, at, bit, tracked });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * Events (oldest first) → FaultEpisodes + per-head state.
 * - Old script (no `fault` field): one episode per message; end / duration unknown, never open; the
 *   head's state is unknown (never "Faulted").
 * - New script (`tracked`): an episode runs from the fault message to the " - CLEARED" message of the
 *   same head and bit (real end and duration); without one yet it is open (Faulted now). A repeated
 *   fault message while open (script restart) continues the same episode. A snapshot closes the open
 *   episodes of its head whose bit is no longer on (cleared while the script was down: end unknown).
 * `tracked` lists the heads whose state is known (they have new-script messages in `events`).
 * Only what is in `events` counts: a fault that came on before the read window is not seen.
 */
export function legacyEpisodes(stationId: string, events: LegacyEvent[]): {
  episodes: FaultEpisode[];
  current: CurrentFault[];
  tracked: number[];
} {
  const seen = new Set<number>();
  const tracked = new Set<number>();
  const episodes: FaultEpisode[] = [];
  const open = new Map<string, { ep: FaultEpisode; bit: number | null }>();
  const keyOf = (e: LegacyEvent) => `${e.connectorId}#${e.bit ?? e.text}`;
  const make = (e: LegacyEvent, isOpen: boolean): FaultEpisode => ({
    stationId,
    connectorId: e.connectorId,
    start: e.at,
    end: null,
    open: isOpen,
    endUnknown: !isOpen,
    durationSec: null,
    errorCode: e.text,
    vendorErrorCodes: e.code ? [e.code] : [],
    info: null,
    label: faultLabel(e.text, e.code),
  });
  for (const e of events) {
    seen.add(e.connectorId);
    if (!e.tracked) {
      if (!e.clear) episodes.push(make(e, false));
      continue;
    }
    tracked.add(e.connectorId);
    if (e.activeBits) {
      for (const [k, o] of open) {
        if (o.ep.connectorId !== e.connectorId || (o.bit !== null && e.activeBits.includes(o.bit))) continue;
        Object.assign(o.ep, { open: false, end: e.at, endUnknown: true, durationSec: null });
        open.delete(k);
      }
      continue;
    }
    const k = keyOf(e);
    const o = open.get(k);
    if (e.clear) {
      if (o) {
        Object.assign(o.ep, { open: false, end: e.at, endUnknown: false, durationSec: Math.round((e.at.getTime() - o.ep.start.getTime()) / 1000) });
        open.delete(k);
      }
      continue;
    }
    if (o) continue;   // already on (repeat after a script restart)
    const ep = make(e, true);
    episodes.push(ep);
    open.set(k, { ep, bit: e.bit });
  }
  episodes.sort((a, b) => b.start.getTime() - a.start.getTime());
  const current: CurrentFault[] = [...seen].sort((a, b) => a - b).map(connectorId => {
    const starts = [...open.values()].filter(o => o.ep.connectorId === connectorId).map(o => o.ep.start.getTime());
    return { stationId, connectorId, fault: starts.length > 0, faultSince: starts.length ? new Date(Math.min(...starts)) : null };
  });
  return { episodes, current, tracked: [...tracked].sort((a, b) => a - b) };
}
