'use client';

import { useEffect, useState } from 'react';

import { PlcData, PlcHeadData, PowerModuleHead } from '@/lib/types';
import { fmtTs, timeSince } from '@/lib/formatTime';
import { isNoDataState } from '@/lib/noDataLabels';
import { modulesOfHead, sumKw, type PmDetailView, type PmModule } from '@/lib/pmDetail';
import { ModuleTable } from '@/components/PowerModulePanel';
import { V2G_STATES, TIMEOUT_BIT_STATE, v2gState } from '@/lib/v2gSession';

/** Power module data, shown inside the PLC tab (the separate Power Module tab was merged in, 2026-12-11). */
export interface PlcPmProps {
  heads: PowerModuleHead[];
  expectedPmHead1?: number;
  expectedPmHead2?: number;
  /** Per-module data (Vector cabinets running PM Debug Monitor); null elsewhere. */
  detail?: PmDetailView | null;
  /** Station Config → MongoDB Collections → Power Module Collection ('' = not set). */
  pmCollection?: string;
  stationName?: string;
  controllerType?: string;
}

interface Props {
  plcData: PlcData;
  stationId: string;
  chargerHeads?: number;
  pm?: PlcPmProps;
  /** live WebSocket PLC messages (useDashboard().plcLive): when the last one arrived and the gap before it */
  plcLive?: { at: number; intervalMs: number | null } | null;
}

/** "● LIVE · อัปเดต 2 วินาทีที่แล้ว · ตู้ส่งทุก ~3 วินาที" — ticks every second. */
/** Delay parts the Vector Monitor reports (PlcData.cabinetLagMs / vseccStale). Phoenix sends neither. */
function delayParts(plcData: PlcData): string[] {
  const out: string[] = [];
  if (plcData.cabinetLagMs !== undefined) {
    out.push(plcData.cabinetLagMs === null
      ? 'นาฬิกาตู้ไม่ตรง วัดเวลาตู้→เซิร์ฟเวอร์ไม่ได้'
      : `ตู้→เซิร์ฟเวอร์ ${(plcData.cabinetLagMs / 1000).toFixed(1)} วินาที`);
  }
  // Age of the newest vSECC value, only for a charging head (idle values do not change, so they age).
  const heads = [plcData.head1, plcData.head2];
  (plcData.vseccStale ?? []).forEach((s, i) => {
    if (s != null && heads[i]?.chargeState === 'Charging') out.push(`ค่า vSECC หัว ${i + 1} อายุ ${s.toFixed(1)} วินาที`);
  });
  return out;
}

function LiveLine({ plcLive, delays = [] }: { plcLive?: { at: number; intervalMs: number | null } | null; delays?: string[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!plcLive) {
    return (
      <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
        <span className="led led-offline" />
        ยังไม่มีข้อมูลสดจากตู้ — แสดงค่าล่าสุดที่บันทึกไว้ (รีเฟรชทุก 5–30 วินาที)
      </div>
    );
  }
  const age = Math.max(0, Math.round((now - plcLive.at) / 1000));
  const fresh = age <= 15;
  return (
    <div style={{ fontSize: 11, color: fresh ? 'var(--ok-text)' : 'var(--warn-text)', display: 'flex', alignItems: 'center', gap: 6 }}>
      <span className={fresh ? 'led led-ok led-pulse' : 'led led-warn'} />
      <b>{fresh ? 'LIVE' : 'ช้า'}</b>
      <span>· อัปเดต {age <= 1 ? 'เมื่อกี้' : `${age} วินาทีที่แล้ว`}</span>
      {plcLive.intervalMs != null && (
        <span style={{ color: 'var(--text-muted)' }}>· ตู้ส่งข้อมูลทุก ~{Math.max(1, Math.round(plcLive.intervalMs / 1000))} วินาที</span>
      )}
      {delays.map((d, i) => (
        <span key={i} style={{ color: 'var(--text-muted)' }}>· {d}</span>
      ))}
    </div>
  );
}

interface HeadPm { head: PowerModuleHead; expected: number; modules?: PmModule[]; detail?: PmDetailView | null }

/**
 * One head's V2G communication as a vertical list of all 15 usiLinkStateCcs states (left side of the head card).
 * Passed states green, the current one highlighted, the state that timed out (Fault_Alarm_OCPP bits 0–9) red.
 * The Pi5 samples every few seconds, so very short states can be skipped — "passed" means "numbered below the current one".
 */
function V2gList({ head, live }: { head: PlcHeadData; live: boolean }) {
  const noReading = !live || head.chargeState === 'Offline';
  const cur       = !noReading && v2gState(head.usl) ? head.usl : 0;
  const faultBit  = noReading ? null : head.sessionFaultBit ?? null;
  const failAt    = faultBit !== null ? TIMEOUT_BIT_STATE[faultBit] ?? null : null;
  const curState  = v2gState(cur);
  const failState = failAt ? v2gState(failAt) : null;
  return (
    <div style={{ minWidth: 0, borderRight: '1px solid var(--border-subtle)', paddingRight: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
        <span>V2G</span>
        <span>{failState ? 'timeout' : cur ? `${cur} / ${V2G_STATES.length}` : noReading ? 'no data' : 'idle'}</span>
      </div>
      {V2G_STATES.map(s => {
        const failed = failAt === s.n;
        const now    = !failed && s.n === cur;
        const done   = !failed && cur > 0 && s.n < cur;
        return (
          <div key={s.n} title={`${s.n} · ${s.name} — ${s.th}`} style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '2px 6px', borderRadius: 4,
            background: failed ? 'var(--error-bg)' : now ? 'var(--ok-bg)' : 'transparent',
          }}>
            <span style={{
              width: 9, height: 9, borderRadius: '50%', flexShrink: 0,
              border: `1.5px solid ${failed ? 'var(--error)' : now || done ? 'var(--ok)' : 'var(--border)'}`,
              background: failed ? 'var(--error)' : now || done ? 'var(--ok)' : 'transparent',
            }} />
            <span style={{
              fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              color: failed ? 'var(--error-text)' : now ? 'var(--ok-text)' : done ? 'var(--text-secondary)' : 'var(--text-muted)',
              fontWeight: now || failed ? 700 : 400,
            }}>
              <span style={{ opacity: 0.7 }}>{s.n}</span> {s.name}
            </span>
          </div>
        );
      })}
      <div style={{ marginTop: 8, fontSize: 10, lineHeight: 1.5, color: failState ? 'var(--error-text)' : curState ? 'var(--ok-text)' : 'var(--text-muted)' }}>
        {failState
          ? `Timeout (fault bit ${faultBit}) — ${failState.th}`
          : curState
            ? curState.th
            : noReading ? 'No live data' : head.usl ? `V2G state ${head.usl} (not in the 1–15 table)` : 'Not in a V2G session'}
      </div>
    </div>
  );
}

const pmIsFull = (count: number, expected: number) => (expected > 0 ? count >= expected : count > 0);

/** One head's power modules: count / expected, a slot per module, FULL / INCOMPLETE, last PM data. */
function PmBlock({ head, expected, modules, detail }: HeadPm) {
  const offline = !head.online;
  const full    = pmIsFull(head.pmCount, expected);
  const slots   = Math.max(head.pmCount, expected, 1);
  const missing = expected - head.pmCount;
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>Power Modules</div>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '8px 10px', borderRadius: 6,
        background: offline ? 'var(--bg-elevated)' : full ? 'var(--ok-bg)' : 'var(--error-bg)',
        border: `1px solid ${offline ? 'var(--border)' : full ? 'var(--ok)' : 'var(--error)'}`,
      }}>
        <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1, flexShrink: 0, color: offline ? 'var(--text-muted)' : full ? 'var(--ok-text)' : 'var(--error-text)' }}>
          {offline ? '—' : head.pmCount}
          {!offline && expected > 0 && <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-muted)' }}> / {expected}</span>}
        </div>
        {!offline && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {Array.from({ length: slots }, (_, i) => {
              const on = i < head.pmCount;
              return (
                <span key={i} style={{
                  width: 32, height: 24, borderRadius: 4, fontSize: 9, fontWeight: 700,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  border: `1.5px solid ${on ? 'var(--ok)' : 'var(--border)'}`,
                  color: on ? 'var(--ok-text)' : 'var(--text-muted)',
                  background: on ? 'transparent' : 'var(--bg-base)',
                }}>{on ? `PM${i + 1}` : '—'}</span>
              );
            })}
          </div>
        )}
        <span className={`badge ${offline ? 'badge-offline' : full ? 'badge-ok' : 'badge-error'}`} style={{ marginLeft: 'auto', fontSize: 10, flexShrink: 0 }}>
          {offline ? 'NO DATA' : full ? 'FULL' : 'INCOMPLETE'}
        </span>
      </div>
      {!offline && !full && missing > 0 && (
        <div style={{ marginTop: 4, fontSize: 11, color: 'var(--error-text)', fontWeight: 600 }}>
          {missing} module{missing > 1 ? 's' : ''} missing
        </div>
      )}
      <div style={{ marginTop: 4, fontSize: 10, color: offline ? 'var(--error-text)' : 'var(--text-muted)', display: 'flex', justifyContent: 'space-between' }}>
        <span>Last PM data {fmtTs(head.timestamp)}</span>
        <span>{timeSince(head.timestamp)}</span>
      </div>
      {/* Per-module rows — live cache, independent of the count above */}
      {detail && modules && modules.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <ModuleTable mods={modules} live={detail.live} receivedAt={detail.receivedAt} />
        </div>
      )}
    </div>
  );
}

