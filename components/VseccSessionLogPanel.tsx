'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import VseccLogCollections from './VseccLogCollections';

/**
 * Station page — "Manager Log" tab of a Vector cabinet, from Mongo (no ZeroTier): the vSECC Session Log the
 * vSECC team's ingest writes into `Station._logvector_*` (see lib/logvector.ts). One row per charging session,
 * pcap download when the file is still kept (14 days), plus pcaps captured before a start command.
 * Data: GET /api/logvector/sessions, /api/logvector/{sessions|prestart}/<id>/pcap; every `_logvector_*` collection raw
 * below (VseccLogCollections, GET /api/logvector/raw).
 */

interface Sum {
  plugAt?: string | null; remoteStartAt?: string | null; remoteStopAt?: string | null; authAt?: string | null; firstCurrentAt?: string | null;
  socStart?: number | null; socEnd?: number | null; energyStart?: number | null; energyEnd?: number | null;
  maxI?: number | null; maxIreq?: number | null; maxPkW?: number | null; chargeS?: number | null; zeroHoldS?: number | null; cdS?: number | null;
  remoteToCurrentS?: number | null; reachedCharging?: boolean; states?: unknown[]; cpStates?: unknown[]; evErrors?: unknown[]; failures?: unknown[];
  standard?: string | null; evccid?: string | null; emergency?: boolean; stalls?: number; endReason?: string | null;
}
interface SessionRow {
  id: string; stationId: string; connector?: number; startAt?: string | null; endAt?: string | null; final?: boolean; interrupted?: boolean;
  placeholder?: boolean; trigger?: string; endReason?: string | null; durationS?: number; sum?: Sum; recvAt?: string;
  pcap?: { status?: string; reason?: string; packets?: number; bytes?: number; sha256?: string; purgedAt?: string; available?: boolean };
}
interface PrestartRow {
  id: string; connector?: number; at?: number; status?: string; reason?: string; packets?: number; bytes?: number; purgedAt?: string; available?: boolean;
}

const DAY_MS = 86_400_000;
const RANGES = [1, 7, 14, 30] as const;

const fmt = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === '') return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Bangkok' });
};
const dur = (s: number | null | undefined) => {
  if (s === null || s === undefined || !Number.isFinite(s)) return '—';
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} นาที ${Math.round(s % 60)} วิ` : `${Math.floor(m / 60)} ชม. ${m % 60} นาที`;
};
const num = (v: number | null | undefined, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d).replace(/\.0+$/, '') : '—');
const kb = (b: number | undefined) => (typeof b === 'number' ? `${(b / 1024).toFixed(0)} KB` : '');
const list = (a: unknown[] | undefined) => (a && a.length ? a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ') : '—');

const TRIGGER: Record<string, string> = { plug: 'เสียบสาย', remote_start: 'RemoteStart', midway: 'ต่อหลังบูต' };
const END: Record<string, string> = { unplug: 'ถอดสาย', no_plug_timeout: 'ไม่เสียบสาย (หมดเวลา)', max_duration: 'เกินเวลาสูงสุด' };
const NO_FILE: Record<string, string> = {
  purged: 'ถูกลบตามอายุ (14 วัน)', no_pcap: 'ไม่มี pcap', no_packets: 'ไม่มี packet', file_missing: 'ไฟล์หายบนตู้', error: 'เก็บไม่สำเร็จ',
};

function stateBadge(s: SessionRow) {
  if (s.placeholder) return <span className="badge badge-offline" title="pcap มาถึงก่อน summary ของ session">รอข้อมูล</span>;
  if (s.interrupted) return <span className="badge badge-warn" title="สถานีบูตใหม่ขณะ session ยังไม่จบ (Node-RED restart / ไฟดับ)">ถูกตัด</span>;
  if (s.final) return <span className="badge badge-ok">จบแล้ว</span>;
  return <span className="badge badge-info">กำลังเปิด</span>;
}

function PcapCell({ href, available, status, purgedAt, bytes, reason }: { href: string; available?: boolean; status?: string; purgedAt?: string; bytes?: number; reason?: string }) {
  if (available) return <a href={href} className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} download>⬇ pcap {kb(bytes)}</a>;
  const why = purgedAt ? 'purged' : status && status !== 'ok' ? status : 'no_pcap';
  return <span style={{ color: 'var(--text-muted)', fontSize: 11 }} title={reason || undefined}>{NO_FILE[why] ?? why}</span>;
}

export default function VseccSessionLogPanel({ stationId }: { stationId: string }) {
  const [days, setDays] = useState<number>(7);
  const [data, setData] = useState<{ sessions: SessionRow[]; prestart: PrestartRow[]; generatedAt: string; matchedNames?: string[]; logStations?: { stationId: string; count: number; lastStartAt: string | null; byCollection?: Record<string, number> }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    try {
      const from = new Date(Date.now() - days * DAY_MS).toISOString();
      const res = await fetch(`/api/logvector/sessions?stationId=${encodeURIComponent(stationId)}&from=${encodeURIComponent(from)}&limit=500`, { cache: 'no-store', signal });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setData(body);
      setError(null);
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [stationId, days]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => { void load(ctrl.signal); }, 0);
    const timer = setInterval(() => { if (!document.hidden) void load(ctrl.signal); }, 60_000);
    return () => { ctrl.abort(); clearTimeout(t); clearInterval(timer); };
  }, [load, tick]);

  const sessions = data?.sessions ?? [];
  const reached = sessions.filter(s => s.sum?.reachedCharging).length;
  const interrupted = sessions.filter(s => s.interrupted).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-secondary)' }}>
        <span>Session Log ของ vSECC จาก Mongo (ไม่ต้องใช้ ZeroTier)</span>
        <span style={{ display: 'inline-flex', gap: 4 }}>
          {RANGES.map(r => (
            <button key={r} type="button" onClick={() => setDays(r)} aria-pressed={days === r} className="btn btn-secondary btn-sm"
              style={{ fontSize: 11, padding: '2px 8px', ...(days === r ? { background: 'var(--info-bg)', color: 'var(--info-text)' } : {}) }}>
              {r} วัน
            </button>
          ))}
        </span>
        <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => setTick(t => t + 1)} disabled={loading}>↻ รีเฟรช</button>
        {loading && <span style={{ color: 'var(--info-text)' }}>กำลังโหลด…</span>}
        {data && !loading && <span suppressHydrationWarning>ข้อมูล ณ {fmt(data.generatedAt)}</span>}
      </div>
      {error && <div style={{ fontSize: 12, color: 'var(--error-text)' }}>โหลดไม่สำเร็จ: {error}{data ? ' (แสดงข้อมูลล่าสุดที่โหลดได้)' : ''}</div>}

      {data && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
          {[
            ['Session', String(sessions.length)],
            ['ชาร์จได้จริง', `${reached}/${sessions.length}`],
            ['ถูกตัด (บูตใหม่)', String(interrupted)],
            ['มี pcap ให้โหลด', String(sessions.filter(s => s.pcap?.available).length)],
          ].map(([k, v]) => (
            <div key={k} className="card" style={{ padding: '8px 10px' }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{v}</div>
              <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{k} · {days} วัน</div>
            </div>
          ))}
        </div>
      )}

      <section className="card" style={{ overflowX: 'auto' }}>
        <h2 className="section-title" style={{ marginTop: 0 }}>Session ชาร์จ</h2>
        {!data && loading && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading…</div>}
        {data && sessions.length === 0 && (
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
            ไม่มี session ใน {days} วันล่าสุด ที่ใช้ชื่อสถานี {(data.matchedNames ?? [stationId]).map((n, i) => <span key={n}>{i ? ', ' : ''}<code>{n}</code></span>)}
            {' '}— ถ้าตู้นี้ไม่เคยมีเลย ให้ตั้ง STATION ในแท็บ Session Log ของตู้เป็น <code>{stationId}</code>
            {data.logStations && (
              <div style={{ marginTop: 8 }}>
                {data.logStations.length === 0
                  ? 'ยังไม่มีชื่อสถานีใน Station._logvector_* เลย (ingest ยังไม่ได้เขียน หรือเขียนไปที่ DB อื่น)'
                  : <>ชื่อสถานีที่พบใน Station._logvector_*: {data.logStations.map((l, i) => (
                      <span key={l.stationId} title={l.byCollection ? Object.entries(l.byCollection).map(([c, n]) => `${c}: ${n}`).join('\n') : undefined}>{i ? ' · ' : ''}<code>{l.stationId}</code> ({l.count}{l.lastStartAt ? <>, ล่าสุด <span suppressHydrationWarning>{fmt(l.lastStartAt)}</span></> : null})</span>
                    ))}</>}
              </div>
            )}
          </div>
        )}
        {sessions.length > 0 && (
          <table style={{ minWidth: 1050, fontSize: 12 }}>
            <thead>
              <tr><th>เริ่ม</th><th>หัว</th><th>เริ่มจาก</th><th>นาน</th><th>สถานะ</th><th>ชาร์จจริง</th><th>SoC</th><th>kW สูงสุด</th><th>จบเพราะ</th><th>ผิดปกติ</th><th>pcap</th></tr>
            </thead>
            <tbody>
              {sessions.map(s => {
                const sum = s.sum ?? {};
                const issues = [
                  sum.emergency ? 'E-stop' : '',
                  sum.failures?.length ? `failures ${sum.failures.length}` : '',
                  sum.evErrors?.length ? `EV error ${sum.evErrors.length}` : '',
                  sum.stalls ? `stall ${sum.stalls}` : '',
                ].filter(Boolean);
                const isOpen = open === s.id;
                return (
                  <Fragment key={s.id}>
                    <tr onClick={() => setOpen(isOpen ? null : s.id)} style={{ cursor: 'pointer' }} title="กดเพื่อดูรายละเอียด">
                      <td style={{ whiteSpace: 'nowrap' }} suppressHydrationWarning>{isOpen ? '▾' : '▸'} {fmt(s.startAt)}</td>
                      <td>{s.connector ? `H${s.connector}` : '—'}</td>
                      <td>{s.trigger ? (TRIGGER[s.trigger] ?? s.trigger) : '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{dur(s.durationS)}</td>
                      <td>{stateBadge(s)}</td>
                      <td>{sum.reachedCharging ? <span className="badge badge-ok">ใช่</span> : <span className="badge badge-offline">ไม่</span>}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{sum.socStart != null || sum.socEnd != null ? `${num(sum.socStart, 0)} → ${num(sum.socEnd, 0)}%` : '—'}</td>
                      <td>{num(sum.maxPkW)}</td>
                      <td>{s.endReason ? (END[s.endReason] ?? s.endReason) : s.final ? '—' : ''}</td>
                      <td style={{ color: issues.length ? 'var(--error-text)' : 'var(--text-muted)' }}>{issues.join(' · ') || '—'}</td>
                      <td onClick={e => e.stopPropagation()}>
                        <PcapCell href={`/api/logvector/sessions/${encodeURIComponent(s.id)}/pcap`} available={s.pcap?.available} status={s.pcap?.status}
                          purgedAt={s.pcap?.purgedAt} bytes={s.pcap?.bytes} reason={s.pcap?.reason} />
                      </td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={11} style={{ background: 'var(--bg-elevated)', fontSize: 11 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '4px 16px', padding: '6px 4px' }}>
                            {([
                              ['session id', s.id],
                              ['จบ', fmt(s.endAt)],
                              ['เสียบสาย', fmt(sum.plugAt)],
                              ['Authorize', fmt(sum.authAt)],
                              ['RemoteStart', fmt(sum.remoteStartAt)],
                              ['RemoteStop', fmt(sum.remoteStopAt)],
                              ['กระแสไหลครั้งแรก', fmt(sum.firstCurrentAt)],
                              ['RemoteStart → มีกระแส', sum.remoteToCurrentS != null ? `${num(sum.remoteToCurrentS)} วินาที` : '—'],
                              ['เวลาชาร์จ', dur(sum.chargeS)],
                              ['กระแสสูงสุด / ที่รถขอ', `${num(sum.maxI)} / ${num(sum.maxIreq)} A`],
                              ['พลังงาน เริ่ม → จบ (หน่วยตาม vSECC)', `${num(sum.energyStart, 2)} → ${num(sum.energyEnd, 2)}`],
                              ['มาตรฐาน', sum.standard || '—'],
                              ['EVCCID', sum.evccid || '—'],
                              ['สถานะที่ผ่าน', list(sum.states)],
                              ['CP state', list(sum.cpStates)],
                              ['failures', list(sum.failures)],
                              ['EV errors', list(sum.evErrors)],
                              ['pcap', s.pcap ? `${s.pcap.status ?? ''}${s.pcap.packets != null ? ` · ${s.pcap.packets} packets` : ''}${s.pcap.sha256 ? ` · sha256 ${s.pcap.sha256.slice(0, 16)}…` : ''}` : '—'],
                            ] as [string, string][]).map(([k, v]) => (
                              <div key={k} style={{ display: 'flex', gap: 8 }}>
                                <span style={{ color: 'var(--text-muted)', minWidth: 150 }}>{k}</span>
                                <span style={{ overflowWrap: 'anywhere' }} suppressHydrationWarning>{v}</span>
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8 }}>
          ที่มา: Station._logvector_sessions (ingest ของทีม vSECC) · เวลาไทย · pcap เก็บ 14 วันนับจากที่ server ได้รับ · pcap มี MAC ของรถ — อย่าส่งต่อภายนอก
        </div>
      </section>

      {data && data.prestart.length > 0 && (
        <section className="card" style={{ overflowX: 'auto' }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>pcap ก่อนสั่งเริ่มชาร์จ</h2>
          <table style={{ minWidth: 600, fontSize: 12 }}>
            <thead><tr><th>เวลา</th><th>หัว</th><th>packets</th><th>สถานะ</th><th>pcap</th></tr></thead>
            <tbody>
              {data.prestart.map(p => (
                <tr key={p.id}>
                  <td suppressHydrationWarning>{fmt(p.at)}</td>
                  <td>{p.connector ? `H${p.connector}` : '—'}</td>
                  <td>{p.packets ?? '—'}</td>
                  <td>{p.status ?? '—'}</td>
                  <td><PcapCell href={`/api/logvector/prestart/${encodeURIComponent(p.id)}/pcap`} available={p.available} status={p.status} purgedAt={p.purgedAt} bytes={p.bytes} reason={p.reason} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8 }}>ที่มา: Station._logvector_pcap_prestart</div>
        </section>
      )}

      <VseccLogCollections stationId={stationId} tick={tick} />
    </div>
  );
}
