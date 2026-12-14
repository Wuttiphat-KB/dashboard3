'use client';

import { useCallback, useEffect, useState } from 'react';
import { fmtTs, timeSince } from '@/lib/formatTime';
import { classifyState } from '@/lib/charging';

/**
 * Admin-only "Remote actions" card on the PLC tab of Vector stations.
 * Reboot goes: dashboard server → ZeroTier (auto-join) → vSECC REST API. See lib/vseccReboot.ts.
 */

interface Controller { key: string; lastOkAt: string | null; offline: boolean; firmwareVersion: string | null; cooldownLeftSec: number }
interface Status {
  configured: boolean; configError: string | null; request: string | null;
  account: 'admin' | 'log' | 'missing'; cooldownSec: number; controllers: Controller[];
}
type Line = { tone: 'ok' | 'warn' | 'error' | 'info'; text: string } | null;

const TONE_STYLE: Record<'ok' | 'warn' | 'error' | 'info', React.CSSProperties> = {
  ok:    { background: 'var(--ok-bg)',    color: 'var(--ok-text)' },
  warn:  { background: 'var(--warn-bg)',  color: 'var(--warn-text)' },
  error: { background: 'var(--error-bg)', color: 'var(--error-text)' },
  info:  { background: 'var(--info-bg)',  color: 'var(--info-text)' },
};

function pickDefault(list: Controller[]): string {
  const seen = list.filter(c => c.lastOkAt).sort((a, b) => String(b.lastOkAt).localeCompare(String(a.lastOkAt)));
  return (seen[0] || list[0])?.key || '';
}