/** W → kW: whole numbers as they are, otherwise one decimal. */
const wToKw = (w: number) => { const k = w / 1000; return Number.isInteger(k) ? String(k) : k.toFixed(1); };

/** eMobCHARGE CpState (PLC iCpStateCcs) — PC Worx help table, Fault_codes_summary.xlsx sheet "eMobCHARGE". */
const CP_STATES: Record<number, { label: string; ok: boolean }> = {
  0:  { label: 'not active',      ok: false },
  1:  { label: 'A1 · unplugged',  ok: true },
  2:  { label: 'B1 · plugged in', ok: true },
  3:  { label: 'C1 · EV ready',   ok: true },
  5:  { label: 'A2 · unplugged',  ok: true },
  6:  { label: 'B2 · plugged in', ok: true },
  7:  { label: 'C2 · charging',   ok: true },
  9:  { label: 'E · failure',     ok: false },
  10: { label: 'F · failure',     ok: false },
};

type Tone = 'ok' | 'warn' | 'error' | 'info';
const TONE: Record<Tone, { bg: string; fg: string; border: string; led: string }> = {
  ok:    { bg: 'var(--ok-bg)',       fg: 'var(--ok-text)',    border: 'transparent',          led: 'led-ok' },
  warn:  { bg: 'var(--warn-bg)',     fg: 'var(--warn-text)',  border: 'var(--warn)',          led: 'led-warn' },
  error: { bg: 'var(--error-bg)',    fg: 'var(--error-text)', border: 'var(--error)',         led: 'led-error' },
  info:  { bg: 'var(--bg-elevated)', fg: 'var(--text-muted)', border: 'var(--border-subtle)', led: '' },
};

function chargeStateColor(s: string) {
  if (s === 'Charging') return { badge: 'badge-ok',      led: 'led-ok led-pulse',  text: 'var(--ok-text)' };
  if (s === 'Ready')    return { badge: 'badge-info',    led: 'led-info',           text: 'var(--info-text)' };
  if (s === 'Fault')    return { badge: 'badge-error',   led: 'led-error',          text: 'var(--error-text)' };
  if (s === 'Offline')  return { badge: 'badge-offline', led: 'led-offline',        text: 'var(--offline)' };
  return { badge: 'badge-warn', led: 'led-warn', text: 'var(--warn-text)' };
}

function HeadCard({ head, live, pm }: { head: PlcHeadData; live: boolean; pm?: HeadPm }) {
  const sc = chargeStateColor(head.chargeState);
  const isCharging = head.chargeState === 'Charging';
  const hasFault   = head.chargeState === 'Fault' || head.headError !== 0;
  // No live payload → the API sends blank (0) values; show dashes, not 0 °C.
  const noReading  = !live || head.chargeState === 'Offline';
  // SOC arrives once the vehicle talks to the charger; before that it reads 0 → "—".
  const socKnown   = !noReading && (isCharging || head.soc > 0);
  const socPct     = Math.min(Math.max(head.soc, 0), 100);
  const socColor   = head.soc < 20 ? 'var(--error)' : head.soc < 50 ? 'var(--warn)' : 'var(--ok)';
  const powerKnown = !noReading && (isCharging || head.powerKw > 0);

  // Present / target only while charging (the PLC keeps the last values afterwards);
  // ratings whenever the payload is live and the value was sent (Vector sends none).
  const dash  = '—';
  const rated = (v: number, text: string) => (!noReading && v > 0 ? text : dash);
  const rows = [
    { label: 'Voltage', color: 'var(--info-text)',
      present: isCharging ? `${head.presentVoltage} V` : dash, target: isCharging ? `${head.targetVoltage} V` : dash,
      max: rated(head.maxVoltage, `${head.maxVoltage} V`) },
    { label: 'Current', color: 'var(--ok-text)',
      present: isCharging ? `${head.presentCurrent} A` : dash, target: isCharging ? `${head.targetCurrent} A` : dash,
      max: rated(head.maxCurrent, `${head.maxCurrent} A`) },
    // No target from the vehicle for power: the PLC's power limit (GV.Powerout, assumed W) sits in that column.
    { label: 'Power', color: 'var(--warn-text)',
      present: powerKnown ? `${head.powerKw} kW` : dash,
      target: `limit ${rated(head.powerLimit, `${wToKw(head.powerLimit)} kW`)}`,
      max: rated(head.maxPower, `${wToKw(head.maxPower)} kW`) },
  ];
  const cell = { padding: '7px 6px', textAlign: 'right' as const, borderBottom: '1px solid var(--border-subtle)', whiteSpace: 'nowrap' as const };

  const cp = CP_STATES[head.cpStatus];
  const chips: { label: string; tone: Tone }[] = noReading ? [] : [
    // Only PLC 1 reports the fan (PLCParameter.py sends fanStatus1, no fanStatus2). FAN_ON_Cmd is a command: off is not a fault.
    ...(head.head === 1 ? [{ label: head.fanStatus === 1 ? 'Fan on' : 'Fan off', tone: (head.fanStatus === 1 ? 'ok' : 'info') as Tone }] : []),
    cp ? { label: `CP ${cp.label}`, tone: cp.ok ? 'ok' : 'error' } : { label: `CP ${head.cpStatus}`, tone: 'info' },
    head.insulationFault !== 0   ? { label: 'Insulation fault',   tone: 'error' }
      : head.warningInsulation !== 0 ? { label: 'Insulation warning', tone: 'warn' }
      : { label: 'Insulation OK', tone: 'ok' },
    { label: `ICP ${head.icp}`, tone: 'info' },
  ];

  return (
    <div className="card" style={{ borderColor: hasFault ? 'var(--error)' : 'var(--border)' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 36, height: 36, borderRadius: 8,
            background: 'var(--info-bg)', color: 'var(--info-text)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 16, fontWeight: 800,
          }}>{head.head}</div>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Head {head.head}</div>
            <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>Charger Head</div>
          </div>
        </div>
        <span className={`badge ${sc.badge}`} style={{ fontSize: 12 }}>
          <span className={`led ${sc.led}`} />
          {head.chargeState.toUpperCase()}
        </span>
      </div>

      {/* Fault message */}
      {hasFault && head.errorMessage && (
        <div style={{
          marginBottom: 12, padding: '6px 10px',
          background: 'var(--error-bg)', borderRadius: 4,
          fontSize: 11, color: 'var(--error-text)',
          display: 'flex', alignItems: 'center', gap: 6,
        }}>
          ⚠ {head.errorMessage}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 230px) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <V2gList head={head} live={live} />
        <div style={{ minWidth: 0 }}>
      {/* SOC as a large vertical battery (red < 20 %, yellow < 50 %, green); SOC and power output stacked beside it */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginBottom: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}
          title={socKnown ? `SOC ${head.soc}%` : 'SOC not reported'}>
          <div style={{ width: 30, height: 8, background: 'var(--text-muted)', borderRadius: '4px 4px 0 0' }} />
          <div style={{
            width: 84, height: 130, padding: 4, borderRadius: 12,
            border: '3.5px solid var(--text-muted)',
            display: 'flex', flexDirection: 'column', justifyContent: 'flex-end',
          }}>
            {socKnown && (
              <div style={{ width: '100%', height: `${socPct}%`, borderRadius: 6, background: socColor, transition: 'height 0.4s ease' }} />
            )}
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>SOC</div>
          <div style={{ fontSize: 32, fontWeight: 700, lineHeight: 1.1, color: socKnown ? 'var(--text-primary)' : 'var(--text-muted)' }}>
            {socKnown ? `${head.soc}%` : '—'}
          </div>
          <div style={{ borderTop: '1px solid var(--border-subtle)', margin: '8px 0' }} />
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Power Output</div>
          <div style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.1, color: powerKnown ? 'var(--warn-text)' : 'var(--text-muted)' }}>
            {powerKnown ? `${head.powerKw} kW` : '—'}
          </div>
          {!noReading && (
            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
              {head.maxPower > 0 ? `max ${wToKw(head.maxPower)} kW · ` : ''}iRessState {head.iRessState} · MLD {head.activeMld}
            </div>
          )}
        </div>
      </div>

      {/* Electrical: present / target (requested by the vehicle) / max (head rating) */}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 14, fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr>
            {['', 'Present', 'Target', 'Max'].map((h, i) => (
              <th key={h || 'label'} style={{
                fontSize: 10, fontWeight: 400, color: 'var(--text-muted)', padding: '4px 6px',
                textAlign: i === 0 ? 'left' : 'right', borderBottom: '1px solid var(--border)',
              }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label}>
              <td style={{ ...cell, textAlign: 'left', color: 'var(--text-muted)' }}>{r.label}</td>
              <td style={{ ...cell, fontWeight: 700, color: r.present === dash ? 'var(--text-muted)' : r.color }}>{r.present}</td>
              <td style={{ ...cell, color: r.label === 'Power' ? 'var(--text-muted)' : 'var(--text-primary)' }}>{r.target}</td>
              <td style={{ ...cell, fontSize: 11, color: 'var(--text-muted)' }}>{r.max}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {pm && <PmBlock {...pm} />}

      {/* Temperatures */}
      <div style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8 }}>Temperatures</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
          {[
            { label: 'Temp+',       value: head.temp1Head,        warn: 75 },
            { label: 'Temp-',       value: head.temp2Head,        warn: 75 },
            { label: 'Power Mod',   value: head.tempPowerModule,  warn: 60 },
          ].map(s => (
            <div key={s.label} style={{ background: 'var(--bg-elevated)', borderRadius: 6, padding: '7px 8px', textAlign: 'center' }}>
              <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 3 }}>{s.label}</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: s.value >= s.warn ? 'var(--warn-text)' : 'var(--text-secondary)' }}>
                {noReading ? '—' : `${s.value} °C`}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Status */}
      {chips.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {chips.map(f => (
            <span key={f.label} style={{
              display: 'inline-flex', alignItems: 'center', gap: 4,
              padding: '2px 7px', borderRadius: 4, fontSize: 10,
              background: TONE[f.tone].bg, color: TONE[f.tone].fg, border: `1px solid ${TONE[f.tone].border}`,
            }}>
              {f.tone !== 'info' && <span className={`led ${TONE[f.tone].led}`} style={{ width: 6, height: 6 }} />}
              {f.label}
            </span>
          ))}
        </div>
      )}
        </div>
      </div>
    </div>
  );
}

/** Station status in one line above the head cards: emergency stop, components, cabinet sensors. */
function StationStrip({ plcData, estop, estopHeads, stationId, live }: {
  plcData: PlcData; estop: boolean | null; estopHeads: number[]; stationId: string; live: boolean;
}) {
  const comps: [string, string][] = [
    ['HMI', plcData.hmiStatus], ['PLC 1', plcData.plc1Status], ['PLC 2', plcData.plc2Status],
    ['LEM 1', plcData.lem1Status], ['LEM 2', plcData.lem2Status],
  ];
  const fanOn = plcData.fanStatus1_8 === '1';
  const val = (v: number, unit: string) => (live && v ? `${v.toFixed(1)} ${unit}` : '—');
  return (
    <div className="card" title={`${stationId} · PLC payload`} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 18px', padding: '0.6rem 1rem' }}>
      <span className={`badge ${estop === true ? 'badge-error' : estop === false ? 'badge-ok' : 'badge-offline'}`} style={{ fontSize: 11 }}>
        <span className={`led ${estop === true ? 'led-error led-pulse' : estop === false ? 'led-ok' : ''}`} />
        {estop === true
          ? `EMERGENCY STOP PRESSED${estopHeads.length ? ` · H${estopHeads.join(', H')}` : ''}`
          : estop === false ? 'Emergency stop · not pressed' : 'Emergency stop · no data'}
      </span>
      {comps.map(([label, status]) => {
        const active = status === 'Active';
        // No value (the label says why) → grey, not the red "inactive" look.
        const noData = !active && isNoDataState(status);
        return (
          <span key={label} title={status} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-primary)' }}>
            <span className={`led ${active ? 'led-ok' : noData ? '' : 'led-error'}`} />
            {label}
            {!active && <span style={{ fontSize: 10, color: noData ? 'var(--text-muted)' : 'var(--error-text)' }}>{noData ? 'no data' : status}</span>}
          </span>
        );
      })}
      {/* FAN_ON_Cmd is a command: off is not a fault */}
      <span title="Fan 1-8 (FAN_ON_Cmd)" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-primary)' }}>
        <span className={`led ${fanOn ? 'led-ok' : ''}`} />
        Fan 1-8 <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{fanOn ? 'on' : 'off'}</span>
      </span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>
        Cabinet {val(plcData.ambientTemp, '°C')} · {val(plcData.ambientHum, '%')} · {val(plcData.ambientPressure, 'hPa')} · Pi5 {val(plcData.pi5Temp, '°C')}
      </span>
    </div>
  );
}

