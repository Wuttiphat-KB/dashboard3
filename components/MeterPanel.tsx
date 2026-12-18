'use client';

import { useState } from 'react';
import { MeterSnapshot, MeterLive, METER_MAX_KWH } from '@/lib/types';
import { getMeterLed } from '@/lib/mockData';
import { fmtTs, timeSince } from '@/lib/formatTime';
import LineChart from './ui/LineChart';
import { useSessionAccess } from './SessionProvider';
import {
  EVENT_RULES, METER_ANOMALY_LIMITS, RULE_LABEL, describeFinding, fmtDuration, worstSeverity,
  type HeadReading, type MeterFinding, type MeterSeverity, type SessionResult,
} from '@/lib/meterAnomaly';
import { acknowledgeMeterEvent, type StationMeterAnomalies } from '@/lib/hooks/useMeterAnomalies';
import { SEV_STYLE, SeverityBadge, findingWhen } from './meter/meterAnomalyUi';

interface Props {
  history: MeterSnapshot[];
  meterLive?: MeterLive | null;
  stationId: string;
  chargerHeads?: number;
  /** /api/meter-anomalies?stationId= (null while loading) */
  anomalies?: StationMeterAnomalies | null;
  anomaliesError?: string | null;
}

// ── Meter anomalies (lib/meterAnomaly.ts) ────────────────────────────────────

const RESULT_TEXT: Record<SessionResult, { text: string; color: string }> = {
  start:    { text: 'ข้อความแรกที่ตรวจ',          color: 'var(--text-muted)' },
  ok:       { text: 'ปกติ',                       color: 'var(--ok-text)' },
  zero:     { text: '0 kWh',                      color: 'var(--text-secondary)' },
  carry:    { text: 'ค่าเดิม (CP.py เริ่มใหม่?)',   color: 'var(--text-muted)' },
  restartZero: { text: 'ส่ง 0 (โปรแกรมเริ่มใหม่)', color: 'var(--error-text)' },
  otherHead: { text: 'ค่าจากหัวอื่น', color: 'var(--error-text)' },
  decrease: { text: RULE_LABEL.decrease,          color: 'var(--error-text)' },
  jump:     { text: RULE_LABEL.jump,              color: 'var(--error-text)' },
};

const kwh2 = (wh: number) => (wh / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** One finding on the station's Meter tab: what, likely causes, effect, raw message, acknowledge. */
function FindingCard({ f, canEdit }: { f: MeterFinding; canEdit: boolean }) {
  const [showRaw, setShowRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = SEV_STYLE[f.severity];
  const t = describeFinding(f);
  const when = findingWhen(f);
  const canAck = canEdit && EVENT_RULES.includes(f.rule) && !!f.at;

  const ack = async () => {
    setBusy(true);
    setErr(null);
    try {
      await acknowledgeMeterEvent(f);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ background: s.bg, border: `1px solid ${s.border}`, borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SeverityBadge severity={f.severity} />
          <span style={{ fontSize: 14, fontWeight: 700, color: s.text }}>
            {f.head ? `หัว ${f.head}: ` : ''}{t.title}
          </span>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{when.main}{when.sub ? ` · ${when.sub}` : ''}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {f.raw && (
            <button type="button" className="btn btn-secondary btn-sm" aria-expanded={showRaw} onClick={() => setShowRaw(v => !v)}>
              {showRaw ? 'ซ่อนข้อความดิบ' : 'ดูข้อความดิบ'}
            </button>
          )}
          {canAck && (
            <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={ack}
              title="ซ่อนเหตุการณ์นี้ (และที่เกิดก่อนหน้า) · ถ้าเกิดซ้ำจะขึ้นใหม่">
              {busy ? 'กำลังบันทึก…' : 'รับทราบ'}
            </button>
          )}
        </div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{t.detail}</div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>สาเหตุที่เป็นไปได้: {t.hint}</div>
      {t.effect && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>ผลต่อรายงาน: {t.effect}</div>}
      {err && <div style={{ fontSize: 11, color: 'var(--error-text)' }}>รับทราบไม่สำเร็จ: {err}</div>}
      {showRaw && f.raw && (
        <pre style={{ margin: 0, fontSize: 11, maxHeight: 240, overflow: 'auto', background: 'var(--bg-base)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '8px 10px', color: 'var(--text-secondary)' }}>
          {JSON.stringify(f.raw, null, 2)}
        </pre>
      )}
    </div>
  );
}

/** Per head: the latest readings (1 row = 1 meter message where this head's value or time changed). */
const ROW_CHOICES = [10, 25, 50, 100, 0] as const;   // 0 = all

function HeadReadingsTable({ head, rows, periodic, label, limit }: { head: 1 | 2; rows: HeadReading[]; periodic: boolean; label: string; limit: number }) {
  const all = periodic ? rows.filter(r => r.deltaWh !== 0) : rows;
  const shown = limit > 0 ? all.slice(0, limit) : all;
  const th = { position: 'sticky' as const, top: 0, zIndex: 1, background: 'var(--bg-card)', boxShadow: 'inset 0 -1px 0 var(--border)' };
  return (
    <div className="card">
      <div className="card-header">
        <span className="card-title">{periodic ? 'ค่าที่เปลี่ยนล่าสุด' : 'Session ที่จบล่าสุด'} · {label}</span>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
          {shown.length}/{all.length} แถว · {periodic ? 'ตู้นี้ส่งค่าเป็นระยะ' : '1 แถว = 1 session ที่จบ'}
        </span>
      </div>
      {shown.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '0.5rem 0' }}>ยังไม่มีข้อมูลในช่วงที่ตรวจ</div>
      ) : (
        <div className="table-wrapper" style={{ maxHeight: 560, overflowY: 'auto' }}>
          <table style={{ fontSize: 12 }}>
            <thead>
              <tr>
                <th style={th}>{periodic ? 'เวลา' : 'จบ session'}</th>
                <th style={{ ...th, textAlign: 'right' }}>ค่า meter (kWh)</th>
                <th style={{ ...th, textAlign: 'right' }}>เพิ่มขึ้น</th>
                <th style={{ ...th, textAlign: 'right' }}>ห่างจากค่าเพิ่มครั้งก่อน</th>
                <th style={{ ...th, textAlign: 'right' }}>kW ขั้นต่ำ</th>
                <th style={th}>ผลตรวจ</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const res = RESULT_TEXT[r.result];
                const bad = r.result === 'decrease' || r.result === 'jump' || r.result === 'restartZero' || r.result === 'otherHead';
                const cell = bad ? { background: 'var(--error-bg)' } : undefined;
                return (
                  <tr key={`${head}-${r.docId ?? i}`}>
                    <td style={{ ...cell, fontFamily: 'monospace', fontSize: 11 }}>{r.at ? fmtTs(r.at) : '—'}</td>
                    <td style={{ ...cell, textAlign: 'right', fontWeight: bad ? 700 : 600, color: bad ? 'var(--error-text)' : undefined }}>{kwh2(r.valueWh)}</td>
                    <td style={{ ...cell, textAlign: 'right', color: bad ? 'var(--error-text)' : r.deltaWh ? 'var(--ok-text)' : 'var(--text-muted)' }}>
                      {r.deltaWh == null ? '—' : `${r.deltaWh > 0 ? '+' : r.deltaWh < 0 ? '−' : '+'}${kwh2(Math.abs(r.deltaWh))}`}
                    </td>
                    <td style={{ ...cell, textAlign: 'right', color: 'var(--text-secondary)' }}>{fmtDuration(r.gapMs)}</td>
                    <td style={{ ...cell, textAlign: 'right', color: 'var(--text-secondary)' }}>{r.minKw == null ? '—' : r.minKw.toFixed(1)}</td>
                    <td style={{ ...cell, color: res.color }}>{res.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ marginTop: 6, fontSize: 10, color: 'var(--text-muted)' }}>
        kW ขั้นต่ำ = เพิ่มขึ้น ÷ เวลาตั้งแต่ค่าเพิ่มครั้งก่อน · เกิน {Math.round(METER_ANOMALY_LIMITS.headKw * METER_ANOMALY_LIMITS.maxPowerFactor)} kW หรือ {METER_ANOMALY_LIMITS.maxSessionWh / 1000} kWh ต่อครั้ง = กระโดดเกินจริง
      </div>
    </div>
  );
}

const STALL_MS = 2 * 86_400_000;

const WH_TO_KWH = (wh: number) => wh / 1000;
const fmtKwh    = (wh: number) => {
  const kwh = WH_TO_KWH(wh);
  return kwh >= 1000 ? `${(kwh / 1000).toFixed(3)} MWh` : `${kwh.toFixed(2)} kWh`;
};

// ── Fuel-gauge card for one meter head ───────────────────────────────────────
function MeterGauge({ valueWh, label, led, stalled, timestamp, flag }: {
  valueWh: number; label: string;
  led: 'ok' | 'error'; stalled: boolean;
  timestamp: string;
  /** worst meter anomaly on this head: replaces the ACTIVE / STALLED badge */
  flag?: { label: string; severity: MeterSeverity } | null;
}) {
  const kwh      = WH_TO_KWH(valueWh);
  const pct      = Math.min((kwh / METER_MAX_KWH) * 100, 100);
  const ledColor = flag ? SEV_STYLE[flag.severity].border : led === 'ok' ? 'var(--ok)' : 'var(--error)';
  // Tip color scales with fill: low = yellow (--warn), high = green (--ok)
  const barTip   = `color-mix(in srgb, var(--ok) ${pct.toFixed(0)}%, var(--warn))`;

  return (
    <div style={{
      background: 'var(--bg-elevated)',
      borderRadius: 10,
      padding: '1.25rem',
      border: `1px solid ${flag ? SEV_STYLE[flag.severity].border : stalled ? 'var(--error)' : 'var(--border-subtle)'}`,
      display: 'flex', flexDirection: 'column', gap: 12,
    }}>
      {/* Header: LED + label + badge */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 20, height: 20, borderRadius: '50%', flexShrink: 0,
            background: ledColor, boxShadow: `0 0 10px ${ledColor}`,
            animation: led === 'ok' && !flag ? 'pulse-led 2s ease-in-out infinite' : 'none',
          }} />
          <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{label}</span>
        </div>
        {flag ? (
          <span className="badge" style={{ background: SEV_STYLE[flag.severity].bg, color: SEV_STYLE[flag.severity].text }}>
            {flag.label}
          </span>
        ) : (
          <span className={`badge ${led === 'ok' ? 'badge-ok' : 'badge-error'}`}>
            {led === 'ok' ? 'ACTIVE' : 'STALLED'}
          </span>
        )}
      </div>

      {/* Value */}
      <div>
        <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--text-primary)', lineHeight: 1 }}>
          {kwh.toFixed(2)}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
          kWh &nbsp;·&nbsp; {valueWh.toLocaleString()} Wh raw
        </div>
      </div>

      {/* Gauge bar */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>
          <span>0 kWh</span>
          <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{pct.toFixed(1)}%</span>
          <span>{METER_MAX_KWH.toLocaleString()} kWh max</span>
        </div>
        <div style={{ height: 14, background: 'var(--bg-base)', borderRadius: 7, overflow: 'hidden', border: '1px solid var(--border-subtle)' }}>
          <div style={{
            height: '100%', width: `${pct}%`, borderRadius: 7,
            background: `linear-gradient(90deg, var(--warn), ${barTip})`,
            transition: 'width 0.5s ease',
          }} />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, color: 'var(--text-muted)', marginTop: 2, padding: '0 2px' }}>
          <span>|</span><span>25%</span><span>|</span><span>50%</span><span>|</span><span>75%</span><span>|</span>
        </div>
      </div>

      {/* Stall warning */}
      {stalled && (
        <div style={{
          padding: '6px 10px', background: 'var(--error-bg)', borderRadius: 4,
          fontSize: 11, color: 'var(--error-text)', display: 'flex', alignItems: 'center', gap: 6,
        }}>
          Value unchanged for &gt; 2 days — LED set to RED
        </div>
      )}

      {/* ── Timestamp from MongoDB ── */}
      <div style={{
        padding: '8px 12px',
        background: 'var(--bg-base)',
        borderRadius: 6,
        border: '1px solid var(--border-subtle)',
      }}>
        <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 3 }}>
          Last value increase
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 11, fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-secondary)' }}>
            {fmtTs(timestamp)}
          </span>
          <span style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>
            {timeSince(timestamp)}
          </span>
        </div>
      </div>
    </div>
  );
}

