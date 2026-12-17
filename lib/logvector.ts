/**
 * vSECC Session Log in Mongo (read-only) — written by the vSECC team's `tools/session-log/ingest.js` (0.2.0).
 * TypeScript port of their `logvector-read.js` (logvector-dashboard-kit-2026-12-17). Server-side only.
 *
 * DB `Station` (same as the dashboard), prefix `_logvector_`:
 *   _logvector_sessions          1 doc per charging session (stationId = _stations.id, upper case)
 *   _logvector_pcap_prestart     pcap captured before a start command (not tied to a session)
 *   _logvector_pcap.files/chunks GridFS bucket `_logvector_pcap` — the pcap files (retention 14 days → purgedAt)
 * The dashboard never writes or deletes here. fileId never leaves this file (→ `available: boolean`).
 * Connection: LOGVECTOR_MONGO_URI (read-only user `logvector_ro`, kit §6) when set, else the dashboard's MONGO_URI.
 *
 * 2026-12-17 11:00 — the live ingest writes more than kit 0.2.0 describes (_logvector_boots, _chunks, _hlc_events,
 * _pcapparts …) and its field names/types are not confirmed, so every read here is schema-tolerant:
 *   station  = stationId | station | metadata.stationId | metadata.station | id/filename prefix "<station>-"
 *   time     = first of startAt, start, at, t0, ts, time, recvAt, uploadDate, createdAt … (Date | epoch s/ms | ISO), else _id time
 *   order    = $natural -1 (insertion order, newest first), range filtered in JS on that time.
 * listLogCollections() finds every `_logvector_*` collection, so new ones show up in the tab without code changes.
 */
import { GridFSBucket, MongoClient, ObjectId, type Db, type Document, type Filter } from 'mongodb';
import type { Readable } from 'node:stream';
import { getMongoClient } from './mongoClient';
import { ocppStationFromHeartbeat } from './chargerFaults';

const PREFIX = '_logvector_';
const STATION_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
export const PCAP_CONTENT_TYPE = 'application/vnd.tcpdump.pcap';
const MAX_LIMIT = 500;

export class LogvectorInputError extends Error {
  status = 400;
  constructor(msg: string) { super(msg); this.name = 'LogvectorInputError'; }
}

const G = globalThis as typeof globalThis & { __logvectorClient?: Promise<MongoClient> | null };

/** DB `Station` through the read-only user when LOGVECTOR_MONGO_URI is set, else the dashboard's own client. */
export async function logvectorDb(): Promise<Db> {
  const uri = process.env.LOGVECTOR_MONGO_URI;
  if (!uri) return (await getMongoClient()).db('Station');
  if (!G.__logvectorClient) {
    G.__logvectorClient = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 5000, appName: 'dashboard-logvector' })
      .connect()
      .catch(e => { G.__logvectorClient = null; throw e; });
  }
  return (await G.__logvectorClient).db('Station');
}

export function checkStationId(v: unknown): string {
  if (typeof v !== 'string' || !STATION_RE.test(v)) throw new LogvectorInputError('stationId ไม่ถูกต้อง');
  return v;
}
export function checkId(v: unknown): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new LogvectorInputError('id ไม่ถูกต้อง');
  return v;
}
function parseDate(v: string | null | undefined, name: string): Date | null {
  if (!v) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new LogvectorInputError(`${name} ไม่ใช่วันที่ที่ถูกต้อง`);
  return new Date(t);
}
function parseLimit(v: string | null | undefined, def: number): number {
  if (!v) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new LogvectorInputError('limit ต้องเป็นจำนวนเต็ม ≥ 1');
  return Math.min(n, MAX_LIMIT);
}

/** The ingest's station names may be the dashboard id, the station name or the OCPP name — any spelling case. */
export const stationKeys = (...names: (string | null | undefined)[]) =>
  [...new Set(names.filter((n): n is string => !!n && STATION_RE.test(n)).flatMap(n => [n, n.toUpperCase()]))];

type Doc = Record<string, unknown>;

function hideSessionFile(d: Doc): Doc {
  const p = d.pcap as Doc | undefined;
  if (p) { p.available = !!p.fileId; delete p.fileId; }
  return d;
}
function hidePrestartFile(d: Doc): Doc {
  d.available = !!d.fileId;
  delete d.fileId;
  return d;
}

const escRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every place the ingest may put the station name. `keys` must already be STATION_RE-safe (stationKeys). */
export function stationFilter(keys: string[]): Filter<Document> {
  if (!keys.length) return { _id: { $in: [] } };
  const prefix = { $regex: `^(?:${keys.map(escRe).join('|')})-` };
  return {
    $or: [
      { stationId: { $in: keys } }, { station: { $in: keys } },
      { 'metadata.stationId': { $in: keys } }, { 'metadata.station': { $in: keys } },
      { id: prefix }, { filename: prefix },
    ],
  };
}

const TIME_KEYS = ['startAt', 'start', 'at', 't0', 'ts', 'time', 'bootAt', 'recvAt', 'uploadDate', 'createdAt', 'updatedAt'] as const;
function toMs(v: unknown): number | null {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v > 1e12 && v < 1e14) return v;          // epoch ms
    if (v > 1e9 && v < 1e11) return v * 1000;    // epoch s
    return null;
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}
/** Best-guess event time of any `_logvector_*` doc (epoch ms), else the ObjectId's insert time. */
export function docTime(d: Doc): number | null {
  for (const k of TIME_KEYS) { const t = toMs(d[k]); if (t !== null) return t; }
  return d._id instanceof ObjectId ? d._id.getTimestamp().getTime() : null;
}

const MAX_SCAN = 3000;
function inRange(t: number | null, from: Date | null, to: Date | null) {
  if (t === null) return true; // keep docs without a usable time (placeholders) — shown last
  return (!from || t >= from.getTime()) && (!to || t < to.getTime());
}
const byTimeDesc = (a: Doc, b: Doc) => ((b._t as number | null) ?? -Infinity) - ((a._t as number | null) ?? -Infinity);

/** Sessions of a station, newest first; from (incl.) / to (excl.) on the session's start time. */
export async function listSessions(db: Db, q: { stationId: string; aliases?: string[]; from?: string | null; to?: string | null; limit?: string | null }): Promise<Doc[]> {
  const keys = stationKeys(checkStationId(q.stationId), ...(q.aliases ?? []));
  const from = parseDate(q.from, 'from'), to = parseDate(q.to, 'to');
  const limit = parseLimit(q.limit, 200);
  const rows = await db.collection(`${PREFIX}sessions`).find(stationFilter(keys), { maxTimeMS: 15_000 })
    .sort({ $natural: -1 }).limit(MAX_SCAN).toArray();
  return rows.map(r => {
    const d = r as Doc;
    d._t = docTime(d);
    if (d.startAt == null && d.start != null) d.startAt = toMs(d.start) !== null ? new Date(toMs(d.start)!) : d.start;
    if (d.endAt == null && d.end != null) d.endAt = toMs(d.end) !== null ? new Date(toMs(d.end)!) : d.end;
    if (d.stationId == null && typeof d.station === 'string') d.stationId = d.station;
    if (d.id == null) d.id = String(d.key ?? d._id);
    delete d._id;
    return d;
  }).filter(d => inRange(d._t as number | null, from, to)).sort(byTimeDesc).slice(0, limit).map(hideSessionFile);
}

/** Pre-start pcaps of a station, newest first. */
export async function listPrestart(db: Db, q: { stationId: string; aliases?: string[]; from?: string | null; to?: string | null; limit?: string | null }): Promise<Doc[]> {
  const keys = stationKeys(checkStationId(q.stationId), ...(q.aliases ?? []));
  const from = parseDate(q.from, 'from'), to = parseDate(q.to, 'to');
  const limit = parseLimit(q.limit, 100);
  const rows = await db.collection(`${PREFIX}pcap_prestart`).find(stationFilter(keys), { maxTimeMS: 15_000 })
    .sort({ $natural: -1 }).limit(MAX_SCAN).toArray();
  return rows.map(r => {
    const d = r as Doc;
    d._t = docTime(d);
    if (typeof d.at !== 'number') d.at = d._t;
    if (d.id == null) d.id = String(d._id);
    delete d._id;
    return d;
  }).filter(d => inRange(d._t as number | null, from, to)).sort(byTimeDesc).slice(0, limit).map(hidePrestartFile);
}

/** Station names the page should look for: dashboard id, `_stations.name`, OCPP name from the heartbeat topic. */
export async function resolveStationNames(client: MongoClient, stationId: string): Promise<{ aliases: string[]; keys: string[] }> {
  const st = await client.db('Station').collection('_stations')
    .findOne({ id: stationId }, { projection: { _id: 0, name: 1, 'mqttTopics.heartbeat': 1 } });
  const aliases = [st?.name, ocppStationFromHeartbeat((st?.mqttTopics as { heartbeat?: unknown } | undefined)?.heartbeat)]
    .filter((x): x is string => typeof x === 'string');
  return { aliases, keys: stationKeys(stationId, ...aliases) };
}

// ── every `_logvector_*` collection (raw view) ───────────────────────────────────────────────────────────
const ORDER = ['sessions', 'chunks', 'hlc_events', 'boots', 'pcap_prestart', 'pcapparts', 'pcap.files', 'pcap.chunks'];
const isGridChunks = (name: string, all: string[]) => name.endsWith('.chunks') && all.includes(name.replace(/\.chunks$/, '.files'));

export async function listLogCollections(db: Db): Promise<string[]> {
  const names = (await db.listCollections({ name: { $regex: `^${PREFIX}` } }, { nameOnly: true }).toArray()).map(c => c.name);
  const rank = (n: string) => { const i = ORDER.indexOf(n.slice(PREFIX.length)); return i < 0 ? ORDER.length : i; };
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** JSON-safe copy: Date → ISO, ObjectId → hex, binary → { $binary: bytes }, long arrays/strings cut, fileId hidden. */
export function cleanDoc(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.toISOString() : null;
  if (v instanceof ObjectId) return v.toHexString();
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'string') return v.length > 4000 ? `${v.slice(0, 4000)}… (+${v.length - 4000})` : v;
  if (typeof v !== 'object') return v;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { $binary: v.length };
  const bt = (v as { _bsontype?: string })._bsontype;
  if (bt === 'Binary') {
    const b = v as { length?: unknown; position?: number; buffer?: Uint8Array };
    return { $binary: typeof b.length === 'function' ? (b.length as () => number)() : b.position ?? b.buffer?.length ?? 0 };
  }
  if (bt === 'Long' || bt === 'Int32' || bt === 'Double') return Number(String(v));
  if (bt) return String(v);
  if (depth > 10) return '…';
  if (Array.isArray(v)) {
    const out = v.slice(0, 300).map(x => cleanDoc(x, depth + 1));
    if (v.length > 300) out.push(`… +${v.length - 300} รายการ`);
    return out;
  }
  return Object.fromEntries(Object.entries(v as Doc).map(([k, x]) => [k, k === 'fileId' ? (x ? '(มีไฟล์)' : null) : cleanDoc(x, depth + 1)]));
}

export interface LogCollectionInfo { name: string; total: number; matched: number | null; lastAt: number | null; gridfsChunks?: boolean }

/** Per collection: total docs, docs of this station, time of the newest one. */
export async function logCollectionSummary(db: Db, keys: string[]): Promise<LogCollectionInfo[]> {
  const all = await listLogCollections(db);
  const filter = stationFilter(keys);
  return Promise.all(all.map(async name => {
    const col = db.collection(name);
    const total = await col.estimatedDocumentCount().catch(() => 0);
    if (isGridChunks(name, all)) return { name, total, matched: null, lastAt: null, gridfsChunks: true };
    const [matched, last] = await Promise.all([
      col.countDocuments(filter, { maxTimeMS: 10_000 }).catch(() => null),
      col.find(filter, { maxTimeMS: 10_000, projection: { data: 0, ev: 0, samp: 0 } }).sort({ $natural: -1 }).limit(1).next().catch(() => null),
    ]);
    return { name, total, matched, lastAt: last ? docTime(last as Doc) : null };
  }));
}

/** Newest docs of one `_logvector_*` collection for the station (GridFS chunks: only this station's files, no data). */
export async function listRawDocs(db: Db, name: string, keys: string[], limitRaw?: string | null): Promise<{ t: number | null; doc: unknown }[]> {
  const all = await listLogCollections(db);
  if (!all.includes(name)) throw new LogvectorInputError('ไม่มี collection นี้');
  const limit = Math.min(parseLimit(limitRaw, 50), 300);
  let rows: Document[];
  if (isGridChunks(name, all)) {
    const files = await db.collection(name.replace(/\.chunks$/, '.files')).find(stationFilter(keys), { projection: { _id: 1 }, maxTimeMS: 10_000 })
      .sort({ $natural: -1 }).limit(500).toArray();
    rows = await db.collection(name).aggregate([
      { $match: { files_id: { $in: files.map(f => f._id) } } },
      { $sort: { _id: -1 } }, { $limit: limit },
      { $project: { files_id: 1, n: 1, bytes: { $binarySize: '$data' } } },
    ], { maxTimeMS: 15_000 }).toArray();
  } else {
    rows = await db.collection(name).find(stationFilter(keys), { maxTimeMS: 15_000 }).sort({ $natural: -1 }).limit(limit).toArray();
  }
  return rows.map(r => ({ t: docTime(r as Doc), doc: cleanDoc(r) }));
}

