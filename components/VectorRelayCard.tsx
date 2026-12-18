'use client';

import { useCallback, useEffect, useState } from 'react';
import { fmtTs, fmtTime } from '@/lib/formatTime';
import { isChargingNow } from '@/lib/charging';
import ZeroTierStatus from './ZeroTierStatus';

/**
 * Admin-only "Remote actions" card on the PLC tab of Vector stations: Reset relay vSECC.
 * Edgebox spec [RELAY-RESET]: stops charging on every head, cuts the Vector's power for 10 s.
 * MQTT OCPP/<OCPPSTATION>/RelayResetVSECC on the Vector broker inside the cabinet (via ZeroTier)
 * — Accepted → (broker gone while the Vector is off) → Done / Rejected / Error (lib/vseccRelayReset.ts).
 * (The vSECC "Reboot controller" button, components/VectorRebootCard.tsx, is parked.)
 */

type Phase = 'sending' | 'sent' | 'accepted' | 'done_ok' | 'done_unverified' | 'rejected' | 'error' | 'timeout' | 'send_failed';
interface Reply {
  status: string; reason?: string | null; error?: string | null; verified?: boolean | null;
  vectorBefore?: string | null; vectorOffAfterS?: number | null; vectorBackAfterS?: number | null;
  pin?: number | null; tool?: string | null; pinOn?: string | null; state?: string | null; timestamp?: string | null;
}
interface Job {
  id: string; topic: string; by: string; reason: string; startedAt: string; sentAt: string | null;
  acceptedAt: string | null; finishedAt: string | null; deadline: string; phase: Phase; reply: Reply | null; note: string | null;
  broker: string; brokerDown: boolean; via?: 'cabinet' | 'central';
  station?: string | null; replyStation?: string | null;
}
interface Status {
  topic: string | null; heartbeatTopic: string; broker: string | null; viaZeroTier: boolean;
  configured: boolean; configError: string | null; timeoutSec: number; job: Job | null;
  zerotierField?: string | null; vseccApiUrl?: string | null;
  via?: 'cabinet' | 'central';
  viaSetting?: 'auto' | 'cabinet' | 'central';
  centralSupported?: boolean | null;
  signed?: boolean;
}

type Tone = 'ok' | 'warn' | 'error' | 'info';
const TONE_STYLE: Record<Tone, React.CSSProperties> = {
  ok:    { background: 'var(--ok-bg)',    color: 'var(--ok-text)' },
  warn:  { background: 'var(--warn-bg)',  color: 'var(--warn-text)' },
  error: { background: 'var(--error-bg)', color: 'var(--error-text)' },
  info:  { background: 'var(--info-bg)',  color: 'var(--info-text)' },
};
const box = (tone: Tone): React.CSSProperties => ({ ...TONE_STYLE[tone], padding: '6px 10px', borderRadius: 6, fontSize: 12, lineHeight: 1.5 });
const code: React.CSSProperties = { fontFamily: 'var(--font-mono)', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 4, padding: '1px 6px', color: 'var(--text-primary)', wordBreak: 'break-all' };
const ACTIVE: Phase[] = ['sending', 'sent', 'accepted'];
/** .btn has no :disabled style — make a blocked button look blocked (inline beats .btn-danger:hover too). */
const DISABLED_BTN: React.CSSProperties = { background: 'var(--bg-elevated)', color: 'var(--text-muted)', borderColor: 'var(--border)', cursor: 'not-allowed' };

/** Edgebox `reason` → what to show (spec table). */
function reasonText(r?: string | null): string {
  if (!r) return '';
  if (r === 'busy') return 'คำสั่งก่อนหน้ายังไม่จบ (รวมช่วงรอ Vector กลับ) — รอแล้วกดใหม่';
  if (r === 'unknown type') return 'type ในคำสั่งผิด';
  if (r === 'station mismatch') return 'ตู้ที่รับคำสั่งไม่ใช่สถานีนี้ — ตรวจ heartbeat topic ใน Config (ไม่ได้สับ relay)';
  if (r === 'station missing') return 'คำสั่งไม่มีชื่อสถานี — ตู้ไม่ทำ (ไม่ได้สับ relay)';
  if (r === 'bad signature') return 'ลายเซ็นคำสั่งไม่ถูก — RELAY_RESET_SECRET ของ dashboard กับตู้ไม่ตรงกัน (ไม่ได้สับ relay)';
  if (r === 'signature missing') return 'คำสั่งไม่มีลายเซ็น — ตั้ง RELAY_RESET_SECRET ใน .env.local (ไม่ได้สับ relay)';
  if (r === 'expired') return 'คำสั่งหมดอายุ — นาฬิกาของ server กับตู้ห่างกันเกิน 2 นาที (ไม่ได้สับ relay)';
  if (r === 'replay') return 'ตู้เคยได้รับคำสั่ง id นี้แล้ว — กดใหม่ (ไม่ได้สับ relay)';
  if (r === 'vector never went offline') return 'ขา relay เปลี่ยนแล้วแต่ไฟ Vector ไม่ดับ — สาย / relay มีปัญหา';
  if (r.startsWith('vector not back after')) return `Vector ดับแล้วไม่กลับมา (${r}) — ต้องไปดูที่ตู้`;
  if (r === 'vector offline before relay') return 'Vector ดับอยู่ก่อนกด ยืนยันการตัดไฟไม่ได้';
  if (/^(relay ON failed|relay OFF failed|hold interrupted)/.test(r)) return `สั่งขา relay ไม่ได้ — ต้องไปดูที่ตู้ (${r})`;
  return r;
}

function result(job: Job, timeoutSec: number): { tone: Tone; text: string } {
  const r = job.reply;
  const why = reasonText(r?.reason) || r?.error || '';
  const back = r?.vectorBackAfterS != null ? `กลับมาใน ${r.vectorBackAfterS} วินาที` : '';
  switch (job.phase) {
    case 'sending':  return { tone: 'info', text: job.via === 'central' ? 'กำลังเชื่อม broker กลาง แล้วส่งคำสั่ง …' : 'กำลังเชื่อม ZeroTier และ broker ในตู้ แล้วส่งคำสั่ง …' };
    case 'sent':     return { tone: 'info', text: 'ส่งแล้ว — รอตู้ตอบรับ …' };
    case 'accepted': return job.brokerDown && job.via !== 'central'
      ? { tone: 'info', text: 'Vector ดับตามที่สั่ง (broker ในตู้ดับไปด้วย) — รอ Vector กลับ … (ปกติเสร็จใน ~1 นาที นานสุด 4–5 นาที)' }
      : { tone: 'info', text: 'กำลังสับ relay … ตู้หยุดชาร์จทุกหัว แล้วตัดไฟ Vector 10 วินาที' };
    case 'done_ok':  return { tone: 'ok', text: `✓ สับ relay สำเร็จ — Vector ${r?.vectorOffAfterS != null ? `ดับหลังสั่ง ${r.vectorOffAfterS} วินาที, ` : ''}${back || 'กลับมาแล้ว'}` };
    case 'done_unverified': return { tone: 'warn', text: `✗ สับ relay แล้วแต่ยืนยันไม่ได้: ${why || 'verified = false'}${back ? ` · Vector ${back}` : ''}` };
    case 'rejected': return { tone: 'error', text: `✗ ตู้ไม่ทำ: ${why || 'Rejected'}` };
    case 'error':    return { tone: 'error', text: `✗ ตู้สั่ง relay ไม่ได้: ${why || 'Error'}` };
    case 'timeout':  return { tone: 'error', text: `✗ ตู้ไม่ตอบภายใน ${timeoutSec} วินาที — ดู cronlog ของตู้ บรรทัด [RELAY] (ตู้อาจออฟไลน์ หรือ edgebox ยังเป็นโค้ดรุ่นเก่า)` };
    case 'send_failed': return { tone: 'error', text: `✗ ส่งคำสั่งไม่ได้: ${job.note || ''}` };
  }
}