export default function VectorRebootCard({ stationId, stationName, headStates }: {
  stationId: string; stationName: string; headStates: string[];
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [ctrl, setCtrl] = useState('');
  const [busy, setBusy] = useState<'' | 'test' | 'reboot'>('');
  const [line, setLine] = useState<Line>(null);
  const [dialog, setDialog] = useState(false);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const [stopOk, setStopOk] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/vsecc-reboot?stationId=${encodeURIComponent(stationId)}`, { cache: 'no-store' });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      setStatus(j);
      setLoadErr('');
      setCtrl(prev => (prev && j.controllers.some((c: Controller) => c.key === prev)) ? prev : pickDefault(j.controllers));
    } catch (e: unknown) {
      setLoadErr(e instanceof Error ? e.message : String(e));
    }
  }, [stationId]);
  useEffect(() => { void load(); }, [load]);

  const charging = headStates.map((s, i) => ({ head: i + 1, cls: classifyState(s || '') }))
    .filter(h => h.cls === 'charging' || h.cls === 'session');
  const unknown = headStates.some(s => classifyState(s || '') === 'unknown');
  const selected = status?.controllers.find(c => c.key === ctrl) || null;
  const cooling = (selected?.cooldownLeftSec || 0) > 0;

  async function post(body: Record<string, unknown>) {
    const res = await fetch('/api/vsecc-reboot', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stationId, controller: ctrl, ...body }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
    return j;
  }

  async function test() {
    setBusy('test');
    setLine({ tone: 'info', text: `กำลังเชื่อม ZeroTier และ login vSECC ${ctrl} … (ครั้งแรกอาจใช้ถึง 1 นาที)` });
    try {
      const j = await post({ action: 'test' });
      setLine({ tone: 'ok', text: `เชื่อมต่อได้ · login OK${j.firmware ? ` · fw ${j.firmware}` : ''} · ${(j.ms / 1000).toFixed(1)} s — ยังไม่ได้สั่งรีบูต` });
    } catch (e: unknown) {
      setLine({ tone: 'error', text: `ทดสอบไม่ผ่าน: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy('');
    }
  }

  async function reboot() {
    setBusy('reboot');
    setLine({ tone: 'info', text: `กำลังเชื่อม ZeroTier และส่งคำสั่งรีบูต vSECC ${ctrl} …` });
    try {
      const j = await post({ action: 'reboot', confirm, reason, charging: charging.length > 0 });
      setDialog(false);
      setReason(''); setConfirm(''); setStopOk(false);
      setLine(j.result === 'accepted'
        ? { tone: 'ok',   text: `ส่งคำสั่งแล้ว ${fmtTs(j.at)} · vSECC ตอบ HTTP ${j.httpStatus} · กำลังรีบูต ใช้เวลาประมาณ 2 นาที` }
        : { tone: 'warn', text: `ส่งคำสั่งแล้ว ${fmtTs(j.at)} แต่ vSECC ไม่ตอบกลับ (มักแปลว่ากำลังรีบูต) — เช็คสถานะอีกครั้งใน 2 นาที` });
    } catch (e: unknown) {
      setLine({ tone: 'error', text: `รีบูตไม่สำเร็จ: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy('');
      void load();
    }
  }

  const confirmOk = [stationId, stationName].some(v => v && confirm.trim().toLowerCase() === v.trim().toLowerCase());
  const canSubmit = confirmOk && reason.trim().length >= 3 && (charging.length === 0 || stopOk) && !busy;

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-header" style={{ marginBottom: 10, paddingBottom: 8 }}>
        <span className="card-title">Remote actions · Vector</span>
        <span className="badge badge-info" style={{ fontSize: 10 }}>admin only</span>
      </div>

      {loadErr && <div style={{ ...TONE_STYLE.error, padding: '6px 10px', borderRadius: 6, fontSize: 12 }}>{loadErr}</div>}
      {!status && !loadErr && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Loading…</div>}

      {status && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {status.controllers.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>สถานีนี้ยังไม่มี ZeroTier network ID / IP หรือ vSECC API URL ใน Config</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', marginRight: 4 }}>vSECC</span>
              {status.controllers.map(c => {
                const on = c.key === ctrl;
                return (
                  <button key={c.key} type="button" onClick={() => setCtrl(c.key)} disabled={!!busy}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 6, cursor: 'pointer',
                      fontSize: 12, fontFamily: 'inherit',
                      border: `1px solid ${on ? 'var(--info)' : 'var(--border)'}`,
                      background: on ? 'var(--info-bg)' : 'var(--bg-elevated)', color: 'var(--text-primary)',
                    }}>
                    <span className={c.lastOkAt && !c.offline ? 'led led-ok' : 'led led-offline'} />
                    <b>{c.key}</b>
                    {c.firmwareVersion && <span style={{ color: 'var(--text-muted)' }}>fw {c.firmwareVersion}</span>}
                    <span style={{ color: 'var(--text-muted)' }}>{c.lastOkAt ? `· ${timeSince(c.lastOkAt)}` : '· ไม่เคยตอบ'}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={test} disabled={!ctrl || !!busy}>
              {busy === 'test' ? 'Testing…' : 'Test connection'}
            </button>
            <button type="button" className="btn btn-danger btn-sm" onClick={() => { setDialog(true); setLine(null); }}
              disabled={!ctrl || !!busy || !status.configured || cooling}
              title={!status.configured ? status.configError || '' : cooling ? `wait ${selected?.cooldownLeftSec}s` : ''}>
              ⟲ Reboot controller
            </button>
            {cooling && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>รีบูตไปแล้ว — กดได้อีกใน {selected?.cooldownLeftSec} s</span>}
            {status.configured && status.request && (
              <span style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 'auto' }}>
                {status.request} · account: {status.account === 'admin' ? 'VSECC_ADMIN_USERNAME' : 'log account (VSECC_USERNAME)'}
              </span>
            )}
          </div>

          {!status.configured && (
            <div style={{ ...TONE_STYLE.warn, padding: '6px 10px', borderRadius: 6, fontSize: 11, lineHeight: 1.5 }}>
              ปุ่ม Reboot ยังกดไม่ได้: {status.configError}.<br />
              หาค่าได้จาก WebUI ของ vSECC: เปิด F12 → Network → กด [Reboot vSECC] → ดู method และ path ของ request (ส่วนหลัง /api) แล้วใส่
              <code> VSECC_REBOOT_PATH</code> (และ <code>VSECC_REBOOT_METHOD</code> ถ้าไม่ใช่ POST) ใน .env.local แล้ว restart dashboard.
              ปุ่ม Test connection ใช้ได้เลย
            </div>
          )}

          {line && <div style={{ ...TONE_STYLE[line.tone], padding: '6px 10px', borderRadius: 6, fontSize: 12 }}>{line.text}</div>}
        </div>
      )}

      {dialog && selected && (
        <div role="dialog" aria-modal="true" onClick={() => !busy && setDialog(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <form className="card" onClick={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); if (canSubmit) void reboot(); }}
            style={{ width: '100%', maxWidth: 460, display: 'flex', flexDirection: 'column', gap: 12, padding: '1.25rem' }}>
            <div className="card-title" style={{ fontSize: 14, color: 'var(--error-text)' }}>⟲ Reboot vSECC {selected.key}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{stationName} ({stationId})</div>

            <div style={{ ...TONE_STYLE.warn, padding: '8px 10px', borderRadius: 6, fontSize: 12, lineHeight: 1.5 }}>
              vSECC จะรีสตาร์ททั้งระบบ ใช้เวลาประมาณ 2 นาที ระหว่างนี้ตู้ชาร์จไม่ได้ และหลุดจาก OCPP / MQTT ชั่วคราว
              {(status?.controllers.length || 0) > 1 && <><br />ตู้นี้มี vSECC มากกว่า 1 ตัว — จะรีบูตเฉพาะ <b>{selected.key}</b></>}
              {unknown && charging.length === 0 && <><br />ไม่ทราบสถานะการชาร์จตอนนี้ (ไม่มีข้อมูล PLC สด)</>}
            </div>

            {charging.length > 0 && (
              <div style={{ ...TONE_STYLE.error, padding: '8px 10px', borderRadius: 6, fontSize: 12, lineHeight: 1.5 }}>
                ⚠ {charging.map(h => `หัว ${h.head}`).join(', ')} มีรถเสียบ / กำลังชาร์จอยู่ — การชาร์จจะถูกตัดทันที
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={stopOk} onChange={e => setStopOk(e.target.checked)} />
                  ยืนยันว่าตัดการชาร์จได้
                </label>
              </div>
            )}

            <div>
              <label className="input-label">เหตุผล (บันทึกใน Audit log)</label>
              <input className="input" autoFocus value={reason} onChange={e => setReason(e.target.value)} maxLength={300}
                placeholder="เช่น vSECC ค้าง ไม่ส่ง OCPP heartbeat" />
            </div>
            <div>
              <label className="input-label">พิมพ์ <b style={{ color: 'var(--text-primary)' }}>{stationId}</b> เพื่อยืนยัน</label>
              <input className="input" value={confirm} onChange={e => setConfirm(e.target.value)} autoComplete="off" placeholder={stationId} />
            </div>

            {busy === 'reboot' && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>กำลังเชื่อม ZeroTier และส่งคำสั่ง …</div>}
            {line?.tone === 'error' && <div style={{ ...TONE_STYLE.error, padding: '6px 10px', borderRadius: 6, fontSize: 12 }}>{line.text}</div>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDialog(false)} disabled={!!busy}>Cancel</button>
              <button type="submit" className="btn btn-danger btn-sm" disabled={!canSubmit}>
                {busy === 'reboot' ? 'Rebooting…' : 'Reboot now'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
