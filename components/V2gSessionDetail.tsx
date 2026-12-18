'use client';

import { Fragment, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { fmtSec, summarizeV2gPcap, v2gBar, type V2gMessage, type V2gStep, type V2gSummary } from '@/lib/v2gPcap';
import { V2G_STATES } from '@/lib/v2gSession';
import { decodeExi, field, fmtPv, isPhysical, loadV2gExi, pv, unitOf, type ExiDecoded } from '@/lib/v2gExi';

/**
 * Manager Log → one session's V2G timeline (mockup "2 · Session 14:51 หัว 2", picked by the user 2026-12-18):
 * verdict, comparison with the same head, the 15 V2G states, a time bar per phase, the step table, the connection,
 * and every V2GTP message (the pcap is fetched and parsed in the browser with lib/v2gPcap; summary from /api/logvector/v2g).
 * Message values (V, A, ResponseCode, EVSEStatus …) are decoded in the browser with lib/v2gExi (libcbv2g → WebAssembly).
 */

export interface DetailSession {
  id: string;
  connector?: number;
  startAt?: string | null;
  endAt?: string | null;
  durationS?: number;
  endReason?: string | null;
  trigger?: string;
  interrupted?: boolean;
  sum?: {
    reachedCharging?: boolean; failures?: unknown[]; evErrors?: unknown[]; maxPkW?: number | null; socStart?: number | null; socEnd?: number | null;
    evccid?: string | null; standard?: string | null; plugAt?: string | null; authAt?: string | null; remoteStartAt?: string | null; remoteStopAt?: string | null;
    firstCurrentAt?: string | null; remoteToCurrentS?: number | null; chargeS?: number | null; maxI?: number | null; maxIreq?: number | null;
    energyStart?: number | null; energyEnd?: number | null; cpStates?: unknown[]; stalls?: number; emergency?: boolean;
  };
  pcap?: { available?: boolean; bytes?: number; packets?: number; sha256?: string; status?: string; purgedAt?: string };
}
export interface Peer { id: string; startAt?: string | null; summary: V2gSummary }

const TONE: Record<string, { fg: string; bg: string; border: string; title: string }> = {
  fail: { fg: 'var(--error-text)', bg: 'var(--error-bg)', border: 'var(--error-text)', title: 'ล้มก่อนจ่ายไฟ' },
  abort: { fg: 'var(--warn-text)', bg: 'var(--warn-bg)', border: 'var(--warn-text)', title: 'จบไม่ครบขั้น' },
  ok: { fg: 'var(--ok-text)', bg: 'var(--ok-bg)', border: 'var(--ok-text)', title: 'จบครบขั้น' },
  partial: { fg: 'var(--info-text)', bg: 'var(--info-bg)', border: 'var(--info)', title: 'pcap ไม่ครบ session' },
  empty: { fg: 'var(--text-secondary)', bg: 'var(--bg-elevated)', border: 'var(--border)', title: 'ไม่มีข้อความ V2G' },
  unknown: { fg: 'var(--text-secondary)', bg: 'var(--bg-elevated)', border: 'var(--border)', title: 'อ่านไม่ได้' },
};
const CELL = {
  ok: { bg: 'var(--ok-text)', ring: 'var(--ok-text)', fg: 'var(--bg-base)' },
  bad: { bg: 'var(--error-text)', ring: 'var(--error-text)', fg: 'var(--bg-base)' },
  warn: { bg: 'transparent', ring: 'var(--warn-text)', fg: 'var(--warn-text)' },
  skip: { bg: 'transparent', ring: 'var(--border)', fg: 'var(--text-muted)' },
  none: { bg: 'transparent', ring: 'var(--border)', fg: 'var(--text-muted)' },
} as const;

const DATE_FMT: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Bangkok' };
const TIME_FMT: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Bangkok' };
const fmtDate = (v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === '') return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('th-TH', DATE_FMT);
};
const list = (a: unknown[] | undefined) => (a ?? []).map(x => (typeof x === 'string' ? x : JSON.stringify(x)));
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const dur = (st: V2gStep) => st.to - st.from;
const stateName = (n: number | null | undefined) => (n ? V2G_STATES[n - 1]?.name ?? String(n) : '—');

/** The step it got stuck in (fail), else null. */
function stuckStep(s: V2gSummary): V2gStep | null {
  if (s.verdict !== 'fail' || !s.badState) return null;
  return [...s.steps].reverse().find(x => x.state === s.badState) ?? null;
}
const firstStep = (s: V2gSummary, name: string) => s.steps.find(x => x.step === name) ?? null;

/** Plain-Thai explanation of the verdict, from the summary only. */
function explain(s: V2gSummary): string[] {
  const out: string[] = [];
  const st = stuckStep(s);
  if (st) {
    let line = `รถส่ง ${st.step}Req ${st.req} รอบ`;
    if (st.req > 1) line += ` (ทุก ~${fmtSec(dur(st) / (st.req - 1))})`;
    line += st.res > 0 ? ` ตู้ตอบ ${st.res} รอบ${st.maxLatencyMs != null ? ` ภายใน ${st.maxLatencyMs} ms` : ''}` : ' ตู้ไม่ตอบเลย';
    if (st.res >= 4 && st.resVariants === 1) {
      line += ' แต่คำตอบเหมือนเดิมทุก byte';
      if (st.step === 'PreCharge') line += ' แปลว่าแรงดันที่ตู้รายงาน (EVSEPresentVoltage) ไม่ขยับเลย';
    }
    out.push(line);
    const stop = s.steps.find(x => x.step === 'SessionStop');
    if (stop) out.push(`รถส่ง SessionStop ที่ T+${stop.from.toFixed(2)} วิ`);
    else if (s.close) out.push(`${s.close.by === 'evse' ? 'ตู้' : 'รถ'}ปิด TCP (${s.close.how}) ที่ T+${s.close.t.toFixed(2)} วิ`);
    else out.push('ไฟล์ pcap จบระหว่างที่ยังค้างอยู่');
  } else if (s.verdict === 'abort') {
    out.push(`ชาร์จได้ ${fmtSec(s.chargeS)} แล้ว${s.close?.by === 'evse' ? 'ตู้' : 'รถ'}ส่ง TCP ${s.close?.how ?? ''} ที่ T+${s.close?.t.toFixed(2) ?? '—'} วิ ก่อนจบตามขั้น (PowerDelivery stop → SessionStop)`);
    const pd = s.steps.slice(s.steps.map(x => x.step).lastIndexOf('CurrentDemand') + 1).find(x => x.step === 'PowerDelivery');
    if (pd && pd.res === 0) out.push('รถส่ง PowerDeliveryReq ขอหยุด แต่ไม่ได้คำตอบ');
    out.push('ตาม DIN 70121 ตู้ควรแจ้งหยุดผ่าน EVSEStatusCode / EVSENotification ใน CurrentDemandRes แล้วให้รถเป็นฝ่ายสั่งหยุด');
  } else if (s.verdict === 'ok') {
    out.push(`ผ่านครบทุกขั้น ชาร์จ ${fmtSec(s.chargeS)} แล้วจบด้วย PowerDelivery (stop) → SessionStop`);
  } else if (s.verdict === 'partial') {
    out.push(`ไฟล์ pcap จบก่อน session จบ เห็นถึงขั้น ${s.stopState ?? '—'} · ${stateName(s.stopState)}${s.chargeS != null ? ` · ชาร์จ ${fmtSec(s.chargeS)}` : ''}`);
  }
  if (s.detail && s.verdict !== 'fail' && s.verdict !== 'abort') out.push(s.detail);
  const passed: string[] = [];
  if (s.slacMatchS != null) passed.push('SLAC');
  if (s.sdp) passed.push('SDP');
  const setup = s.steps.filter(x => x.state && x.state >= 4 && x.state <= 9);
  if (setup.length) passed.push(`ตั้งค่า ${setup.length} ขั้น`);
  const cc = firstStep(s, 'CableCheck');
  if (cc && !(st && st.step === 'CableCheck')) passed.push(`CableCheck ${fmtSec(dur(cc))}`);
  const pc = firstStep(s, 'PreCharge');
  if (pc && !(st && st.step === 'PreCharge')) passed.push(`PreCharge ${fmtSec(dur(pc))}`);
  if (passed.length) out.push(`ผ่านแล้ว: ${passed.join(' · ')}`);
  return out;
}

// ── time bars ──────────────────────────────────────────────────────────────────────────────────────────
interface Bar { from: number; to: number; color: string; text?: string; thin?: boolean }
interface Lane { name: string; bars: Bar[]; tone?: string; note?: string }

function lanes(s: V2gSummary): Lane[] {
  const ok = 'var(--ok-text)', bad = 'var(--error-text)', warn = 'var(--warn-text)', info = 'var(--info)', dim = 'var(--border)';
  const bs = (st: V2gStep | null | undefined, color: string, text?: string): Bar[] => (st ? [{ from: st.from, to: st.to, color, text }] : []);
  const stuck = stuckStep(s);
  const colorOf = (st: V2gStep) => (stuck === st ? bad : ok);
  const out: Lane[] = [];
  out.push({
    name: 'SLAC (สาย PLC)',
    bars: s.slacMatchS != null ? [{ from: s.slacStartS ?? s.slacMatchS, to: s.slacMatchS, color: ok, text: `match ${s.slacMatchS.toFixed(2)}` }] : [],
  });
  const endConn = s.close?.t ?? (s.steps.length ? s.steps[s.steps.length - 1].to : null);
  out.push({
    name: 'SDP + TCP',
    bars: [
      ...(s.tcpOpenS != null && endConn != null ? [{ from: s.tcpOpenS, to: endConn, color: dim, thin: true }] : []),
      ...(s.sdp ? [{ from: s.sdpReqS ?? s.sdp.t, to: s.sdp.t, color: ok, text: `SDP ${s.sdp.t.toFixed(2)}${s.tcpOpenS != null ? ` · TCP ${s.tcpOpenS.toFixed(2)}${endConn != null ? `–${endConn.toFixed(2)}` : ''}` : ''}` }] : []),
    ],
  });
  const setup = s.steps.filter(x => x.state && x.state >= 4 && x.state <= 9);
  out.push({
    name: 'ตั้งค่า session',
    bars: setup.length ? [{ from: setup[0].from, to: setup[setup.length - 1].to, color: setup.includes(stuck!) ? bad : ok, text: `${setup.length} ขั้น · ${setup[0].from.toFixed(2)}–${setup[setup.length - 1].to.toFixed(2)}` }] : [],
  });
  for (const name of ['CableCheck', 'PreCharge']) {
    const sts = s.steps.filter(x => x.step === name);
    out.push({
      name, tone: sts.some(x => x === stuck) ? bad : undefined,
      bars: sts.flatMap(st => bs(st, colorOf(st), `${st.req} รอบ · ${fmtSec(dur(st))}${st === stuck && st.resVariants === 1 && st.res >= 4 ? ' · คำตอบไม่เปลี่ยน' : ''}`)),
    });
  }
  const cdIdx = s.steps.map(x => x.step).lastIndexOf('CurrentDemand');
  const cd = cdIdx >= 0 ? s.steps[cdIdx] : null;
  const pdStart = s.steps.find(x => x.step === 'PowerDelivery');
  out.push({
    name: 'ชาร์จ (CurrentDemand)',
    bars: cd ? [{ from: pdStart && pdStart.from < cd.from ? pdStart.from : cd.from, to: cd.to, color: ok, text: `${cd.req} รอบ · ${fmtSec(dur(cd))}` }] : [],
  });
  const tail = cdIdx >= 0 ? s.steps.slice(cdIdx + 1) : s.steps.filter(x => x.step === 'SessionStop');
  const endBars: Bar[] = tail.map(st => ({ from: st.from, to: st.to, color: st.req > st.res ? warn : info, text: `${st.step}${st.req > st.res ? ' (ไม่ได้คำตอบ)' : ''}` }));
  if (s.close) endBars.push({ from: s.close.t, to: s.close.t, color: s.verdict === 'abort' ? warn : dim, text: `${s.close.by === 'evse' ? 'ตู้' : 'รถ'} ${s.close.how} ${s.close.t.toFixed(2)}` });
  out.push({ name: 'จบ', tone: s.verdict === 'abort' ? warn : undefined, bars: endBars });
  return out;
}

function ticks(span: number) {
  const steps = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 1200];
  const step = steps.find(x => span / x <= 6) ?? 1800;
  const out: number[] = [];
  for (let t = 0; t <= span + 1e-6; t += step) out.push(t);
  return out;
}

function Timeline({ s }: { s: V2gSummary }) {
  const span = Math.max(s.spanS, 1);
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / span) * 100))}%`;
  const clock = (t: number) => new Date(s.firstTs + t * 1000).toLocaleTimeString('th-TH', TIME_FMT);
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ minWidth: 860, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {lanes(s).map(l => (
          <div key={l.name} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ width: 150, flex: 'none', fontSize: 11, color: l.tone ?? (l.bars.length ? 'var(--text-secondary)' : 'var(--text-muted)'), fontWeight: l.tone ? 700 : 400 }}>{l.name}</div>
            <div style={{ flex: 1, position: 'relative', height: 20, background: 'var(--bg-elevated)', borderRadius: 4 }}>
              {l.bars.map((b, i) => {
                const w = Math.max(((b.to - b.from) / span) * 100, 0.6);
                const wide = w > 12;
                return (
                  <Fragment key={i}>
                    <div title={b.text} style={{ position: 'absolute', left: pct(b.from), width: `${w}%`, top: b.thin ? 14 : 3, height: b.thin ? 3 : 14, background: b.color, borderRadius: 3,
                      display: 'flex', alignItems: 'center', paddingLeft: wide ? 6 : 0, boxSizing: 'border-box', overflow: 'hidden', fontSize: 10, fontWeight: 700, color: 'var(--bg-base)', whiteSpace: 'nowrap' }}>
                      {wide && !b.thin ? b.text : null}
                    </div>
                    {b.text && (!wide || b.thin) && (
                      <span style={{ position: 'absolute', top: 2, fontSize: 10, color: 'var(--text-muted)', whiteSpace: 'nowrap',
                        ...((b.from / span) > 0.7 ? { right: `${100 - (b.from / span) * 100 + 0.8}%` } : { left: `calc(${pct(b.from)} + ${w}% + 6px)` }) }}>
                        {b.text}
                      </span>
                    )}
                  </Fragment>
                );
              })}
            </div>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 10 }}>
          <div style={{ width: 150, flex: 'none' }} />
          <div style={{ flex: 1, position: 'relative', height: 30, borderTop: '1px solid var(--border)' }}>
            {ticks(span).map(t => (
              <span key={t} suppressHydrationWarning style={{ position: 'absolute', left: pct(t), top: 3, fontSize: 10, color: 'var(--text-muted)', transform: t / span > 0.95 ? 'translateX(-100%)' : undefined, lineHeight: 1.3 }}>
                {t}s<br />{clock(t)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── 15 states ──────────────────────────────────────────────────────────────────────────────────────────
function Stepper({ s }: { s: V2gSummary }) {
  const cells = v2gBar(s);
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ minWidth: 980, display: 'grid', gridTemplateColumns: 'repeat(15, minmax(0, 1fr))' }}>
        {V2G_STATES.map((st, i) => {
          const c = cells[i], big = c === 'bad';
          const lineOk = c === 'ok' || c === 'bad';
          return (
            <div key={st.n} title={`${st.n} · ${st.name} — ${st.th}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, position: 'relative' }}>
              <div aria-hidden="true" style={{ position: 'absolute', top: 14, left: 0, right: 0, height: 2, background: lineOk ? 'var(--ok-text)' : 'var(--border)' }} />
              <div style={{ position: 'relative', width: big ? 30 : 26, height: big ? 30 : 26, marginTop: big ? 0 : 2, borderRadius: '50%', boxSizing: 'border-box',
                background: CELL[c].bg === 'transparent' ? 'var(--bg-surface)' : CELL[c].bg, border: `2px solid ${CELL[c].ring}`,
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: CELL[c].fg }}>{st.n}</div>
              <div style={{ fontSize: 10, textAlign: 'center', lineHeight: 1.3, padding: '0 2px', color: c === 'bad' ? 'var(--error-text)' : c === 'warn' ? 'var(--warn-text)' : c === 'ok' ? 'var(--text-secondary)' : 'var(--text-muted)' }}>{st.short}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── step table ─────────────────────────────────────────────────────────────────────────────────────────
