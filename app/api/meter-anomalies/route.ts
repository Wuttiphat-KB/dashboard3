import { NextRequest, NextResponse } from 'next/server';
import type { MongoClient } from 'mongodb';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, requireOperator, visibleStationIds } from '@/lib/authorization';
import { cachedResponse } from '@/lib/apiCache';
import { loadStations } from '@/lib/stationRepository';
import { audit } from '@/lib/audit';
import {
  EVENT_RULES,
  METER_ANOMALY_LIMITS,
  analyzeMeterDocs,
  applyAcks,
  sortFindings,
  type HeadReading,
  type MeterAck,
  type MeterDocLike,
  type MeterFinding,
  type MeterRule,
  type MeterStationLike,
} from '@/lib/meterAnomaly';

/**
 * Meter anomalies ("ค่า meter แปลก") — rules in lib/meterAnomaly.ts.
 *
 * GET                      → every visible station (overview Meter page). Computed for the whole
 *                            fleet once a minute from the newest 300 meter docs per station and
 *                            shared by every viewer; customer accounts get their stations only.
 * GET ?stationId=<id>      → one station, with the message behind each finding and the readings
 *                            per head (station Meter tab; every reading of the checked docs).
 * POST {stationId, rule, head, upTo}
 *                          → acknowledge an event (decrease / jump) up to `upTo`; admin only,
 *                            audited. A later event of the same kind shows again.
 * Acks are applied per request, outside the cache, so they show at once.
 */

const STATION_DB = 'Station';
const METER_DB = 'meter';
const ACK_COLLECTION = '_meter_anomaly_acks';

const FLEET_TTL_MS = 60_000;
const FLEET_MAX_STALE_MS = 15 * 60_000;
const STATION_TTL_MS = 15_000;
const STATION_MAX_STALE_MS = 120_000;
const QUERY_MS = 5_000;
const CONCURRENCY = 12;
const READINGS_PER_HEAD = METER_ANOMALY_LIMITS.maxDocs;   // all checked readings; the tab picks how many to show

interface FleetResult {
  generatedAt: string;
  checked: number;
  failed: number;
  findings: MeterFinding[];
}

interface StationResult {
  generatedAt: string;
  stationId: string;
  heads: number;
  periodic: boolean;
  docsChecked: number;
  lastMessageAt: string | null;
  findings: MeterFinding[];
  readings: { 1: HeadReading[]; 2: HeadReading[] };
}

/** Newest docs of the station's meter collection — same collection fallback as /api/dashboard. */
async function readDocs(client: MongoClient, st: MeterStationLike): Promise<MeterDocLike[]> {
  if (!String(st?.mqttTopics?.meter || '').trim()) return [];
  const col = st.mongoCollections?.meter || st.name;
  if (!col) return [];
  return client.db(METER_DB).collection(col)
    .find({}, { projection: { payload: 1, receivedAt: 1 } })
    .sort({ _id: -1 })
    .limit(METER_ANOMALY_LIMITS.maxDocs)
    .maxTimeMS(QUERY_MS)
    .toArray() as Promise<MeterDocLike[]>;
}