export default function MeterPanel({ history, meterLive, stationId, chargerHeads = 2, anomalies, anomaliesError }: Props) {
  const { canOperate } = useSessionAccess();   // admin + cs may acknowledge
  const [rowLimit, setRowLimit] = useState<number>(10);
  const latest = history[history.length - 1];
  const oldest = history[0];
  const showM2 = chargerHeads >= 2;

  // Anomalies: findings for this station (already sorted, acknowledged events removed).
  const findings = anomalies?.findings ?? [];
  const headFlag = (head: 1 | 2) => {
    const fs = findings.filter(f => f.head === head);
    const w = worstSeverity(fs);
    if (!w) return null;
    const f = fs.find(x => x.severity === w)!;
    return { label: RULE_LABEL[f.rule], severity: w };
  };

  // Prefer the persistent "last increased" timestamps from `_meter_latest`
  // (kept across backend restarts). Fall back to the chart-history-based
  // LED only if the live cache hasn't been populated yet.
  const now = Date.now();
  const stallFromChangedAt = (ts: string | null | undefined): boolean | null => {
    if (!ts) return null;
    const t = new Date(ts).getTime();
    if (isNaN(t)) return null;
    return (now - t) >= STALL_MS;
  };
  const stalled1FromLive = stallFromChangedAt(meterLive?.meter1ChangedAt);
  const stalled2FromLive = stallFromChangedAt(meterLive?.meter2ChangedAt);

  const led1 = stalled1FromLive == null ? getMeterLed(history, 1) : (stalled1FromLive ? 'error' : 'ok');
  const led2 = stalled2FromLive == null ? getMeterLed(history, 2) : (stalled2FromLive ? 'error' : 'ok');

  // Timestamp shown on each gauge = when value last actually changed (persistent),
  // falling back to the latest received MQTT timestamp if not available.
  const ts1 = meterLive?.meter1ChangedAt || latest?.timestamp1 || '';
  const ts2 = meterLive?.meter2ChangedAt || latest?.timestamp2 || '';

  const delta1Wh = latest && oldest ? latest.meter1Wh - oldest.meter1Wh : 0;
  const delta2Wh = latest && oldest ? latest.meter2Wh - oldest.meter2Wh : 0;

  const chartData1 = history.map(s => ({ timestamp: s.timestamp1, value: WH_TO_KWH(s.meter1Wh) }));
  const chartData2 = history.map(s => ({ timestamp: s.timestamp2, value: WH_TO_KWH(s.meter2Wh) }));

  const m1Label = showM2 ? 'Meter 1 (Head 1)' : 'Meter';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Meter anomalies */}
      {anomaliesError && (
        <div style={{ fontSize: 11, color: 'var(--error-text)' }}>ตรวจค่า meter ผิดปกติไม่ได้: {anomaliesError}</div>
      )}
      {findings.map(f => (
        <FindingCard key={`${f.rule}|${f.head ?? ''}`} f={f} canEdit={canOperate} />
      ))}

      {/* Meter gauges */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1rem' }}>
        <MeterGauge
          valueWh={meterLive?.meter1 ?? latest?.meter1Wh ?? 0}
          label={m1Label}
          led={led1}
          stalled={led1 === 'error'}
          timestamp={ts1 || new Date(0).toISOString()}
          flag={headFlag(1)}
        />
        {showM2 && (
          <MeterGauge
            valueWh={meterLive?.meter2 ?? latest?.meter2Wh ?? 0}
            label="Meter 2 (Head 2)"
            led={led2}
            stalled={led2 === 'error'}
            timestamp={ts2 || new Date(0).toISOString()}
            flag={headFlag(2)}
          />
        )}
      </div>

      {/* Latest readings per head, with the rule result of each */}
      {anomalies && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--text-secondary)' }}>
            <label htmlFor="meter-row-limit">แสดง</label>
            <select
              id="meter-row-limit"
              className="input"
              value={rowLimit}
              onChange={e => setRowLimit(Number(e.target.value))}
              style={{ width: 'auto', fontSize: 12, padding: '4px 8px' }}
            >
              {ROW_CHOICES.map(n => <option key={n} value={n}>{n === 0 ? 'ทั้งหมด' : `${n} แถวล่าสุด`}</option>)}
            </select>
            <span style={{ color: 'var(--text-muted)' }}>
              ต่อหัว · ย้อนหลังได้สูงสุด {METER_ANOMALY_LIMITS.maxDocs} ข้อความ meter หรือ {METER_ANOMALY_LIMITS.windowMs / 86_400_000} วัน
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(440px, 100%), 1fr))', gap: '1rem' }}>
            <HeadReadingsTable head={1} rows={anomalies.readings[1]} periodic={anomalies.periodic} label={showM2 ? 'หัว 1' : 'Meter'} limit={rowLimit} />
            {showM2 && <HeadReadingsTable head={2} rows={anomalies.readings[2]} periodic={anomalies.periodic} label="หัว 2" limit={rowLimit} />}
          </div>
        </>
      )}

      {/* Delta stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
        {[
          { label: showM2 ? 'Meter 1 +48h' : 'Meter +48h', value: fmtKwh(delta1Wh), color: delta1Wh > 0 ? 'var(--ok)' : 'var(--text-muted)', show: true },
          { label: 'Meter 2 +48h', value: fmtKwh(delta2Wh), color: delta2Wh > 0 ? 'var(--ok)' : 'var(--text-muted)', show: showM2 },
          { label: showM2 ? 'LED Meter 1' : 'LED Meter',  value: led1 === 'ok' ? '● Active' : '● Stalled', color: led1 === 'ok' ? 'var(--ok)' : 'var(--error)', show: true },
          { label: 'LED Meter 2',  value: led2 === 'ok' ? '● Active' : '● Stalled', color: led2 === 'ok' ? 'var(--ok)' : 'var(--error)', show: showM2 },
        ].filter(s => s.show).map(s => (
          <div key={s.label} className="card" style={{ padding: '0.75rem' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: s.color, marginBottom: 2 }}>{s.value}</div>
            <div className="stat-label">{s.label}</div>
          </div>
        ))}
      </div>

      {/* Charts */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '1rem' }}>
        {([
          { data: chartData1, led: led1, label: showM2 ? 'Meter 1 (Head 1) — 48 h (kWh)' : 'Meter — 48 h (kWh)', ts: ts1, show: true },
          { data: chartData2, led: led2, label: 'Meter 2 (Head 2) — 48 h (kWh)', ts: ts2, show: showM2 },
        ] as const).filter(m => m.show).map((m) => (
          <div key={m.label} className="card">
            <div className="card-header">
              <span className="card-title">{m.label}</span>
              <span className={`badge ${m.led === 'ok' ? 'badge-ok' : 'badge-error'}`} style={{ fontSize: 10 }}>
                <span className={`led ${m.led === 'ok' ? 'led-ok' : 'led-error'}`} />
                {m.led === 'ok' ? 'Active' : 'Stalled'}
              </span>
            </div>
            <LineChart data={m.data} height={140} color={m.led === 'ok' ? 'var(--ok)' : 'var(--error)'} />
            {m.ts && (
              <div style={{ marginTop: 6, fontSize: 10, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                Last increase: {fmtTs(m.ts)} · {timeSince(m.ts)}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Recent readings table */}
      <div className="card">
        <div className="card-header">
          <span className="card-title">Recent Readings</span>
          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{stationId} · from MongoDB</span>
        </div>
        <div className="table-wrapper">
          <table>
            <thead>
              <tr>
                <th>Record Time</th>
                <th>{showM2 ? 'Meter 1 ts' : 'Meter ts'}</th>
                <th>{showM2 ? 'Meter 1 (kWh)' : 'Meter (kWh)'}</th>
                <th>{showM2 ? 'Δ M1' : 'Δ'}</th>
                <th>LED</th>
                {showM2 && <>
                  <th>Meter 2 ts</th>
                  <th>Meter 2 (kWh)</th>
                  <th>Δ M2</th>
                  <th>LED</th>
                </>}
              </tr>
            </thead>
            <tbody>
              {history.slice(-8).reverse().map((snap, i, arr) => {
                const prev = arr[i + 1];
                const d1   = prev ? WH_TO_KWH(snap.meter1Wh) - WH_TO_KWH(prev.meter1Wh) : null;
                const d2   = prev ? WH_TO_KWH(snap.meter2Wh) - WH_TO_KWH(prev.meter2Wh) : null;
                const isLatest = i === 0;
                return (
                  <tr key={snap.timestamp}>
                    <td style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                      {fmtTs(snap.timestamp)}
                    </td>
                    <td style={{ fontSize: 10, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                      {fmtTs(snap.timestamp1)}
                    </td>
                    <td style={{ fontWeight: 600 }}>{WH_TO_KWH(snap.meter1Wh).toFixed(2)}</td>
                    <td style={{ color: d1 && d1 > 0 ? 'var(--ok-text)' : 'var(--text-muted)', fontSize: 11 }}>
                      {d1 !== null ? (d1 > 0 ? `+${d1.toFixed(2)}` : d1.toFixed(2)) : '—'}
                    </td>
                    <td><span className={`led ${isLatest ? (led1 === 'ok' ? 'led-ok' : 'led-error') : 'led-offline'}`} /></td>
                    {showM2 && <>
                      <td style={{ fontSize: 10, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                        {fmtTs(snap.timestamp2)}
                      </td>
                      <td style={{ fontWeight: 600 }}>{WH_TO_KWH(snap.meter2Wh).toFixed(2)}</td>
                      <td style={{ color: d2 && d2 > 0 ? 'var(--ok-text)' : 'var(--text-muted)', fontSize: 11 }}>
                        {d2 !== null ? (d2 > 0 ? `+${d2.toFixed(2)}` : d2.toFixed(2)) : '—'}
                      </td>
                      <td><span className={`led ${isLatest ? (led2 === 'ok' ? 'led-ok' : 'led-error') : 'led-offline'}`} /></td>
                    </>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* MongoDB note */}
      <div className="card" style={{ padding: '0.75rem 1rem', background: 'var(--info-bg)', border: '1px solid var(--border-subtle)' }}>
        <div style={{ fontSize: 11, color: 'var(--info-text)', fontWeight: 600, marginBottom: 4 }}>MongoDB Integration Note</div>
        <div style={{ fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
          Meter data forwarded to MongoDB on each MQTT message → fetched on load from
          <code style={{ background: 'var(--bg-base)', padding: '1px 4px', borderRadius: 3, margin: '0 3px' }}>
            {stationId.toLowerCase().replace('-', '')}_meter
          </code>.
          Raw values in Wh · displayed as kWh · max gauge = {METER_MAX_KWH.toLocaleString()} kWh.
          timestamp1 / timestamp2 = per-head update time from the charger.
        </div>
      </div>
    </div>
  );
}
