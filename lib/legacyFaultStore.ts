/**
 * Mongo access for the legacy `FaultStatus` database (see lib/legacyFaults.ts for the format).
 * Server-side only (API routes).
 */
import { ObjectId, type MongoClient } from 'mongodb';
import { LEGACY_FAULT_DB, legacyEvents, type LegacyDoc, type LegacyEvent } from './legacyFaults';

const LIST_TTL_MS = 5 * 60 * 1000;

/**
 * Caches live on globalThis (like lib/apiCache) so they survive `next dev` recompiles / HMR: losing them
 * means re-reading today's messages of every legacy collection.
 */
const G = globalThis as typeof globalThis & {
  __legacyFaultList?: { at: number; names: Set<string> } | null;
  __legacyFaultInc?: Map<string, IncState>;
  __legacyFaultWin?: Map<string, WinState>;
};

const PROJECTION = { message: 1, timestamp: 1, code: 1, bit: 1, fault: 1, event: 1, head: 1, active_bits: 1 } as const;

/** Collection names of the legacy DB (= station names), cached 5 min. */
export async function legacyCollections(client: MongoClient): Promise<Set<string>> {
  const hit = G.__legacyFaultList;
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.names;
  const cols = await client.db(LEGACY_FAULT_DB).listCollections({}, { nameOnly: true }).toArray();
  const names = new Set(cols.map(c => c.name).filter(n => !n.startsWith('system.')));
  G.__legacyFaultList = { at: Date.now(), names };
  return names;
}

