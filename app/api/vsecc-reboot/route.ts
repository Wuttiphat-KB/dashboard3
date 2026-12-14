import { NextRequest, NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongoClient';
import { getRequestSession } from '@/lib/authorization';
import { loadStations } from '@/lib/stationRepository';
import { VseccError, vseccAdminCreds } from '@/lib/vsecc';
import { ZeroTierError } from '@/lib/zerotier';
import { storedControllers } from '@/lib/vseccStore';
import { infoView } from '@/lib/vseccInfo';
import { audit } from '@/lib/audit';
import {
  rebootConfig, rebootTargets, testVsecc, rebootVsecc, cooldownLeftMs, rebootCooldownMs, claimReboot, releaseReboot,
} from '@/lib/vseccReboot';

/**
 * Admin-only "Reboot controller" for Vector stations (PLC tab).
 *
 * GET  /api/vsecc-reboot?stationId=X   → { configured, configError, request, account, controllers[] }
 * POST /api/vsecc-reboot  { stationId, action: 'test', controller }                         → login + /information only
 * POST /api/vsecc-reboot  { stationId, action: 'reboot', controller, confirm, reason, charging }
 *   confirm = the station ID or name typed by the user; every reboot attempt is written to the audit log.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- station docs are untyped Mongo rows */
async function findVectorStation(stationId: string) {
  const stations = await loadStations(await getMongoClient());
  const st = stations.find((s: any) => s.id === stationId);
  if (!st) return { error: NextResponse.json({ error: 'Station not found' }, { status: 404 }) };
  if ((st as any).controllerType !== 'vector') {
    return { error: NextResponse.json({ error: 'Reboot controller is only available for Vector stations' }, { status: 400 }) };
  }
  return { st: st as any, stations: stations as any[] };
}

async function adminSession(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (session.role !== 'admin') return { error: NextResponse.json({ error: 'Admins only' }, { status: 403 }) };
  return { session };
}

function errorResponse(err: any, where: string) {
  const status = err instanceof VseccError || err instanceof ZeroTierError ? err.status : 500;
  console.error(`[api/vsecc-reboot] ${where}:`, err?.message || err);
  return NextResponse.json({ error: err?.message || 'Unknown error' }, { status });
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
    const cfg = rebootConfig();
    const stored = new Map((await storedControllers(sid)).map(c => [c.key, c]));
    const controllers = rebootTargets(found.st).map(t => {
      const c = stored.get(t.key);
      return {
        key: t.key,
        lastOkAt: c?.lastOkAt ?? null,
        offline: !!c?.lastError,
        firmwareVersion: c ? infoView(c, false).firmwareVersion ?? null : null,
        cooldownLeftSec: Math.ceil(cooldownLeftMs(sid, t.key) / 1000),
      };
    });
    return NextResponse.json({
      configured: cfg.ok,
      configError: cfg.ok ? null : cfg.reason,
      request: cfg.ok ? `${cfg.method} /api${cfg.path}` : null,
      account: process.env.VSECC_ADMIN_USERNAME ? 'admin' : vseccAdminCreds() ? 'log' : 'missing',
      cooldownSec: Math.round(rebootCooldownMs() / 1000),
      controllers,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: any) {
    return errorResponse(err, 'status');
  }
}

export async function POST(req: NextRequest) {
  const a = await adminSession(req);
  if (a.error) return a.error;
  const session = a.session;
  const body = await req.json().catch(() => null) as any;
  const stationId = typeof body?.stationId === 'string' ? body.stationId : '';
  const action = body?.action === 'test' ? 'test' : body?.action === 'reboot' ? 'reboot' : '';
  const controller = typeof body?.controller === 'string' ? body.controller : '';
  if (!stationId || !action || !controller) return NextResponse.json({ error: 'stationId, action and controller are required' }, { status: 400 });

  let found: Awaited<ReturnType<typeof findVectorStation>>;
  try {
    found = await findVectorStation(stationId);
  } catch (err: any) {
    return errorResponse(err, 'load stations');
  }
  if (found.error) return found.error;
  const { st, stations } = found;
  const sid = String(st.id);
  const target = rebootTargets(st).find(t => t.key === controller);
  if (!target) return NextResponse.json({ error: `Unknown vSECC "${controller}" for this station` }, { status: 400 });

  // ── Test: reach + log in, change nothing ──
  if (action === 'test') {
    try {
      const r = await testVsecc(st, stations, target);
      return NextResponse.json({ ok: true, ms: r.ms, firmware: r.firmware });
    } catch (err: any) {
      return errorResponse(err, `test ${sid} ${controller}`);
    }
  }

  // ── Reboot ──
  const cfg = rebootConfig();
  if (!cfg.ok) return NextResponse.json({ error: cfg.reason }, { status: 501 });
  const confirm = typeof body?.confirm === 'string' ? body.confirm.trim().toLowerCase() : '';
  const names = [sid, st.name].filter(Boolean).map((v: string) => String(v).trim().toLowerCase());
  if (!confirm || !names.includes(confirm)) return NextResponse.json({ error: 'Type the station ID or name to confirm' }, { status: 400 });
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  if (reason.length < 3) return NextResponse.json({ error: 'A reason is required' }, { status: 400 });
  const charging = body?.charging === true;

  const left = cooldownLeftMs(sid, controller);
  if (left > 0) return NextResponse.json({ error: `This vSECC was rebooted moments ago — wait ${Math.ceil(left / 1000)} s`, cooldownLeftSec: Math.ceil(left / 1000) }, { status: 429 });
  if (!claimReboot(sid, controller)) return NextResponse.json({ error: 'A reboot of this vSECC is already in progress' }, { status: 409 });

  let sent = false;
  try {
    const r = await rebootVsecc(st, stations, target);
    sent = true;
    console.warn(`[api/vsecc-reboot] ${session.username} rebooted ${sid} ${controller}: ${r.result} HTTP ${r.httpStatus ?? '-'} in ${r.ms}ms`);
    void audit(session, 'vsecc_reboot', {
      req, target: sid, ok: true,
      details: { controller, reason, charging, result: r.result, httpStatus: r.httpStatus, ms: r.ms, request: `${cfg.method} ${cfg.path}` },
    });
    return NextResponse.json({ ok: true, result: r.result, httpStatus: r.httpStatus, ms: r.ms, at: new Date().toISOString(), cooldownSec: Math.round(rebootCooldownMs() / 1000) });
  } catch (err: any) {
    void audit(session, 'vsecc_reboot', {
      req, target: sid, ok: false,
      details: { controller, reason, charging, error: String(err?.message || err).slice(0, 300), request: `${cfg.method} ${cfg.path}` },
    });
    return errorResponse(err, `reboot ${sid} ${controller}`);
  } finally {
    releaseReboot(sid, controller, sent);
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */
