import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession } from '@/lib/authorization';
import { loadStations } from '@/lib/stationRepository';
import { audit } from '@/lib/audit';
import { relayResetTopic, relayJob, relayTimeoutMs, startRelayReset, RelayResetError, RELAY_TYPE } from '@/lib/vseccRelayReset';

/**
 * Admin-only "Reset relay vSECC" for Vector stations (PLC tab) — edgebox spec [RELAY-RESET].
 *
 * GET  /api/vsecc-relay-reset?stationId=X  → { topic, mqttConfigured, timeoutSec, job }   (UI polls this while a job runs)
 * POST /api/vsecc-relay-reset  { stationId }  → { ok, job } once the broker has the command
 *   (the dialog only shows the topic so the user can check it is the right station).
 * Audit `vsecc_relay_reset`: one entry when sent (or failed to send), one with the edgebox's final answer.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- station docs are untyped Mongo rows */
async function adminSession(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (session.role !== 'admin') return { error: NextResponse.json({ error: 'Admins only' }, { status: 403 }) };
  return { session };
}

async function findVectorStation(stationId: string) {
  const stations = await loadStations(await getMongoClient());
  const st = stations.find((s: any) => s.id === stationId) as any;
  if (!st) return { error: NextResponse.json({ error: 'Station not found' }, { status: 404 }) };
  if (st.controllerType !== 'vector') return { error: NextResponse.json({ error: 'Reset relay is only available for Vector stations' }, { status: 400 }) };
  return { st };
}

export async function GET(req: NextRequest) {
  const a = await adminSession(req);
  if (a.error) return a.error;
  const stationId = new URL(req.url).searchParams.get('stationId') || '';
  if (!stationId) return NextResponse.json({ error: 'stationId is required' }, { status: 400 });
  try {
    const found = await findVectorStation(stationId);
    if (found.error) return found.error;
    const sid = String(found.st.id);
    return NextResponse.json({
      topic: relayResetTopic(found.st)?.topic ?? null,
      heartbeatTopic: found.st.mqttTopics?.heartbeat || '',
      command: { type: RELAY_TYPE, id: '…' },
      mqttConfigured: !!process.env.MQTT_URL,
      timeoutSec: Math.round(relayTimeoutMs() / 1000),
      job: relayJob(sid),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: any) {
    console.error('[api/vsecc-relay-reset] status:', err?.message || err);
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const a = await adminSession(req);
  if (a.error) return a.error;
  const session = a.session;
  const body = await req.json().catch(() => null) as any;
  const stationId = typeof body?.stationId === 'string' ? body.stationId : '';
  if (!stationId) return NextResponse.json({ error: 'stationId is required' }, { status: 400 });

  let st: any;
  try {
    const found = await findVectorStation(stationId);
    if (found.error) return found.error;
    st = found.st;
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Unknown error' }, { status: 500 });
  }
  const sid = String(st.id);
  const t = relayResetTopic(st);
  if (!t) return NextResponse.json({ error: 'Cannot work out <OCPPSTATION>: the heartbeat topic must be OCPP/<OCPPSTATION>/heartbeat — fix it in Config' }, { status: 400 });

  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';   // optional (not asked in the UI)
  const charging = body?.charging === true;

  // Keep the caller's IP for the audit entry written later (when the edgebox answers).
  const auditReq = new Request(req.url, { headers: req.headers });
  try {
    const job = await startRelayReset({
      stationId: sid, topic: t.topic, by: session.username, reason, charging,
      onFinal: (j) => {
        if (j.phase === 'send_failed') return;     // already audited below
        console.warn(`[api/vsecc-relay-reset] ${sid} ${j.id} → ${j.phase}${j.reply?.reason ? ` (${j.reply.reason})` : ''}`);
        void audit(session, 'vsecc_relay_reset', {
          req: auditReq, target: sid, ok: j.phase === 'done_ok',
          details: {
            stage: 'result', id: j.id, topic: j.topic, result: j.phase, status: j.reply?.status ?? null,
            verified: j.reply?.verified ?? null, reason: j.reply?.reason || j.reply?.error || j.note || null,
            vectorOffAfterS: j.reply?.vectorOffAfterS ?? null, vectorBackAfterS: j.reply?.vectorBackAfterS ?? null,
          },
        });
      },
    });
    console.warn(`[api/vsecc-relay-reset] ${session.username} → ${t.topic} id=${job.id}`);
    void audit(session, 'vsecc_relay_reset', { req, target: sid, ok: true, details: { stage: 'sent', id: job.id, topic: t.topic, reason, charging } });
    return NextResponse.json({ ok: true, job });
  } catch (err: any) {
    const status = err instanceof RelayResetError ? err.status : 500;
    console.error(`[api/vsecc-relay-reset] ${sid}:`, err?.message || err);
    if (status !== 409) {
      void audit(session, 'vsecc_relay_reset', { req, target: sid, ok: false, details: { stage: 'sent', topic: t.topic, reason, charging, error: String(err?.message || err).slice(0, 300) } });
    }
    return NextResponse.json({ error: err?.message || 'Unknown error', job: relayJob(sid) }, { status });
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */
