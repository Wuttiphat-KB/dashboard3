import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession } from '@/lib/authorization';
import { canOperate } from '@/lib/roles';
import { loadStations } from '@/lib/stationRepository';
import { audit } from '@/lib/audit';
import { authenticate } from '@/lib/users';
import { isRecent } from '@/lib/liveData';
import { headFromPlc, isChargingNow } from '@/lib/charging';
import { isNetworkId, withStationNetwork, ZeroTierError } from '@/lib/zerotier';
import {
  relayResetTopic, relayJob, relayTimeoutMs, startRelayReset, RelayResetError,
  vectorBrokerConfig, brokerTarget, cleanZerotierField, relayViaSetting, chooseVia, centralBrokerConfig, relaySecret,
} from '@/lib/vseccRelayReset';

/**
 * Admin + cs "Reset relay vSECC" for Vector stations (PLC tab) — edgebox spec [RELAY-RESET] / [RELAY-RESET-CENTRAL].
 * Channel per station (lib/vseccRelayReset.ts chooseVia): the central broker when the edgebox's last heartbeat said
 * relayResetCentral:true, otherwise the Vector's broker inside the cabinet through the station's ZeroTier network.
 *
 * GET  /api/vsecc-relay-reset?stationId=X  → { topic, broker, viaZeroTier, configured, configError, timeoutSec, job }
 * POST /api/vsecc-relay-reset  { stationId }  → { ok, job } once the cabinet broker has the command
 *   (the dialog only shows the topic so the user can check it is the right station).
 * Audit `vsecc_relay_reset`: one entry when sent (or failed to send), one with the edgebox's final answer.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- station docs are untyped Mongo rows */

/** The edgebox's last `relayResetCentral` from its OCPP heartbeat (kept by the backend), null = never seen. */
async function centralFlag(st: any): Promise<boolean | null> {
  const doc = await (await getMongoClient()).db('Station').collection('_device_status')
    .findOne({ stationId: String(st.id), device: 'heartbeat' }, { projection: { relayResetCentral: 1 }, maxTimeMS: 10_000 })
    .catch(() => null);
  return typeof doc?.relayResetCentral === 'boolean' ? doc.relayResetCentral : null;
}

/**
 * Heads charging right now, from the backend's last PLC payload (`Station._plc_data`). A payload older than
 * the usual live window (5 min) does not count: a hung vSECC stops sending, and that is when a reset is needed.
 */
async function chargingHeads(st: any): Promise<{ heads: number[]; ageSec: number | null }> {
  const doc = await (await getMongoClient()).db('Station').collection('_plc_data')
    .findOne({ stationId: String(st.id) }, { maxTimeMS: 10_000 });
  if (!doc?.payload || !isRecent(doc.updatedAt)) return { heads: [], ageSec: null };
  const n = Math.min(Math.max(Number(st.chargerHeads) || 2, 1), 2);
  const heads = Array.from({ length: n }, (_, i) => headFromPlc(doc.payload as Record<string, unknown>, i + 1, ''))
    .filter(h => isChargingNow(h.state, h.powerKw)).map(h => h.head);
  const t = new Date(doc.updatedAt as string | Date).getTime();
  return { heads, ageSec: Number.isNaN(t) ? null : Math.max(0, Math.round((Date.now() - t) / 1000)) };
}

const PW_WINDOW_MS = 15 * 60_000;
const PW_MAX_FAILS = 5;
const pwFails: Map<string, { n: number; first: number }> = ((globalThis as any).__relayPwFails ??= new Map());

async function operatorSession(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (!canOperate(session.role)) return { error: NextResponse.json({ error: 'Not allowed for this account' }, { status: 403 }) };
  return { session };
}

async function findVectorStation(stationId: string) {
  const stations = await loadStations(await getMongoClient());
  const st = stations.find((s: any) => s.id === stationId) as any;
  if (!st) return { error: NextResponse.json({ error: 'Station not found' }, { status: 404 }) };
  if (st.controllerType !== 'vector') return { error: NextResponse.json({ error: 'Reset relay is only available for Vector stations' }, { status: 400 }) };
  return { st, stations: stations as any[] };
}