const mmss = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function Step({ label, at, state }: { label: string; at: string | null; state: 'done' | 'now' | 'todo' | 'fail' }) {
  const color = state === 'done' ? 'var(--ok)' : state === 'now' ? 'var(--info)' : state === 'fail' ? 'var(--error)' : 'var(--border)';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: state === 'todo' ? 'var(--text-muted)' : 'var(--text-primary)' }}>
      <span className={state === 'now' ? 'led-pulse' : undefined}
        style={{ width: 10, height: 10, borderRadius: '50%', background: state === 'todo' ? 'transparent' : color, border: `2px solid ${color}`, flexShrink: 0 }} />
      <span>{label}</span>
      {at && <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{fmtTime(at)}</span>}
    </div>
  );
}

export default function VectorRelayCard({ stationId, heads }: {
  stationId: string;
  /** live state of each head (station page PLC data) — the button is blocked while one is charging */
  heads: { state: string; powerKw: number }[];
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendErr, setSendErr] = useState('');
  const [dialog, setDialog] = useState(false);
  const [password, setPassword] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/vsecc-relay-reset?stationId=${encodeURIComponent(stationId)}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      setStatus(j as Status);
      setLoadErr('');
    } catch (e: unknown) {
      setLoadErr(e instanceof Error ? e.message : String(e));
    }
  }, [stationId]);
  useEffect(() => { void load(); }, [load]);

  const job = status?.job ?? null;
  const active = !!job && ACTIVE.includes(job.phase);

  // While a job runs: clock every second, poll the server every 2 s.
  useEffect(() => {
    if (!active) return;
    let n = 0;
    const t = setInterval(() => {
      setNow(Date.now());
      if (++n % 2 === 0) void load();
    }, 1000);
    return () => clearInterval(t);
  }, [active, load]);

  async function send() {
    setBusy(true);
    setSendErr('');
    try {
      const res = await fetch('/api/vsecc-relay-reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stationId, password }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      setDialog(false);
      setPassword('');
      setNow(Date.now());
    } catch (e: unknown) {
      setSendErr(e instanceof Error ? e.message : String(e));
    } finally {
      setPassword('');
      setBusy(false);
      void load();
    }
  }

  const chargingHeads = heads.map((h, i) => (isChargingNow(h.state, h.powerKw) ? i + 1 : 0)).filter(Boolean);
  const chargingWhy = chargingHeads.length ? `${chargingHeads.map(h => `หัว ${h}`).join(', ')} กำลังชาร์จอยู่ — กดได้เมื่อหยุดชาร์จแล้ว` : '';
  // Every reason the button is blocked, charging first (it is the one that matters at the cabinet).
  const blockers: { tone: Tone; text: string }[] = [];
  if (chargingWhy) blockers.push({ tone: 'error', text: `⛔ ${chargingWhy}` });
  if (status && !status.configured) blockers.push({ tone: 'warn', text: status.configError || (status.via === 'central' ? 'broker กลางยังไม่ได้ตั้งค่า' : 'broker ในตู้ยังไม่ได้ตั้งค่า') });
  if (status && !status.broker && status.via !== 'central') {
    const seen = [
      `ZeroTier = ${status.zerotierField ? JSON.stringify(status.zerotierField) : 'ว่าง'}`,
      status.vseccApiUrl ? `vSECC API URL = ${JSON.stringify(status.vseccApiUrl)}` : '',
    ].filter(Boolean).join(', ');
    blockers.push({ tone: 'warn', text: status.zerotierField || status.vseccApiUrl
      ? `ค่า ZeroTier / vSECC API URL ใน Config ใช้ต่อ broker ไม่ได้ (เซิร์ฟเวอร์อ่านได้: ${seen}) — ต้องเป็น network ID 16 หลัก หรือ IP`
      : 'สถานีนี้ไม่มี ZeroTier network ID / IP ใน Config — ต่อ broker ในตู้ไม่ได้' });
  }
  if (status && !status.topic) blockers.push({ tone: 'warn', text: `หา <OCPPSTATION> ไม่ได้ — heartbeat topic ต้องเป็น OCPP/<OCPPSTATION>/heartbeat (ตอนนี้: ${status.heartbeatTopic || 'ว่าง'}) แก้ใน Config` });
  const disabledWhy = !status ? '' : active ? 'กำลังสับ relay อยู่ — รอผลก่อน' : blockers.map(b => b.text).join(' · ');
  const blocked = busy || !!disabledWhy;

  const res = job && status ? result(job, status.timeoutSec) : null;
  const failedEarly = job && !ACTIVE.includes(job.phase) && job.phase !== 'done_ok' && job.phase !== 'done_unverified';
  const r = job?.reply;

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-header" style={{ marginBottom: 10, paddingBottom: 8 }}>
        <span className="card-title">Remote actions · Vector</span>
        <span className="badge badge-info" style={{ fontSize: 10 }}>admin only</span>
      </div>

      {loadErr && <div style={box('error')}>{loadErr}</div>}
      {!status && !loadErr && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Loading…</div>}

      {status && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <button type="button" className="btn btn-danger btn-sm" disabled={blocked} style={blocked ? DISABLED_BTN : undefined}
              onClick={() => { setDialog(true); setSendErr(''); setPassword(''); }} title={disabledWhy}>
              ⚡ Reset relay vSECC
            </button>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              หยุดชาร์จทุกหัว แล้วตัดไฟ Vector 10 วินาที ผ่าน edgebox
            </span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              topic <span style={code}>{status.topic || '—'}</span>
              broker <span style={code}>{status.broker || '—'}</span>
              {status.via === 'central' ? <span>(broker กลาง)</span> : status.viaZeroTier && <span>(ในตู้ ผ่าน ZeroTier)</span>}
              <span title={status.viaSetting && status.viaSetting !== 'auto' ? `บังคับด้วย RELAY_RESET_VIA=${status.viaSetting}` : 'เลือกจาก relayResetCentral ใน heartbeat ล่าสุดของตู้'}>
                · ตู้รองรับ broker กลาง: {status.centralSupported === true ? 'ใช่' : status.centralSupported === false ? 'ปิดไว้' : 'ยังไม่เห็น'}
                {status.viaSetting && status.viaSetting !== 'auto' ? ` (บังคับ ${status.viaSetting})` : ''}
              </span>
            </span>
          </div>

          {status.viaZeroTier && <ZeroTierStatus stationId={stationId} />}

          {status.via === 'central' && !status.signed && (
            <div style={{ fontSize: 11, color: 'var(--warn-text)' }}>
              ⚠ คำสั่งทาง broker กลางยังไม่มีลายเซ็น — ตั้ง RELAY_RESET_SECRET (ค่าเดียวกับตู้) ใน .env.local ไม่อย่างนั้นใครที่ต่อ broker ได้ก็สั่งตู้นี้ได้
            </div>
          )}

          {!active && blockers.map(b => (
            <div key={b.text} style={{ fontSize: 11, color: b.tone === 'error' ? 'var(--error-text)' : 'var(--warn-text)', fontWeight: b.tone === 'error' ? 600 : 400 }}>
              {b.text}
            </div>
          ))}

          {job && res && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center' }}>
                <Step label="ส่งคำสั่ง" at={job.sentAt}
                  state={job.sentAt ? 'done' : job.phase === 'send_failed' ? 'fail' : 'now'} />
                <span style={{ color: 'var(--border)' }}>──</span>
                <Step label="ตู้รับคำสั่ง" at={job.acceptedAt}
                  state={job.acceptedAt ? 'done' : (job.phase === 'sent' || job.phase === 'sending') ? (job.sentAt ? 'now' : 'todo') : failedEarly ? 'fail' : 'todo'} />
                <span style={{ color: 'var(--border)' }}>──</span>
                <Step label="สับ relay เสร็จ" at={job.finishedAt}
                  state={job.phase === 'done_ok' ? 'done' : job.phase === 'accepted' ? 'now' : active ? 'todo' : 'fail'} />
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>
                  {active
                    ? `รอ ${mmss(now - new Date(job.startedAt).getTime())} / ${mmss(status.timeoutSec * 1000)}`
                    : `ครั้งล่าสุด ${fmtTs(job.startedAt)}`}
                </span>
              </div>

              <div style={box(res.tone)}>{res.text}</div>
              {job.replyStation && (
                <div style={box('error')}>
                  ⚠ ตู้ที่ตอบคือ <b>{job.replyStation}</b> ไม่ใช่ {job.station || 'สถานีนี้'} — คำสั่งอาจไปถึงตู้อื่น ตรวจ heartbeat topic ใน Config และแจ้งทีม edgebox
                </div>
              )}
              {job.note && active && !(job.phase === 'accepted' && job.brokerDown) && <div style={{ fontSize: 11, color: 'var(--warn-text)' }}>{job.note}</div>}

              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                id <span style={code}>{job.id}</span> · โดย {job.by}
              </div>

              {r && (r.pin != null || r.tool || r.pinOn || r.state || r.vectorBefore) && (
                <details style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  <summary style={{ cursor: 'pointer' }}>รายละเอียดจากตู้ ({r.status}{r.timestamp ? ` · ${r.timestamp}` : ''})</summary>
                  <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 10px', marginTop: 6 }}>
                    {r.vectorBefore != null && <><span>Vector ก่อนสับ</span><span>{r.vectorBefore}</span></>}
                    {r.vectorOffAfterS !== undefined && <><span>ดับหลังสั่ง</span><span>{r.vectorOffAfterS != null ? `${r.vectorOffAfterS} s` : 'ไม่เห็นดับ'}</span></>}
                    {r.vectorBackAfterS !== undefined && <><span>กลับมาหลังปล่อย</span><span>{r.vectorBackAfterS != null ? `${r.vectorBackAfterS} s` : 'ไม่กลับ / ไม่ได้รอ'}</span></>}
                    {r.verified != null && <><span>verified</span><span>{String(r.verified)}</span></>}
                    {r.pin != null && <><span>GPIO pin</span><span>{r.pin}</span></>}
                    {r.tool && <><span>tool</span><span>{r.tool}</span></>}
                    {r.pinOn && <><span>pinOn</span><span style={code}>{r.pinOn}</span></>}
                    {r.state && <><span>state</span><span style={code}>{r.state}</span></>}
                  </div>
                </details>
              )}
            </div>
          )}
        </div>
      )}

      {dialog && status?.topic && (
        <div role="dialog" aria-modal="true" onClick={() => { if (!busy) { setDialog(false); setPassword(''); } }}
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <form className="card" onClick={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); if (!busy && !chargingWhy && password) void send(); }}
            style={{ width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 12, padding: '1.25rem' }}>
            <div className="card-title" style={{ fontSize: 14, color: 'var(--error-text)' }}>⚡ Reset relay vSECC</div>
            <div style={{ fontSize: 12, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', alignItems: 'center' }}>
              <span style={{ color: 'var(--text-muted)' }}>Topic</span><span style={code}>{status.topic}</span>
            </div>

            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--text-muted)' }}>รหัสผ่านของบัญชีที่ login อยู่ (ยืนยันก่อนส่งคำสั่ง)</span>
              <input type="password" className="input" autoFocus autoComplete="current-password" value={password}
                onChange={e => setPassword(e.target.value)} disabled={busy} placeholder="Password" />
            </label>

            {chargingWhy && <div style={box('error')}>⛔ {chargingWhy}</div>}
            {sendErr && <div style={box('error')}>{sendErr}</div>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setDialog(false); setPassword(''); }} disabled={busy}>Cancel</button>
              <button type="submit" className="btn btn-danger btn-sm" disabled={busy || !!chargingWhy || !password} style={busy || chargingWhy || !password ? DISABLED_BTN : undefined}>{busy ? 'Sending…' : 'Send reset'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
