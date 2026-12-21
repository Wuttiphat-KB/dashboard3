import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { invalidateFleetCache } from '@/lib/fleetCache';
import { invalidateStationsCache } from '@/lib/stationsCache';
import { invalidateResponse } from '@/lib/apiCache';
import { trimChargeBoxId, validateChargeBoxId } from '@/lib/chargeBoxId';
import { getRequestSession, requireOperator } from '@/lib/authorization';
import { audit } from '@/lib/audit';
import { validateZerotierField } from '@/lib/zerotierField';
import { normalizeDisplayName, validateDisplayName } from '@/lib/displayNameField';
import { legacyCollectionFor, legacyCollections, stationNameSet } from '@/lib/legacyFaultStore';

const STATION_DB = 'Station';

/**
 * POST /api/stations/network  { id, zerotierIp?, chargeBoxId?, displayName? }
 *
 * Admin + cs. Changes ONLY the ZeroTier field, the ChargeBox ID and the Display Name (the name
 * shown on the dashboard) of an existing station (Station Config for cs). The Station Name
 * (`name`, the MongoDB collection) and the id never change here. Everything else on the station stays as it is; the full editor
 * (/api/stations/save) remains admin only. An omitted field is left alone; '' clears ZeroTier / CBID
 * (Display Name cannot be blank).
 *
 * Display Name guard: the legacy FaultStatus DB is matched by name, id, topic, StatePLC collection and
 * last by display name. If a station's old fault history is found ONLY through its current display
 * name, renaming would hide that history from the Fault tab, so the change is refused (409).
 * Writes the canonical per-station collection and the _stations mirror, like /api/stations/save.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOperator(req);
  if (denied) return denied;
  try {
    const body = await req.json().catch(() => null) as { id?: unknown; zerotierIp?: unknown; chargeBoxId?: unknown; displayName?: unknown } | null;
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const set: { zerotierIp?: string; chargeBoxId?: string; displayName?: string } = {};
    if (body && 'zerotierIp' in body) {
      const err = validateZerotierField(body.zerotierIp);
      if (err) return NextResponse.json({ error: err }, { status: 400 });
      set.zerotierIp = typeof body.zerotierIp === 'string' ? body.zerotierIp.trim() : '';
    }
    if (body && 'chargeBoxId' in body) {
      const err = validateChargeBoxId(body.chargeBoxId);
      if (err) return NextResponse.json({ error: err }, { status: 400 });
      set.chargeBoxId = trimChargeBoxId(body.chargeBoxId as string | null);
    }
    if (body && 'displayName' in body) {
      const err = validateDisplayName(body.displayName);
      if (err) return NextResponse.json({ error: err }, { status: 400 });
      set.displayName = normalizeDisplayName(body.displayName as string);
    }
    if (!Object.keys(set).length) return NextResponse.json({ error: 'nothing to change' }, { status: 400 });

    const client = await getMongoClient();
    const db = client.db(STATION_DB);
    const previous = await db.collection('_stations').findOne({ id }, {
      projection: { _id: 0, id: 1, name: 1, displayName: 1, zerotierIp: 1, chargeBoxId: 1, 'mqttTopics.faultStatus': 1, 'mongoCollections.statePlc': 1 },
    });
    if (!previous) return NextResponse.json({ error: `Station ${id} not found` }, { status: 404 });

    const oldDisplay = typeof previous.displayName === 'string' ? previous.displayName.trim() : '';
    if (set.displayName !== undefined && set.displayName !== oldDisplay && oldDisplay) {
      const linked = await faultHistoryLinkedByDisplayName(client, db, previous, oldDisplay);
      if (linked) {
        return NextResponse.json({
          error: `ประวัติ Fault เดิมของสถานีนี้ (FaultStatus.${oldDisplay}) ผูกกับชื่อที่แสดงอยู่ ถ้าเปลี่ยนชื่อ ประวัตินี้จะหายจากแท็บ Fault — ให้ admin ตั้งค่าก่อน`,
        }, { status: 409 });
      }
    }

    const now = new Date();
    await Promise.all([
      previous.name && !String(previous.name).startsWith('_')
        ? db.collection(String(previous.name)).updateOne({ id }, { $set: { ...set, updatedAt: now } })
        : Promise.resolve(),
      db.collection('_stations').updateOne({ id }, { $set: { ...set, syncedAt: now } }),
    ]);

    invalidateFleetCache();
    invalidateStationsCache();
    invalidateResponse('fleet');

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [k, v] of Object.entries(set)) {
      const from = (previous as Record<string, unknown>)[k] ?? '';
      if (from !== v) changes[k] = { from, to: v };
    }
    void audit(await getRequestSession(req), 'station_save', {
      req, target: id, details: { name: previous.name, only: 'zerotierIp/chargeBoxId/displayName', changes },
    });
    return NextResponse.json({ ok: true, station: { id, ...set } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[api/stations/network] error:', msg);
    return NextResponse.json({ error: msg || 'Unknown error' }, { status: 500 });
  }
}

/**
 * True when the station's legacy fault collection is found only through its display name
 * (legacyCollectionFor would lose it after a rename). If the legacy DB can't be read, false.
 */
async function faultHistoryLinkedByDisplayName(
  client: Awaited<ReturnType<typeof getMongoClient>>,
  db: ReturnType<Awaited<ReturnType<typeof getMongoClient>>['db']>,
  station: Record<string, unknown>,
  oldDisplay: string,
): Promise<boolean> {
  try {
    const names = await legacyCollections(client);
    if (!names.has(oldDisplay)) return false;
    const all = await db.collection('_stations').find({}, { projection: { _id: 0, id: 1, name: 1 }, maxTimeMS: 20_000 }).toArray();
    const taken = stationNameSet(all);
    if (legacyCollectionFor(station, names, taken) !== oldDisplay) return false;
    return legacyCollectionFor({ ...station, displayName: '' }, names, taken) === null;
  } catch (err) {
    console.warn('[api/stations/network] legacy fault check skipped:', err instanceof Error ? err.message : err);
    return false;
  }
}
