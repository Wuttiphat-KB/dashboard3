import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { invalidateFleetCache } from '@/lib/fleetCache';
import { invalidateStationsCache } from '@/lib/stationsCache';
import { invalidateResponse } from '@/lib/apiCache';
import { trimChargeBoxId, validateChargeBoxId } from '@/lib/chargeBoxId';
import { getRequestSession, requireOperator } from '@/lib/authorization';
import { audit } from '@/lib/audit';
import { validateZerotierField } from '@/lib/zerotierField';

const STATION_DB = 'Station';

/**
 * POST /api/stations/network  { id, zerotierIp?, chargeBoxId? }
 *
 * Admin + cs. Changes ONLY the ZeroTier field and the ChargeBox ID of an existing station
 * (Station Config for cs). Everything else on the station stays as it is; the full editor
 * (/api/stations/save) remains admin only. An omitted field is left alone; '' clears it.
 * Writes the canonical per-station collection and the _stations mirror, like /api/stations/save.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOperator(req);
  if (denied) return denied;
  try {
    const body = await req.json().catch(() => null) as { id?: unknown; zerotierIp?: unknown; chargeBoxId?: unknown } | null;
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const set: { zerotierIp?: string; chargeBoxId?: string } = {};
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
    if (!Object.keys(set).length) return NextResponse.json({ error: 'nothing to change' }, { status: 400 });

    const db = (await getMongoClient()).db(STATION_DB);
    const previous = await db.collection('_stations').findOne({ id }, { projection: { _id: 0, id: 1, name: 1, zerotierIp: 1, chargeBoxId: 1 } });
    if (!previous) return NextResponse.json({ error: `Station ${id} not found` }, { status: 404 });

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
      req, target: id, details: { name: previous.name, only: 'zerotierIp/chargeBoxId', changes },
    });
    return NextResponse.json({ ok: true, station: { id, ...set } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[api/stations/network] error:', msg);
    return NextResponse.json({ error: msg || 'Unknown error' }, { status: 500 });
  }
}
