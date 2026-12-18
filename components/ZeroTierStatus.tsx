'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSessionAccess } from './SessionProvider';

/**
 * ZeroTier join status for one station (GET/POST /api/zerotier), shown on the parts of the
 * station page that reach the cabinet through ZeroTier (Manager Log, Reset relay vSECC).
 * Polls every 3 s while a join is in progress, every 15 s otherwise.
 */

type Step = 'queued' | 'leaving' | 'joining' | 'authorizing' | 'waiting' | 'connected' | 'error' | 'left';

interface Last {
  step: Step; at: number; since: number; connectedAt: number | null;
  address: string | null; routes: string[]; lastStatus: string | null; error: string | null;
}
interface StatusJson {
  mode: 'network' | 'ip' | 'none';
  networkId?: string;
  address?: string | null;
  configured: boolean;
  live?: { joined: boolean; status: string | null; addresses: string[]; routes: string[] } | null;
  liveError?: string | null;
  last?: Last | null;
  busyWithOther?: boolean;
  leavesInMs?: number | null;
  now?: number;
}

const STEP_TEXT: Record<Step, string> = {
  queued:      'รอคิว — ZeroTier กำลังใช้กับสถานีอื่น',
  leaving:     'ออกจาก network ของสถานีอื่น',
  joining:     'ขอเข้า network',
  authorizing: 'อนุมัติเครื่อง dashboard ใน ZeroTier Central',
  waiting:     'รอ IP และ route ของตู้',
  connected:   'เชื่อมแล้ว',
  error:       'join ไม่สำเร็จ',
  left:        'ออกจาก network แล้ว',
};
const IN_PROGRESS: Step[] = ['queued', 'leaving', 'joining', 'authorizing', 'waiting'];

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} วินาทีที่แล้ว`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} นาทีที่แล้ว`;
  return `${Math.round(m / 60)} ชม.ที่แล้ว`;
}

