import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession, visibleStationIds } from '@/lib/authorization';
import { cachedResponse } from '@/lib/apiCache';
import { loadStations } from '@/lib/stationRepository';
import { stationStatus, stalePlcState } from '@/lib/liveData';
import { NO_DATA } from '@/lib/noDataLabels';
import { pmDetailView } from '@/lib/pmDetail';
import { firstTimeoutBit } from '@/lib/v2gSession';

const STATION_DB = 'Station';

/** A status string from the PLC payload, or NO_DATA.notReported when the key is missing. */
const devStatus = (p: Record<string, unknown>, key: string): string =>
  p[key] != null ? String(p[key]) : NO_DATA.notReported;

/** PLC values arrive as strings ("360.6") and sometimes null / "var not found" → 0. */
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : 0;
};

// This route is refetched by every open station page on WebSocket traffic, and
// it reads history collections that hold millions of docs. Cache per station so
// N viewers of the same station cost one rebuild, and cap every unbounded query
// so a single slow collection can't hold a Mongo pool slot for minutes.
const DASH_TTL_MS       = 5_000;
const DASH_MAX_STALE_MS = 120_000;
const QUERY_MS          = 5_000;

/** Thrown when the station id doesn't exist — mapped to a 404 by GET. */
class StationNotFound extends Error {}

// Real MongoDB structure: separate databases per data type, collection = station name
const DATA_DBS = {
  heartbeat:    'Heartbeat',
  powerModule:  'PowerModule',
  meter:        'meter',
  router:       'Router',
  faultStatus:  'FaultStatus',
  plc:          'PlcDatabase',
} as const;

