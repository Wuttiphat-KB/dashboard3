'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import VseccLogCollections from './VseccLogCollections';
import V2gSessionDetail from './V2gSessionDetail';
import { v2gBar, type V2gSummary } from '@/lib/v2gPcap';
import { V2G_STATES } from '@/lib/v2gSession';

/**
 * Station page — "Manager Log" tab of a Vector cabinet, from Mongo (no ZeroTier): the vSECC Session Log the
 * vSECC team's ingest writes into `Station._logvector_*` (see lib/logvector.ts). One row per charging session,
 * pcap download when the file is still kept (14 days), plus pcaps captured before a start command.
 * Data: GET /api/logvector/sessions, /api/logvector/{sessions|prestart}/<id>/pcap; every `_logvector_*` collection raw
 * below (VseccLogCollections, GET /api/logvector/raw).
 * V2G column: what the pcap shows (SLAC → SessionStop, where it stopped, who closed TCP) — GET /api/logvector/v2g,
 * parsed by lib/v2gPcap.ts and kept in Station._v2g_pcap_summary.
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

const TRIGGER: Record<string, string> = { plug: 'เสียบสาย', remote_start: 'RemoteStart', midway: 'ต่อหลังบูต' };
const END: Record<string, string> = { unplug: 'ถอดสาย', no_plug_timeout: 'ไม่เสียบสาย (หมดเวลา)', max_duration: 'เกินเวลาสูงสุด' };
const NO_FILE: Record<string, string> = {
  purged: 'ถูกลบตามอายุ (14 วัน)', no_pcap: 'ไม่มี pcap', no_packets: 'ไม่มี packet', file_missing: 'ไฟล์หายบนตู้', error: 'เก็บไม่สำเร็จ',
};

type V2gResult = V2gSummary | { error: string };
const isSummary = (r: V2gResult | undefined): r is V2gSummary => !!r && !('error' in r);

const VERDICT_COLOR: Record<string, string> = {
  ok: 'var(--ok-text)', fail: 'var(--error-text)', abort: 'var(--warn-text)', partial: 'var(--text-secondary)',
  empty: 'var(--text-muted)', unknown: 'var(--text-muted)',
};
const CELL_COLOR = { ok: 'var(--ok-text)', bad: 'var(--error-text)', warn: 'var(--warn-text)', skip: 'var(--border)', none: 'var(--bg-elevated)' } as const;
const CELL_TITLE = { ok: 'ผ่าน', bad: 'ค้าง / ล้ม', warn: 'ไม่ได้จบตามขั้น', skip: 'ข้าม (ไม่บังคับ)', none: 'ไม่มีในไฟล์' } as const;

/** 15 cells = the V2G states of the PLC tab's "V2G Communication" card. */
function V2gBar({ s }: { s: V2gSummary }) {
  const cells = v2gBar(s);
  return (
    <div style={{ display: 'flex', gap: 2, width: 180 }} aria-hidden="true">
      {cells.map((c, i) => (
        <span key={i} title={`${i + 1} ${V2G_STATES[i].name} — ${CELL_TITLE[c]}`}
          style={{ flex: 1, height: 7, borderRadius: 2, background: CELL_COLOR[c], border: c === 'none' ? '1px solid var(--border)' : undefined }} />
      ))}
    </div>
  );
}

function V2gCell({ r, available, loading }: { r: V2gResult | undefined; available?: boolean; loading: boolean }) {
  if (!r) {
    if (available) return <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{loading ? 'กำลังอ่าน pcap…' : 'ยังไม่ได้อ่าน'}</span>;
    return <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>;
  }
  if (!isSummary(r)) return <span style={{ color: 'var(--error-text)', fontSize: 11 }} title={r.error}>อ่าน pcap ไม่ได้</span>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 200 }}>
      <V2gBar s={r} />
      <span style={{ color: VERDICT_COLOR[r.verdict], fontSize: 11, fontWeight: 600 }}>{r.label}</span>
      {r.detail && <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>{r.detail}</span>}
    </div>
  );
}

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
  const [tick, setTick] = useState(0);
  const [v2g, setV2g] = useState<Record<string, V2gResult>>({});
  const [v2gLoading, setV2gLoading] = useState(false);
  const [v2gError, setV2gError] = useState<string | null>(null);
  const [onlyIssues, setOnlyIssues] = useState(false);
  // ?v2g=<session id> opens that session's V2G timeline (V2gSessionDetail); browser Back returns to the list.
  const searchParams = useSearchParams();
  const detailId = searchParams.get('v2g');
  const setDetail = useCallback((id: string | null) => {
    const u = new URL(window.location.href);
    u.searchParams.set('tab', 'vsecclog');
    if (id) u.searchParams.set('v2g', id); else u.searchParams.delete('v2g');
    window.history.pushState(null, '', u.toString());
    window.scrollTo({ top: 0 });
  }, []);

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

  // V2G summaries after each sessions load; new pcaps are parsed server-side ≤ 20 per call → repeat while pending.
  const generatedAt = data?.generatedAt;
  useEffect(() => {
    if (!generatedAt) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async (round: number) => {
      setV2gLoading(true);
      try {
        const from = new Date(Date.now() - days * DAY_MS).toISOString();
        const res = await fetch(`/api/logvector/v2g?stationId=${encodeURIComponent(stationId)}&from=${encodeURIComponent(from)}&limit=500`, { cache: 'no-store', signal: ctrl.signal });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
        setV2g(prev => ({ ...prev, ...body.summaries }));
        setV2gError(null);
        if (body.pending > 0 && round < 15) timer = setTimeout(() => { void run(round + 1); }, 1500);
        else setV2gLoading(false);
      } catch (e) {
        if (!ctrl.signal.aborted) { setV2gError(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ'); setV2gLoading(false); }
      }
    };
    void run(0);
    return () => { ctrl.abort(); if (timer) clearTimeout(timer); };
  }, [generatedAt, stationId, days]);

  const allSessions = data?.sessions ?? [];
  const v2gOf = (s: SessionRow) => v2g[s.id];
  const isIssue = (s: SessionRow) => { const r = v2gOf(s); return isSummary(r) && (r.verdict === 'fail' || r.verdict === 'abort'); };
  const sessions = onlyIssues ? allSessions.filter(isIssue) : allSessions;
  const summaries = allSessions.map(v2gOf).filter(isSummary);
  const count = (v: string) => summaries.filter(r => r.verdict === v).length;
  const failSteps = [...new Set(summaries.filter(r => r.verdict === 'fail' && r.badState).map(r => V2G_STATES[r.badState! - 1]?.name))];
  const reached = allSessions.filter(s => s.sum?.reachedCharging).length;
  const interrupted = allSessions.filter(s => s.interrupted).length;

  if (detailId) {
    const row = allSessions.find(s => s.id === detailId);
    const r = v2g[detailId];
    const back = () => setDetail(null);
    if (row) {
      const peers = allSessions
        .filter(s => s.connector === row.connector && isSummary(v2g[s.id]))
        .map(s => ({ id: s.id, startAt: s.startAt, summary: v2g[s.id] as V2gSummary }));
      const why = row.pcap?.purgedAt ? 'purged' : row.pcap?.status && row.pcap.status !== 'ok' ? row.pcap.status : 'no_pcap';
      const pcapNote = isSummary(r) ? null
        : r ? `อ่าน pcap ไม่ได้: ${r.error}`
          : row.pcap?.available ? (v2gLoading ? 'กำลังอ่าน pcap…' : 'ยังไม่ได้อ่าน pcap — กด ↻ รีเฟรช')
            : `session นี้ไม่มี pcap ให้อ่าน (${NO_FILE[why] ?? why}${row.pcap?.reason ? ` · ${row.pcap.reason}` : ''})`;
      return <V2gSessionDetail session={row} summary={isSummary(r) ? r : null} pcapNote={pcapNote} peers={peers} onBack={back} />;
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
        <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '2px 10px', alignSelf: 'flex-start' }} onClick={back}>← กลับไปรายการ session</button>
        <div style={{ color: 'var(--text-muted)' }}>
          {!data ? 'กำลังโหลด…' : `ไม่พบ session ${detailId} ใน ${days} วันล่าสุด — ลองเลือกช่วงเวลาให้ยาวขึ้น`}
        </div>
        {!row && data && (
          <span style={{ display: 'inline-flex', gap: 4 }}>
            {RANGES.map(x => (
              <button key={x} type="button" onClick={() => setDays(x)} aria-pressed={days === x} className="btn btn-secondary btn-sm"
                style={{ fontSize: 11, padding: '2px 8px', ...(days === x ? { background: 'var(--info-bg)', color: 'var(--info-text)' } : {}) }}>{x} วัน</button>
            ))}
          </span>
        )}
      </div>
    );
  }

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
            ['Session', String(allSessions.length)],
            ['ชาร์จได้จริง', `${reached}/${allSessions.length}`],
            ['ถูกตัด (บูตใหม่)', String(interrupted)],
            ['มี pcap ให้โหลด', String(allSessions.filter(s => s.pcap?.available).length)],
          ].map(([k, v]) => (
            <div key={k} className="card" style={{ padding: '8px 10px' }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{v}</div>
              <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{k} · {days} วัน</div>
            </div>
          ))}
        </div>
      )}

      {data && allSessions.length > 0 && (
        <section className="card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
            <strong>V2G จาก pcap</strong>
            <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
              อ่านแล้ว {summaries.length} จาก {allSessions.length} session
              {v2gLoading ? ' · กำลังอ่าน pcap…' : ''}
              {v2gError ? <span style={{ color: 'var(--error-text)' }}> · {v2gError}</span> : null}
            </span>
            <button type="button" onClick={() => setOnlyIssues(v => !v)} aria-pressed={onlyIssues} className="btn btn-secondary btn-sm"
              style={{ fontSize: 11, padding: '2px 8px', marginLeft: 'auto', ...(onlyIssues ? { background: 'var(--info-bg)', color: 'var(--info-text)' } : {}) }}>
              เฉพาะที่มีปัญหา V2G ({allSessions.filter(isIssue).length})
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
            {([
              ['ล้มก่อนจ่ายไฟ', count('fail'), 'var(--error-text)', failSteps.length ? `ค้างที่ ${failSteps.join(', ')}` : 'ไม่ถึง CurrentDemand'],
              ['ตู้ตัดกลางชาร์จ', count('abort'), 'var(--warn-text)', 'ตู้ปิด TCP ก่อน SessionStop'],
              ['จบครบขั้น', count('ok'), 'var(--ok-text)', 'PowerDelivery → SessionStop ครบ'],
              ['pcap ไม่ครบ session', count('partial'), 'var(--text-primary)', 'ไฟล์จบก่อนรถถอดสาย'],
              ['ไม่มีข้อความ V2G / อ่านไม่ได้', count('empty') + count('unknown'), 'var(--text-muted)', 'ไม่มี SDP / TLS / ไม่ใช่ DIN'],
            ] as [string, number, string, string][]).map(([k, n, c, sub]) => (
              <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '6px 8px' }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: n ? c : 'var(--text-muted)' }}>{n}</div>
                <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{k}</div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{sub}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="card" style={{ overflowX: 'auto' }}>
        <h2 className="section-title" style={{ marginTop: 0 }}>Session ชาร์จ</h2>
        {!data && loading && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading…</div>}
        {data && onlyIssues && allSessions.length > 0 && sessions.length === 0 && (
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>ไม่มี session ที่มีปัญหา V2G ใน {days} วันล่าสุด (จาก pcap ที่อ่านแล้ว)</div>
        )}
        {data && allSessions.length === 0 && (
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
          <table style={{ minWidth: 1280, fontSize: 12 }}>
            <thead>
              <tr><th>เริ่ม</th><th>หัว</th><th>เริ่มจาก</th><th>นาน</th><th>สถานะ</th><th>ชาร์จจริง</th><th>SoC</th><th>kW สูงสุด</th><th>จบเพราะ</th><th>ผิดปกติ</th><th>V2G (จาก pcap)</th><th>pcap</th></tr>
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
                return (
                  <Fragment key={s.id}>
                    <tr onClick={() => setDetail(s.id)} style={{ cursor: 'pointer' }} title="กดเพื่อดูรายละเอียด session (ไทม์ไลน์ V2G + ข้อมูลจาก vSECC)">
                      <td style={{ whiteSpace: 'nowrap' }} suppressHydrationWarning>› {fmt(s.startAt)}</td>
                      <td>{s.connector ? `H${s.connector}` : '—'}</td>
                      <td>{s.trigger ? (TRIGGER[s.trigger] ?? s.trigger) : '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{dur(s.durationS)}</td>
                      <td>{stateBadge(s)}</td>
                      <td>{sum.reachedCharging ? <span className="badge badge-ok">ใช่</span> : <span className="badge badge-offline">ไม่</span>}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{sum.socStart != null || sum.socEnd != null ? `${num(sum.socStart, 0)} → ${num(sum.socEnd, 0)}%` : '—'}</td>
                      <td>{num(sum.maxPkW)}</td>
                      <td>{s.endReason ? (END[s.endReason] ?? s.endReason) : s.final ? '—' : ''}</td>
                      <td style={{ color: issues.length ? 'var(--error-text)' : 'var(--text-muted)' }}>{issues.join(' · ') || '—'}</td>
                      <td><V2gCell r={v2gOf(s)} available={s.pcap?.available} loading={v2gLoading} /></td>
                      <td onClick={e => e.stopPropagation()}>
                        <PcapCell href={`/api/logvector/sessions/${encodeURIComponent(s.id)}/pcap`} available={s.pcap?.available} status={s.pcap?.status}
                          purgedAt={s.pcap?.purgedAt} bytes={s.pcap?.bytes} reason={s.pcap?.reason} />
                      </td>
                    </tr>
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