/** A `_stations` doc (id, name, displayName, mqttTopics.faultStatus, mongoCollections.statePlc are read). */
export type LegacyStationRef = Record<string, unknown>;

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** `OCPP/<X>/plc_heartbeat` → X (the name the station's own scripts use). */
const topicStation = (v: unknown): string | null => {
  const m = typeof v === 'string' ? /^OCPP\/([^/+#]+)\//.exec(v.trim()) : null;
  return m ? m[1] : null;
};

/**
 * The station's legacy `FaultStatus.<collection>`, or null. The fault script names the collection after the
 * station as the script knows it: usually the station's name, but not always (KLONGLUANG4: name
 * "Klongluang4_1", collection "Klongluang4"). Tried in order: name, id, then the script's name for the
 * station — the segment of its faultStatus topic (`OCPP/<X>/plc_heartbeat`), its StatePLC collection, its
 * display name. A fallback that is the name or id of a station in `taken` (all stations) is skipped, so a
 * station never shows another station's messages.
 */
export function legacyCollectionFor(s: LegacyStationRef, names: Set<string>, taken?: Set<string>): string | null {
  const name = nonEmpty(s.name);
  const id = nonEmpty(s.id);
  if (name && names.has(name)) return name;
  if (id && names.has(id)) return id;
  const topics = (s.mqttTopics ?? {}) as Record<string, unknown>;
  const cols = (s.mongoCollections ?? {}) as Record<string, unknown>;
  const fallbacks = [topicStation(topics.faultStatus), nonEmpty(cols.statePlc), nonEmpty(s.displayName)];
  for (const c of fallbacks) {
    if (c && names.has(c) && !(taken?.has(c))) return c;
  }
  return null;
}

/** Names and ids of the stations (for legacyCollectionFor's `taken`). */
export function stationNameSet(docs: Record<string, unknown>[]): Set<string> {
  const out = new Set<string>();
  for (const d of docs) {
    const id = nonEmpty(d.id); const name = nonEmpty(d.name);
    if (id) out.add(id);
    if (name) out.add(name);
  }
  return out;
}

/**
 * Events of each collection since `since` (by ObjectId time, which is real UTC), several collections
 * at a time. A collection that fails or times out is left out rather than failing the whole call.
 */
export async function readLegacyEvents(
  client: MongoClient,
  names: string[],
  since: Date,
  { perCollection = 5_000, concurrency = 16, until }: { perCollection?: number; concurrency?: number; until?: Date } = {},
): Promise<Map<string, LegacyEvent[]>> {
  const db = client.db(LEGACY_FAULT_DB);
  const fromId = ObjectId.createFromTime(Math.floor(since.getTime() / 1000));
  const idRange = until ? { $gte: fromId, $lt: ObjectId.createFromTime(Math.floor(until.getTime() / 1000)) } : { $gte: fromId };
  const out = new Map<string, LegacyEvent[]>();
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const name = names[next++];
      try {
        const docs = await db.collection(name)
          .find({ _id: idRange }, { projection: PROJECTION, maxTimeMS: 10_000 })
          .sort({ _id: 1 })
          .limit(perCollection)
          .toArray();
        out.set(name, legacyEvents(docs as LegacyDoc[]));
      } catch (err) {
        console.warn(`[legacy faults] ${name}:`, err instanceof Error ? err.message : err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, worker));
  return out;
}

// ── Incremental reads (Overview) ─────────────────────────────────────────

interface IncState { since: number; lastId: ObjectId | null; events: LegacyEvent[] }
const incCache: Map<string, IncState> = (G.__legacyFaultInc ??= new Map<string, IncState>());

/**
 * Same result as readLegacyEvents(client, names, since), but remembers what it already read per
 * collection and only fetches documents newer than the last one seen (`_id > lastId`). The first
 * call for a `since` reads everything since then; later calls read only the new messages.
 * Memory: today's events of ~190 stations.
 */
export async function readLegacyEventsIncremental(
  client: MongoClient,
  names: string[],
  since: Date,
  { concurrency = 32 }: { concurrency?: number } = {},
): Promise<Map<string, LegacyEvent[]>> {
  const db = client.db(LEGACY_FAULT_DB);
  const sinceMs = since.getTime();
  const fromId = ObjectId.createFromTime(Math.floor(sinceMs / 1000));
  const out = new Map<string, LegacyEvent[]>();
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const name = names[next++];
      let st = incCache.get(name);
      if (!st || st.since !== sinceMs) {
        st = { since: sinceMs, lastId: null, events: [] };
        incCache.set(name, st);
      }
      try {
        const docs = await db.collection(name)
          .find({ _id: st.lastId ? { $gt: st.lastId } : { $gte: fromId } }, { projection: PROJECTION, maxTimeMS: 10_000 })
          .sort({ _id: 1 })
          .limit(5_000)
          .toArray();
        if (docs.length) {
          st.lastId = docs[docs.length - 1]._id as ObjectId;
          st.events = [...st.events, ...legacyEvents(docs as LegacyDoc[])];
        }
      } catch (err) {
        console.warn(`[legacy faults] ${name}:`, err instanceof Error ? err.message : err);
      }
      out.set(name, st.events);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, worker));
  // Drop state of days gone by / collections no longer asked for.
  for (const [name, st] of incCache) if (st.since !== sinceMs) incCache.delete(name);
  return out;
}

// ── Station Fault tab: one collection, one window, read incrementally ────

interface WinState {
  lastId: ObjectId | null;
  docs: number;
  events: LegacyEvent[];
  promise: Promise<LegacyEvent[]> | null;
}
/** Windows remembered (station × range), least recently used dropped first. */
const WIN_MAX = 40;
const winCache: Map<string, WinState> = (G.__legacyFaultWin ??= new Map<string, WinState>());

/**
 * Same result as readLegacyEvents(client, [name], since, { perCollection, until }).get(name), but remembers
 * what it read per (collection, since, until) and afterwards only fetches documents newer than the last one
 * seen — a reload / the 30 s poll of the station Fault tab reads only the new messages instead of the whole
 * window. Like readLegacyEvents, at most `perCollection` documents (oldest first) are read per window.
 * A failed read keeps what was read before.
 */
export async function readLegacyWindow(
  client: MongoClient,
  name: string,
  since: Date,
  until: Date | undefined,
  perCollection = 5_000,
): Promise<LegacyEvent[]> {
  const key = `${name}|${since.getTime()}|${until?.getTime() ?? ''}|${perCollection}`;
  let st = winCache.get(key);
  if (st) winCache.delete(key);   // re-inserted below: most recently used last
  else st = { lastId: null, docs: 0, events: [], promise: null };
  winCache.set(key, st);
  while (winCache.size > WIN_MAX) winCache.delete(winCache.keys().next().value as string);
  if (st.promise) return st.promise;
  if (st.docs >= perCollection) return st.events;

  const s = st;
  const p = (async () => {
    try {
      const fromId = ObjectId.createFromTime(Math.floor(since.getTime() / 1000));
      const idRange: Record<string, ObjectId> = s.lastId ? { $gt: s.lastId } : { $gte: fromId };
      if (until) idRange.$lt = ObjectId.createFromTime(Math.floor(until.getTime() / 1000));
      const docs = await client.db(LEGACY_FAULT_DB).collection(name)
        .find({ _id: idRange }, { projection: PROJECTION, maxTimeMS: 10_000 })
        .sort({ _id: 1 })
        .limit(perCollection - s.docs)
        .toArray();
      if (docs.length) {
        s.lastId = docs[docs.length - 1]._id as ObjectId;
        s.docs += docs.length;
        // legacyEvents sorts by time (stable); sorting the joined list gives the same order as one read.
        s.events = [...s.events, ...legacyEvents(docs as LegacyDoc[])].sort((a, b) => a.at.getTime() - b.at.getTime());
      }
    } catch (err) {
      console.warn(`[legacy faults] ${name}:`, err instanceof Error ? err.message : err);
    }
    return s.events;
  })();
  s.promise = p;
  void p.finally(() => { if (s.promise === p) s.promise = null; });
  return p;
}