/** Station configs from the _stations mirror (lib/stationRepository), typed for the rules. */
async function stationList(client: MongoClient): Promise<MeterStationLike[]> {
  return (await loadStations(client) as MeterStationLike[]).filter(s => s?.id);
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function buildFleet(): Promise<FleetResult> {
  const client = await getMongoClient();
  const stations = await stationList(client);
  const now = Date.now();
  const findings: MeterFinding[] = [];
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < stations.length) {
      const st = stations[next++];
      let docs: MeterDocLike[] = [];
      try {
        docs = await readDocs(client, st);
      } catch {
        failed++;              // config rules still run; message rules need the docs
      }
      findings.push(...analyzeMeterDocs(st, docs, now).findings);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (failed) console.warn(`[api/meter-anomalies] ${failed}/${stations.length} meter collections could not be read`);
  return { generatedAt: new Date(now).toISOString(), checked: stations.length, failed, findings };
}

async function buildStation(client: MongoClient, st: MeterStationLike): Promise<StationResult> {
  const now = Date.now();
  const docs = await readDocs(client, st);
  const a = analyzeMeterDocs(st, docs, now, { withRaw: true });
  return {
    generatedAt: new Date(now).toISOString(),
    stationId: st.id,
    heads: (Number(st.chargerHeads) || 2) >= 2 ? 2 : 1,
    periodic: a.periodic,
    docsChecked: a.docsChecked,
    lastMessageAt: a.lastMessageAt,
    findings: a.findings,
    readings: { 1: a.readings[1].slice(0, READINGS_PER_HEAD), 2: a.readings[2].slice(0, READINGS_PER_HEAD) },
  };
}

async function loadAcks(client: MongoClient, stationId?: string): Promise<MeterAck[]> {
  return client.db(STATION_DB).collection(ACK_COLLECTION)
    .find(stationId ? { stationId } : {}, { projection: { _id: 0, stationId: 1, rule: 1, head: 1, upTo: 1 } })
    .maxTimeMS(QUERY_MS)
    .toArray()
    .then(docs => docs as unknown as MeterAck[])
    .catch(() => []);
}

export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const client = await getMongoClient();
    const allowedIds = await visibleStationIds(session, client);
    const stationId = new URL(req.url).searchParams.get('stationId');

    if (stationId) {
      const st = (await stationList(client)).find(s => s.id === stationId || s.name === stationId);
      if (!st || (allowedIds !== null && !allowedIds.includes(st.id))) {
        return NextResponse.json({ error: `Station ${stationId} not found` }, { status: 404 });
      }
      const { data, state, ageMs } = await cachedResponse<StationResult>(
        `meter-anomalies:${st.id}`, STATION_TTL_MS, STATION_MAX_STALE_MS, () => buildStation(client, st),
      );
      const acks = await loadAcks(client, st.id);
      return NextResponse.json(
        { ...data, findings: sortFindings(applyAcks(data.findings, acks)) },
        { headers: { 'Cache-Control': 'private, no-store', 'X-Meter-Anomaly-Cache': `${state};age=${ageMs}ms` } },
      );
    }

    const { data, state, ageMs } = await cachedResponse<FleetResult>(
      'meter-anomalies:fleet', FLEET_TTL_MS, FLEET_MAX_STALE_MS, buildFleet,
    );
    let findings = data.findings;
    if (allowedIds !== null) {
      const allow = new Set(allowedIds);
      findings = findings.filter(f => allow.has(f.stationId));
    }
    findings = sortFindings(applyAcks(findings, await loadAcks(client)));
    return NextResponse.json(
      { generatedAt: data.generatedAt, checked: allowedIds === null ? data.checked : allowedIds.length, failed: allowedIds === null ? data.failed : 0, findings },
      { headers: { 'Cache-Control': 'private, no-store', 'X-Meter-Anomaly-Cache': `${state};age=${ageMs}ms` } },
    );
  } catch (err) {
    console.error('[api/meter-anomalies GET] error:', errText(err));
    return NextResponse.json({ error: errText(err) || 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireOperator(req);   // admin + cs
  if (denied) return denied;
  try {
    const body = await req.json().catch(() => null) as { stationId?: unknown; rule?: unknown; head?: unknown; upTo?: unknown } | null;
    const stationId = typeof body?.stationId === 'string' ? body.stationId.trim() : '';
    const rule = body?.rule as MeterRule;
    const head = body?.head == null ? null : Number(body.head);
    const upTo = typeof body?.upTo === 'string' ? new Date(body.upTo) : null;
    if (!stationId || stationId.length > 200) return NextResponse.json({ error: 'stationId required' }, { status: 400 });
    if (!EVENT_RULES.includes(rule)) return NextResponse.json({ error: 'only decrease / jump can be acknowledged' }, { status: 400 });
    if (head !== null && head !== 1 && head !== 2) return NextResponse.json({ error: 'head must be 1, 2 or null' }, { status: 400 });
    if (!upTo || isNaN(upTo.getTime()) || upTo.getTime() > Date.now() + 60_000) {
      return NextResponse.json({ error: 'upTo must be a past ISO time' }, { status: 400 });
    }

    const client = await getMongoClient();
    const st = (await stationList(client)).find(s => s.id === stationId);
    if (!st) return NextResponse.json({ error: `Station ${stationId} not found` }, { status: 404 });

    const actor = await getRequestSession(req);
    await client.db(STATION_DB).collection(ACK_COLLECTION).updateOne(
      { stationId, rule, head },
      { $max: { upTo }, $set: { ackedBy: actor?.username || null, ackedAt: new Date() } },
      { upsert: true },
    );
    void audit(actor, 'meter_anomaly_ack', { req, target: stationId, details: { rule, head, upTo: upTo.toISOString() } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/meter-anomalies POST] error:', errText(err));
    return NextResponse.json({ error: errText(err) || 'Unknown error' }, { status: 500 });
  }
}