export async function GET(req: NextRequest) {
  const a = await operatorSession(req);
  if (a.error) return a.error;
  const stationId = new URL(req.url).searchParams.get('stationId') || '';
  if (!stationId) return NextResponse.json({ error: 'stationId is required' }, { status: 400 });

  try {
    const found = await findVectorStation(stationId);
    if (found.error) return found.error;
    const sid = String(found.st.id);
    const flag = await centralFlag(found.st);
    const setting = relayViaSetting();
    const extra = { viaSetting: setting, centralSupported: flag, signed: !!relaySecret() };
    if (chooseVia(setting, flag) === 'central') {
      const cc = centralBrokerConfig();
      return NextResponse.json({
        ...extra,
        via: 'central',
        topic: relayResetTopic(found.st)?.topic ?? null,
        heartbeatTopic: found.st.mqttTopics?.heartbeat || '',
        broker: cc.ok ? `${cc.host}:${cc.port}` : null,
        viaZeroTier: false,
        zerotierField: null,
        vseccApiUrl: null,
        configured: cc.ok,
        configError: cc.ok ? null : cc.reason,
        timeoutSec: Math.round(relayTimeoutMs() / 1000),
        job: relayJob(sid),
      }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const cfg = vectorBrokerConfig();
    const target = brokerTarget(found.st, cfg.ok ? cfg.lanHost : (process.env.VECTOR_MQTT_HOST || '192.168.3.12'), cfg.ok ? cfg.port : (Number(process.env.VECTOR_MQTT_PORT) || 1883));
    return NextResponse.json({
      ...extra,
      via: 'cabinet',
      topic: relayResetTopic(found.st)?.topic ?? null,
      heartbeatTopic: found.st.mqttTopics?.heartbeat || '',
      broker: target ? `${target.host}:${target.port}` : null,
      viaZeroTier: !!target?.nwid,
      // What the server read from Config, so a missing broker can be explained on the card (admin + cs route).
      zerotierField: found.st.zerotierIp == null ? null : String(found.st.zerotierIp),
      vseccApiUrl: found.st.vseccApiUrl ? String(found.st.vseccApiUrl) : null,
      configured: cfg.ok,
      configError: cfg.ok ? null : cfg.reason,
      timeoutSec: Math.round(relayTimeoutMs() / 1000),
      job: relayJob(sid),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: any) {
    console.error('[api/vsecc-relay-reset] status:', err?.message || err);
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const a = await operatorSession(req);
  if (a.error) return a.error;
  const session = a.session;
  const body = await req.json().catch(() => null) as any;
  const stationId = typeof body?.stationId === 'string' ? body.stationId : '';
  if (!stationId) return NextResponse.json({ error: 'stationId is required' }, { status: 400 });

  // Re-enter the logged-in account's password before cutting the Vector's power.
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!password) return NextResponse.json({ error: 'กรุณากรอกรหัสผ่านของบัญชีที่ login อยู่' }, { status: 400 });
  const pf = pwFails.get(session.username);
  if (pf && Date.now() - pf.first < PW_WINDOW_MS && pf.n >= PW_MAX_FAILS) {
    return NextResponse.json({ error: 'ใส่รหัสผิดหลายครั้ง — ลองใหม่ใน 15 นาที' }, { status: 429 });
  }
  const who = await authenticate(session.username, password).catch(() => null);
  if (!who) {
    const cur = pf && Date.now() - pf.first < PW_WINDOW_MS ? pf : { n: 0, first: Date.now() };
    cur.n++;
    pwFails.set(session.username, cur);
    void audit(session, 'vsecc_relay_reset', { req, target: stationId, ok: false, details: { stage: 'password', error: 'wrong password' } });
    return NextResponse.json({ error: 'รหัสผ่านไม่ถูกต้อง' }, { status: 401 });
  }
  pwFails.delete(session.username);

  let st: any;
  let stations: any[];
  try {
    const found = await findVectorStation(stationId);
    if (found.error) return found.error;
    st = found.st;
    stations = found.stations!;
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
  const sid = String(st.id);
  const t = relayResetTopic(st);
  if (!t) return NextResponse.json({ error: 'Cannot work out <OCPPSTATION>: the heartbeat topic must be OCPP/<OCPPSTATION>/heartbeat — fix it in Config' }, { status: 400 });
  // Where the command goes: the central broker (no ZeroTier) or the Vector's broker in the cabinet (ZeroTier).
  const via = chooseVia(relayViaSetting(), await centralFlag(st));
  let brokerConn: { host: string; port: number; username: string; password: string; secure?: boolean };
  let nwid: string | null = null;
  if (via === 'central') {
    const cc = centralBrokerConfig();
    if (!cc.ok) return NextResponse.json({ error: cc.reason }, { status: 501 });
    brokerConn = { host: cc.host, port: cc.port, username: cc.username, password: cc.password, secure: cc.secure };
  } else {
    const cfg = vectorBrokerConfig();
    if (!cfg.ok) return NextResponse.json({ error: cfg.reason }, { status: 501 });
    const target = brokerTarget(st, cfg.lanHost, cfg.port);
    if (!target) return NextResponse.json({ error: 'This station has no ZeroTier network ID / IP (or vSECC API URL) in Config — cannot reach its broker' }, { status: 400 });
    brokerConn = { host: target.host, port: target.port, username: cfg.username, password: cfg.password };
    nwid = target.nwid;
  }

  // Never while a car is charging (checked here too, not only in the UI).
  const charging = false;   // recorded in the audit entry: always false, a charging station is refused below
  try {
    const c = await chargingHeads(st);
    if (c.heads.length) {
      return NextResponse.json({
        error: `${c.heads.map(h => `หัว ${h}`).join(', ')} กำลังชาร์จอยู่${c.ageSec != null ? ` (ข้อมูลเมื่อ ${c.ageSec} วินาทีก่อน)` : ''} — กดได้เมื่อหยุดชาร์จแล้ว`,
        chargingHeads: c.heads,
      }, { status: 409 });
    }
  } catch (err: any) {
    // Cannot read the live state → refuse rather than risk cutting a charge.
    return NextResponse.json({ error: `อ่านสถานะการชาร์จไม่ได้ (${err?.message || err}) — ลองใหม่อีกครั้ง` }, { status: 503 });
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';   // optional (not asked in the UI)
  const broker = `${brokerConn.host}:${brokerConn.port}`;
  const networkIds = stations.map(s => cleanZerotierField(s.zerotierIp)).filter(isNetworkId);
  const wrap = nwid
    ? (fn: () => Promise<void>) => withStationNetwork(nwid!, networkIds, fn)
    : undefined;

  // Keep the caller's IP for the audit entry written later (when the edgebox answers).
  const auditReq = new Request(req.url, { headers: req.headers });
  try {
    const job = await startRelayReset({
      stationId: sid, topic: t.topic, by: session.username, reason, charging, wrap,
      broker: brokerConn, via, station: t.ocppStation, secret: relaySecret() || undefined,
      onFinal: (j) => {
        if (j.phase === 'send_failed') return;     // audited below
        console.warn(`[api/vsecc-relay-reset] ${sid} ${j.id} → ${j.phase}${j.reply?.reason ? ` (${j.reply.reason})` : ''}`);
        void audit(session, 'vsecc_relay_reset', {
          req: auditReq, target: sid, ok: j.phase === 'done_ok',
          details: {
            stage: 'result', id: j.id, topic: j.topic, broker, via, result: j.phase, status: j.reply?.status ?? null,
            verified: j.reply?.verified ?? null, reason: j.reply?.reason || j.reply?.error || j.note || null,
            vectorOffAfterS: j.reply?.vectorOffAfterS ?? null, vectorBackAfterS: j.reply?.vectorBackAfterS ?? null,
          },
        });
      },
    });
    console.warn(`[api/vsecc-relay-reset] ${session.username} → ${t.topic} @ ${broker} (${via}${nwid ? `, ZeroTier ${nwid}` : ''}) id=${job.id}`);
    void audit(session, 'vsecc_relay_reset', { req, target: sid, ok: true, details: { stage: 'sent', id: job.id, topic: t.topic, broker, via, reason, charging } });
    return NextResponse.json({ ok: true, job });
  } catch (err: any) {
    const status = err instanceof RelayResetError || err instanceof ZeroTierError ? err.status : 502;
    console.error(`[api/vsecc-relay-reset] ${sid}:`, err?.message || err);
    if (!(err instanceof RelayResetError && status === 409)) {   // 409 = a job is already running, nothing was tried
      void audit(session, 'vsecc_relay_reset', { req, target: sid, ok: false, details: { stage: 'sent', topic: t.topic, broker, via, reason, charging, error: String(err?.message || err).slice(0, 300) } });
    }
    return NextResponse.json({ error: err?.message || 'Unknown error', job: relayJob(sid) }, { status });
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */
