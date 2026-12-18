'use client';

import { Fragment, useCallback, useEffect, useState, type CSSProperties } from 'react';
import { thaiDuration, type OcppOfflineResponse, type OfflineEventView, type OfflinePeriod } from '@/lib/ocppOffline';

/**
 * Station page — tab "OCPP Log": periods when the cabinet was cut off from the CSMS, from the `event` messages
 * the cabinet publishes on OCPP/<seg>/log while offline (lib/ocppOffline.ts, stored by server/modules/ocppLog.ts).
 * List of periods, then the selected one: when / why / what the heads did, a timeline and every event.
 * Data: GET /api/ocpp-offline/<stationId>?days=N, refreshed every 60 s while the page is visible.
 */

const RANGES = [1, 7, 30, 90] as const;
const MAX_ROWS = 500;

const TZ = 'Asia/Bangkok';
const fmtDT = (v: string | null | undefined) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: TZ });
};
const fmtT = (v: string | null | undefined) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: TZ });
};
const kwh = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)} kWh` : '—');
const ms = (v: string | null | undefined) => (v ? new Date(v).getTime() : NaN);

/** OCPP connector status → bar colour (CSS variables, so the light theme works too). */
function statusColor(s: string): string {
  if (s === 'Available') return 'var(--ok)';
  if (s === 'Charging') return 'var(--warn)';
  if (s === 'Faulted') return 'var(--error)';
  if (s === 'Preparing' || s === 'Finishing' || s.startsWith('Suspended') || s === 'Reserved') return 'var(--info)';
  return 'var(--offline)';
}

const EVENT: Record<string, { label: string; color: string }> = {
  offlineStart: { label: 'หลุด', color: 'var(--warn-text)' },
  offlineError: { label: 'ต่อไม่ได้', color: 'var(--error-text)' },
  status:       { label: 'สถานะหัว', color: 'var(--info-text)' },
  meter:        { label: 'มิเตอร์', color: 'var(--text-secondary)' },
  card:         { label: 'แตะบัตร', color: 'var(--warn-text)' },
  button:       { label: 'กดปุ่ม', color: 'var(--warn-text)' },
  local:        { label: 'ผลบัตร / จอ', color: 'var(--warn-text)' },
  offlineEnd:   { label: 'กลับมา', color: 'var(--ok-text)' },
};
const evLabel = (e: string) => EVENT[e]?.label ?? e;
const evColor = (e: string) => EVENT[e]?.color ?? 'var(--text-secondary)';

function periodBadges(p: OfflinePeriod) {
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {p.ongoing && <span className="badge badge-error">หลุดอยู่ตอนนี้</span>}
      {p.endKind === 'open' && !p.ongoing && <span className="badge badge-offline" title="ไม่ได้รับ offlineEnd และตู้ไม่ได้ส่ง event มาเกิน 5 นาที">ไม่เห็นตอนจบ</span>}
      {p.endKind === 'restart' && <span className="badge badge-warn" title="มี offlineStart ใหม่ก่อนจะต่อกลับได้ = ตู้ restart ระหว่างหลุด">ตู้ restart</span>}
      {!p.startKnown && <span className="badge badge-offline" title="ไม่ได้รับ offlineStart (backend อาจไม่ได้ทำงานตอนนั้น)">ไม่เห็นตอนเริ่ม</span>}
      {p.buffered
        ? <span className="badge badge-info" title="เน็ตตู้หลุดด้วย ข้อความถูกเก็บบนตู้แล้วส่งตามมาทีหลัง">ย้อนหลัง</span>
        : <span className="badge badge-ok" title="เน็ตตู้ยังดี หลุดเฉพาะ CSMS ข้อความมาสด">สด</span>}
    </span>
  );
}

function headSummary(p: OfflinePeriod) {
  if (p.connectors.length === 0) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {p.connectors.map(c => (
        <span key={c.connectorId} style={{ whiteSpace: 'nowrap' }}>
          <span style={{ color: 'var(--text-muted)' }}>H{c.connectorId}</span>{' '}
          {c.statusBefore ?? '?'} → {c.statusNow ?? (p.endKind === 'offlineEnd' ? '?' : '…')}
          {c.energyKWh !== null && <span style={{ color: 'var(--warn-text)' }}> · {kwh(c.energyKWh)}</span>}
        </span>
      ))}
    </span>
  );
}

/** Timeline: CSMS lane + one lane per head, events as dots on their lane. */
function Timeline({ p, now }: { p: OfflinePeriod; now: string }) {
  const lastEv = p.events[p.events.length - 1]?.at ?? p.start;
  const endAt = p.end ?? (p.ongoing ? now : lastEv);
  const startMs = ms(p.start);
  const endMs = ms(endAt);
  const lead = Number.isFinite(ms(p.lastCsmsMessage)) ? Math.min(startMs, ms(p.lastCsmsMessage)) : startMs;
  const span0 = Math.max(endMs - lead, 1000);
  const pad = Math.max(30_000, span0 * 0.08);
  const t0 = lead - pad;
  const t1 = endMs + (p.ongoing ? 0 : pad);
  const pct = (t: number) => `${(((t - t0) / (t1 - t0)) * 100).toFixed(3)}%`;
  const w = (a: number, b: number) => `${Math.max(0, ((b - a) / (t1 - t0)) * 100).toFixed(3)}%`;
  const ticks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
  const laneEvents = (cid: number | null) => p.events.filter(e => (cid === null ? e.connectorId === null : e.connectorId === cid));

  const lane: CSSProperties = { position: 'relative', height: 26, borderRadius: 4, background: 'var(--bg-elevated)', overflow: 'hidden' };
  const seg: CSSProperties = { position: 'absolute', top: 0, bottom: 0, color: 'var(--bg-base)', fontWeight: 600, fontSize: 10, lineHeight: '15px', paddingLeft: 6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', boxSizing: 'border-box', borderRight: '1px solid var(--bg-card)' };
  const dot = (e: OfflineEventView, i: number) => (
    <span key={i} title={`${fmtT(e.at)} · ${evLabel(e.event)}${e.text ? ` · ${e.text}` : ''}`}
      style={{ position: 'absolute', left: pct(ms(e.at)), top: 16, width: 7, height: 7, marginLeft: -3.5, borderRadius: '50%', background: 'var(--text-primary)', border: '1px solid var(--bg-card)', zIndex: 1 }} />
  );

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '56px minmax(0, 1fr)', gap: '8px 10px', alignItems: 'center', fontSize: 11 }}>
      <span style={{ color: 'var(--text-muted)' }}>CSMS</span>
      <div style={{ ...lane, background: 'var(--ok)' }}>
        <div style={{ ...seg, left: pct(startMs), width: w(startMs, endMs), background: 'var(--warn)' }}>
          หลุด {thaiDuration((endMs - startMs) / 1000)}{p.attempts !== null ? ` · ลองต่อ ${p.attempts} ครั้ง` : ''}
        </div>
        {Number.isFinite(ms(p.lastCsmsMessage)) && (
          <span title={`ได้ข้อความจาก CSMS ครั้งสุดท้าย ${fmtT(p.lastCsmsMessage)}`}
            style={{ position: 'absolute', left: pct(ms(p.lastCsmsMessage)), top: -2, bottom: -2, width: 2, background: 'var(--text-primary)' }} />
        )}
        {laneEvents(null).filter(e => e.event !== 'offlineStart' && e.event !== 'offlineEnd').map(dot)}
      </div>
      {p.connectors.map(c => (
        <Fragment key={c.connectorId}>
          <span style={{ color: 'var(--text-muted)' }}>หัว {c.connectorId}</span>
          <div style={lane}>
            {c.segments.map((s, i) => (
              <div key={i} title={`${s.status} ${fmtT(s.from)} – ${fmtT(s.to)}`}
                style={{ ...seg, left: pct(ms(s.from)), width: w(ms(s.from), ms(s.to)), background: statusColor(s.status) }}>
                {s.status}
              </div>
            ))}
            {laneEvents(c.connectorId).map(dot)}
          </div>
        </Fragment>
      ))}
      <span />
      <div style={{ position: 'relative', height: 14, color: 'var(--text-muted)', fontFamily: 'var(--font-geist-mono), monospace' }}>
        {ticks.map((t, i) => (
          <span key={i} style={{ position: 'absolute', left: pct(t), transform: i === 0 ? 'none' : i === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)', whiteSpace: 'nowrap' }}>
            {fmtT(new Date(t).toISOString())}
          </span>
        ))}
      </div>
    </div>
  );
}

function PeriodDetail({ p, now }: { p: OfflinePeriod; now: string }) {
  const rows = p.events.slice(0, MAX_ROWS);
  const box: CSSProperties = { background: 'var(--bg-elevated)', borderRadius: 6, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 };
  const label: CSSProperties = { fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' };
  return (
    <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 className="section-title" style={{ margin: 0 }} suppressHydrationWarning>
          หลุดจาก CSMS {fmtDT(p.start)} → {p.end ? fmtT(p.end) : p.ongoing ? 'ตอนนี้' : '?'}
        </h2>
        {periodBadges(p)}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
        <div style={box}>
          <span style={label}>เวลา</span>
          <span style={{ fontWeight: 700, fontSize: 14 }} suppressHydrationWarning>{fmtT(p.start)} → {p.end ? fmtT(p.end) : p.ongoing ? 'ยังหลุดอยู่' : '?'}</span>
          <span>นาน {thaiDuration(p.durationSeconds ?? (p.ongoing ? (ms(now) - ms(p.start)) / 1000 : null))}</span>
          <span style={{ color: 'var(--text-secondary)' }} suppressHydrationWarning>
            ได้ข้อความจาก CSMS ครั้งสุดท้าย {p.lastCsmsMessage ? fmtT(p.lastCsmsMessage) : '—'}
            {p.lastCsmsMessage && <span style={{ color: 'var(--text-muted)' }}> (ใกล้เวลาหลุดจริงกว่าเวลาที่ตู้รู้ตัว)</span>}
          </span>
        </div>
        <div style={box}>
          <span style={label}>สาเหตุ</span>
          <span style={{ color: 'var(--error-text)', fontFamily: 'var(--font-geist-mono), monospace', overflowWrap: 'anywhere' }}>{p.reason ?? '—'}</span>
          <span>{p.attempts !== null ? `ลองต่อไม่ได้ ${p.attempts} ครั้ง` : 'จำนวนครั้งที่ลองต่อ: —'}</span>
          {p.reasonChanges.map((r, i) => (
            <span key={i} style={{ color: 'var(--text-secondary)', overflowWrap: 'anywhere' }} suppressHydrationWarning>
              {fmtT(r.at)} สาเหตุเปลี่ยน{r.attempt !== null ? ` (ครั้งที่ ${r.attempt})` : ''}: {r.reason ?? '—'}
            </span>
          ))}
        </div>
        <div style={box}>
          <span style={label}>หัวชาร์จระหว่างหลุด</span>
          {p.connectors.length === 0 && <span style={{ color: 'var(--text-muted)' }}>ไม่มีข้อมูลหัว</span>}
          {p.connectors.map(c => (
            <span key={c.connectorId}>
              <span style={{ color: 'var(--text-muted)' }}>H{c.connectorId}</span> {c.statusBefore ?? '?'} → {c.statusNow ?? (p.endKind === 'offlineEnd' ? '?' : '…')}
              {c.transactionId !== null && <span style={{ color: 'var(--text-muted)' }}> · txn {c.transactionId}</span>}
              {c.energyKWh !== null && (
                <span style={{ color: 'var(--warn-text)', fontWeight: 600 }} title={c.energySource === 'meter' ? 'นับจากค่ามิเตอร์แรกถึงค่าสุดท้ายที่อ่านได้ตอนหลุด' : 'จาก offlineEnd ของตู้ (อาจขาดช่วงหัวท้ายราว 1 นาที)'}>
                  {' '}· จ่ายไฟ {kwh(c.energyKWh)}
                </span>
              )}
            </span>
          ))}
          {(p.cards > 0 || p.buttons > 0 || p.locals > 0) && (
            <span style={{ color: 'var(--warn-text)' }}>
              {[p.cards ? `แตะบัตร ${p.cards} ครั้ง` : '', p.buttons ? `กดปุ่ม ${p.buttons} ครั้ง` : '', p.locals ? `ผลจากตู้ ${p.locals} ข้อความ` : ''].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
      </div>

      <Timeline p={p} now={now} />

      <div style={{ overflowX: 'auto' }}>
        <table style={{ minWidth: 860, fontSize: 12 }}>
          <thead>
            <tr><th>เวลาเกิด</th><th>event</th><th>หัว</th><th>ข้อความ</th><th>มาถึง</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((e, i) => (
              <tr key={`${e.at}|${e.event}|${i}`} style={e.level === 'ERROR' ? { background: 'var(--error-bg)' } : undefined}>
                <td style={{ whiteSpace: 'nowrap', fontFamily: 'var(--font-geist-mono), monospace' }} suppressHydrationWarning>{fmtT(e.at)}</td>
                <td style={{ whiteSpace: 'nowrap', color: evColor(e.event), fontWeight: 600 }} title={e.event}>{evLabel(e.event)}</td>
                <td>{e.connectorId !== null ? `H${e.connectorId}` : '—'}</td>
                <td style={{ overflowWrap: 'anywhere' }} title={e.data ? JSON.stringify(e.data) : undefined}>{e.text || '—'}</td>
                <td style={{ whiteSpace: 'nowrap', color: 'var(--text-muted)', fontFamily: 'var(--font-geist-mono), monospace' }} suppressHydrationWarning>{fmtT(e.receivedAt)}</td>
                <td>{e.buffered ? <span className="badge badge-info">ย้อนหลัง</span> : <span className="badge badge-ok">สด</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {p.events.length > rows.length && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>แสดง {rows.length} จาก {p.events.length} event</div>
        )}
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        เรียงตามเวลาที่เกิดบนตู้ (timestamp) ไม่ใช่เวลาที่มาถึง · &quot;ย้อนหลัง&quot; = เน็ตตู้หลุดด้วย ข้อความถูกเก็บบนตู้แล้วส่งตามมา · สถานะหัวในช่วงนี้เป็นสถานะดิบจาก Vector อาจต่างจากที่ตู้รายงาน CSMS ทีหลัง
      </div>
    </section>
  );
}

export default function OcppLogPanel({ stationId }: { stationId: string }) {
  const [days, setDays] = useState<number>(7);
  const [data, setData] = useState<OcppOfflineResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/ocpp-offline/${encodeURIComponent(stationId)}?days=${days}`, { cache: 'no-store', signal });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setData(body as OcppOfflineResponse);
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

  const periods = data?.periods ?? [];
  const current = periods.find(p => p.id === selected) ?? periods[0] ?? null;
  const ongoing = periods.find(p => p.ongoing) ?? null;
  const closed = periods.filter(p => p.durationSeconds !== null);
  const total = closed.reduce((s, p) => s + (p.durationSeconds ?? 0), 0);
  const longest = closed.reduce((m, p) => Math.max(m, p.durationSeconds ?? 0), 0);
  const energy = periods.reduce((s, p) => s + p.connectors.reduce((a, c) => a + (c.energyKWh ?? 0), 0), 0);
  const cards = periods.reduce((s, p) => s + p.cards, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-secondary)' }}>
        <span>ช่วงที่ตู้หลุดจาก CSMS · จาก event ใน <code>{data?.topic ?? 'OCPP/<ตู้>/log'}</code></span>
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
        {data && !loading && <span suppressHydrationWarning>ข้อมูล ณ {fmtDT(data.generatedAt)}</span>}
      </div>
      {error && <div style={{ fontSize: 12, color: 'var(--error-text)' }}>โหลดไม่สำเร็จ: {error}{data ? ' (แสดงข้อมูลล่าสุดที่โหลดได้)' : ''}</div>}

      {ongoing && (
        <div className="card" style={{ borderColor: 'var(--error)', background: 'var(--error-bg)', color: 'var(--error-text)', fontSize: 13, fontWeight: 600 }} suppressHydrationWarning>
          ตู้หลุดจาก CSMS อยู่ตอนนี้ — ตั้งแต่ {fmtDT(ongoing.start)}{ongoing.reason ? ` · ${ongoing.reason}` : ''}
        </div>
      )}

      {data && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
          {[
            ['หลุดจาก CSMS', `${periods.length} ครั้ง`],
            ['รวมเวลาหลุด', closed.length ? thaiDuration(total) : '—'],
            ['นานสุด', closed.length ? thaiDuration(longest) : '—'],
            ['จ่ายไฟตอนหลุด', periods.length ? kwh(energy) : '—'],
            ['แตะบัตรตอนหลุด', `${cards} ครั้ง`],
          ].map(([k, v]) => (
            <div key={k} className="card" style={{ padding: '8px 10px' }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{v}</div>
              <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{k} · {days} วัน</div>
            </div>
          ))}
        </div>
      )}

      <section className="card" style={{ overflowX: 'auto' }}>
        <h2 className="section-title" style={{ marginTop: 0 }}>ช่วงที่หลุด</h2>
        {!data && loading && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading…</div>}
        {data && periods.length === 0 && (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.7 }}>
            {!data.topic
              ? <>สถานีนี้ไม่มี heartbeat topic แบบ <code>OCPP/&lt;ตู้&gt;/heartbeat</code> จึงไม่รู้ชื่อ topic log ของตู้</>
              : !data.logStatus
                ? <>ยังไม่ได้รับ <code>{data.topic}</code> จากตู้นี้เลย — ตู้ต้องใช้โค้ดรุ่น 2026-12-11 ขึ้นไปและเปิด OCPP_LOG_MQTT (ช่วงหลุดต้องรุ่น 2026-12-17)</>
                : <>ไม่มีช่วงหลุดจาก CSMS ใน {days} วันล่าสุด
                    <span suppressHydrationWarning> · ได้รับ log จากตู้ตั้งแต่ {fmtDT(data.logStatus.firstSeenAt)} ล่าสุด {fmtDT(data.logStatus.lastSeenAt)}</span>
                    {data.eventsSince
                      ? <span suppressHydrationWarning> · มี event ช่วงหลุดเก็บไว้ตั้งแต่ {fmtDT(data.eventsSince)}</span>
                      : <> · ยังไม่เคยได้รับ event ช่วงหลุดจากตู้นี้ (เริ่มเก็บหลัง restart backend รุ่นนี้)</>}
                  </>}
          </div>
        )}
        {periods.length > 0 && (
          <table style={{ minWidth: 900, fontSize: 12 }}>
            <thead>
              <tr><th>เริ่ม</th><th>จบ</th><th>นาน</th><th>สาเหตุ</th><th>ลองต่อ</th><th>หัวชาร์จ</th><th /></tr>
            </thead>
            <tbody>
              {periods.map(p => {
                const on = current?.id === p.id;
                return (
                  <tr key={p.id} onClick={() => setSelected(p.id)} style={{ cursor: 'pointer', ...(on ? { background: 'var(--info-bg)' } : {}) }} title="กดเพื่อดูรายละเอียด">
                    <td style={{ whiteSpace: 'nowrap' }} suppressHydrationWarning>{on ? '▸ ' : ''}{fmtDT(p.start)}</td>
                    <td style={{ whiteSpace: 'nowrap' }} suppressHydrationWarning>{p.end ? fmtT(p.end) : p.ongoing ? 'ยังหลุดอยู่' : '—'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{thaiDuration(p.durationSeconds)}</td>
                    <td style={{ maxWidth: 320, overflowWrap: 'anywhere', color: 'var(--text-secondary)' }}>{p.reason ?? '—'}</td>
                    <td>{p.attempts ?? '—'}</td>
                    <td>{headSummary(p)}</td>
                    <td>{periodBadges(p)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {data?.truncated && <div style={{ fontSize: 11, color: 'var(--warn-text)', marginTop: 6 }}>event เยอะเกินที่อ่านได้ในครั้งเดียว ช่วงที่เก่าที่สุดอาจไม่ครบ — ลองเลือกจำนวนวันน้อยลง</div>}
      </section>

      {current && data && <PeriodDetail p={current} now={data.generatedAt} />}
    </div>
  );
}
