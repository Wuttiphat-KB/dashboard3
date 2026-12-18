/**
 * V2G summaries of vSECC session pcaps (lib/v2gPcap.ts), kept in the dashboard's own collection
 * `Station._v2g_pcap_summary` so they outlive the pcap (the ingest purges pcaps after 14 days).
 * Doc: { _id: session id, stationId, sha256, v (parser version), summary | error, at }.
 * A summary is made once per (session id, sha256, parser version); `_logvector_*` stays read-only.
 * Server-side only.
 */
import type { Db } from 'mongodb';
import type { Readable } from 'node:stream';
import { getMongoClient } from './mongoClient';
import { openPcap } from './logvector';
import { summarizeV2gPcap, V2G_PCAP_PARSER_VERSION, type V2gSummary } from './v2gPcap';

export const V2G_SUMMARY_COLLECTION = '_v2g_pcap_summary';
const MAX_PCAP_BYTES = 40 * 1024 * 1024;
const CONCURRENCY = 3;

export type V2gResult = V2gSummary | { error: string };
interface SessionLike { id: string; stationId?: string; startAt?: unknown; pcap?: { available?: boolean; sha256?: string | null } }
interface StoredDoc { _id: string; stationId?: string; sha256?: string | null; v: number; summary?: V2gSummary; error?: string; at: Date }

const G = globalThis as typeof globalThis & { __v2gInflight?: Map<string, Promise<V2gResult | null>> };
const inflight = () => (G.__v2gInflight ??= new Map());

async function readAll(stream: Readable, max: number): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    n += b.length;
    if (n > max) { stream.destroy(); throw new Error(`pcap ใหญ่เกิน ${Math.round(max / 1048576)} MB`); }
    parts.push(b);
  }
  const buf = Buffer.concat(parts, n);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

const startMs = (v: unknown): number | null => {
  const t = v instanceof Date ? v.getTime() : typeof v === 'string' || typeof v === 'number' ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Parse one session's pcap and store the result. null = no file to read. */
async function build(lvDb: Db, own: Db, s: SessionLike): Promise<V2gResult | null> {
  const r = await openPcap(lvDb, 'session', s.id);
  if (!r || !('stream' in r)) return null;
  let result: V2gResult;
  try {
    result = summarizeV2gPcap(await readAll(r.stream, MAX_PCAP_BYTES), startMs(s.startAt));
  } catch (e) {
    r.stream.destroy();
    result = { error: e instanceof Error ? e.message : String(e) };
  }
  const doc: StoredDoc = {
    _id: s.id, stationId: s.stationId, sha256: s.pcap?.sha256 ?? r.sha256 ?? null, v: V2G_PCAP_PARSER_VERSION, at: new Date(),
    ...('error' in result ? { error: result.error } : { summary: result }),
  };
  await own.collection<StoredDoc>(V2G_SUMMARY_COLLECTION).replaceOne({ _id: s.id }, doc, { upsert: true });
  return result;
}

/**
 * Summaries for these sessions: stored ones at once (even if the pcap is gone), and up to `budget` new ones parsed
 * now. `pending` = sessions with a pcap that were not parsed yet (call again).
 */
export async function v2gSummaries(lvDb: Db, sessions: SessionLike[], budget = 20): Promise<{ summaries: Record<string, V2gResult>; pending: number }> {
  const own = (await getMongoClient()).db('Station');
  const col = own.collection<StoredDoc>(V2G_SUMMARY_COLLECTION);
  const ids = sessions.map(s => s.id);
  const stored = ids.length
    ? await col.find({ _id: { $in: ids }, v: V2G_PCAP_PARSER_VERSION }, { maxTimeMS: 10_000 }).toArray()
    : [];
  const byId = new Map(stored.map(d => [d._id, d]));
  const summaries: Record<string, V2gResult> = {};
  const todo: SessionLike[] = [];
  for (const s of sessions) {
    const d = byId.get(s.id);
    const sha = s.pcap?.sha256 ?? null;
    const fresh = d && (!sha || !d.sha256 || d.sha256 === sha);
    if (d && (fresh || !s.pcap?.available)) summaries[s.id] = d.summary ?? { error: d.error ?? 'unknown' };
    if (!fresh && s.pcap?.available) todo.push(s);
  }
  const now = todo.slice(0, budget);
  let i = 0;
  const worker = async () => {
    while (i < now.length) {
      const s = now[i++];
      const map = inflight();
      let p = map.get(s.id);
      if (!p) {
        p = build(lvDb, own, s).catch(e => ({ error: e instanceof Error ? e.message : String(e) }) as V2gResult)
          .finally(() => map.delete(s.id));
        map.set(s.id, p);
      }
      const r = await p;
      if (r) summaries[s.id] = r;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, now.length) }, worker));
  return { summaries, pending: todo.length - now.length };
}