export interface PcapFile { stream: Readable; filename: string; length: number; sha256: string | null; contentType: string }
export type PcapResult = null | { status: string; stationId?: string } | (PcapFile & { stationId: string });

const safeName = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '_');

async function openFile(db: Db, fileId: ObjectId, id: string, sha256: unknown): Promise<PcapFile | null> {
  const bucket = new GridFSBucket(db, { bucketName: `${PREFIX}pcap` });
  const [fd] = await bucket.find({ _id: fileId }, { limit: 1 }).toArray();
  if (!fd) return null;
  return {
    stream: bucket.openDownloadStream(fileId),
    filename: `${safeName(id)}.pcap`,
    length: fd.length,
    sha256: typeof sha256 === 'string' ? sha256 : ((fd.metadata as Doc | undefined)?.sha256 as string | undefined) ?? null,
    contentType: PCAP_CONTENT_TYPE,
  };
}

function whyNoFile(status: unknown, purgedAt: unknown): { status: string } {
  if (purgedAt) return { status: 'purged' };
  if (status && status !== 'ok') return { status: String(status) };
  return { status: 'no_pcap' };
}

/** null = no such doc · { status } = no file · file stream. `stationId` is returned so the route can check access. */
export async function openPcap(db: Db, kind: 'session' | 'prestart', id: string): Promise<PcapResult> {
  checkId(id);
  if (kind === 'session') {
    const d = await db.collection(`${PREFIX}sessions`).findOne({ id }, { projection: { _id: 0, id: 1, stationId: 1, pcap: 1 } });
    if (!d) return null;
    const stationId = String(d.stationId ?? '');
    const p = d.pcap as Doc | undefined;
    if (!p) return { status: 'no_pcap', stationId };
    if (!p.fileId) return { ...whyNoFile(p.status, p.purgedAt), stationId };
    const f = await openFile(db, p.fileId as ObjectId, String(d.id), p.sha256);
    return f ? { ...f, stationId } : { status: 'purged', stationId };
  }
  const d = await db.collection(`${PREFIX}pcap_prestart`).findOne({ id }, { projection: { _id: 0, id: 1, station: 1, stationId: 1, fileId: 1, status: 1, purgedAt: 1, sha256: 1 } });
  if (!d) return null;
  const stationId = String(d.stationId ?? d.station ?? '');
  if (!d.fileId) return { ...whyNoFile(d.status, d.purgedAt), stationId };
  const f = await openFile(db, d.fileId as ObjectId, String(d.id), d.sha256);
  return f ? { ...f, stationId } : { status: 'purged', stationId };
}

/** Station names found in the `_logvector_*` collections: [{ stationId, count, lastStartAt, byCollection }] (helps when nothing matches). */
export async function listLogStations(db: Db): Promise<{ stationId: string; count: number; lastStartAt: Date | null; byCollection: Record<string, number> }[]> {
  const all = await listLogCollections(db);
  const map = new Map<string, { stationId: string; count: number; lastStartAt: Date | null; byCollection: Record<string, number> }>();
  await Promise.all(all.filter(n => !isGridChunks(n, all)).map(async name => {
    const rows = await db.collection(name).aggregate([
      { $project: { s: { $ifNull: ['$stationId', { $ifNull: ['$station', { $ifNull: ['$metadata.stationId', '$metadata.station'] }] }] }, startAt: 1 } },
      { $match: { s: { $type: 'string' } } },
      { $group: { _id: '$s', count: { $sum: 1 }, last: { $max: '$startAt' } } },
      { $limit: 200 },
    ], { maxTimeMS: 15_000 }).toArray().catch(() => []);
    for (const r of rows) {
      const k = String(r._id);
      const e = map.get(k) ?? { stationId: k, count: 0, lastStartAt: null, byCollection: {} };
      e.count += Number(r.count);
      e.byCollection[name.slice(PREFIX.length)] = Number(r.count);
      if (r.last instanceof Date && (!e.lastStartAt || r.last > e.lastStartAt)) e.lastStartAt = r.last;
      map.set(k, e);
    }
  }));
  return [...map.values()].sort((a, b) => b.count - a.count);
}