export function V2gStepTable({ s }: { s: V2gSummary }) {
  const clock = (t: number) => new Date(s.firstTs + t * 1000).toLocaleTimeString('th-TH', TIME_FMT);
  const stuck = stuckStep(s);
  const pre: [number, string, number | null, number | null, string][] = [
    [1, 'SLAC', s.slacMatchS != null ? (s.slacStartS ?? s.slacMatchS) : null, s.slacStartS != null && s.slacMatchS != null ? s.slacMatchS - s.slacStartS : null,
      s.slacMatchS != null ? `จับคู่สาย PLC สำเร็จ · match T+${s.slacMatchS.toFixed(2)}` : 'ไม่เห็นในไฟล์ (อาจเริ่มก่อนไฟล์)'],
    [2, 'SDP', s.sdp ? (s.sdpReqS ?? s.sdp.t) : null, null,
      s.sdp ? `${s.sdpReqS != null ? `ตอบใน ${Math.round((s.sdp.t - s.sdpReqS) * 1000)} ms · ` : ''}${s.sdp.tls ? 'TLS' : 'ไม่ใช้ TLS'} · พอร์ต ${s.sdp.port}` : 'ไม่เห็นในไฟล์'],
    [3, 'TCP Connection', s.tcpOpenS, s.close && s.tcpOpenS != null ? s.close.t - s.tcpOpenS : null,
      s.tcpOpenS == null ? 'ไม่เห็นในไฟล์' : `${s.tcpSyn ? 'เชื่อมต่อ (SYN)' : 'เห็นกลางทาง ไม่มี SYN'}${s.close ? ` · ${s.close.by === 'evse' ? 'ตู้' : 'รถ'}ปิด (${s.close.how}) T+${s.close.t.toFixed(2)}` : ''}`],
  ];
  return (
    <table style={{ fontSize: 11, minWidth: 820 }}>
      <thead><tr><th>ขั้น</th><th>เวลา</th><th>T+ วิ</th><th>ใช้เวลา</th><th>รอบ (Req/Res)</th><th>ตอบช้าสุด</th><th>หมายเหตุ</th></tr></thead>
      <tbody>
        {pre.map(([n, name, t, d, note]) => (
          <tr key={`pre${n}`} style={t == null ? { color: 'var(--text-muted)' } : undefined}>
            <td>{n} · {name}</td>
            <td suppressHydrationWarning>{t != null ? clock(t) : '—'}</td>
            <td>{t != null ? t.toFixed(2) : '—'}</td>
            <td>{d != null && d >= 0.05 ? fmtSec(d) : '—'}</td>
            <td>—</td><td>—</td>
            <td style={{ color: 'var(--text-secondary)' }}>{note}</td>
          </tr>
        ))}
        {s.steps.map((st, i) => {
          const bad = st === stuck;
          const note = st.res > 1 ? `คำตอบ ${st.resVariants} แบบ${st.resVariants === 1 ? ' (ไม่เปลี่ยนเลย)' : ''}` : st.req > st.res ? 'ไม่ได้คำตอบ' : '';
          return (
            <tr key={i} style={bad ? { color: 'var(--error-text)', background: 'var(--error-bg)' } : undefined}>
              <td style={bad ? { fontWeight: 700 } : undefined}>{st.state ? `${st.state} · ` : ''}{st.step}</td>
              <td suppressHydrationWarning>{clock(st.from)}</td>
              <td>{st.from.toFixed(2)}</td>
              <td>{dur(st) >= 0.05 ? fmtSec(dur(st)) : '—'}</td>
              <td>{st.req}/{st.res}</td>
              <td>{st.maxLatencyMs != null ? `${st.maxLatencyMs} ms` : '—'}</td>
              <td style={{ color: bad ? 'var(--error-text)' : 'var(--text-secondary)' }}>{note}{bad && st.step === 'PreCharge' && st.resVariants === 1 && st.res >= 4 ? ' · แรงดันที่ตู้รายงานไม่เปลี่ยน' : ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ── pcap messages + EXI values (loaded once per page) ─────────────────────────────────────────────────
export interface DecodedMsg extends V2gMessage { d: ExiDecoded | null }

function useV2gMessages(session: DetailSession, enabled: boolean) {
  const [state, setState] = useState<{ msgs: DecodedMsg[] | null; err: string | null; exiErr: string | null }>({ msgs: null, err: null, exiErr: null });
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    const run = async () => {
      try {
        const res = await fetch(`/api/logvector/sessions/${encodeURIComponent(session.id)}/pcap`, { cache: 'no-store', signal: ctrl.signal });
        if (!res.ok) throw new Error(res.status === 410 ? 'ไฟล์ pcap ถูกลบแล้ว' : `HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const start = session.startAt ? new Date(session.startAt).getTime() : null;
        const m = summarizeV2gPcap(bytes, Number.isFinite(start) ? start : null, { messages: true }).messages ?? [];
        let exiErr: string | null = null;
        let decoded: DecodedMsg[];
        try {
          const e = await loadV2gExi();
          decoded = m.map(x => {
            try { const d = decodeExi(e, x.hex, x.name); return { ...x, d: d.error !== undefined ? null : d }; } catch { return { ...x, d: null }; }
          });
        } catch (e) {
          exiErr = e instanceof Error ? e.message : 'โหลดตัวถอด EXI ไม่ได้';
          decoded = m.map(x => ({ ...x, d: null }));
        }
        if (!ctrl.signal.aborted) setState({ msgs: decoded, err: null, exiErr });
      } catch (e) {
        if (!ctrl.signal.aborted) setState({ msgs: null, err: e instanceof Error ? e.message : 'อ่าน pcap ไม่สำเร็จ', exiErr: null });
      }
    };
    void run();
    return () => ctrl.abort();
  }, [enabled, session.id, session.startAt]);
  return state;
}

// ── what the values say ───────────────────────────────────────────────────────────────────────────────
interface Change { t: number; who: 'ev' | 'evse'; what: string; from: string; to: string }
export interface Analysis {
  offered: string[]; schema: number | null; evccid: string | null; evseid: string | null;
  evParams: [string, string][]; evseParams: [string, string][];
  pre: { t: number; target: number | null; present: number | null; soc: number | null }[];
  cd: { t: number; tv: number | null; ta: number | null; pv: number | null; pa: number | null; soc: number | null }[];
  changes: Change[];
  lastCdRes: { t: number; code: string; notif: string } | null;
  failed: { t: number; name: string; rc: string }[];
  decodedCount: number;
}
const str = (x: unknown) => (x === undefined || x === null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x));
const LABEL: Record<string, string> = {
  'DC_EVSEStatus.EVSEStatusCode': 'สถานะตู้ (EVSEStatusCode)', 'DC_EVSEStatus.EVSENotification': 'ตู้แจ้ง (EVSENotification)',
  'DC_EVSEStatus.EVSEIsolationStatus': 'ฉนวน (IsolationStatus)', EVSEProcessing: 'EVSEProcessing', ResponseCode: 'ResponseCode',
  'DC_EVStatus.EVErrorCode': 'รถแจ้ง error', 'DC_EVStatus.EVReady': 'รถพร้อม (EVReady)', ChargingComplete: 'รถว่าชาร์จเสร็จ', BulkChargingComplete: 'Bulk เสร็จ',
};

export function analyse(msgs: DecodedMsg[]): Analysis {
  const out: Analysis = { offered: [], schema: null, evccid: null, evseid: null, evParams: [], evseParams: [], pre: [], cd: [], changes: [], lastCdRes: null, failed: [], decodedCount: 0 };
  const last = new Map<string, string>();
  let pendingReq: DecodedMsg | null = null;
  for (const m of msgs) {
    const d = m.d;
    if (!d) continue;
    out.decodedCount++;
    const n = d.name ?? m.name;
    if (n === 'supportedAppProtocolReq') {
      out.offered = ((field(d, 'AppProtocol') as { ProtocolNamespace?: string; SchemaID?: number }[]) ?? [])
        .map(a => `${(a.ProtocolNamespace ?? '?').replace(/^urn:/, '')} (ID ${a.SchemaID ?? '?'})`);
    }
    if (n === 'supportedAppProtocolRes') out.schema = (field(d, 'SchemaID') as number) ?? null;
    if (n === 'SessionSetupReq') out.evccid = str(field(d, 'EVCCID')) || null;
    if (n === 'SessionSetupRes') out.evseid = str(field(d, 'EVSEID')) || null;
    if (n === 'ChargeParameterDiscoveryReq' && !out.evParams.length) {
      for (const k of ['EVMaximumVoltageLimit', 'EVMaximumCurrentLimit', 'EVMaximumPowerLimit', 'EVEnergyCapacity', 'EVEnergyRequest']) {
        const v = field(d, k); if (v) out.evParams.push([k.replace(/^EV/, ''), fmtPv(v, unitOf(k))]);
      }
      for (const k of ['FullSOC', 'BulkSOC']) { const v = field(d, k); if (v !== undefined) out.evParams.push([k, `${v}%`]); }
      const soc = field(d, 'DC_EVStatus.EVRESSSOC'); if (soc !== undefined) out.evParams.push(['SoC ตอนเริ่ม', `${soc}%`]);
    }
    if (n === 'ChargeParameterDiscoveryRes' && field(d, 'EVSEProcessing') === 'Finished' && !out.evseParams.length) {
      for (const k of ['EVSEMaximumVoltageLimit', 'EVSEMaximumCurrentLimit', 'EVSEMaximumPowerLimit', 'EVSEMinimumVoltageLimit', 'EVSEMinimumCurrentLimit', 'EVSEPeakCurrentRipple']) {
        const v = field(d, k); if (v) out.evseParams.push([k.replace(/^EVSE/, ''), fmtPv(v, unitOf(k))]);
      }
    }
    if (n === 'PreChargeReq') out.pre.push({ t: m.t, target: pv(field(d, 'EVTargetVoltage')), present: null, soc: (field(d, 'DC_EVStatus.EVRESSSOC') as number) ?? null });
    if (n === 'PreChargeRes' && out.pre.length && out.pre[out.pre.length - 1].present === null) out.pre[out.pre.length - 1].present = pv(field(d, 'EVSEPresentVoltage'));
    if (n === 'CurrentDemandReq') pendingReq = m;
    if (n === 'CurrentDemandRes') {
      const rq = pendingReq?.d;
      out.cd.push({ t: m.t, tv: pv(field(rq, 'EVTargetVoltage')), ta: pv(field(rq, 'EVTargetCurrent')), pv: pv(field(d, 'EVSEPresentVoltage')), pa: pv(field(d, 'EVSEPresentCurrent')),
        soc: (field(rq, 'DC_EVStatus.EVRESSSOC') as number) ?? null });
      out.lastCdRes = { t: m.t, code: str(field(d, 'DC_EVSEStatus.EVSEStatusCode')), notif: str(field(d, 'DC_EVSEStatus.EVSENotification')) };
      pendingReq = null;
    }
    const rc = field(d, 'ResponseCode');
    if (typeof rc === 'string' && !rc.startsWith('OK') && out.failed.length < 20) out.failed.push({ t: m.t, name: n, rc });
    const keys = m.dir === 'evse'
      ? ['DC_EVSEStatus.EVSEStatusCode', 'DC_EVSEStatus.EVSENotification', 'DC_EVSEStatus.EVSEIsolationStatus', 'EVSEProcessing']
      : ['DC_EVStatus.EVErrorCode', 'DC_EVStatus.EVReady', 'ChargingComplete', 'BulkChargingComplete'];
    for (const k of keys) {
      const v = field(d, k);
      if (v === undefined) continue;
      const id = `${m.dir}:${k}${k === 'EVSEProcessing' ? `:${n}` : ''}`;
      const sv = str(v), prev = last.get(id);
      if (prev !== sv) {
        if (out.changes.length < 80) out.changes.push({ t: m.t, who: m.dir, what: `${LABEL[k] ?? k}${k === 'EVSEProcessing' ? ` (${n.replace(/Res$/, '')})` : ''}`, from: prev ?? '', to: sv });
        last.set(id, sv);
      }
    }
  }
  return out;
}

const range = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  if (!v.length) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  return lo === hi ? `${+lo.toFixed(2)}` : `${+lo.toFixed(2)}–${+hi.toFixed(2)}`;
};

/** Extra lines for the verdict card, from the decoded values. */
export function exiFacts(s: V2gSummary, a: Analysis): string[] {
  const out: string[] = [];
  const stuck = stuckStep(s);
  if (stuck?.step === 'PreCharge' && a.pre.length) {
    const tgt = range(a.pre.map(x => x.target)), pres = range(a.pre.map(x => x.present));
    out.push(`ค่าในข้อความ: รถขอแรงดัน ${tgt ?? '—'} V แต่ตู้รายงาน ${pres ?? '—'} V ตลอด ${a.pre.length} รอบ`);
  }
  if (stuck?.step === 'CableCheck') {
    const iso = a.changes.filter(c => c.what.startsWith('ฉนวน')).map(c => c.to).join(' → ');
    const proc = a.changes.filter(c => c.what.includes('CableCheck')).map(c => c.to).join(' → ');
    out.push(`ค่าในข้อความ: CableCheck EVSEProcessing ${proc || '—'} · ฉนวน ${iso || '—'}`);
  }
  if (s.verdict === 'abort' && a.lastCdRes) {
    const quiet = a.lastCdRes.code === 'EVSE_Ready' && a.lastCdRes.notif === 'None';
    out.push(`CurrentDemandRes สุดท้ายก่อนตัด (T+${a.lastCdRes.t.toFixed(2)}): ${a.lastCdRes.code} · ${a.lastCdRes.notif}${quiet ? ' — ตู้ไม่ได้แจ้งหยุดในข้อความเลยก่อนตัด TCP' : ''}`);
  }
  if (a.cd.length) {
    let best = a.cd[0];
    for (const x of a.cd) if ((x.pa ?? 0) * (x.pv ?? 0) > (best.pa ?? 0) * (best.pv ?? 0)) best = x;
    const kw = best.pa != null && best.pv != null ? ` (${+(best.pa * best.pv / 1000).toFixed(1)} kW)` : '';
    const soc = a.cd.map(x => x.soc).filter((x): x is number => x !== null);
    out.push(`ระหว่างชาร์จ: สูงสุด ${best.pa ?? '—'} A ที่ ${best.pv ?? '—'} V${kw}${soc.length ? ` · SoC ${soc[0]} → ${soc[soc.length - 1]}%` : ''}`);
  }
  if (a.failed.length) out.push(`ตู้ตอบไม่ผ่าน: ${a.failed.slice(0, 3).map(f => `${f.name} ${f.rc} (T+${f.t.toFixed(2)})`).join(' · ')}`);
  return out;
}

// ── small line chart (one unit per chart, never two y-axes) ─────────────────────────────────────────────
interface Series { name: string; color: string; pts: [number, number][] }
function LineChart({ title, unit, series, height = 150, width = 600, compact = false }: { title: string; unit: string; series: Series[]; height?: number; width?: number; compact?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const all = series.flatMap(s => s.pts);
  if (!all.length) return null;
  const W = width, H = height, L = 44, R = 10, T = 10, B = 22;
  const x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0]));
  let y0 = Math.min(0, ...all.map(p => p[1])), y1 = Math.max(...all.map(p => p[1]));
  if (y1 === y0) y1 = y0 + 1;
  y1 *= 1.08; y0 = y0 < 0 ? y0 * 1.08 : 0;
  const X = (x: number) => L + ((x - x0) / Math.max(x1 - x0, 1e-9)) * (W - L - R);
  const Y = (y: number) => T + (1 - (y - y0) / (y1 - y0)) * (H - T - B);
  const yt = [0, 0.25, 0.5, 0.75, 1].map(f => y0 + f * (y1 - y0));
  const xs = [...new Set(all.map(p => p[0]))].sort((a, b) => a - b);
  const hx = hover !== null ? xs[hover] : null;
  const near = (s: Series) => (hx === null ? null : s.pts.reduce<[number, number] | null>((b, p) => (!b || Math.abs(p[0] - hx) < Math.abs(b[0] - hx) ? p : b), null));
  const onMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = x0 + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (x1 - x0);
    let bi = 0; for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[bi] - x)) bi = i;
    setHover(bi);
  };
  return (
    <figure style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, ...(compact ? { maxWidth: width, width: '100%' } : {}) }}>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
        <span style={{ fontWeight: compact ? 400 : 700, color: compact ? 'var(--text-secondary)' : undefined }}>{title}</span>
        <span style={{ display: 'flex', gap: 10, color: 'var(--text-secondary)' }}>
          {series.map(s => <span key={s.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><span style={{ width: 12, height: 2, background: s.color, display: 'inline-block' }} />{s.name}</span>)}
        </span>
      </figcaption>
      <div style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${title}: ${series.map(s => s.name).join(', ')}`}
          onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: 'block', cursor: 'crosshair' }}>
          {yt.map((v, i) => (
            <g key={i}>
              <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="var(--border-subtle)" strokeWidth={1} />
              <text x={L - 6} y={Y(v) + 3} textAnchor="end" fontSize={10} fill="var(--text-muted)">{+v.toFixed(v < 10 ? 1 : 0)}</text>
            </g>
          ))}
          <text x={L} y={H - 6} fontSize={10} fill="var(--text-muted)">T+{x0.toFixed(1)} วิ</text>
          <text x={W - R} y={H - 6} fontSize={10} fill="var(--text-muted)" textAnchor="end">T+{x1.toFixed(1)} วิ</text>
          <text x={4} y={T + 4} fontSize={10} fill="var(--text-muted)">{unit}</text>
          {series.map(s => (
            <polyline key={s.name} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
              points={s.pts.map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ')} />
          ))}
          {hx !== null && <line x1={X(hx)} x2={X(hx)} y1={T} y2={H - B} stroke="var(--text-muted)" strokeWidth={1} strokeDasharray="3 3" />}
          {hx !== null && series.map(s => { const p = near(s); return p ? <circle key={s.name} cx={X(p[0])} cy={Y(p[1])} r={4} fill={s.color} stroke="var(--bg-surface)" strokeWidth={2} /> : null; })}
        </svg>
        {hx !== null && (
          <div style={{ position: 'absolute', top: 4, left: X(hx) / W > 0.6 ? undefined : `calc(${(X(hx) / W) * 100}% + 10px)`, right: X(hx) / W > 0.6 ? `calc(${100 - (X(hx) / W) * 100}% + 10px)` : undefined,
            background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px', fontSize: 11, pointerEvents: 'none', whiteSpace: 'nowrap' }}>
            <div style={{ color: 'var(--text-muted)' }}>T+{hx.toFixed(2)} วิ</div>
            {series.map(s => { const p = near(s); return <div key={s.name}><span style={{ display: 'inline-block', width: 8, height: 2, background: s.color, marginRight: 4, verticalAlign: 'middle' }} />{s.name}: <b>{p ? `${+p[1].toFixed(2)} ${unit}` : '—'}</b></div>; })}
          </div>
        )}
      </div>
    </figure>
  );
}

/** One chart, several stacked bands sharing the time axis and one crosshair (each band keeps its own unit). */
interface Band { title: string; unit: string; series: Series[] }
function StackedChart({ bands, bandH = 110 }: { bands: Band[]; bandH?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const all = bands.flatMap(b => b.series.flatMap(s => s.pts));
  if (!all.length) return null;
  const W = 1000, L = 52, R = 12, GAP = 26, TOP = 18, B = 22;
  const H = TOP + bands.length * bandH + (bands.length - 1) * GAP + B;
  const x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0]));
  const X = (x: number) => L + ((x - x0) / Math.max(x1 - x0, 1e-9)) * (W - L - R);
  const xs = [...new Set(all.map(p => p[0]))].sort((a, b) => a - b);
  const hx = hover !== null ? xs[hover] : null;
  const near = (sr: Series) => (hx === null ? null : sr.pts.reduce<[number, number] | null>((b, p) => (!b || Math.abs(p[0] - hx) < Math.abs(b[0] - hx) ? p : b), null));
  const scales = bands.map((b, i) => {
    const v = b.series.flatMap(sr => sr.pts.map(p => p[1]));
    const lo = Math.min(0, ...v);
    let hi = Math.max(...v);
    if (hi === lo) hi = lo + 1;
    hi *= 1.08;
    const top = TOP + i * (bandH + GAP);
    return { lo, hi, top, Y: (y: number) => top + (1 - (y - lo) / (hi - lo)) * bandH };
  });
  const onMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = x0 + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (x1 - x0);
    let bi = 0; for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[bi] - x)) bi = i;
    setHover(bi);
  };
  const legend = [...new Map(bands.flatMap(b => b.series).map(sr => [sr.color + sr.name, sr])).values()];
  return (
    <figure style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
        <span style={{ fontWeight: 700 }}>ระหว่างการชาร์จ (CurrentDemand)</span>
        <span style={{ display: 'flex', gap: 10, color: 'var(--text-secondary)' }}>
          {legend.map(sr => <span key={sr.color + sr.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><span style={{ width: 12, height: 2, background: sr.color, display: 'inline-block' }} />{sr.name}</span>)}
        </span>
      </figcaption>
      <div style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`ระหว่างการชาร์จ: ${bands.map(b => b.title).join(', ')}`}
          onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: 'block', cursor: 'crosshair' }}>
          {bands.map((b, i) => {
            const sc = scales[i];
            return (
              <g key={b.title}>
                <text x={L} y={sc.top - 6} fontSize={11} fontWeight={700} fill="var(--text-secondary)">{b.title}</text>
                {[0, 0.5, 1].map(f => {
                  const v = sc.lo + f * (sc.hi - sc.lo);
                  return (
                    <g key={f}>
                      <line x1={L} x2={W - R} y1={sc.Y(v)} y2={sc.Y(v)} stroke="var(--border-subtle)" strokeWidth={1} />
                      <text x={L - 6} y={sc.Y(v) + 3} textAnchor="end" fontSize={10} fill="var(--text-muted)">{+v.toFixed(v < 10 ? 1 : 0)}</text>
                    </g>
                  );
                })}
                <text x={4} y={sc.top + 10} fontSize={10} fill="var(--text-muted)">{b.unit}</text>
                {b.series.map(sr => (
                  <polyline key={sr.name} fill="none" stroke={sr.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
                    points={sr.pts.map(p => `${X(p[0]).toFixed(1)},${sc.Y(p[1]).toFixed(1)}`).join(' ')} />
                ))}
                {hx !== null && b.series.map(sr => { const p = near(sr); return p ? <circle key={sr.name} cx={X(p[0])} cy={sc.Y(p[1])} r={4} fill={sr.color} stroke="var(--bg-surface)" strokeWidth={2} /> : null; })}
              </g>
            );
          })}
          <text x={L} y={H - 6} fontSize={10} fill="var(--text-muted)">T+{x0.toFixed(1)} วิ</text>
          <text x={W - R} y={H - 6} fontSize={10} fill="var(--text-muted)" textAnchor="end">T+{x1.toFixed(1)} วิ</text>
          {hx !== null && <line x1={X(hx)} x2={X(hx)} y1={TOP} y2={H - B} stroke="var(--text-muted)" strokeWidth={1} strokeDasharray="3 3" />}
        </svg>
        {hx !== null && (
          <div style={{ position: 'absolute', top: 4, left: X(hx) / W > 0.6 ? undefined : `calc(${(X(hx) / W) * 100}% + 10px)`, right: X(hx) / W > 0.6 ? `calc(${100 - (X(hx) / W) * 100}% + 10px)` : undefined,
            background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, padding: '6px 10px', fontSize: 11, pointerEvents: 'none', whiteSpace: 'nowrap' }}>
            <div style={{ color: 'var(--text-muted)', marginBottom: 2 }}>T+{hx.toFixed(2)} วิ</div>
            {bands.map(b => (
              <div key={b.title}>
                <span style={{ color: 'var(--text-muted)' }}>{b.title.split(' ·')[0]}:</span>{' '}
                {b.series.map((sr, i) => { const p = near(sr); return <span key={sr.name}>{i ? ' / ' : ''}<span style={{ display: 'inline-block', width: 8, height: 2, background: sr.color, marginRight: 3, verticalAlign: 'middle' }} /><b>{p ? `${+p[1].toFixed(2)}` : '—'}</b></span>; })}
                {' '}{b.unit}
              </div>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

/**
 * Everything in one plot (user 2026-12-18 14:49): V on the left axis, A on the right axis, SoC and kWh on their own
 * 0…max scale, named with their value at the line end. Solid = EVSE (what it delivered), dashed = EV (what it asked).
 * Real values with units are in the crosshair tooltip.
 */
interface OSeries { name: string; color: string; dash?: boolean; unit: string; axis: 'V' | 'A' | 'own'; pts: [number, number][]; end?: string }
function OverlayChart({ series: allSeries, height = 300 }: { series: OSeries[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const toggle = (name: string) => setHidden(prev => { const n = new Set(prev); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  const series = allSeries.filter(s => !hidden.has(s.name));
  const all = allSeries.flatMap(s => s.pts);
  if (!all.length) return null;
  const hasV = series.some(s => s.axis === 'V'), hasA = series.some(s => s.axis === 'A');
  const W = 1000, H = height, L = 52, R = 110, T = 12, B = 24;
  const x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0]));
  const X = (x: number) => L + ((x - x0) / Math.max(x1 - x0, 1e-9)) * (W - L - R);
  const scaleOf = (vals: number[]) => { let hi = Math.max(1e-9, ...vals); hi *= 1.08; return { hi, Y: (y: number) => T + (1 - y / hi) * (H - T - B) }; };
  const sV = scaleOf(series.filter(s => s.axis === 'V').flatMap(s => s.pts.map(p => p[1])));
  const sA = scaleOf(series.filter(s => s.axis === 'A').flatMap(s => s.pts.map(p => p[1])));
  const own = new Map(series.filter(s => s.axis === 'own').map(s => [s.name, s.unit === '%' ? { hi: 100, Y: (y: number) => T + (1 - y / 100) * (H - T - B) } : scaleOf(s.pts.map(p => p[1]))]));
  const yOf = (s: OSeries) => (s.axis === 'V' ? sV.Y : s.axis === 'A' ? sA.Y : own.get(s.name)!.Y);
  const xs = [...new Set(all.map(p => p[0]))].sort((a, b) => a - b);
  const hx = hover !== null ? xs[hover] : null;
  const near = (sr: OSeries) => (hx === null ? null : sr.pts.reduce<[number, number] | null>((b, p) => (!b || Math.abs(p[0] - hx) < Math.abs(b[0] - hx) ? p : b), null));
  const onMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = x0 + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * (x1 - x0);
    let bi = 0; for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[bi] - x)) bi = i;
    setHover(bi);
  };
  const vColor = series.find(s => s.axis === 'V')?.color, aColor = series.find(s => s.axis === 'A')?.color;
  // end labels, nudged apart vertically
  const ends = series.filter(s => s.end && s.pts.length).map(s => ({ s, y: yOf(s)(s.pts[s.pts.length - 1][1]) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  return (
    <figure style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
        <span style={{ fontWeight: 700 }}>ระหว่างการชาร์จ (CurrentDemand)</span>
        <span role="group" aria-label="เลือกเส้นที่จะแสดง" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', color: 'var(--text-secondary)' }}>
          {allSeries.map(sr => (
            <label key={sr.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', opacity: hidden.has(sr.name) ? 0.55 : 1 }}>
              <input type="checkbox" checked={!hidden.has(sr.name)} onChange={() => toggle(sr.name)} style={{ margin: 0, accentColor: sr.color }} />
              <svg width="16" height="4" aria-hidden="true"><line x1="0" x2="16" y1="2" y2="2" stroke={sr.color} strokeWidth="2" strokeDasharray={sr.dash ? '4 3' : undefined} /></svg>{sr.name}
            </label>
          ))}
          {hidden.size > 0 && <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 10, padding: '0 6px' }} onClick={() => setHidden(new Set())}>แสดงทั้งหมด</button>}
        </span>
      </figcaption>
      <div style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`ระหว่างการชาร์จ: ${series.map(s => s.name).join(', ')}`}
          onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: 'block', cursor: 'crosshair' }}>
          {[0, 0.25, 0.5, 0.75, 1].map(f => {
            const y = T + (1 - f) * (H - T - B);
            return (
              <g key={f}>
                <line x1={L} x2={W - R} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth={1} />
                {hasV && <text x={L - 6} y={y + 3} textAnchor="end" fontSize={10} fill={vColor ?? 'var(--text-muted)'}>{Math.round((f * sV.hi))}</text>}
                {hasA && <text x={W - R + 6} y={y + 3} fontSize={10} fill={aColor ?? 'var(--text-muted)'}>{Math.round(f * sA.hi)}</text>}
              </g>
            );
          })}
          {hasV && <text x={4} y={T + 4} fontSize={10} fill={vColor}>V</text>}
          {hasA && <text x={W - R + 34} y={T + 4} fontSize={10} fill={aColor}>A</text>}
          {!series.length && <text x={(L + W - R) / 2} y={(T + H - B) / 2} textAnchor="middle" fontSize={12} fill="var(--text-muted)">ติ๊กเลือกข้อมูลที่จะดูด้านบน</text>}
          {series.map(sr => (
            <polyline key={sr.name} fill="none" stroke={sr.color} strokeWidth={2} strokeDasharray={sr.dash ? '6 4' : undefined} strokeLinejoin="round" strokeLinecap="round"
              points={sr.pts.map(p => `${X(p[0]).toFixed(1)},${yOf(sr)(p[1]).toFixed(1)}`).join(' ')} />
          ))}
          {ends.map(({ s: sr, y }) => (
            <text key={sr.name} x={W - R + 62} y={y + 3} fontSize={10} fill="var(--text-secondary)">{sr.end}</text>
          ))}
          <text x={L} y={H - 7} fontSize={10} fill="var(--text-muted)">T+{x0.toFixed(1)} วิ</text>
          <text x={W - R} y={H - 7} fontSize={10} fill="var(--text-muted)" textAnchor="end">T+{x1.toFixed(1)} วิ</text>
          {hx !== null && <line x1={X(hx)} x2={X(hx)} y1={T} y2={H - B} stroke="var(--text-muted)" strokeWidth={1} strokeDasharray="3 3" />}
          {hx !== null && series.map(sr => { const p = near(sr); return p ? <circle key={sr.name} cx={X(p[0])} cy={yOf(sr)(p[1])} r={4} fill={sr.color} stroke="var(--bg-surface)" strokeWidth={2} /> : null; })}
        </svg>
        {hx !== null && (
          <div style={{ position: 'absolute', top: 4, left: X(hx) / W > 0.55 ? undefined : `calc(${(X(hx) / W) * 100}% + 10px)`, right: X(hx) / W > 0.55 ? `calc(${100 - (X(hx) / W) * 100}% + 10px)` : undefined,
            background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, padding: '6px 10px', fontSize: 11, pointerEvents: 'none', whiteSpace: 'nowrap' }}>
            <div style={{ color: 'var(--text-muted)', marginBottom: 2 }}>T+{hx.toFixed(2)} วิ</div>
            {series.map(sr => { const p = near(sr); return (
              <div key={sr.name}><svg width="14" height="4" aria-hidden="true" style={{ marginRight: 4 }}><line x1="0" x2="14" y1="2" y2="2" stroke={sr.color} strokeWidth="2" strokeDasharray={sr.dash ? '4 3' : undefined} /></svg>
                {sr.name}: <b>{p ? `${+p[1].toFixed(2)} ${sr.unit}` : '—'}</b></div>
            ); })}
          </div>
        )}
      </div>
    </figure>
  );
}

const C_V = 'var(--v2g-c1)', C_A = 'var(--v2g-c2)', C_SOC = 'var(--v2g-c3)', C_KWH = 'var(--v2g-c4)';

/** Overlay (default) or stacked bands, switchable. */
function ChargingChart({ overlay, stacked }: { overlay: ReactNode; stacked: ReactNode }) {
  const [mode, setMode] = useState<'overlay' | 'stacked'>('overlay');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ display: 'inline-flex', gap: 4, alignSelf: 'flex-end' }}>
        {([['overlay', 'รวมกราฟเดียว'], ['stacked', 'แยกชั้น']] as const).map(([m, label]) => (
          <button key={m} type="button" onClick={() => setMode(m)} aria-pressed={mode === m} className="btn btn-secondary btn-sm"
            style={{ fontSize: 10, padding: '1px 8px', ...(mode === m ? { background: 'var(--info-bg)', color: 'var(--info-text)' } : {}) }}>{label}</button>
        ))}
      </span>
      {mode === 'overlay' ? overlay : stacked}
      {mode === 'overlay' && <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>แกนซ้าย = V · แกนขวา = A · SoC และ kWh ใช้สเกลของตัวเอง (ค่าจริงดูที่ป้ายปลายเส้นหรือเลื่อนเมาส์) · เส้นทึบ = ตู้จ่ายจริง · เส้นประ = รถขอ</div>}
    </div>
  );
}

const EV_COLOR = 'var(--v2g-ev)', EVSE_COLOR = 'var(--v2g-evse)';
const pts = (rows: { t: number }[], f: (r: never) => number | null) =>
  rows.map(r => [r.t, f(r as never)] as [number, number | null]).filter((p): p is [number, number] => p[1] !== null);

function ExiCard({ a, s }: { a: Analysis; s: V2gSummary }) {
  const stuck = stuckStep(s);
  const kvs = (rows: [string, string][]) => rows.map(([k, v]) => (
    <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--border-subtle)', padding: '2px 0' }}>
      <span style={{ color: 'var(--text-muted)' }}>{k}</span><span>{v}</span>
    </div>
  ));
  return (
    <section className="card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <h2 className="section-title" style={{ margin: 0 }}>ค่าในข้อความ V2G</h2>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>ถอด EXI ด้วย libcbv2g (EVerest) · {a.decodedCount} ข้อความ</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, fontSize: 11 }}>
        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>รถ</div>
          {kvs([
            ['มาตรฐานที่รถเสนอ', a.offered.join(', ') || '—'],
            ['EVCCID', a.evccid ?? '—'],
            ...a.evParams,
          ])}
        </div>
        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>ตู้</div>
          {kvs([
            ['ตกลงใช้', a.schema !== null ? (a.offered.find(x => x.endsWith(`(ID ${a.schema})`)) ?? `SchemaID ${a.schema}`) : '—'],
            ['EVSEID', a.evseid ?? '—'],
            ...a.evseParams,
          ])}
        </div>
      </div>

      {a.pre.length > 0 && (
        <LineChart width={1000} height={300} title={`PreCharge · ${a.pre.length} รอบ${stuck?.step === 'PreCharge' ? ' (ค้าง)' : ''}`} unit="V" series={[
          { name: 'รถขอ', color: EV_COLOR, pts: pts(a.pre, (r: Analysis['pre'][number]) => r.target) },
          { name: 'ตู้รายงาน', color: EVSE_COLOR, pts: pts(a.pre, (r: Analysis['pre'][number]) => r.present) },
        ]} />
      )}
      {a.cd.length > 1 && (() => {
        // energy = ∫ V×A dt over the CurrentDemand answers (DIN DC has no meter reading in the messages)
        const kwh: [number, number][] = [];
        let e = 0;
        for (let i = 0; i < a.cd.length; i++) {
          const c = a.cd[i], p = a.cd[i - 1];
          if (p && c.pv != null && c.pa != null && p.pv != null && p.pa != null) e += ((c.pv * c.pa + p.pv * p.pa) / 2) * (c.t - p.t) / 3_600_000;
          kwh.push([c.t, Math.round(e * 1000) / 1000]);
        }
        const soc = pts(a.cd, (r: Analysis['cd'][number]) => r.soc);
        const pv_ = pts(a.cd, (r: Analysis['cd'][number]) => r.pv), tv_ = pts(a.cd, (r: Analysis['cd'][number]) => r.tv);
        const pa_ = pts(a.cd, (r: Analysis['cd'][number]) => r.pa), ta_ = pts(a.cd, (r: Analysis['cd'][number]) => r.ta);
        const last = (x: [number, number][]) => (x.length ? x[x.length - 1][1] : null);
        return (
          <ChargingChart stacked={
            <StackedChart bands={[
            { title: 'แรงดัน', unit: 'V', series: [
              { name: 'รถ (ค่าที่ขอ / SoC ที่แจ้ง)', color: EV_COLOR, pts: pts(a.cd, (r: Analysis['cd'][number]) => r.tv) },
              { name: 'ตู้ (ค่าที่จ่ายจริง)', color: EVSE_COLOR, pts: pts(a.cd, (r: Analysis['cd'][number]) => r.pv) },
            ] },
            { title: 'กระแส', unit: 'A', series: [
              { name: 'รถ (ค่าที่ขอ / SoC ที่แจ้ง)', color: EV_COLOR, pts: pts(a.cd, (r: Analysis['cd'][number]) => r.ta) },
              { name: 'ตู้ (ค่าที่จ่ายจริง)', color: EVSE_COLOR, pts: pts(a.cd, (r: Analysis['cd'][number]) => r.pa) },
            ] },
            ...(soc.length > 1 ? [{ title: `SoC (รถแจ้ง) · ${soc[0][1]} → ${soc[soc.length - 1][1]}%`, unit: '%', series: [{ name: 'รถ (ค่าที่ขอ / SoC ที่แจ้ง)', color: EV_COLOR, pts: soc }] }] : []),
            { title: `พลังงานที่จ่าย · ${+e.toFixed(2)} kWh (คำนวณจาก V×A ของตู้)`, unit: 'kWh', series: [{ name: 'ตู้ (ค่าที่จ่ายจริง)', color: EVSE_COLOR, pts: kwh }] },
          ]} />
          } overlay={
            <OverlayChart series={[
              { name: 'แรงดัน ตู้จ่าย', color: C_V, unit: 'V', axis: 'V', pts: pv_, end: `${last(pv_) ?? '—'} V` },
              { name: 'แรงดัน รถขอ', color: C_V, dash: true, unit: 'V', axis: 'V', pts: tv_ },
              { name: 'กระแส ตู้จ่าย', color: C_A, unit: 'A', axis: 'A', pts: pa_, end: `${last(pa_) ?? '—'} A` },
              { name: 'กระแส รถขอ', color: C_A, dash: true, unit: 'A', axis: 'A', pts: ta_ },
              ...(soc.length > 1 ? [{ name: 'SoC', color: C_SOC, unit: '%', axis: 'own' as const, pts: soc, end: `SoC ${soc[soc.length - 1][1]}%` }] : []),
              { name: 'kWh สะสม', color: C_KWH, unit: 'kWh', axis: 'own', pts: kwh, end: `${+e.toFixed(2)} kWh` },
            ]} />
          } />
        );
      })()}

      {a.changes.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>สถานะที่เปลี่ยน</div>
          <table style={{ fontSize: 11, minWidth: 560 }}>
            <thead><tr><th>T+ วิ</th><th>ฝั่ง</th><th>ค่า</th><th>จาก → เป็น</th></tr></thead>
            <tbody>
              {a.changes.map((c, i) => {
                const bad = /Shutdown|Malfunction|Fault|StopCharging|FAILED|Invalid|Warning/.test(c.to) && !(c.from === '' && c.to === 'Invalid');
                return (
                  <tr key={i} style={bad ? { color: 'var(--warn-text)' } : undefined}>
                    <td>{c.t.toFixed(2)}</td>
                    <td style={{ color: c.who === 'ev' ? EV_COLOR : EVSE_COLOR }}>{c.who === 'ev' ? 'รถ' : 'ตู้'}</td>
                    <td>{c.what}</td>
                    <td>{c.from ? <>{c.from} → <b>{c.to}</b></> : <>เริ่ม <b>{c.to}</b></>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ── message list ───────────────────────────────────────────────────────────────────────────────────────
interface Run { key: number; step: string; msgs: DecodedMsg[] }
function runs(msgs: DecodedMsg[]): Run[] {
  const out: Run[] = [];
  for (const m of msgs) {
    const step = m.name.replace(/(Req|Res)$/, '');
    const last = out[out.length - 1];
    if (last && last.step === step) last.msgs.push(m);
    else out.push({ key: out.length, step, msgs: [m] });
  }
  return out;
}
const SHOW_EACH = 40;

/** Decoded fields as nested rows. */
function Fields({ obj, depth = 0 }: { obj: Record<string, unknown>; depth?: number }) {
  return (
    <>
      {Object.entries(obj).map(([k, v]) => {
        if (isPhysical(v)) return <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingLeft: depth * 10 }}><span style={{ color: 'var(--text-muted)' }}>{k}</span><b>{fmtPv(v, unitOf(k))}</b></div>;
        if (Array.isArray(v)) return <div key={k} style={{ paddingLeft: depth * 10 }}><span style={{ color: 'var(--text-muted)' }}>{k}</span>{v.map((x, i) => <div key={i} style={{ borderLeft: '1px solid var(--border)', marginLeft: 4 }}>{x && typeof x === 'object' ? <Fields obj={x as Record<string, unknown>} depth={depth + 1} /> : String(x)}</div>)}</div>;
        if (v && typeof v === 'object') return <div key={k} style={{ paddingLeft: depth * 10 }}><div style={{ color: 'var(--text-muted)' }}>{k}</div><Fields obj={v as Record<string, unknown>} depth={depth + 1} /></div>;
        const bad = typeof v === 'string' && /FAILED|Shutdown|Malfunction|Fault|StopCharging/.test(v);
        return <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingLeft: depth * 10 }}><span style={{ color: 'var(--text-muted)' }}>{k}</span><span style={{ color: bad ? 'var(--warn-text)' : undefined, overflowWrap: 'anywhere', textAlign: 'right' }}>{String(v)}</span></div>;
      })}
    </>
  );
}

/** One-line value hint in the list (voltages/currents of the message). */
function hint(m: DecodedMsg): string {
  const f = m.d?.fields;
  if (!f) return '';
  const parts: string[] = [];
  for (const k of ['EVTargetVoltage', 'EVTargetCurrent', 'EVSEPresentVoltage', 'EVSEPresentCurrent']) if (f[k]) parts.push(fmtPv(f[k], unitOf(k)));
  const st = (f.DC_EVSEStatus as Record<string, unknown> | undefined)?.EVSEStatusCode;
  if (st && st !== 'EVSE_Ready') parts.push(String(st));
  if (typeof f.EVSEProcessing === 'string') parts.push(f.EVSEProcessing);
  if (typeof f.ResponseCode === 'string' && !f.ResponseCode.startsWith('OK')) parts.push(f.ResponseCode);
  return parts.join(' · ');
}

function Messages({ data, summary }: { data: { msgs: DecodedMsg[] | null; err: string | null; exiErr: string | null }; summary: V2gSummary }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [picked, setPicked] = useState<DecodedMsg | null>(null);
  const rs = useMemo(() => (data.msgs ? runs(data.msgs) : []), [data.msgs]);
  const stuck = stuckStep(summary);
  if (data.err) return <div style={{ fontSize: 12, color: 'var(--error-text)' }}>อ่าน pcap ไม่สำเร็จ: {data.err}</div>;
  if (!data.msgs) return <div style={{ fontSize: 12, color: 'var(--info-text)' }}>กำลังโหลดและอ่าน pcap…</div>;
  const msgs = data.msgs;
  const sel = picked ?? msgs.find(x => stuck && x.name === `${stuck.step}Res`) ?? msgs[0] ?? null;

  const toggle = (k: number) => setOpen(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const row = (m: DecodedMsg, i: number, prev?: DecodedMsg) => {
    const isSel = sel === m;
    const isBad = !!stuck && m.name.startsWith(stuck.step);
    const lat = m.dir === 'evse' && prev && prev.dir === 'ev' ? `${Math.round((m.t - prev.t) * 1000)} ms` : '';
    return (
      <tr key={i} onClick={() => setPicked(m)} style={{ cursor: 'pointer', background: isSel ? 'var(--info-bg)' : isBad ? 'var(--error-bg)' : undefined }}>
        <td>{m.t.toFixed(3)}</td>
        <td style={{ color: m.dir === 'ev' ? EV_COLOR : EVSE_COLOR }}>{m.dir === 'ev' ? 'รถ → ตู้' : 'ตู้ → รถ'}</td>
        <td style={{ color: isBad ? 'var(--error-text)' : undefined }}>{m.name}</td>
        <td style={{ color: 'var(--text-secondary)' }}>{hint(m)}</td>
        <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{lat}</td>
      </tr>
    );
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
      <div style={{ flex: '999 1 600px', minWidth: 0, overflowX: 'auto', maxHeight: 520, overflowY: 'auto' }}>
        <table style={{ fontSize: 11, minWidth: 620 }}>
          <thead><tr><th>T+ วิ</th><th>ทิศ</th><th>ข้อความ</th><th>ค่า</th><th style={{ textAlign: 'right' }}>ตอบใน</th></tr></thead>
          <tbody>
            {rs.map(r => {
              const reqs = r.msgs.filter(m => m.dir === 'ev'), ress = r.msgs.filter(m => m.dir === 'evse');
              if (reqs.length <= 2) return r.msgs.map((m, i) => row(m, r.key * 100000 + i, r.msgs[i - 1]));
              const variants = new Set(ress.map(m => m.hex)).size;
              const isOpen = open.has(r.key);
              const shown = isOpen ? (r.msgs.length > SHOW_EACH * 2 ? [...r.msgs.slice(0, SHOW_EACH), null, ...r.msgs.slice(-SHOW_EACH)] : r.msgs) : [];
              return (
                <Fragment key={r.key}>
                  <tr onClick={() => toggle(r.key)} style={{ cursor: 'pointer', background: stuck?.step === r.step ? 'var(--error-bg)' : 'var(--bg-elevated)' }} title="กดเพื่อดูทีละรอบ">
                    <td>{r.msgs[0].t.toFixed(3)}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{isOpen ? '▾' : '▸'} {reqs.length} รอบ</td>
                    <td style={{ color: stuck?.step === r.step ? 'var(--error-text)' : undefined }}>
                      {r.step}Req/Res ×{reqs.length} · {fmtSec(r.msgs[r.msgs.length - 1].t - r.msgs[0].t)}
                      {ress.length > 1 ? ` · คำตอบ ${variants === 1 ? 'เหมือนกันทุกรอบ' : `${variants} แบบ`}` : ''}
                      {ress.length < reqs.length ? ` · ไม่ตอบ ${reqs.length - ress.length} รอบ` : ''}
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>{[hint(reqs[reqs.length - 1]), hint(ress[ress.length - 1] ?? reqs[0])].filter(Boolean).join(' / ')} <span style={{ color: 'var(--text-muted)' }}>(รอบสุดท้าย)</span></td>
                    <td />
                  </tr>
                  {shown.map((m, i) => m ? row(m, r.key * 100000 + i, shown[i - 1] ?? undefined)
                    : <tr key={`gap${r.key}`}><td colSpan={5} style={{ color: 'var(--text-muted)', textAlign: 'center' }}>… อีก {r.msgs.length - SHOW_EACH * 2} ข้อความ …</td></tr>)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="card" style={{ flex: '1 1 320px', minWidth: 0, padding: '10px 12px', fontSize: 11, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {sel ? (
          <>
            <div style={{ color: 'var(--text-muted)' }}>ข้อความที่เลือก · T+{sel.t.toFixed(3)} · {sel.dir === 'ev' ? 'รถ → ตู้' : 'ตู้ → รถ'}</div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{sel.name} <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>· {sel.len} B · {summary.standard ?? '—'}</span></div>
            {sel.d?.fields ? <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}><Fields obj={sel.d.fields} /></div>
              : <div style={{ color: 'var(--warn-text)' }}>{data.exiErr ?? 'ถอดข้อความนี้ไม่ได้'}</div>}
            {sel.d?.SessionID ? <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={{ color: 'var(--text-muted)' }}>SessionID</span><span>{sel.d.SessionID.toUpperCase()}</span></div> : null}
            <details>
              <summary style={{ cursor: 'pointer', color: 'var(--text-muted)' }}>byte ดิบ (EXI)</summary>
              <div style={{ wordBreak: 'break-all', background: 'var(--bg-elevated)', borderRadius: 4, padding: '6px 8px', marginTop: 4 }}>{sel.hex}</div>
            </details>
          </>
        ) : <span style={{ color: 'var(--text-muted)' }}>ไม่มีข้อความ V2G</span>}
      </div>
    </div>
  );
}

// ── vSECC session log (not from the pcap) ─────────────────────────────────────────────────────────────
const TRIGGER: Record<string, string> = { plug: 'เสียบสาย', remote_start: 'RemoteStart', midway: 'ต่อหลังบูต' };
const END: Record<string, string> = { unplug: 'ถอดสาย', no_plug_timeout: 'ไม่เสียบสาย (หมดเวลา)', max_duration: 'เกินเวลาสูงสุด' };
const n1 = (v: number | null | undefined, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d).replace(/\.0+$/, '') : '—');
const ms = (v: string | null | undefined) => { if (!v) return NaN; const t = new Date(v).getTime(); return Number.isFinite(t) ? t : NaN; };

function VseccCard({ session }: { session: DetailSession }) {
  const sum = session.sum ?? {};
  const t0 = ms(session.startAt);
  const all: [string, string | null | undefined][] = [
    ['เสียบสาย', sum.plugAt], ['Authorize', sum.authAt], ['RemoteStart', sum.remoteStartAt],
    ['กระแสไหลครั้งแรก', sum.firstCurrentAt], ['RemoteStop', sum.remoteStopAt], ['จบ session', session.endAt],
  ];
  const events = all.map(([k, v]) => ({ k, t: ms(v) })).filter(e => Number.isFinite(e.t)).sort((a, b) => a.t - b.t);
  const missing = all.filter(([, v]) => !Number.isFinite(ms(v))).map(([k]) => k);
  const cp = (sum.cpStates ?? []).map(x => (typeof x === 'string' ? x.replace(/^state_/, '') : JSON.stringify(x)));
  const nums: [string, string, string?][] = [
    ['เวลาชาร์จ', fmtSec(sum.chargeS)],
    ['RemoteStart → มีกระแส', sum.remoteToCurrentS != null ? fmtSec(sum.remoteToCurrentS) : '—'],
    ['กระแสสูงสุด / ที่รถขอ', `${n1(sum.maxI)} / ${n1(sum.maxIreq)} A`],
    ['kW สูงสุด', n1(sum.maxPkW)],
    ['SoC', sum.socStart != null || sum.socEnd != null ? `${n1(sum.socStart, 0)} → ${n1(sum.socEnd, 0)}%` : '—'],
    ['พลังงาน เริ่ม → จบ', `${n1(sum.energyStart, 2)} → ${n1(sum.energyEnd, 2)}`],
    ['CP state', cp.length ? cp.join(' → ') : '—'],
    ['เริ่มจาก / จบเพราะ', `${session.trigger ? (TRIGGER[session.trigger] ?? session.trigger) : '—'} / ${session.endReason ? (END[session.endReason] ?? session.endReason) : '—'}`],
    ['stall / E-stop', `${sum.stalls ?? 0} / ${sum.emergency ? 'มี' : 'ไม่มี'}`, sum.emergency || sum.stalls ? 'var(--warn-text)' : undefined],
  ];
  if (session.interrupted) nums.push(['ถูกตัด', 'สถานีบูตใหม่ขณะ session ยังไม่จบ', 'var(--warn-text)']);
  return (
    <section className="card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <h2 className="section-title" style={{ margin: 0 }}>ข้อมูลจาก vSECC (session log)</h2>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>บันทึกโดยตู้ ไม่ได้มาจาก pcap · มีครบแม้ pcap ไม่ครบหรือถูกลบแล้ว</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'stretch', gap: 6 }}>
        {events.map((e, i) => (
          <Fragment key={e.k}>
            {i > 0 && <span aria-hidden="true" style={{ alignSelf: 'center', color: 'var(--text-muted)' }}>→</span>}
            <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '5px 9px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 96 }}>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{e.k}</span>
              <span style={{ fontSize: 12, fontWeight: 700 }} suppressHydrationWarning>{new Date(e.t).toLocaleTimeString('th-TH', TIME_FMT)}</span>
              {Number.isFinite(t0) && <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>+{fmtSec(Math.max(0, (e.t - t0) / 1000))}</span>}
            </div>
          </Fragment>
        ))}
        {!events.length && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>ไม่มีเวลาเหตุการณ์ใน session log</span>}
      </div>
      {missing.length > 0 && events.length > 0 && <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>ไม่มีใน log: {missing.join(', ')}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '6px 18px', fontSize: 11 }}>
        {nums.map(([k, v, c]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--border-subtle)', paddingBottom: 4 }}>
            <span style={{ color: 'var(--text-muted)' }}>{k}</span><span style={{ color: c, textAlign: 'right', overflowWrap: 'anywhere' }}>{v}</span>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>พลังงานใช้หน่วยตามที่ vSECC ส่งมา</div>
    </section>
  );
}

// ── page ───────────────────────────────────────────────────────────────────────────────────────────────
export default function V2gSessionDetail({ session, summary: s, pcapNote, peers, onBack }: {
  session: DetailSession; summary: V2gSummary | null; pcapNote?: string | null; peers: Peer[]; onBack: () => void;
}) {
  const sum = session.sum ?? {};
  const failures = list(sum.failures);
  const evErrors = list(sum.evErrors).filter(x => !/NO_ERROR/.test(x));
  const hasPcap = !!s && !!session.pcap?.available;
  const msgData = useV2gMessages(session, hasPcap);
  const analysis = useMemo(() => (msgData.msgs ? analyse(msgData.msgs) : null), [msgData.msgs]);
  const facts = s && analysis ? exiFacts(s, analysis) : [];

  const kv = (k: string, v: ReactNode, color?: string) => (
    <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ color: 'var(--text-muted)' }}>{k}</span><span style={{ color, textAlign: 'right', overflowWrap: 'anywhere' }}>{v}</span>
    </div>
  );

  const connection = (
    <section className="card" style={{ flex: '1 1 280px', minWidth: 0, padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 }}>
      <h2 className="section-title" style={{ marginTop: 0 }}>การเชื่อมต่อ</h2>
      {kv('มาตรฐาน', s?.standard ?? sum.standard ?? '—')}
      {kv('TLS', s?.sdp ? (s.sdp.tls ? 'ใช้ (อ่านข้อความไม่ได้)' : 'ไม่ใช้ (อ่านได้ทั้งหมด)') : '—')}
      {kv('พอร์ตตู้ (SDP)', s?.sdp?.port ?? '—')}
      {kv('ใครปิด TCP ก่อน', s?.close ? `${s.close.by === 'evse' ? 'ตู้' : 'รถ'} (${s.close.how}) T+${s.close.t.toFixed(2)}` : '—', s?.verdict === 'abort' ? 'var(--warn-text)' : undefined)}
      {kv('EVCCID', sum.evccid || '—')}
      <div style={{ height: 1, background: 'var(--border)', margin: '2px 0' }} />
      {kv('vSECC failures', failures.join(', ') || '—', failures.length ? 'var(--error-text)' : undefined)}
      {kv('EV errors', evErrors.join(', ') || '—', evErrors.length ? 'var(--warn-text)' : undefined)}
      <div style={{ height: 1, background: 'var(--border)', margin: '2px 0' }} />
      {kv('ไฟล์', `${session.pcap?.bytes != null ? `${Math.round(session.pcap.bytes / 1024)} KB · ` : ''}${s ? `${s.packets} แพ็กเก็ต` : (session.pcap?.status ?? '—')}`)}
      {kv('sha256', session.pcap?.sha256 ? `${session.pcap.sha256.slice(0, 16)}…` : '—')}
      {session.pcap?.available
        ? <a href={`/api/logvector/sessions/${encodeURIComponent(session.id)}/pcap`} className="btn btn-secondary btn-sm" style={{ fontSize: 11, textAlign: 'center', marginTop: 4 }} download>⬇ ดาวน์โหลด pcap (เปิดใน Wireshark)</a>
        : <span style={{ color: 'var(--text-muted)' }}>ไฟล์ pcap ไม่มีแล้ว</span>}
    </section>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
      {/* series colours for the charts (validated pair per theme) */}
      <style>{':root{--v2g-ev:#4493f8;--v2g-evse:#db6d28;--v2g-c1:#338ced;--v2g-c2:#e76624;--v2g-c3:#00a888;--v2g-c4:#d28e05}:root[data-theme="light"]{--v2g-ev:#0969da;--v2g-evse:#bc4c00;--v2g-c1:#257de0;--v2g-c2:#f47230;--v2g-c3:#00b894;--v2g-c4:#f2a600}'}</style>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '2px 10px' }} onClick={onBack}>← กลับไปรายการ session</button>
        <span style={{ fontSize: 15, fontWeight: 700 }} suppressHydrationWarning>Session {fmtDate(session.startAt)} · H{session.connector ?? '—'}</span>
        <span className="badge badge-offline">{s?.standard ?? sum.standard ?? '—'}{s ? ` · ${s.sdp ? (s.sdp.tls ? 'TLS' : 'ไม่ใช้ TLS') : 'ไม่เห็น SDP'}` : ''}</span>
        {sum.reachedCharging ? <span className="badge badge-ok">ชาร์จได้{sum.maxPkW != null ? ` · สูงสุด ${sum.maxPkW} kW` : ''}</span> : <span className="badge badge-error">ไม่ได้ชาร์จ</span>}
        <span className="badge badge-offline">จบ: {session.endReason ? (END[session.endReason] ?? session.endReason) : '—'} · {fmtSec(session.durationS)}</span>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{session.id}</span>
      </div>

      {s ? <PcapSummary s={s} peers={peers} sessionId={session.id} failures={failures} evErrors={evErrors} facts={facts} /> : (
        <section className="card" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-muted)' }}>ผลจาก pcap</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-secondary)' }}>{pcapNote ?? 'ยังไม่มีผลจาก pcap'}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>ไม่มีไทม์ไลน์ V2G ของ session นี้ — ข้อมูลจาก vSECC ด้านล่างยังดูได้ครบ</div>
          {(failures.length > 0 || evErrors.length > 0) && (
            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              vSECC บันทึก: {failures.length ? <span style={{ color: 'var(--error-text)' }}>{failures.join(', ')}</span> : null}
              {evErrors.length ? <> · EV error <span style={{ color: 'var(--warn-text)' }}>{evErrors.join(', ')}</span></> : null}
            </div>
          )}
        </section>
      )}

      <VseccCard session={session} />

      {s && (
        <>
          <section className="card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <h2 className="section-title" style={{ margin: 0 }}>V2G Communication · จาก pcap</h2>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>แบบเดียวกับการ์ดในแท็บ PLC แต่ทุกขั้นมาจากข้อความจริง ไม่พลาดขั้นสั้น</span>
            </div>
            <Stepper s={s} />
            {stuckStep(s) && <div style={{ fontSize: 11, color: 'var(--error-text)' }}>ค้างที่ {s.badState} · {stuckStep(s)!.step} — {V2G_STATES[(s.badState ?? 1) - 1]?.th}</div>}
          </section>

          <section className="card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <h2 className="section-title" style={{ margin: 0 }}>ไทม์ไลน์ใน pcap</h2>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }} suppressHydrationWarning>T+0 = {new Date(s.firstTs).toLocaleTimeString('th-TH', TIME_FMT)} (แพ็กเก็ตแรก) · ไฟล์ยาว {fmtSec(s.spanS)} · {s.packets} แพ็กเก็ต</span>
            </div>
            <Timeline s={s} />
            {s.sessionsInFile > 1 && <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>ในไฟล์มี {s.sessionsInFile} V2G session — ไทม์ไลน์นี้คืออันที่ {s.picked + 1} (อันที่เริ่มหลังเสียบสาย)</div>}
          </section>
          {hasPcap && (analysis && analysis.decodedCount > 0 ? <ExiCard a={analysis} s={s} /> : (
            <section className="card" style={{ padding: '10px 14px', fontSize: 12, color: msgData.err || msgData.exiErr ? 'var(--warn-text)' : 'var(--info-text)' }}>
              {msgData.err ? `อ่าน pcap ไม่สำเร็จ: ${msgData.err}` : msgData.exiErr ? `ถอดค่าในข้อความไม่ได้: ${msgData.exiErr}` : msgData.msgs ? 'ถอดค่าในข้อความไม่ได้ (ไม่ใช่ DIN 70121?)' : 'กำลังโหลด pcap และถอดค่าในข้อความ…'}
            </section>
          ))}
        </>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' }}>
        {s && (
          <section className="card" style={{ flex: '999 1 640px', minWidth: 0, padding: '10px 14px', overflowX: 'auto' }}>
            <h2 className="section-title" style={{ marginTop: 0 }}>ทีละขั้น</h2>
            <V2gStepTable s={s} />
          </section>
        )}
        {connection}
      </div>

      {s && (
        <section className="card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 className="section-title" style={{ margin: 0 }}>ข้อความ V2G <span style={{ fontSize: 10, fontWeight: 400, color: 'var(--text-muted)' }}>· รอบที่ซ้ำย่อเป็นแถวเดียว กดเพื่อดูทีละรอบ · กดข้อความเพื่อดูทุกค่า</span></h2>
          {hasPcap ? <Messages data={msgData} summary={s} />
            : <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>ไฟล์ pcap ของ session นี้ไม่มีแล้ว (เก็บ 14 วัน) — ดูข้อความทีละตัวไม่ได้ แต่สรุปด้านบนยังอยู่</div>}
        </section>
      )}

      <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>pcap มี MAC ของรถ — อย่าส่งต่อภายนอก · อ่านด้วย lib/v2gPcap + ถอด EXI ด้วย libcbv2g ของ EVerest (Apache-2.0, public/v2g)</div>
    </div>
  );
}

/** Verdict + comparison with the same head (only when the pcap was read). */
function PcapSummary({ s, peers, sessionId, failures, evErrors, facts }: { s: V2gSummary; peers: Peer[]; sessionId: string; failures: string[]; evErrors: string[]; facts: string[] }) {
  const tone = TONE[s.verdict] ?? TONE.unknown;
  const stuck = stuckStep(s);
  const clock = (t: number) => new Date(s.firstTs + t * 1000).toLocaleTimeString('th-TH', TIME_FMT);
  const sameHead = peers.filter(p => p.id !== sessionId);
  const passedPeer = stuck ? sameHead.find(p => p.summary.verdict !== 'fail' && p.summary.steps.some(x => x.step === stuck.step)) : null;
  const peerStep = passedPeer && stuck ? passedPeer.summary.steps.find(x => x.step === stuck.step)! : null;
  const med = (name: string) => median(sameHead.map(p => firstStep(p.summary, name)).filter((x): x is V2gStep => !!x && x.res > 0).map(dur));
  const kv = (k: string, v: ReactNode, color?: string) => (
    <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ color: 'var(--text-muted)' }}>{k}</span><span style={{ color, textAlign: 'right' }}>{v}</span>
    </div>
  );
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
      <section style={{ flex: '999 1 560px', minWidth: 0, background: tone.bg, border: `1px solid ${tone.border}`, borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color: tone.fg }}>สรุปจาก pcap · {tone.title}</div>
        <div style={{ fontSize: 16, fontWeight: 700, color: tone.fg }}>{s.label}</div>
        {explain(s).map((l, i) => <div key={i} style={{ fontSize: 12, lineHeight: 1.6, color: i === 0 ? 'var(--text-primary)' : 'var(--text-secondary)' }}>{l}</div>)}
        {facts.map((l, i) => <div key={`f${i}`} style={{ fontSize: 12, lineHeight: 1.6, color: i === 0 ? tone.fg : 'var(--text-primary)', fontWeight: i === 0 ? 700 : 400 }}>{l}</div>)}
        {(failures.length > 0 || evErrors.length > 0) && (
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            vSECC บันทึก: {failures.length ? <span style={{ color: 'var(--error-text)' }}>{failures.join(', ')}</span> : null}
            {evErrors.length ? <> · EV error <span style={{ color: 'var(--warn-text)' }}>{evErrors.join(', ')}</span></> : null}
          </div>
        )}
      </section>

      <section className="card" style={{ flex: '1 1 340px', minWidth: 0, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
        {stuck ? (
          <>
            <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-muted)' }}>
              เทียบกับหัวเดียวกันตอนผ่านขั้น {stuck.step}{passedPeer ? <span suppressHydrationWarning> ({fmtDate(passedPeer.startAt)})</span> : ''}
            </div>
            {peerStep ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                {([['ตอนผ่าน', peerStep, 'var(--ok-text)'], ['รอบนี้', stuck, 'var(--error-text)']] as [string, V2gStep, string][]).map(([k, x, c]) => (
                  <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{k}</div>
                    <div style={{ fontSize: 18, fontWeight: 700, color: c }}>{fmtSec(dur(x))}</div>
                    <div style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{x.req} รอบ · คำตอบ {x.resVariants} แบบ</div>
                  </div>
                ))}
              </div>
            ) : <div style={{ color: 'var(--text-muted)' }}>ยังไม่มี session ของหัวนี้ (ในช่วงที่เลือก) ที่ผ่านขั้น {stuck.step} ให้เทียบ</div>}
            <div style={{ color: 'var(--text-secondary)', fontSize: 11 }} suppressHydrationWarning>
              ดูต่อในแท็บ PLC / Fault ช่วง {clock(stuck.from)}–{clock(stuck.to)}
            </div>
          </>
        ) : (
          <>
            <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-muted)' }}>เวลาแต่ละขั้นเทียบค่ากลางของหัวนี้ ({sameHead.length} session อื่น)</div>
            {['CableCheck', 'PreCharge'].map(name => {
              const st = firstStep(s, name), m = med(name);
              return kv(name, <>{st ? fmtSec(dur(st)) : '—'} <span style={{ color: 'var(--text-muted)' }}>· ปกติ {m != null ? fmtSec(m) : '—'}</span></>,
                st && m != null && dur(st) > m * 2 + 2 ? 'var(--warn-text)' : undefined);
            })}
            {kv('ชาร์จ (CurrentDemand)', fmtSec(s.chargeS))}
          </>
        )}
      </section>
    </div>
  );
}