export default function PlcPanel({ plcData, stationId, chargerHeads = 2, pm, plcLive }: Props) {
  const showHead2  = chargerHeads >= 2;
  const live       = plcData.live !== false;
  const totalPower = plcData.head1.powerKw + (showHead2 ? plcData.head2.powerKw : 0);

  // Power modules per head (same rules as the old Power Module tab).
  const expectedFor = (h: number) => (h === 1 ? pm?.expectedPmHead1 : pm?.expectedPmHead2) ?? 0;
  const pmFor = (h: number): HeadPm | undefined => {
    const head = pm?.heads.find(x => x.head === h);
    if (!pm || !head) return undefined;
    return { head, expected: expectedFor(h), detail: pm.detail, modules: pm.detail ? modulesOfHead(pm.detail, h) : undefined };
  };
  const pmOnline = pm ? pm.heads.filter(h => h.online) : [];
  const pmAllFull = pmOnline.every(h => pmIsFull(h.pmCount, expectedFor(h.head)));
  const pmDetailKw = pm?.detail ? (pm.detail.totalKw ?? sumKw(pm.detail.modules)) : null;

  const summaryStats = [
    { label: 'Total Power',  value: live ? `${totalPower} kW` : '—',              color: 'var(--info)'  },
    { label: showHead2 ? 'Head 1 State' : 'Charge State', value: plcData.head1.chargeState, color: chargeStateColor(plcData.head1.chargeState).text },
    ...(showHead2 ? [{ label: 'Head 2 State', value: plcData.head2.chargeState, color: chargeStateColor(plcData.head2.chargeState).text }] : []),
    ...(pm ? [pmOnline.length === 0
      ? { label: 'Power Modules', value: '—', color: 'var(--text-muted)' }
      : { label: 'Power Modules', value: pmAllFull ? 'FULL' : 'INCOMPLETE', color: pmAllFull ? 'var(--ok)' : 'var(--error)' }] : []),
    ...(pm?.detail ? [{ label: 'Modules Output', value: pmDetailKw === null ? '—' : `${pmDetailKw.toFixed(1)} kW`, color: pm.detail.live ? 'var(--text-primary)' : 'var(--text-muted)' }] : []),
    { label: 'Ambient Temp', value: `${plcData.ambientTemp.toFixed(1)} °C`,       color: 'var(--text-secondary)' },
    { label: 'Pi5 Temp',     value: `${plcData.pi5Temp.toFixed(1)} °C`,           color: plcData.pi5Temp > 70 ? 'var(--warn-text)' : 'var(--text-secondary)' },
  ];

  const estop      = live ? plcData.emergencyStop ?? null : null;
  const estopHeads = plcData.emergencyHeads ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Emergency stop pressed */}
      {estop === true && (
        <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0.75rem 1rem', background: 'var(--error-bg)', border: '1px solid var(--error)' }}>
          <span className="led led-error led-pulse" />
          <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--error-text)' }}>EMERGENCY STOP PRESSED</span>
          {estopHeads.length > 0 && (
            <span style={{ fontSize: 12, color: 'var(--error-text)' }}>Head {estopHeads.join(', ')}</span>
          )}
        </div>
      )}

      <LiveLine plcLive={plcLive} delays={plcLive ? delayParts(plcData) : []} />

      {/* Summary */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
        {summaryStats.map(s => (
          <div key={s.label} className="card" style={{ padding: '0.875rem' }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: s.color, marginBottom: 2 }}>{s.value}</div>
            <div className="stat-label">{s.label}</div>
          </div>
        ))}
      </div>

      {/* Station status in one line (design B, 2026-12-13) */}
      <StationStrip plcData={plcData} estop={estop} estopHeads={estopHeads} stationId={stationId} live={live} />

      {/* Head cards: V2G list on the left of each card, readings on the right. Two per row on a wide screen. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(560px, 1fr))', gap: '1rem', alignItems: 'start' }}>
        <HeadCard head={plcData.head1} live={live} pm={pmFor(1)} />
        {showHead2 && <HeadCard head={plcData.head2} live={live} pm={pmFor(2)} />}
      </div>

      {/* Power module notes (from the old Power Module tab) */}
      {pm?.detail?.live && pm.detail.r6Closed === true && (
        <div className="card" style={{ padding: '0.6rem 1rem', background: 'var(--info-bg)', border: '1px solid var(--border-subtle)', fontSize: 11, color: 'var(--info-text)' }}>
          R6 closed — DC buses CN1 and CN2 are joined: modules of both buses can feed one head, so module rows are grouped by bus, not by the head they deliver to.
        </div>
      )}
      {pm?.detail?.live && pm.detail.problems.length > 0 && (
        <div className="card" style={{ padding: '0.6rem 1rem', background: 'var(--warn-bg)', border: '1px solid var(--warn)', fontSize: 11, color: 'var(--warn-text)', fontFamily: 'monospace' }}>
          {pm.detail.problems.map((p, i) => <div key={i}>{p}</div>)}
        </div>
      )}
      {pm && !pm.detail && pm.controllerType === 'vector' && (
        <div className="card" style={{ padding: '0.6rem 1rem', fontSize: 11, color: 'var(--text-muted)' }}>
          Per-module data (kW per module) is not sent by this cabinet. It needs PM Debug Monitor running in Node-RED
          (Monitor v9 then sends it as <code>power_module.detail</code>).
        </div>
      )}
      {pm && !pm.pmCollection && (
        <div className="card" style={{ padding: '0.75rem 1rem', background: 'var(--warn-bg)', border: '1px solid var(--warn)' }}>
          <div style={{ fontSize: 11, color: 'var(--warn-text)', fontWeight: 600, marginBottom: 4 }}>Power Module Collection not set</div>
          <div style={{ fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
            This station has no Power Module Collection in Station Config, so the backend saves no power module
            history and the module counts stay empty
            {pm.stationName && <> (they read <code style={{ background: 'var(--bg-base)', padding: '1px 4px', borderRadius: 3 }}>PowerModule.{pm.stationName}</code> instead)</>}.
            Set it under Station Config → MongoDB Collections.
          </div>
        </div>
      )}

      {/* Timestamp */}
      <div style={{ fontSize: 10, color: 'var(--text-muted)', textAlign: 'right' }}>
        Last PLC payload: {fmtTs(plcData.timestamp)}
      </div>
    </div>
  );
}