async function buildDashboard(id: string) {
  {
    const client = await getMongoClient();

    // 1. Find station config from db=Station
    // FAST PATH: backend mirrors all configs to _stations, single index-friendly query.
    const stationDb = client.db(STATION_DB);
    let stationConfig: any = await stationDb.collection('_stations').findOne({
      $or: [{ id }, { name: id }],
    }).catch(() => null);

    // SLOW FALLBACK: scan per-station collections — 230 serial findOne()s, so only
    // run it when the _stations mirror is genuinely empty. A miss against a
    // populated mirror means the id doesn't exist, and rescanning every
    // collection on each such request is how one bad URL stalls the whole app.
    if (!stationConfig) {
      const mirrorSize = await stationDb.collection('_stations').estimatedDocumentCount().catch(() => 0);
      if (mirrorSize === 0) {
        const allCols = await stationDb.listCollections().toArray();
        for (const col of allCols) {
          if (col.name.startsWith('system.') || col.name.startsWith('_')) continue;
          const doc = await stationDb.collection(col.name).findOne({
            $or: [{ id }, { name: id }],
          });
          if (doc) { stationConfig = doc; break; }
        }
      }
    }

    if (!stationConfig) {
      throw new StationNotFound(`Station ${id} not found`);
    }
    const stationId = stationConfig.id;

    // Per-database collection name (each db may use a different collection)
    const cols = stationConfig.mongoCollections || {};
    const colHeartbeat = cols.heartbeatFallingEdge || stationConfig.name;
    const colMeter     = cols.meter       || stationConfig.name;
    const colPM        = cols.powerModule || stationConfig.name;
    const colRouter    = cols.router      || stationConfig.name;
    const colPlc       = cols.statePlc    || stationConfig.name;

    // 2. Fetch data from each database in parallel
    const [
      heartbeatDocs,
      meterDocs,
      pm1Doc,
      pm2Doc,
      routerDocs,
      plcDoc,
    ] = await Promise.all([
      // Heartbeat — latest 50 for edge history
      client.db(DATA_DBS.heartbeat).collection(colHeartbeat)
        .find().sort({ _id: -1 }).limit(50).maxTimeMS(QUERY_MS).toArray()
        .catch(() => []),

      // Meter — latest 200 for charts
      client.db(DATA_DBS.meter).collection(colMeter)
        .find().sort({ _id: -1 }).limit(200).maxTimeMS(QUERY_MS).toArray()
        .catch(() => []),

      // PM head 1 (latest doc that contains PM1)
      client.db(DATA_DBS.powerModule).collection(colPM)
        .findOne({ 'payload.PM1': { $exists: true } }, { sort: { _id: -1 }, maxTimeMS: QUERY_MS })
        .catch(() => null),

      // PM head 2 (latest doc that contains PM2)
      client.db(DATA_DBS.powerModule).collection(colPM)
        .findOne({ 'payload.PM2': { $exists: true } }, { sort: { _id: -1 }, maxTimeMS: QUERY_MS })
        .catch(() => null),

      // Router — latest 50
      client.db(DATA_DBS.router).collection(colRouter)
        .find().sort({ _id: -1 }).limit(50).maxTimeMS(QUERY_MS).toArray()
        .catch(() => []),

      // PLC — latest 1
      client.db(DATA_DBS.plc).collection(colPlc)
        .findOne({}, { sort: { _id: -1 }, maxTimeMS: QUERY_MS })
        .catch(() => null),
    ]);

    // Live device status + router data + script status + plc payload + fan data + meter latest from backend
    const [liveStatuses, routerLive, scriptStatuses, plcLive, fanLive, meterLive, pmLive] = await Promise.all([
      client.db(STATION_DB).collection('_device_status').find({ stationId }).toArray().catch(() => []),
      client.db(STATION_DB).collection('_router_data').findOne({ stationId }).catch(() => null),
      client.db(STATION_DB).collection('_script_status').find({ stationId }).toArray().catch(() => []),
      client.db(STATION_DB).collection('_plc_data').findOne({ stationId }).catch(() => null),
      client.db(STATION_DB).collection('_fan_data').findOne({ stationId }).catch(() => null),
      client.db(STATION_DB).collection('_meter_latest').findOne({ stationId }).catch(() => null),
      // Only the per-module detail (Vector, Monitor v9) — the head counts come from PowerModule history above.
      client.db(STATION_DB).collection('_pm_data')
        .findOne({ stationId }, { projection: { detail: 1, updatedAt: 1 } }).catch(() => null),
    ]);
    const liveHb = liveStatuses.find((d: any) => d.device === 'heartbeat');
    const liveRt = liveStatuses.find((d: any) => d.device === 'router');
    const livePi5 = liveStatuses.find((d: any) => d.device === 'heartbeatPi5');
    const scriptFaultStatus = scriptStatuses.find((s: any) => s.script === 'fault_status');
    const scriptPlc         = scriptStatuses.find((s: any) => s.script === 'plc');

    const HB_TIMEOUT_MS = 300_000;
    const computeOnline = (ts: string | Date | null | undefined): boolean => {
      if (!ts) return false;
      const t = ts instanceof Date ? ts.getTime() : new Date(ts).getTime();
      return !isNaN(t) && (Date.now() - t) < HB_TIMEOUT_MS;
    };
    const tsToString = (ts: any): string | null => {
      if (!ts) return null;
      return ts instanceof Date ? ts.toISOString() : String(ts);
    };

    // 3. Parse heartbeat — prefer live status, fallback to MongoDB
    const hbTimestamp = liveHb?.lastSeen
      ? tsToString(liveHb.lastSeen)
      : (heartbeatDocs[0]?.payload?.timestamp || null);
    const hbOnline = computeOnline(hbTimestamp);

    const pi5Timestamp = tsToString(livePi5?.lastSeen);
    const pi5Online = computeOnline(pi5Timestamp);

    const rtTimestamp = liveRt?.lastSeen
      ? tsToString(liveRt.lastSeen)
      : (routerDocs[0]?.payload?.timestamp || null);
    const rtOnline = computeOnline(rtTimestamp);

    // Station status — same rule as /api/fleet and the station page header.
    // Decides whether the cached PM / PLC values below can be shown as live.
    const hasPi5 = stationConfig.hasPi5 !== false;  // default true
    const status = stationStatus(hasPi5 ? [hbOnline, pi5Online, rtOnline] : [hbOnline, rtOnline]);
    const stationOffline = status === 'offline';

    // 4. Parse meter — extract from payload field
    const meterHistory = meterDocs.reverse().map((doc: any) => {
      const p = doc.payload || doc;
      return {
        meter1Wh:   Number(p.meter1 ?? 0),
        meter2Wh:   Number(p.meter2 ?? 0),
        timestamp1: p.timestamp1 || '',
        timestamp2: p.timestamp2 || '',
        timestamp:  p.timestamp || '',
      };
    });

    // 5. Parse power module — latest doc fetched per head. That doc is the last
    // report ever received, so a head only counts as active while the station
    // is reachable (pmCount stays as the last known value).
    const pmByHead: Record<number, any> = {};
    for (const [head, doc] of [[1, pm1Doc], [2, pm2Doc]] as const) {
      if (!doc) continue;
      const p = (doc as any).payload || doc;
      pmByHead[head] = {
        head,
        pmCount:     Number(p[`PM${head}`]) || 0,
        voltage:     Number(p[`Voltage${head}`]) || 0,
        current:     Number(p[`Current${head}`]) || 0,
        powerKw:     (Number(p[`Power${head}`]) || 0) / 1000,
        prevVoltage: Number(p[`Prevoltage${head}`]) || 0,
        prevCurrent: Number(p[`Precurrent${head}`]) || 0,
        timestamp:   p[`timestamp${head}`] || p.timestamp || '',
        online:      !stationOffline,
      };
    }
    const powerModuleHeads = [1, 2].map(h => pmByHead[h] || {
      head: h, pmCount: 0, voltage: 0, current: 0, powerKw: 0,
      prevVoltage: 0, prevCurrent: 0, timestamp: '', online: false,
    });

    // 6. Router parsing handled above with live status

    // 7. Parse PLC — prefer live data from backend MQTT cache.
    // Both sources hold the LAST payload received and nothing clears them, so a
    // cabinet that dropped offline mid-charge would keep reporting "Charging".
    // The payload is used only while it is live; otherwise each head reads
    // 'Offline' (station offline) or NO_DATA.plcStale (PLC data stopped) with blank
    // values, and `timestamp` still tells when the last payload was sent.
    const lastPlc = plcLive?.payload || plcDoc;
    const plcStale = plcLive
      ? stalePlcState(status, plcLive.updatedAt)
      // History fallback (no backend cache entry) has no receive time, so only
      // the offline rule can be applied to it.
      : stationOffline ? 'Offline' : null;
    let plcData = null;
    if (lastPlc || plcStale) {
      const p = plcStale ? {} : lastPlc;
      // Emergency stop. Vector: emergencyActive (estop pressed or loop broken, server/modules/vector.ts).
      // Phoenix: bit 32 "EMERGENCY STOP" of the Fault_Alarm_OCPP bit string that the Pi5 sends as
      // faultAlarmOcppN (string index = bit number, as Auto_reset_plc.py reads it).
      // null = unknown: not live, or the string is too short (a failed PLC read sends "0").
      const pr = p as Record<string, unknown>;
      const estopBit = (h: number): boolean | null => {
        const bits = String(pr[`faultAlarmOcpp${h}`] ?? '').trim();
        return bits.length > 32 ? bits[32] === '1' : null;
      };
      let emergencyStop: boolean | null = null;
      let emergencyHeads: number[] = [];
      if (!plcStale) {
        if (typeof pr.emergencyActive === 'boolean') {
          emergencyStop = pr.emergencyActive;
        } else {
          const bits = [estopBit(1), estopBit(2)];
          if (bits.some(b => b !== null)) {
            emergencyHeads = bits.flatMap((b, i) => (b ? [i + 1] : []));
            emergencyStop = emergencyHeads.length > 0;
          }
        }
      }
      plcData = {
        emergencyStop,
        emergencyHeads,
        live: !plcStale,
        head1: {
          head: 1,
          chargeState:     plcStale ?? String(p['chargeState1'] ?? p['H1 chargeState'] ?? NO_DATA.noStateField),
          soc:             Number(p['SOC1'] ?? p['H1 SOC'] ?? 0),
          powerKw:         Number(p['powerKw1'] ?? p['H1 powerKw'] ?? 0),
          presentVoltage:  Number(p['presentVoltage1'] ?? 0),
          presentCurrent:  Number(p['presentCurrent1'] ?? 0),
          targetVoltage:   Number(p['targetVoltage1'] ?? 0),
          targetCurrent:   Number(p['targetCurrent1'] ?? 0),
          maxPower:        Number(p['maxPower1'] ?? 0),
          // Keys as PLCParameter.py (Pi5) sends them; Vector cabinets send none of these → 0.
          maxVoltage:        num(p['maxVoltage1']),
          maxCurrent:        num(p['maxCurrent1']),
          powerLimit:        num(p['powerLimit1']),   // GV.Powerout
          dynamicMaxCurrent: num(p['dynamicMaxCurrent1']),
          measuredVoltage:   num(p['measuredVoltage1']),
          measuredCurrent:   num(p['measuredCurrent1']),
          iRessState:        num(p['iRessState1']),
          cpStatus:          num(p['CPStatus1'] ?? p['icp1']),
          icp:               num(p['icp1']),
          usl:               num(p['usl1']),
          insulationFault:   num(p['insulationFault1']),
          warningInsulation: num(p['warningInsulation1']),
          // V2G state is usl1 (usiLinkStateCcs, 1–15); this is the stage that timed out, if any.
          sessionFaultBit:   plcStale ? null : firstTimeoutBit(pr['faultAlarmOcpp1']),
          temp1Head:       Number(p['temp1Head1'] ?? 0),
          temp2Head:       Number(p['temp2Head1'] ?? 0),
          tempPowerModule: Number(p['tempPowerModule1'] ?? 0),
          fanStatus:       Number(p['fanStatus1'] ?? 0),
          headError:       Number(p['head1Error'] ?? p['H1 Error'] ?? 0),
          errorMessage:    String(p['errorMessage1'] ?? ''),
          activeMld:       Number(p['activeMld1'] ?? 0),
        },
        head2: {
          head: 2,
          chargeState:     plcStale ?? String(p['chargeState2'] ?? p['H2 chargeState'] ?? NO_DATA.noStateField),
          soc:             Number(p['SOC2'] ?? p['H2 SOC'] ?? 0),
          powerKw:         Number(p['powerKw2'] ?? p['H2 powerKw'] ?? 0),
          presentVoltage:  Number(p['presentVoltage2'] ?? 0),
          presentCurrent:  Number(p['presentCurrent2'] ?? 0),
          targetVoltage:   Number(p['targetVoltage2'] ?? 0),
          targetCurrent:   Number(p['targetCurrent2'] ?? 0),
          maxPower:        Number(p['maxPower2'] ?? 0),
          // Keys as PLCParameter.py (Pi5) sends them; Vector cabinets send none of these → 0.
          maxVoltage:        num(p['maxVoltage2']),
          maxCurrent:        num(p['maxCurrent2']),
          powerLimit:        num(p['powerLimit2']),   // GV.Powerout
          dynamicMaxCurrent: num(p['dynamicMaxCurrent2']),
          measuredVoltage:   num(p['measuredVoltage2']),
          measuredCurrent:   num(p['measuredCurrent2']),
          iRessState:        num(p['iRessState2']),
          cpStatus:          num(p['CPStatus2'] ?? p['icp2']),
          icp:               num(p['icp2']),
          usl:               num(p['usl2']),
          insulationFault:   num(p['insulationFault2']),
          warningInsulation: num(p['warningInsulation2']),
          // V2G state is usl2 (usiLinkStateCcs, 1–15); this is the stage that timed out, if any.
          sessionFaultBit:   plcStale ? null : firstTimeoutBit(pr['faultAlarmOcpp2']),
          temp1Head:       Number(p['temp1Head2'] ?? 0),
          temp2Head:       Number(p['temp2Head2'] ?? 0),
          tempPowerModule: Number(p['tempPowerModule2'] ?? 0),
          fanStatus:       Number(p['fanStatus2'] ?? 0),
          headError:       Number(p['head2Error'] ?? p['H2 Error'] ?? 0),
          errorMessage:    String(p['errorMessage2'] ?? ''),
          activeMld:       Number(p['activeMld2'] ?? 0),
        },
        // HMI / PLC statuses for the PLC tab — same payload keys as /api/fleet's
        // deviceStatus. Not live → the reason; key missing → "not reported".
        hmiStatus:  plcStale ?? devStatus(p, 'HMI_status'),
        plc1Status: plcStale ?? devStatus(p, 'PLC1_status'),
        plc2Status: plcStale ?? devStatus(p, 'PLC2_status'),
        lem1Status: plcStale ?? devStatus(p, 'LEM1_status'),
        lem2Status: plcStale ?? devStatus(p, 'LEM2_status'),
        // BME280 in the cabinet + Pi5 CPU (PLCParameter.py); 0 when not sent.
        ambientTemp:     num(p['ambientTemp']),
        ambientHum:      num(p['ambientHum']),
        ambientPressure: num(p['ambientPressure']),
        pi5Temp:         num(p['pi5_temp']),
        timestamp: lastPlc?.timestamp || '',
      };
    }

    // 8. Alerts (from Station DB)
    const alerts = await client.db(STATION_DB).collection('_alerts')
      .find({ stationId, acknowledged: false })
      .sort({ timestamp: -1 }).limit(50).maxTimeMS(QUERY_MS).toArray()
      .catch(() => []);

    return {
      station: stationConfig,
      heartbeat: {
        online: hbOnline,
        lastSeen: hbTimestamp,
        edgeHistory: heartbeatDocs.slice(0, 20),
      },
      pi5: {
        online: pi5Online,
        lastSeen: pi5Timestamp,
      },
      meterHistory,
      meterLive: meterLive ? {
        meter1:           Number((meterLive as any).meter1 ?? 0),
        meter2:           Number((meterLive as any).meter2 ?? 0),
        timestamp1:       (meterLive as any).timestamp1 || '',
        timestamp2:       (meterLive as any).timestamp2 || '',
        timestamp:        (meterLive as any).timestamp  || '',
        // Persistent timestamps — last time each meter value actually changed.
        // Kept across backend restarts because they live in MongoDB.
        meter1ChangedAt:  tsToString((meterLive as any).meter1ChangedAt) || null,
        meter2ChangedAt:  tsToString((meterLive as any).meter2ChangedAt) || null,
        updatedAt:        tsToString((meterLive as any).updatedAt) || null,
      } : null,
      powerModuleHeads,
      // Per-module data (Vector cabinets running PM Debug Monitor), null elsewhere.
      // live = stored < 30 s ago and the station is reachable (lib/pmDetail.ts).
      pmDetail: pmDetailView((pmLive as any)?.detail, (pmLive as any)?.updatedAt, stationOffline),
      routerData: {
        online: rtOnline,
        lastSeen: rtTimestamp,
        connstate: routerLive?.connstate || (rtOnline ? 'Connected' : 'Disconnected'),
        tempRaw:  Number(routerLive?.tempRaw ?? 0),
        rssi:     Number(routerLive?.rssi ?? 0),
        rsrp:     Number(routerLive?.rsrp ?? 0),
        rsrq:     Number(routerLive?.rsrq ?? 0),
        sinr:     Number(routerLive?.sinr ?? 0),
        conntype: String(routerLive?.conntype ?? ''),
        operator: String(routerLive?.operator ?? ''),
        model:    String(routerLive?.model ?? ''),
        imei:     String(routerLive?.imei ?? ''),
        iccid:    String(routerLive?.iccid ?? ''),
        ip:       Array.isArray(routerLive?.ip) ? routerLive.ip : [],
      },
      plcData,
      // Last fan snapshot, never cleared — no readings while the station is
      // offline (same rule as /api/fleet); timestamp = when it last arrived.
      fanData: {
        fans: stationOffline ? {} : (fanLive as any)?.fans || {},
        timestamp: tsToString((fanLive as any)?.updatedAt) || '',
        live: !stationOffline,
      },
      scripts: [
        {
          name: 'fault_status',
          description: 'Fault status heartbeat',
          mqttTopic: '',
          online:   computeOnline(scriptFaultStatus?.lastSeen),
          lastHeartbeat: tsToString(scriptFaultStatus?.lastSeen) || '',
          expectedInterval: 30,
        },
        {
          name: 'plc',
          description: 'PLC data heartbeat (timeout from PLC topic)',
          mqttTopic: '',
          online:   computeOnline(scriptPlc?.lastSeen),
          lastHeartbeat: tsToString(scriptPlc?.lastSeen) || '',
          expectedInterval: 30,
        },
      ],
      alerts,
    };
  }
  // No client.close() — connection pool is shared and reused across requests.
}

/**
 * GET /api/dashboard/[id]
 * Served from the shared response cache (lib/apiCache), keyed per station: many
 * viewers of the same station share one rebuild, and a stale payload is returned
 * immediately while the refresh runs behind it.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getRequestSession(req);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  try {
    // Scope check before touching the shared (unrestricted) per-station cache.
    const allowedIds = await visibleStationIds(session, await getMongoClient());
    if (allowedIds !== null) {
      const st = (await loadStations(await getMongoClient())).find((s: any) => s.id === id || s.name === id);
      if (!st || !allowedIds.includes(st.id)) {
        return NextResponse.json({ error: `Station ${id} not found` }, { status: 404 });
      }
    }
    const { data, state, ageMs } = await cachedResponse<string>(
      `dashboard:${id}`, DASH_TTL_MS, DASH_MAX_STALE_MS,
      async () => JSON.stringify(await buildDashboard(id)),
    );
    return new NextResponse(data, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'X-Dash-Cache': `${state};age=${ageMs}ms`,
      },
    });
  } catch (err: any) {
    if (err instanceof StationNotFound) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error('[api/dashboard] error:', err?.message || err);
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
}