export default function ZeroTierStatus({ stationId }: { stationId: string }) {
  const { canOperate } = useSessionAccess();   // admin + cs may join
  const [data, setData] = useState<StatusJson | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/zerotier?stationId=${encodeURIComponent(stationId)}`, { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `API ${res.status}`);
      setData(body);
      setLoadErr(null);
    } catch (err) {
      setLoadErr(err instanceof Error ? err.message : String(err));
    }
  }, [stationId]);

  const inProgress = testing || (!!data?.last && IN_PROGRESS.includes(data.last.step));
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await load();
      if (alive) timer = setTimeout(tick, inProgress ? 3_000 : 15_000);
    };
    void tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [load, inProgress]);

  const test = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const res = await fetch('/api/zerotier', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stationId }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ok) {
        setTestMsg({ ok: true, text: `join สำเร็จใน ${Math.round((body.ms || 0) / 1000)} วินาที${body.last?.address ? ` · IP ${body.last.address}` : ''} · ${(body.last?.routes || []).length ? `route ${body.last.routes.join(', ')}` : 'ไม่มี route'}${(body.last?.routes || []).some((r: string) => r.startsWith('192.168.')) ? '' : ' — ไม่มี route ไป LAN ของตู้ (192.168.x) ต้องเพิ่ม Managed Route ใน my.zerotier.com'}` });
      } else {
        setTestMsg({ ok: false, text: `join ไม่สำเร็จ: ${body?.error || `HTTP ${res.status}`}` });
      }
    } catch (err) {
      setTestMsg({ ok: false, text: `join ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setTesting(false);
      void load();
    }
  };

  // What to show
  let tone: 'ok' | 'info' | 'error' | 'muted' = 'muted';
  let title = 'ZeroTier';
  const lines: string[] = [];
  const now = data?.now ?? 0;
  if (loadErr) {
    tone = 'error'; title = `ZeroTier: อ่านสถานะไม่ได้ — ${loadErr}`;
  } else if (!data) {
    title = 'ZeroTier: กำลังอ่านสถานะ…';
  } else if (data.mode === 'none') {
    title = 'ZeroTier: สถานีนี้ไม่ได้ตั้ง ZeroTier ใน Config';
  } else if (data.mode === 'ip') {
    title = `ZeroTier: ตั้งเป็น IP ${data.address} — ไม่ต้อง join`;
  } else if (!data.configured) {
    tone = 'error'; title = 'ZeroTier: ยังไม่ได้ตั้ง ZEROTIER_API_TOKEN บน server — join อัตโนมัติไม่ได้';
  } else {
    const live = data.live;
    const last = data.last;
    const up = !!live?.joined && live.status === 'OK' && live.addresses.length > 0;
    if (testing || (last && IN_PROGRESS.includes(last.step))) {
      tone = 'info';
      title = `ZeroTier: กำลัง join… ${last && IN_PROGRESS.includes(last.step) ? STEP_TEXT[last.step] : ''}`;
      if (last?.step === 'waiting' && last.lastStatus) lines.push(`สถานะจาก ZeroTier: ${last.lastStatus}`);
    } else if (up) {
      tone = 'ok';
      title = `ZeroTier: เชื่อมแล้ว · IP ${live!.addresses[0]}`;
      if (last?.connectedAt) lines.push(`join สำเร็จ ${ago(now - last.connectedAt)}`);
      if (live!.routes.length) lines.push(`route ${live!.routes.join(', ')}`);
      if (data.leavesInMs) lines.push(`ออกเองเมื่อไม่ได้ใช้ ${Math.round(data.leavesInMs / 60_000)} นาที`);
    } else if (last?.step === 'error') {
      tone = 'error';
      title = `ZeroTier: join ไม่สำเร็จ ${ago(now - last.at)}`;
      if (last.error) lines.push(last.error);
    } else if (live?.joined) {
      tone = 'info';
      title = `ZeroTier: อยู่ใน network แต่ยังไม่พร้อม (${live.status || 'ไม่ทราบสถานะ'})`;
    } else {
      title = 'ZeroTier: ยังไม่ได้ join — จะ join อัตโนมัติเมื่อใช้งาน';
      if (last?.step === 'left') lines.push(`ออกจาก network ${ago(now - last.at)}`);
    }
    if (data.busyWithOther && !up) lines.push('ตอนนี้ ZeroTier กำลังใช้กับสถานีอื่น — งานของสถานีนี้จะรอคิว');
    if (data.liveError) lines.push(`อ่านสถานะจากบริการ ZeroTier บน server ไม่ได้: ${data.liveError}`);
    if (data.networkId) lines.push(`network ${data.networkId}`);
  }

  const color = tone === 'ok' ? 'var(--ok-text)' : tone === 'info' ? 'var(--info-text)' : tone === 'error' ? 'var(--error-text)' : 'var(--text-secondary)';
  const led = tone === 'ok' ? 'led-ok' : tone === 'error' ? 'led-error' : tone === 'info' ? 'led-warn led-pulse' : 'led-offline';

  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
      <span className={`led ${led}`} style={{ marginTop: 4 }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 300px', minWidth: 0 }}>
        <span style={{ color, fontWeight: 600 }}>{title}</span>
        {lines.map(l => (
          <span key={l} style={{ fontSize: 11, color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>{l}</span>
        ))}
        {testMsg && (
          <span style={{ fontSize: 11, color: testMsg.ok ? 'var(--ok-text)' : 'var(--error-text)', overflowWrap: 'anywhere' }}>{testMsg.text}</span>
        )}
      </div>
      {canOperate && data?.mode === 'network' && data.configured && (
        <button type="button" className="btn btn-secondary btn-sm" disabled={testing} onClick={test}
          title="join network ของสถานีนี้ตอนนี้ แล้วรอจนได้ IP และ route (ใช้คิวเดียวกับงานจริง)">
          {testing ? 'กำลัง join…' : 'ทดสอบ join'}
        </button>
      )}
    </div>
  );
}
