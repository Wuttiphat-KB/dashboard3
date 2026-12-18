'use client';

import { use, useState } from 'react';
import Link from 'next/link';
import { useFleet } from '@/lib/hooks/useFleet';
import { StationDashboardData, Station, METER_MAX_KWH } from '@/lib/types';
import { ZerotierCopy } from '@/components/ui/CopyButton';
import WarrantyBadge from '@/components/ui/WarrantyBadge';
import { warrantyStatus } from '@/lib/warranty';
import { NO_DATA, isNoDataState } from '@/lib/noDataLabels';
import { isPmStale, pmSilentFor, PM_TEMP_WARN_C } from '@/lib/pmStatus';
import { classifyState } from '@/lib/charging';
import { STATE_STYLE, fmtKw } from '@/components/charging/chargingUi';
import { useFleetMeterAnomalies } from '@/lib/hooks/useMeterAnomalies';
import { worstSeverity, type MeterFinding } from '@/lib/meterAnomaly';
import MeterAnomalyPanel from '@/components/meter/MeterAnomalyPanel';
import { FindingLine, SEV_STYLE } from '@/components/meter/meterAnomalyUi';

const OVERVIEW_TYPES = [
  { id: 'heartbeat',   label: 'Heartbeat'    },
  { id: 'powermodule', label: 'Power Module' },
  { id: 'meter',       label: 'Meter'        },
  { id: 'temperature', label: 'Temperature'  },
  { id: 'fanrpm',      label: 'Fan RPM'      },
  { id: 'device',      label: 'Device Status' },
  { id: 'scripts',     label: 'MQTT Scripts' },
] as const;

import { timeSince, fmtTs } from '@/lib/formatTime';

function StatusBadge({ status }: { status: 'online' | 'degraded' | 'offline' }) {
  const m = {
    online:   { badge: 'badge-ok',    led: 'led-ok led-pulse'   },
    degraded: { badge: 'badge-warn',  led: 'led-warn led-pulse'  },
    offline:  { badge: 'badge-error', led: 'led-error'           },
  };
  return (
    <span className={`badge ${m[status].badge}`}>
      <span className={`led ${m[status].led}`} />
      {status.toUpperCase()}
    </span>
  );
}

function deriveStatus(data: StationDashboardData): 'online' | 'degraded' | 'offline' {
  const hbs = data.heartbeats;
  const onCnt = hbs.filter(h => h.online).length;
  return onCnt === 0 ? 'offline' : onCnt === hbs.length ? 'online' : 'degraded';
}

function Shell({ station, data, children, customBadge, borderColor }: {
  station: Station;
  data: StationDashboardData;
  children: React.ReactNode;
  customBadge?: React.ReactNode;
  borderColor?: string;
}) {
  const st = deriveStatus(data);
  const warranty = warrantyStatus(station.commissioningDate, station.warrantyYears);
  const defaultBorder = st === 'offline' ? 'var(--error)' : st === 'degraded' ? 'var(--warn)' : 'var(--border)';
  return (
    <div className="card" style={{
      borderColor: borderColor ?? defaultBorder,
      display: 'flex', flexDirection: 'column', gap: 10,
    }}>
      {/* Name and badges share a row when they fit. A long name (e.g. "…(สถานียังไม่เปิดให้บริการ)")
          pushes the badges onto their own row below it instead of being squeezed beside them. */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 8, rowGap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', minWidth: 0, overflowWrap: 'anywhere' }}>{station.displayName}</div>
          {station.zerotierIp && (
            <span style={{ flexShrink: 0, display: 'inline-flex' }}><ZerotierCopy ip={station.zerotierIp} /></span>
          )}
        </div>
        {customBadge ?? <StatusBadge status={st} />}
      </div>
      <div style={{ height: 1, background: 'var(--border-subtle)' }} />
      {children}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', minHeight: 24, marginTop: 'auto', paddingTop: 2 }}>
        {warranty.state === 'expired' && (
          <WarrantyBadge commissioningDate={station.commissioningDate} warrantyYears={station.warrantyYears} />
        )}
        <Link href={`/station/${station.id}`} style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--info-text)', textDecoration: 'none', whiteSpace: 'nowrap' }}>
          View station →
        </Link>
      </div>
    </div>
  );
}


// ── Heartbeat ─────────────────────────────────────────────────────────────────
function HeartbeatCard({ station, data }: { station: Station; data: StationDashboardData }) {
  return (
    <Shell station={station} data={data}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {data.heartbeats.map(hb => (
          <div key={hb.key} style={{
            padding: '8px 10px',
            background: hb.online ? 'var(--ok-bg)' : 'var(--error-bg)',
            borderRadius: 6,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 3 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span className={`led ${hb.online ? 'led-ok led-pulse' : 'led-error'}`} />
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{hb.name}</span>
                {/* Only show connstate when the router is actually online — otherwise the
                    cached "Connected" string sticks around days after the device went down. */}
                {hb.key === 'router' && hb.online && hb.connstate && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{hb.connstate}</span>
                )}
              </div>
              <span style={{ fontSize: 12, color: hb.online ? 'var(--ok-text)' : 'var(--error-text)', fontWeight: 700 }}>
                {timeSince(hb.lastSeen)}
              </span>
            </div>
            <div style={{ fontSize: 11, fontFamily: 'monospace', color: hb.online ? 'var(--text-muted)' : 'var(--error-text)', paddingLeft: 17 }}>
              {fmtTs(hb.lastSeen)}
            </div>
          </div>
        ))}
      </div>
    </Shell>
  );
}

// ── Charge state badge (shared) ──────────────────────────────────────────────
function ChargeStateBadge({ state, powerKw, soc }: { state: string; powerKw: number; soc: number }) {
  const isCharging = state === 'Charging';
  const isFault    = state === 'Fault';
  const badgeCls   = isCharging ? 'badge-warn' : isFault ? 'badge-error' : 'badge-offline';
  const ledCls     = isCharging ? 'led-warn led-pulse' : isFault ? 'led-error' : '';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span className={`badge ${badgeCls}`}>
        <span className={`led ${ledCls}`} />
        {state}
      </span>
      {isCharging && (
        <span style={{ fontSize: 12, fontWeight: 700, fontFamily: 'monospace', color: 'var(--warn-text)' }}>
          {powerKw} kW · SOC {soc}%
        </span>
      )}
    </div>
  );
}

// ── Power Module ──────────────────────────────────────────────────────────────
// Badge = PM status (completeness vs expected count). No ONLINE / OFFLINE badge:
// an offline station (same heartbeat rule as the other overview cards) shows
// red instead — red border and red head blocks, like the Heartbeat page.
// A head whose last PM report is over a day old (lib/pmStatus.ts) shows
// "PM ไม่ส่งข้อมูล N วัน" in red; its block keeps the colour of its module count
// (green when full, 2026-12-18) and the badges don't change for it.
// A head whose PLC isn't sending (Charging column "PLC ไม่ส่งข้อมูล" /
// "ยังไม่เคยได้ข้อมูล PLC") gets a grey block; the count keeps its green / yellow.
// Each head has two columns: Power Module (count, PM temp) and Charging (state
// from the live PLC payload, kW · SOC while charging — HeadChargeState). The
// Charging page was merged into this one (2026-12-14, design option 4).
// PM temp at or above PM_TEMP_WARN_C is shown in red, without a "(≥ 60 °C)" note.
// All cards are the same height (grid rows 1fr, set where the grid is rendered)
// and the heads of a card share its height equally.
// ── Charge state of one head (Power Module card, right column) ───────────────
// Same colours as the old Charging page (lib/charging.ts classifyState +
// STATE_STYLE): Charging amber + pulsing, Ready / Available green, PreCharge /
// Finishing / Connected blue, Fault red, Offline and no-data labels grey.
// While charging: kW large + SOC as text (no SOC bar). The thin border keeps the
// badge readable on the head block's own green / yellow / red background.
function HeadChargeState({ state, powerKw, soc }: { state: string; powerKw: number; soc: number }) {
  const cls = classifyState(state);
  const st  = STATE_STYLE[cls];
  return (
    <>
      <span
        className={`badge ${st.badge}`}
        style={{ fontSize: 11, maxWidth: '100%', border: '1px solid color-mix(in srgb, currentColor 40%, transparent)' }}
      >
        <span className={`led ${st.led}`} style={st.ledStyle} />
        {state}
      </span>
      {cls === 'charging' && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap', marginTop: 5 }}>
          <span style={{ fontSize: 20, fontWeight: 800, fontFamily: 'monospace', lineHeight: 1, color: 'var(--warn-text)' }}>
            {fmtKw(powerKw)} kW
          </span>
          <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>SOC {soc}%</span>
        </div>
      )}
    </>
  );
}

/** Small caps label over the head block's two columns. */
const PM_COL_LABEL: React.CSSProperties = {
  fontSize: 10, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4,
};

function PowerModuleCard({ station, data }: { station: Station; data: StationDashboardData }) {
  const numHeads = station.chargerHeads || 2;
  const plcHeads = numHeads >= 2 ? [data.plcData.head1, data.plcData.head2] : [data.plcData.head1];
  const expFor = (head: number) =>
    head === 1 ? (station.expectedPmHead1 ?? station.expectedPmPerHead)
               : (station.expectedPmHead2 ?? station.expectedPmPerHead);

  // Determine PM completeness across all heads
  const headStatuses = data.powerModuleHeads.map(h => {
    const exp = expFor(h.head);
    const missing = Math.max(0, exp - h.pmCount);
    return { head: h.head, missing, isFull: missing === 0 && exp > 0 };
  });
  const allFull    = headStatuses.every(s => s.isFull);
  const anyMissing = headStatuses.some(s => s.missing > 0);

  // PM status: FULL (green) / INCOMPLETE (warn), from the module count only.
  // An offline station keeps its last known PM count; the card turns red and
  // the PM badge still says what that last count was.
  const offline    = deriveStatus(data) === 'offline';
  const cardBorder = offline ? 'var(--error)'
    : allFull ? 'var(--ok)' : anyMissing ? 'var(--warn)' : 'var(--border)';
  const cardBadge = (
    <span className={`badge ${allFull ? 'badge-ok' : 'badge-warn'}`} style={{ flexShrink: 0 }}>
      <span className={`led ${allFull ? 'led-ok led-pulse' : 'led-warn led-pulse'}`} />
      {allFull ? 'FULL' : 'INCOMPLETE'}
    </span>
  );

  return (
    <Shell station={station} data={data} customBadge={cardBadge} borderColor={cardBorder}>
      {/* Heads share the card's height equally (cards are made equal height by the grid). */}
      <div style={{ display: 'grid', gridAutoRows: '1fr', gap: 8, flex: 1 }}>
        {data.powerModuleHeads.map(h => {
          const exp = expFor(h.head);
          const missing = Math.max(0, exp - h.pmCount);
          const isFull = missing === 0 && exp > 0;
          const stale  = isPmStale(h.timestamp);
          // Stale PM data doesn't change the block colour (green when full); only the
          // "PM ไม่ส่งข้อมูล" line below is red (2026-12-18).
          const good   = isFull;
          const plc    = plcHeads.find(p => p.head === h.head);
          // PLC not sending for this head (station reachable): grey block (2026-12-18).
          const plcSilent = !!plc && (plc.chargeState === NO_DATA.plcStale || plc.chargeState === NO_DATA.plcNever);
          // Offline station: red block like the Heartbeat page's offline rows.
          const color  = offline ? 'var(--error)' : good ? 'var(--ok)' : 'var(--warn)';
          const bg     = offline ? 'var(--error-bg)' : plcSilent ? 'var(--bg-elevated)' : good ? 'var(--ok-bg)' : 'var(--warn-bg)';
          const border = offline ? 'var(--error)' : plcSilent ? 'var(--offline)' : good ? 'transparent' : 'var(--warn)';
          // 0 = no reading (lib/pmStatus.ts pmTempFromPayload)
          const tempC  = plc && plc.tempPowerModule !== 0 ? plc.tempPowerModule : null;
          const hot    = tempC !== null && tempC >= PM_TEMP_WARN_C;

          return (
            <div key={h.head} style={{
              padding: '10px 12px', background: bg, borderRadius: 8, border: `1px solid ${border}`,
              display: 'flex', flexDirection: 'column', gap: 8,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <div style={{
                  width: 22, height: 22, borderRadius: 4,
                  background: 'var(--info-bg)', color: 'var(--info-text)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 12, fontWeight: 700,
                }}>{h.head}</div>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>Head {h.head}</span>
              </div>
              {/* Two columns (design option 4, 2026-12-14): Power Module left, Charging right. */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                <div style={{ paddingRight: 12, borderRight: '1px solid var(--border)', minWidth: 0 }}>
                  <div style={PM_COL_LABEL}>Power Module</div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
                    <span style={{ fontSize: 26, fontWeight: 900, color, lineHeight: 1 }}>{h.pmCount}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>/ {exp}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                    temp{' '}
                    <span style={{
                      fontSize: 13, fontWeight: 700, fontFamily: 'monospace',
                      color: hot ? 'var(--error-text)' : tempC === null ? 'var(--text-muted)' : 'var(--text-primary)',
                    }}>
                      {tempC === null ? '—' : `${Number.isInteger(tempC) ? tempC : tempC.toFixed(1)} °C`}
                    </span>
                  </div>
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={PM_COL_LABEL}>Charging</div>
                  {plc
                    ? <HeadChargeState state={plc.chargeState} powerKw={plc.powerKw} soc={plc.soc} />
                    : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>—</span>}
                </div>
              </div>
              {missing > 0 && (
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--warn-text)' }}>
                  ⚠ {missing} module{missing > 1 ? 's' : ''} missing
                </div>
              )}
              {stale && (
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--error-text)' }}>
                  ⚠ PM ไม่ส่งข้อมูล {pmSilentFor(h.timestamp)}
                </div>
              )}
              <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--text-muted)', marginTop: 'auto' }}>
                {fmtTs(h.timestamp)} · {timeSince(h.timestamp)}
              </div>
            </div>
          );
        })}
      </div>
    </Shell>
  );
}

// ── Meter ─────────────────────────────────────────────────────────────────────
// Status here = "stalled" (no value change > 2 days), NOT online/offline.

// Meter anomalies (lib/meterAnomaly.ts, /api/meter-anomalies) outrank "stalled" for the badge and
// border; each one is listed under its head (or above the heads when it is about the whole station).
function MeterCard({ station, data, findings = [] }: { station: Station; data: StationDashboardData; findings?: MeterFinding[] }) {
  // Stalled flags come from API (server-side compared >2-day-old doc)
  const meterMeta = (data as any).__meterMeta || {};
  const stalled1 = !!meterMeta.stalled1;
  const stalled2 = !!meterMeta.stalled2;
  const latest = data.meterHistory[data.meterHistory.length - 1];
  const toKwh  = (wh: number) => (wh / 1000).toFixed(1);
  const numHeads = station.chargerHeads || 2;

  const meters = [
    { n: '1', stalled: stalled1, val: latest?.meter1Wh ?? 0, ts: latest?.timestamp1 ?? '' },
    ...(numHeads >= 2 ? [{ n: '2', stalled: stalled2, val: latest?.meter2Wh ?? 0, ts: latest?.timestamp2 ?? '' }] : []),
  ];

  const anyStalled = stalled1 || (numHeads >= 2 && stalled2);
  const worst = worstSeverity(findings);
  const stationLevel = findings.filter(f => f.head == null);
  const cardBorder = worst ? SEV_STYLE[worst].border : anyStalled ? 'var(--error)' : 'var(--border)';
  const cardBadge  = worst ? (
    <span className="badge" style={{ background: SEV_STYLE[worst].bg, color: SEV_STYLE[worst].text }}>
      <span className="led" style={{ background: SEV_STYLE[worst].border }} />
      {worst === 'critical' ? 'ค่าผิดปกติ' : worst === 'warning' ? 'เตือน' : 'ตั้งค่า'}
    </span>
  ) : anyStalled ? (
    <span className="badge badge-error">
      <span className="led led-error" />
      STALLED
    </span>
  ) : (
    <span className="badge badge-ok">
      <span className="led led-ok led-pulse" />
      ACTIVE
    </span>
  );

  return (
    <Shell station={station} data={data} customBadge={cardBadge} borderColor={cardBorder}>
      {stationLevel.map(f => <FindingLine key={f.rule} f={f} />)}
      {meters.map(({ n, stalled, val, ts }) => {
        const pct = Math.min((val / 1000 / METER_MAX_KWH) * 100, 100);
        const headFindings = findings.filter(f => f.head === Number(n));
        const headWorst = worstSeverity(headFindings);
        const ledColor = headWorst ? SEV_STYLE[headWorst].border : stalled ? 'var(--error)' : 'var(--ok)';
        // Tip color scales with fill: low = yellow (--warn), high = green (--ok)
        const fillColor = stalled
          ? 'var(--error)'
          : `linear-gradient(90deg, var(--warn), color-mix(in srgb, var(--ok) ${pct.toFixed(0)}%, var(--warn)))`;
        return (
          <div key={n} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <div style={{
                  width: 12, height: 12, borderRadius: '50%',
                  background: ledColor,
                  boxShadow: `0 0 6px ${ledColor}`,
                  animation: stalled || headWorst ? 'none' : 'pulse-led 2s ease-in-out infinite',
                }} />
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{numHeads > 1 ? `Meter ${n} (Head ${n})` : 'Meter'}</span>
              </div>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{toKwh(val)} kWh</span>
            </div>
            <div style={{ height: 7, background: 'var(--bg-elevated)', borderRadius: 4, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${pct}%`, background: fillColor, borderRadius: 4, transition: 'width 0.4s, background 0.3s' }} />
            </div>
            {ts && (
              <div style={{ fontSize: 10, fontFamily: 'monospace', color: stalled ? 'var(--error-text)' : 'var(--text-muted)' }}>
                {stalled ? 'Stalled · ' : ''}Last: {fmtTs(ts)} · {timeSince(ts)}
              </div>
            )}
            {headFindings.map(f => <FindingLine key={f.rule} f={f} />)}
          </div>
        );
      })}
    </Shell>
  );
}

// ── Temperature ───────────────────────────────────────────────────────────────
// Status here = temperature level (NORMAL / WARNING / CRITICAL), not online/offline.

interface RssiCategory { label: string; color: string; bg: string; }
function rssiCategory(rssi: number): RssiCategory {
  if (rssi === 0) return { label: '—',         color: 'var(--text-muted)',     bg: 'var(--bg-elevated)' };
  if (rssi >= -70) return { label: 'Excellent', color: '#1a7f37',               bg: 'rgba(63, 185, 80, 0.18)' };
  if (rssi >= -80) return { label: 'Good',      color: '#9a8a00',               bg: 'rgba(210, 180, 50, 0.20)' };
  if (rssi >= -90) return { label: 'Fair',      color: '#b35900',               bg: 'rgba(255, 140, 50, 0.22)' };
  return            { label: 'Weak',      color: '#a40e26',               bg: 'rgba(248, 81, 73, 0.20)' };
}

const ROUTER_STALE_MS = 5 * 60 * 1000;
function routerIsStale(rd: { online: boolean; lastSeen: string }): boolean {
  if (!rd.online) return true;
  if (!rd.lastSeen) return true;
  const t = new Date(rd.lastSeen).getTime();
  if (isNaN(t)) return true;
  return Date.now() - t >= ROUTER_STALE_MS;
}

function TemperatureCard({ station, data }: { station: Station; data: StationDashboardData }) {
  // No router data for ≥ 5 min → reset all derived values.
  // Derive staleness from lastSeen so the display always matches what the user sees.
  const isStale = routerIsStale(data.routerData);
  const current = isStale ? 0 : data.routerData.tempRaw / 10;
  const hasData = !isStale && current > 0;

  // Temperature thresholds — NOT related to online/offline
  const isCritical = hasData && current >= 80;
  const isWarning  = hasData && current >= 70 && current < 80;
  const tempColor  = !hasData ? 'var(--text-muted)' : isCritical ? 'var(--error)' : isWarning ? 'var(--warn)' : 'var(--ok)';
  const pct        = hasData ? Math.min((current / 120) * 100, 100) : 0;

  const rssi = isStale ? 0 : (data.routerData.rssi || 0);
  const rssiCat = rssiCategory(rssi);

  // Card-level status from temperature, not heartbeat
  const cardBorder = isCritical ? 'var(--error)' : isWarning ? 'var(--warn)' : 'var(--border)';
  const cardBadge = (
    <span className={`badge ${isCritical ? 'badge-error' : isWarning ? 'badge-warn' : 'badge-ok'}`}>
      <span className={`led ${isCritical ? 'led-error' : isWarning ? 'led-warn led-pulse' : 'led-ok led-pulse'}`} />
      {!hasData ? 'NO DATA' : isCritical ? 'CRITICAL' : isWarning ? 'WARNING' : 'NORMAL'}
    </span>
  );

  // Larger gauge — temperature is the hero element
  const gaugeR = 52;
  const gaugeC = 2 * Math.PI * gaugeR;
  const gaugeSize = 130;

  return (
    <Shell station={station} data={data} customBadge={cardBadge} borderColor={cardBorder}>
      {/* HERO: Big centered temperature gauge */}
      <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0 6px' }}>
        <div style={{ position: 'relative' }}>
          <svg width={gaugeSize} height={gaugeSize} viewBox={`0 0 ${gaugeSize} ${gaugeSize}`}>
            <circle cx={gaugeSize / 2} cy={gaugeSize / 2} r={gaugeR} fill="none" stroke="var(--bg-elevated)" strokeWidth="9" />
            <circle cx={gaugeSize / 2} cy={gaugeSize / 2} r={gaugeR} fill="none"
              stroke={tempColor} strokeWidth="9"
              strokeDasharray={`${(pct / 100) * gaugeC} ${gaugeC}`}
              strokeLinecap="round" transform={`rotate(-90 ${gaugeSize / 2} ${gaugeSize / 2})`}
              style={{ transition: 'stroke-dasharray 0.4s ease, stroke 0.3s ease' }} />
          </svg>
          <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontSize: 38, fontWeight: 900, color: tempColor, lineHeight: 1, letterSpacing: '-0.02em' }}>
              {hasData ? current.toFixed(0) : '—'}
            </span>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)', marginTop: 4, letterSpacing: '0.05em' }}>°C</span>
          </div>
        </div>
      </div>

      {/* Secondary: compact RSSI pill */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '4px 2px' }}>
        <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          Signal
        </span>
        <div style={{
          display: 'inline-flex', alignItems: 'center', gap: 7,
          padding: '3px 10px', borderRadius: 12,
          background: rssiCat.bg, border: `1px solid ${rssiCat.color}`,
        }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: rssiCat.color, letterSpacing: '0.02em' }}>
            {rssiCat.label}
          </span>
          <span style={{ fontSize: 11, fontWeight: 600, color: rssiCat.color, fontFamily: 'monospace', opacity: 0.85 }}>
            {rssi !== 0 ? `${rssi}` : '—'} <span style={{ fontSize: 9, opacity: 0.7 }}>dBm</span>
          </span>
        </div>
      </div>

      <div style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--text-muted)' }}>
        Last: {fmtTs(data.routerData.lastSeen)} · {timeSince(data.routerData.lastSeen)}
      </div>
    </Shell>
  );
}

// ── Fan RPM ───────────────────────────────────────────────────────────────────
function FanRPMCard({ station, data }: { station: Station; data: StationDashboardData }) {
  const FAN_MAX  = 7000;
  const entries  = Object.entries(data.fanData.fans).sort((a, b) =>
    parseInt(a[0].replace('FAN ', '')) - parseInt(b[0].replace('FAN ', ''))
  );
  const runningN = entries.filter(([, r]) => r > 0).length;
  const numHeads = station.chargerHeads || 2;
  const plcHeads = numHeads >= 2 ? [data.plcData.head1, data.plcData.head2] : [data.plcData.head1];

  return (
    <Shell station={station} data={data}>
      {/* Charge state per head */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 2 }}>
        {plcHeads.map(p => (
          <div key={p.head} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {numHeads > 1 && (
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', width: 20, flexShrink: 0 }}>H{p.head}</span>
            )}
            <ChargeStateBadge state={p.chargeState} powerKw={p.powerKw} soc={p.soc} />
          </div>
        ))}
      </div>

      {/* Router temp + fan brand row */}
      {(() => {
        const stale = routerIsStale(data.routerData);
        const tempC = stale ? null : data.routerData.tempRaw / 10;
        const tempColor = tempC == null
          ? 'var(--text-muted)'
          : tempC >= 80 ? 'var(--error-text)'
          : tempC >= 70 ? 'var(--warn-text)'
          : 'var(--ok-text)';
        return (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 8, padding: '6px 8px', background: 'var(--bg-elevated)', borderRadius: 6,
            marginBottom: 4,
          }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {station.fanBrand || 'EBM'} · Router
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color: tempColor, fontFamily: 'monospace' }}>
              {tempC == null ? '—' : `${tempC.toFixed(1)} °C`}
            </span>
          </div>
        );
      })()}

      {/* Fans in 2 columns — odd FAN numbers on the left, even on the right.
          No more bar gauge: just FAN name + big RPM number for readability. */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 14px' }}>
        {entries.map(([name, rpm]) => {
          const pct    = Math.min((rpm / FAN_MAX) * 100, 100);
          const isIdle = rpm === 0;
          const fc     = isIdle ? 'var(--text-muted)' : pct < 50 ? 'var(--warn-text)' : 'var(--ok-text)';
          const n      = parseInt(name.replace('FAN ', '')) || 1;
          // Odd → left column (1), even → right column (2)
          const col    = (n % 2 === 1) ? 1 : 2;
          return (
            <div key={name} style={{
              gridColumn: col,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '4px 8px',
              background: 'var(--bg-elevated)',
              borderRadius: 6,
            }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)' }}>{name}</span>
              <span style={{ fontSize: 16, fontWeight: 800, color: fc, fontFamily: 'monospace', lineHeight: 1 }}>
                {isIdle ? '0' : rpm.toFixed(0)}
              </span>
            </div>
          );
        })}
      </div>
      {/* Station offline → the API sends no readings (the last snapshot isn't
          current), so the grid above is empty; say why instead of "0/0". */}
      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
        {data.fanData.live === false
          ? `No live fan data — station offline${data.fanData.timestamp ? ` · last update ${timeSince(data.fanData.timestamp)}` : ''}`
          : `${runningN}/${entries.length} fans running`}
      </div>
    </Shell>
  );
}

// ── Device Status ─────────────────────────────────────────────────────────────
// Monitors HMI / PLC device status plus per-head cable terminal temps
// pulled from the PLC topic. "Inactive" status or temp ≥ 190 °C is flagged as
// a danger condition.
const TEMP_DANGER_C  = 190;
const TEMP_WARNING_C = 150;

function DeviceStatusCard({ station, data }: { station: Station; data: StationDashboardData }) {
  const ds = (data as any).__deviceStatus as
    | { hmi: string; plc1: string; plc2: string;
        imd?: string; emergencyActive?: boolean; tempSensorFaults?: string[];
        head1: { tempPos: number | null; tempNeg: number | null }; head2: { tempPos: number | null; tempNeg: number | null }; }
    | undefined;

  const numHeads = station.chargerHeads || 2;
  // DWIN displays don't report active/inactive — treat as N/A and skip from
  // danger detection. Phoenix is the default for legacy / unset stations.
  const hmiBrand: 'Phoenix' | 'DWIN' = (station.hmiBrand as any) || 'Phoenix';
  const ignoreHmi = hmiBrand === 'DWIN';

  const statusOk = (s: string) => s === 'Active';
  const tempLevel = (t: number) => t >= TEMP_DANGER_C ? 'danger' : t >= TEMP_WARNING_C ? 'warn' : 'ok';

  // Roll-up — any danger condition flips the card.
  const inactiveStatuses: string[] = [];
  if (ds) {
    if (!ignoreHmi && !statusOk(ds.hmi))  inactiveStatuses.push('HMI');
    if (!statusOk(ds.plc1)) inactiveStatuses.push('PLC1');
    if (!statusOk(ds.plc2)) inactiveStatuses.push('PLC2');
    if (ds.imd != null && !statusOk(ds.imd)) inactiveStatuses.push('IMD');
  }

  // Only readings the PLC actually sent count toward the roll-up (null = nothing received).
  const allTemps: number[] = (ds ? [
    ds.head1.tempPos, ds.head1.tempNeg,
    ...(numHeads >= 2 ? [ds.head2.tempPos, ds.head2.tempNeg] : []),
  ] : []).filter((t): t is number => t != null);
  const maxTemp = allTemps.length ? Math.max(...allTemps) : 0;
  const tempState = tempLevel(maxTemp);

  // Vector-only safety bits — Phoenix payloads leave these undefined.
  const emergencyActive  = !!ds?.emergencyActive;
  const tempSensorFaults = ds?.tempSensorFaults || [];

  const hasDanger = inactiveStatuses.length > 0 || tempState === 'danger' || emergencyActive;
  const hasWarn   = !hasDanger && (tempState === 'warn' || tempSensorFaults.length > 0);
  // No live PLC payload (the API omits deviceStatus): an offline station keeps
  // Shell's OFFLINE badge and red border; a reachable one shows NO DATA.
  const stationOffline = deriveStatus(data) === 'offline';
  const cardBorder = !ds ? (stationOffline ? undefined : 'var(--border)')
    : hasDanger ? 'var(--error)' : hasWarn ? 'var(--warn)' : 'var(--ok)';
  const cardBadge  = !ds ? (stationOffline ? undefined : (
    <span className="badge badge-offline"><span className="led" />NO DATA</span>
  )) : hasDanger ? (
    <span className="badge badge-error"><span className="led led-error" />DANGER</span>
  ) : hasWarn ? (
    <span className="badge badge-warn"><span className="led led-warn led-pulse" />WARNING</span>
  ) : (
    <span className="badge badge-ok"><span className="led led-ok led-pulse" />NORMAL</span>
  );

  // Status pill renderer. `ignored` = device brand doesn't report status
  // (e.g., DWIN HMI) — render neutral N/A with the brand as a hint.
  function StatusPill({ label, value, ignored, brandHint }: {
    label: string; value: string; ignored?: boolean; brandHint?: string;
  }) {
    if (ignored) {
      return (
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: 6, padding: '4px 8px', borderRadius: 4, background: 'var(--bg-elevated)',
          border: '1px dashed var(--border)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="led" />
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)' }}>{label}</span>
            {brandHint && (
              <span style={{ fontSize: 9, color: 'var(--text-muted)', fontFamily: 'monospace' }}>· {brandHint}</span>
            )}
          </div>
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', fontFamily: 'monospace' }}>N/A</span>
        </div>
      );
    }
    const ok = statusOk(value);
    const noData = isNoDataState(value);  // no value / reason label → grey, not red
    const color   = ok ? 'var(--ok-text)'   : noData ? 'var(--text-muted)' : 'var(--error-text)';
    const bg      = ok ? 'var(--ok-bg)'     : noData ? 'var(--bg-elevated)' : 'var(--error-bg)';
    const ledCls  = ok ? 'led-ok led-pulse' : noData ? '' : 'led-error';
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: 6, padding: '4px 8px', borderRadius: 4, background: bg,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className={`led ${ledCls}`} />
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)' }}>{label}</span>
          {brandHint && (
            <span style={{ fontSize: 9, color: 'var(--text-muted)', fontFamily: 'monospace' }}>· {brandHint}</span>
          )}
        </div>
        <span style={{ fontSize: 11, fontWeight: 700, color, fontFamily: 'monospace' }}>{value}</span>
      </div>
    );
  }

  // Shows the value exactly as the PLC reported it (0 and negatives included).
  // "—" only when no value was received at all (value === null).
  function TempPill({ label, value }: { label: string; value: number | null }) {
    const lvl = value == null ? 'none' : tempLevel(value);
    const color = lvl === 'danger' ? 'var(--error-text)' : lvl === 'warn' ? 'var(--warn-text)' : lvl === 'none' ? 'var(--text-muted)' : 'var(--ok-text)';
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '4px 8px', borderRadius: 4, background: 'var(--bg-elevated)',
      }}>
        <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>
        <span style={{ fontSize: 13, fontWeight: 800, color, fontFamily: 'monospace' }}>
          {value != null ? String(Number(value.toFixed(1))) : '—'}<span style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 2 }}>°C</span>
        </span>
      </div>
    );
  }

  return (
    <Shell station={station} data={data} customBadge={cardBadge} borderColor={cardBorder}>
      {!ds ? (
        <div style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', padding: '1rem' }}>
          No PLC data available
        </div>
      ) : (
        <>
          {/* Device statuses */}
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>
            Device Status
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginBottom: 8 }}>
            <StatusPill label="PLC1" value={ds.plc1} />
            <StatusPill label="PLC2" value={ds.plc2} />
            <StatusPill label="HMI"  value={ds.hmi}  ignored={ignoreHmi} brandHint={hmiBrand} />
            {ds.imd != null && <StatusPill label="IMD" value={ds.imd} />}
          </div>

          {/* Emergency button banner — Vector-only safety override */}
          {emergencyActive && (
            <div style={{
              marginBottom: 8, padding: '6px 10px', background: 'var(--error-bg)',
              border: '1px solid var(--error)', borderRadius: 4,
              fontSize: 11, color: 'var(--error-text)', fontWeight: 700,
              display: 'flex', alignItems: 'center', gap: 6,
            }}>
              <span className="led led-error" />
              EMERGENCY STOP ACTIVE
            </div>
          )}

          {/* Per-head cable temps */}
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>
            Cable Temperature
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 3 }}>HEAD 1</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                <TempPill label="+ Term" value={ds.head1.tempPos} />
                <TempPill label="– Term" value={ds.head1.tempNeg} />
              </div>
            </div>
            {numHeads >= 2 && (
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 3 }}>HEAD 2</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                  <TempPill label="+ Term" value={ds.head2.tempPos} />
                  <TempPill label="– Term" value={ds.head2.tempNeg} />
                </div>
              </div>
            )}
          </div>

          {/* Faulty temp-sensor warning (Vector-only) — not a hard danger,
              just a heads-up that the cable temp reading is incomplete. */}
          {tempSensorFaults.length > 0 && (
            <div style={{
              marginTop: 8, padding: '6px 10px', background: 'var(--warn-bg)',
              border: '1px solid var(--warn)', borderRadius: 4,
              fontSize: 11, color: 'var(--warn-text)', fontWeight: 600,
            }}>
              ⚠ Faulty temp sensors: {tempSensorFaults.join(', ')}
            </div>
          )}

          {/* Issue summary */}
          {hasDanger && (
            <div style={{
              marginTop: 8, padding: '6px 10px', background: 'var(--error-bg)',
              borderRadius: 4, fontSize: 11, color: 'var(--error-text)', fontWeight: 600,
            }}>
              ⚠ {[
                inactiveStatuses.length > 0 && `Inactive: ${inactiveStatuses.join(', ')}`,
                tempState === 'danger' && `Temp ${maxTemp.toFixed(0)}°C ≥ ${TEMP_DANGER_C}°C`,
              ].filter(Boolean).join(' · ')}
            </div>
          )}
        </>
      )}
    </Shell>
  );
}

// ── MQTT Scripts ──────────────────────────────────────────────────────────────
function ScriptsCard({ station, data }: { station: Station; data: StationDashboardData }) {
  const online  = data.scripts.filter(s => s.online).length;
  const offline = data.scripts.filter(s => !s.online);
  return (
    <Shell station={station} data={data}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
        <div style={{ fontSize: 20, fontWeight: 800, color: online === data.scripts.length ? 'var(--ok)' : 'var(--warn-text)' }}>
          {online}<span style={{ fontSize: 13, color: 'var(--text-muted)', fontWeight: 400 }}>/{data.scripts.length}</span>
        </div>
        <span className={`badge ${offline.length === 0 ? 'badge-ok' : 'badge-warn'}`}>
          {offline.length === 0 ? 'ALL RUNNING' : `${offline.length} STOPPED`}
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {data.scripts.map(s => (
          <div key={s.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className={`led ${s.online ? 'led-ok led-pulse' : 'led-error'}`} />
            <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--text-secondary)', flex: 1 }}>{s.name}.py</span>
            <span style={{ fontSize: 10, color: s.online ? 'var(--text-muted)' : 'var(--error-text)' }}>
              {timeSince(s.lastHeartbeat)}
            </span>
          </div>
        ))}
      </div>
    </Shell>
  );
}

const STATUS_ORDER: Record<string, number> = { offline: 0, degraded: 1, online: 2 };

// Meter tab stat-card filters.
type MeterFilter = 'all' | 'normal' | 'stalled' | 'anomaly';
const METER_FILTER_LABEL: Record<Exclude<MeterFilter, 'all'>, string> = {
  normal: 'ปกติทุกหัว', stalled: 'ไม่มี session จบ > 2 วัน', anomaly: 'ค่าผิดปกติ',
};

// Power Module tab stat-card filters (user 2026-12-18 "ให้กดดูแต่ละการ์ดได้ด้วย").
// "PLC ไม่ส่งข้อมูล" (2026-12-18): station online but its PLC payload isn't arriving —
// e.g. the cabinet's PLC script (Pi5 PLCParameter.py) is down; same rule as the grey head block.
type PmFilter = 'all' | 'normal' | 'pmOffline' | 'stale' | 'plcSilent' | 'stationOffline';
const PM_FILTER_LABEL: Record<Exclude<PmFilter, 'all'>, string> = {
  normal: 'PM ครบทุกหัว', pmOffline: 'power module ดับ (ไม่นับสถานีที่ offline / PLC ไม่ส่งข้อมูล)',
  stale: 'PM ไม่ส่งข้อมูลเกิน 1 วัน', plcSilent: 'PLC ไม่ส่งข้อมูล (สถานียัง online)',
  stationOffline: 'offline',
};
const PM_FILTER_TONE: Record<Exclude<PmFilter, 'all'>, { b: string; bg: string }> = {
  normal:         { b: 'var(--ok)',      bg: 'var(--ok-bg)' },
  pmOffline:      { b: 'var(--error)',   bg: 'var(--error-bg)' },
  stale:          { b: 'var(--warn)',    bg: 'var(--warn-bg)' },
  plcSilent:      { b: 'var(--offline)', bg: 'var(--bg-elevated)' },  // like the grey head blocks
  stationOffline: { b: 'var(--error)',   bg: 'var(--error-bg)' },
};

// ── Page ───────────────────────────────────────────────────────────────────────
export default function OverviewPage({ params }: { params: Promise<{ type: string }> }) {
  const { type }   = use(params);
  const [search, setSearch] = useState('');
  const [sort, setSort]     = useState<'az' | 'problems'>('az');
  // "หมดประกันแล้ว" stat card toggles this: show only stations whose warranty has ended.
  const [expiredOnly, setExpiredOnly] = useState(false);
  // Meter tab only: every stat card is a filter (Total = all; ปกติ / ไม่มี session / ค่าผิดปกติ toggle).
  const [meterFilter, setMeterFilter] = useState<MeterFilter>('all');
  // Power Module tab only: Normal / Offline PM / Stale / Station Offline cards toggle a filter.
  const [pmFilter, setPmFilter] = useState<PmFilter>('all');
  const { fleet, loading: fleetLoading } = useFleet();
  const meterAnomalies = useFleetMeterAnomalies(type === 'meter');
  const findingsByStation = new Map<string, MeterFinding[]>();
  if (type === 'meter') {
    for (const f of meterAnomalies.data?.findings ?? []) {
      const list = findingsByStation.get(f.stationId);
      if (list) list.push(f); else findingsByStation.set(f.stationId, [f]);
    }
  }
  const meterFilterOn: MeterFilter = type === 'meter' ? meterFilter : 'all';
  const pmFilterOn: PmFilter = type === 'powermodule' ? pmFilter : 'all';
  const current = OVERVIEW_TYPES.find(t => t.id === type) ?? OVERVIEW_TYPES[0];

  // Build StationDashboardData from fleet API only
  const allData = fleet.map(fl => {
    const station: Station = {
      id: fl.station.id, name: fl.station.name, displayName: fl.station.displayName,
      zerotierIp: fl.station.zerotierIp,
      commissioningDate: fl.station.commissioningDate,
      warrantyYears: fl.station.warrantyYears,
      location: '', chargerHeads: fl.station.chargerHeads,
      expectedPmPerHead: fl.station.expectedPmPerHead,
      expectedPmHead1: fl.station.expectedPmHead1 ?? fl.station.expectedPmPerHead,
      expectedPmHead2: fl.station.expectedPmHead2 ?? fl.station.expectedPmPerHead,
      fanBrand: fl.station.fanBrand,
      hmiBrand: fl.station.hmiBrand,
      mqttTopics: { heartbeat: '', heartbeatPi5: '', router: '', meter: '', powerModule: '', faultStatus: '', statePlc: '', fanRPM: '', plc: '' },
      mongoCollections: { powerModule: '', meter: '', heartbeatFallingEdge: '', router: '', statePlc: '' },
      telegram: { chatId: '', botToken: '', enabled: false }, createdAt: '',
    };
    const data: StationDashboardData = {
      stationId: fl.station.id,
      heartbeats: [
        { name: 'OCPP Device', key: 'heartbeat' as const,    topic: '', lastSeen: fl.heartbeat.lastSeen || '', online: fl.heartbeat.online },
        ...(fl.station.hasPi5 !== false ? [{
          name: 'Pi5', key: 'heartbeatPi5' as const, topic: '', lastSeen: fl.pi5.lastSeen || '', online: fl.pi5.online,
        }] : []),
        { name: 'Router',      key: 'router' as const,       topic: '', lastSeen: fl.router.lastSeen || '',   online: fl.router.online, connstate: fl.router.connstate },
      ],
      routerData: {
        connstate: fl.router.connstate,
        tempRaw: fl.router.tempRaw ?? 0,
        rssi: fl.router.rssi ?? 0,
        rsrp: 0, rsrq: 0, sinr: 0,
        conntype: fl.router.conntype ?? '',
        operator: '', opernum: 0, ip: [], model: '', manuf: '', imei: '', iccid: '',
        lastSeen: fl.router.lastSeen || '', online: fl.router.online,
      },
      powerModuleHeads: fl.powerModule
        .filter(pm => pm.head <= (fl.station.chargerHeads || 2))
        .map(pm => ({
          head: pm.head, pmCount: pm.pmCount, voltage: pm.voltage, current: pm.current,
          powerKw: pm.powerKw, prevVoltage: 0, prevCurrent: 0, timestamp: pm.timestamp, online: pm.online,
        })),
      meterHistory: fl.meter.meter1Wh > 0 || fl.meter.meter2Wh > 0 ? [{
        meter1Wh: fl.meter.meter1Wh, meter2Wh: fl.meter.meter2Wh,
        timestamp1: fl.meter.timestamp1, timestamp2: fl.meter.timestamp2, timestamp: fl.meter.timestamp1,
      }] : [],
      meterLive: null,
      tempHistory: [],
      fanData: {
        fans: fl.fan?.fans || {},
        timestamp: fl.fan?.timestamp || '',
        live: fl.fan?.live !== false,
      },
      scripts: [
        { name: 'fault_status', description: 'Fault status heartbeat', mqttTopic: '', lastHeartbeat: fl.scripts?.faultStatus.lastHeartbeat || '', online: !!fl.scripts?.faultStatus.online, expectedInterval: 30 },
        { name: 'plc',          description: 'PLC data heartbeat',     mqttTopic: '', lastHeartbeat: fl.scripts?.plc.lastHeartbeat || '',         online: !!fl.scripts?.plc.online,         expectedInterval: 30 },
      ],
      plcData: {
        head1: { head: 1, chargeState: fl.plcHeads[0]?.chargeState || NO_DATA.noStateField, iRessState: 0, soc: fl.plcHeads[0]?.soc || 0, targetVoltage: 0, targetCurrent: 0, presentVoltage: 0, presentCurrent: 0, powerKw: fl.plcHeads[0]?.powerKw || 0, measuredVoltage: 0, measuredCurrent: 0, temp1Head: 0, temp2Head: 0, tempPowerModule: fl.plcHeads[0]?.pmTempC ?? 0, fanStatus: 0, headError: 0, errorMessage: '', cpStatus: 0, activeMld: 0, insulationFault: 0, warningInsulation: 0, maxPower: 0, maxCurrent: 0, maxVoltage: 0, icp: 0, usl: 0, dynamicMaxCurrent: 0, powerLimit: 0 },
        head2: { head: 2, chargeState: fl.plcHeads[1]?.chargeState || NO_DATA.noStateField, iRessState: 0, soc: fl.plcHeads[1]?.soc || 0, targetVoltage: 0, targetCurrent: 0, presentVoltage: 0, presentCurrent: 0, powerKw: fl.plcHeads[1]?.powerKw || 0, measuredVoltage: 0, measuredCurrent: 0, temp1Head: 0, temp2Head: 0, tempPowerModule: fl.plcHeads[1]?.pmTempC ?? 0, fanStatus: 0, headError: 0, errorMessage: '', cpStatus: 0, activeMld: 0, insulationFault: 0, warningInsulation: 0, maxPower: 0, maxCurrent: 0, maxVoltage: 0, icp: 0, usl: 0, dynamicMaxCurrent: 0, powerLimit: 0 },
        ambientTemp: 0, ambientHum: 0, ambientPressure: 0, pi5Temp: 0,
        hmiStatus: NO_DATA.notReported, plc1Status: NO_DATA.notReported, plc2Status: NO_DATA.notReported,
        lem1Status: NO_DATA.notReported, lem2Status: NO_DATA.notReported, fanStatus1_8: '0', timestamp: '',
      },
    };
    // Attach stalled meta from fleet API (used by MeterCard)
    (data as any).__meterMeta = { stalled1: fl.meter.stalled1, stalled2: fl.meter.stalled2 };
    // Attach device-status from fleet API (used by DeviceStatusCard)
    (data as any).__deviceStatus = fl.deviceStatus;
    return { station, data };
  }).sort((a, b) => {
    const an = a.station.displayName || a.station.name || a.station.id;
    const bn = b.station.displayName || b.station.name || b.station.id;
    return an.localeCompare(bn, undefined, { sensitivity: 'base', numeric: true });
  });

  // Warranty: counted over the whole fleet (not the search result), like the other stat cards.
  const isExpired = ({ station }: { station: Station }) =>
    warrantyStatus(station.commissioningDate, station.warrantyYears).state === 'expired';
  const expiredCount = allData.filter(isExpired).length;

  // Meter anomalies: stations with any finding (whole fleet), by their worst severity.
  const anomalyStations = allData.filter(x => findingsByStation.has(x.station.id));
  const anomalyBySeverity = { critical: 0, warning: 0, config: 0 };
  for (const x of anomalyStations) {
    const w = worstSeverity(findingsByStation.get(x.station.id) ?? []);
    if (w) anomalyBySeverity[w]++;
  }
  // Meter heads that are not "ปกติ": stalled, or named by an anomaly (a station-wide one counts for
  // every head). CP.py sends meter only when a session ends, so "stalled" just means no session
  // ended for 2 days — often no customers, hence not counted as strange.
  const headsOf = (x: { station: Station }) => ((x.station.chargerHeads || 2) >= 2 ? 2 : 1);
  const stalledHeads = (x: { station: Station; data: StationDashboardData }) => {
    const meta = (x.data as unknown as { __meterMeta?: { stalled1?: boolean; stalled2?: boolean } }).__meterMeta;
    return [meta?.stalled1 ? 1 : 0, headsOf(x) >= 2 && meta?.stalled2 ? 2 : 0].filter(h => h > 0);
  };
  const meterNotNormal = new Set<string>();
  for (const x of allData) {
    for (const h of stalledHeads(x)) meterNotNormal.add(`${x.station.id}:${h}`);
    for (const f of findingsByStation.get(x.station.id) ?? []) {
      if (f.head) meterNotNormal.add(`${x.station.id}:${f.head}`);
      else for (let h = 1; h <= headsOf(x); h++) meterNotNormal.add(`${x.station.id}:${h}`);
    }
  }
  const meterMatch = (x: { station: Station; data: StationDashboardData }) => {
    if (meterFilterOn === 'normal') {
      for (let h = 1; h <= headsOf(x); h++) if (meterNotNormal.has(`${x.station.id}:${h}`)) return false;
      return true;
    }
    if (meterFilterOn === 'stalled') return stalledHeads(x).length > 0;
    if (meterFilterOn === 'anomaly') return findingsByStation.has(x.station.id);
    return true;
  };
  // Power Module: one rule per stat card, used for both its number and its filter.
  type Row = { station: Station; data: StationDashboardData };
  const pmExpFor = (st: Station, head: number) =>
    head === 1 ? (st.expectedPmHead1 ?? st.expectedPmPerHead)
               : (st.expectedPmHead2 ?? st.expectedPmPerHead);
  const pmHeadsOf = (x: Row) => x.data.powerModuleHeads.filter(h => h.head <= (x.station.chargerHeads || 2));
  // "Normal" = every head expected to have PMs reports at least the expected count
  // (same as the card's FULL badge). Stale heads are counted separately.
  const pmIsNormal = (x: Row) => pmHeadsOf(x).every(h => {
    const exp = pmExpFor(x.station, h.head);
    return exp > 0 && h.pmCount >= exp;
  });
  // Modules not delivering: all expected modules of an offline head, else the missing ones.
  // Only real outages (user 2026-12-18 "เเค่ที่ power module ดับจริงๆ", "offline ก็ไม่ต้องนับ"):
  // offline stations and stations whose PLC isn't sending are left out — there the count is
  // only the last one received (on Phoenix the PM message is built from the PLC data).
  // They have their own "Station Offline" / "PLC ไม่ส่งข้อมูล" cards.
  const pmOfflineModules = (x: Row) => (pmStationOffline(x) || pmPlcSilent(x)) ? 0 : pmHeadsOf(x).reduce((sum, h) => {
    const exp = pmExpFor(x.station, h.head);
    return sum + (h.online ? Math.max(0, exp - h.pmCount) : exp);
  }, 0);
  const pmHasStale = (x: Row) => pmHeadsOf(x).some(h => isPmStale(h.timestamp));
  // Same heartbeat rule as the card's red "offline" look.
  const pmStationOffline = (x: Row) => deriveStatus(x.data) === 'offline';
  // PLC payload not arriving while the station is reachable (an offline station reads
  // 'Offline' instead). One payload covers both heads, so head 1 tells for the station.
  const pmPlcSilent = (x: Row) => {
    const st = x.data.plcData.head1.chargeState;
    return st === NO_DATA.plcStale || st === NO_DATA.plcNever;
  };
  const pmMatch = (x: Row) => {
    if (pmFilterOn === 'normal')         return pmIsNormal(x);
    if (pmFilterOn === 'pmOffline')      return pmOfflineModules(x) > 0;
    if (pmFilterOn === 'stale')          return pmHasStale(x);
    if (pmFilterOn === 'plcSilent')      return pmPlcSilent(x);
    if (pmFilterOn === 'stationOffline') return pmStationOffline(x);
    return true;
  };
  const stationNames = new Map(allData.map(x => [x.station.id, x.station.displayName || x.station.name || x.station.id]));

  // Search filter — guard against missing fields from API
  const searched = search.trim() === ''
    ? allData
    : allData.filter(({ station }) => {
        const q = search.toLowerCase();
        return (
          (station.id          || '').toLowerCase().includes(q) ||
          (station.name        || '').toLowerCase().includes(q) ||
          (station.displayName || '').toLowerCase().includes(q) ||
          (station.location    || '').toLowerCase().includes(q)
        );
      });
  const filtered = searched.filter(x => (!expiredOnly || isExpired(x)) && meterMatch(x) && pmMatch(x));
  // PM labels may start with a Latin word ("PLC …", "offline") → a space after "สถานีที่".
  const tabFilterLabel = meterFilterOn !== 'all' ? METER_FILTER_LABEL[meterFilterOn]
    : pmFilterOn !== 'all' ? ` ${PM_FILTER_LABEL[pmFilterOn]}` : null;
  // The anomaly table follows the same search / filters as the cards (server order kept).
  const shownIds = new Set(filtered.map(x => x.station.id));
  const visibleFindings = type === 'meter'
    ? (meterAnomalies.data?.findings ?? []).filter(f => shownIds.has(f.stationId))
    : [];

  // Sort — page-specific "Problems First" criteria
  const sorted = sort === 'problems'
    ? [...filtered].sort((a, b) => {
        if (type === 'powermodule') {
          const missingA = a.data.powerModuleHeads.reduce((s, h) => {
            const exp = h.head === 1 ? (a.station.expectedPmHead1 ?? a.station.expectedPmPerHead) : (a.station.expectedPmHead2 ?? a.station.expectedPmPerHead);
            return s + Math.max(0, exp - h.pmCount);
          }, 0);
          const missingB = b.data.powerModuleHeads.reduce((s, h) => {
            const exp = h.head === 1 ? (b.station.expectedPmHead1 ?? b.station.expectedPmPerHead) : (b.station.expectedPmHead2 ?? b.station.expectedPmPerHead);
            return s + Math.max(0, exp - h.pmCount);
          }, 0);
          if (missingB !== missingA) return missingB - missingA;  // most missing first
          const staleOf = (x: typeof a) => x.data.powerModuleHeads.filter(h => isPmStale(h.timestamp)).length;
          if (staleOf(b) !== staleOf(a)) return staleOf(b) - staleOf(a);  // then heads with stale PM data
          return STATUS_ORDER[deriveStatus(a.data)] - STATUS_ORDER[deriveStatus(b.data)];  // then offline / degraded
        }
        if (type === 'meter') {
          const headsA = a.station.chargerHeads || 2;
          const headsB = b.station.chargerHeads || 2;
          const stalledA = ((a.data as any).__meterMeta?.stalled1 ? 1 : 0) + (headsA >= 2 && (a.data as any).__meterMeta?.stalled2 ? 1 : 0);
          const stalledB = ((b.data as any).__meterMeta?.stalled1 ? 1 : 0) + (headsB >= 2 && (b.data as any).__meterMeta?.stalled2 ? 1 : 0);
          // Anomalies first (critical, warning, config), then stalled heads.
          const sevScore = (id: string) => {
            const w = worstSeverity(findingsByStation.get(id) ?? []);
            return w === 'critical' ? 300 : w === 'warning' ? 200 : w === 'config' ? 100 : 0;
          };
          return (sevScore(b.station.id) + stalledB) - (sevScore(a.station.id) + stalledA);
        }
        if (type === 'temperature') {
          const tempA = routerIsStale(a.data.routerData) ? 0 : a.data.routerData.tempRaw / 10;
          const tempB = routerIsStale(b.data.routerData) ? 0 : b.data.routerData.tempRaw / 10;
          return tempB - tempA;  // hottest first
        }
        if (type === 'device') {
          // Score = emergency (1e6) + inactive devices (×1000) + max cable temp.
          // Emergency dominates; inactive next; cable temp breaks ties.
          // DWIN HMI is excluded — those stations' HMI value is meaningless.
          const scoreOf = (x: typeof a) => {
            const ds = (x.data as any).__deviceStatus;
            if (!ds) return -1;  // No-data sinks to the bottom
            const numHeads = x.station.chargerHeads || 2;
            const ignoreHmi = (x.station.hmiBrand || 'Phoenix') === 'DWIN';
            const baseStatuses = ignoreHmi ? [ds.plc1, ds.plc2] : [ds.hmi, ds.plc1, ds.plc2];
            const allStatuses = ds.imd != null ? [...baseStatuses, ds.imd] : baseStatuses;
            const inact = allStatuses.filter((s: string) => s !== 'Active' && !isNoDataState(s)).length;
            const temps = [ds.head1?.tempPos || 0, ds.head1?.tempNeg || 0,
                           ...(numHeads >= 2 ? [ds.head2?.tempPos || 0, ds.head2?.tempNeg || 0] : [])];
            return (ds.emergencyActive ? 1_000_000 : 0) + inact * 1000 + Math.max(...temps);
          };
          return scoreOf(b) - scoreOf(a);  // worst first
        }
        return STATUS_ORDER[deriveStatus(a.data)] - STATUS_ORDER[deriveStatus(b.data)];
      })
    : filtered;

  // Fleet totals for heartbeat
  const hbFleet = (() => {
    const main   = allData.flatMap(x => x.data.heartbeats.filter(h => h.key === 'heartbeat'));
    const pi5    = allData.flatMap(x => x.data.heartbeats.filter(h => h.key === 'heartbeatPi5'));
    const router = allData.flatMap(x => x.data.heartbeats.filter(h => h.key === 'router'));
    return {
      mainOnline:   main.filter(h => h.online).length,     mainTotal:   main.length,
      pi5Online:    pi5.filter(h => h.online).length,      pi5Total:    pi5.length,
      routerOnline: router.filter(h => h.online).length,   routerTotal: router.length,
    };
  })();

  // Color helper for "X/Y online" style stats:
  //   ≥90%       → green
  //   ≥80%       → yellow
  //   <80%       → red
  const ratioColor = (n: number, total: number) => {
    if (total === 0) return 'var(--text-muted)';
    const pct = n / total;
    if (pct >= 0.90) return 'var(--ok-text)';
    if (pct >= 0.80) return 'var(--warn-text)';
    return 'var(--error-text)';
  };

  // Summary stats per type (computed from all data, not filtered)
  const stats = (() => {
    if (type === 'heartbeat') {
      return [
        { label: 'OCPP Device Online', value: `${hbFleet.mainOnline}/${hbFleet.mainTotal}`,     color: ratioColor(hbFleet.mainOnline,   hbFleet.mainTotal) },
        { label: 'Pi5 Online',         value: `${hbFleet.pi5Online}/${hbFleet.pi5Total}`,       color: ratioColor(hbFleet.pi5Online,    hbFleet.pi5Total) },
        { label: 'Router Online',      value: `${hbFleet.routerOnline}/${hbFleet.routerTotal}`, color: ratioColor(hbFleet.routerOnline, hbFleet.routerTotal) },
      ];
    }
    if (type === 'powermodule') {
      // Numbers from the same rules as the filters (pmIsNormal … above), over the whole fleet.
      const normalSt       = allData.filter(pmIsNormal).length;
      const staleSt        = allData.filter(pmHasStale).length;
      const offlinePmCount = allData.reduce((total, x) => total + pmOfflineModules(x), 0);
      const offlineSt      = allData.filter(pmStationOffline).length;
      const plcSilentSt    = allData.filter(pmPlcSilent).length;
      return [
        { label: 'Normal Stations',      value: `${normalSt}/${allData.length}`, color: ratioColor(normalSt, allData.length),                      pmFilter: 'normal' as const },
        { label: 'Offline Power Module', value: offlinePmCount,                  color: offlinePmCount > 0 ? 'var(--error-text)' : 'var(--text-muted)', pmFilter: 'pmOffline' as const },
        { label: 'Stale PM Data',        value: staleSt,                         color: staleSt > 0 ? 'var(--warn-text)' : 'var(--text-muted)',        pmFilter: 'stale' as const },
        { label: 'PLC ไม่ส่งข้อมูล',        value: plcSilentSt,                     color: plcSilentSt > 0 ? 'var(--warn-text)' : 'var(--text-muted)',    pmFilter: 'plcSilent' as const },
        { label: 'Station Offline',      value: offlineSt,                       color: offlineSt > 0 ? 'var(--error-text)' : 'var(--text-muted)',     pmFilter: 'stationOffline' as const },
      ];
    }
    if (type === 'meter') {
      // Total meters = sum of chargerHeads across stations (1-head stations contribute 1, 2-head contribute 2)
      const totalMeters = allData.reduce((s, x) => s + (x.station.chargerHeads || 2), 0);
      const stalled1 = allData.filter(x => (x.data as any).__meterMeta?.stalled1).length;
      const stalled2 = allData.filter(x => (x.station.chargerHeads || 2) >= 2 && (x.data as any).__meterMeta?.stalled2).length;
      const stalledTotal = stalled1 + stalled2;
      return [
        { label: 'Total Meters',             value: `${totalMeters}`,                   color: 'var(--text-primary)', filter: 'all' as const },
        { label: 'ปกติ',                      value: totalMeters - meterNotNormal.size, color: 'var(--ok)', filter: 'normal' as const },
        { label: 'ไม่มี session จบ > 2 วัน',   value: stalledTotal,                      color: stalledTotal > 0 ? 'var(--warn-text)' : 'var(--text-muted)', filter: 'stalled' as const },
      ];
    }
    if (type === 'temperature') {
      const temps = allData.map(x => routerIsStale(x.data.routerData) ? 0 : x.data.routerData.tempRaw / 10);
      const max   = Math.max(...temps);
      return [
        { label: 'Avg Temp', value: `${(temps.reduce((a, b) => a + b, 0) / Math.max(temps.length, 1)).toFixed(1)} °C`, color: 'var(--text-primary)' },
        { label: 'Max Temp', value: `${max.toFixed(1)} °C`, color: max >= 80 ? 'var(--error)' : 'var(--ok)' },
        { label: 'Alerts',   value: temps.filter(t => t >= 80).length, color: 'var(--error)' },
      ];
    }
    if (type === 'fanrpm') {
      // Top stats hidden by request — fans-running counter on each card is enough.
      return [];
    }
    if (type === 'scripts') {
      const all = allData.flatMap(x => x.data.scripts);
      return [
        { label: 'Total Scripts', value: all.length,                       color: 'var(--text-primary)' },
        { label: 'Running',       value: all.filter(s => s.online).length,  color: 'var(--ok)'   },
        { label: 'Stopped',       value: all.filter(s => !s.online).length, color: 'var(--error)' },
      ];
    }
    if (type === 'device') {
      let normal = 0, warning = 0, danger = 0;
      let maxTempSeen = 0;
      let inactiveDevices = 0;
      let emergencyCount = 0;
      for (const x of allData) {
        const ds = (x.data as any).__deviceStatus;
        if (!ds) continue;
        const numHeads = x.station.chargerHeads || 2;
        const ignoreHmi = (x.station.hmiBrand || 'Phoenix') === 'DWIN';
        const baseStatuses = ignoreHmi ? [ds.plc1, ds.plc2] : [ds.hmi, ds.plc1, ds.plc2];
        const allStatuses = ds.imd != null ? [...baseStatuses, ds.imd] : baseStatuses;
        const inact = allStatuses.filter((s: string) => s !== 'Active' && !isNoDataState(s)).length;
        inactiveDevices += inact;
        if (ds.emergencyActive) emergencyCount++;
        const temps = [ds.head1?.tempPos || 0, ds.head1?.tempNeg || 0,
                       ...(numHeads >= 2 ? [ds.head2?.tempPos || 0, ds.head2?.tempNeg || 0] : [])];
        const stTempMax = Math.max(...temps);
        if (stTempMax > maxTempSeen) maxTempSeen = stTempMax;
        if (inact > 0 || stTempMax >= TEMP_DANGER_C || ds.emergencyActive) danger++;
        else if (stTempMax >= TEMP_WARNING_C || (ds.tempSensorFaults || []).length > 0) warning++;
        else normal++;
      }
      return [
        { label: 'Normal',           value: `${normal}/${allData.length}`, color: ratioColor(normal, allData.length) },
        { label: 'Warning',          value: warning,                       color: warning > 0 ? 'var(--warn-text)' : 'var(--text-muted)' },
        { label: 'Danger',           value: danger,                        color: danger > 0 ? 'var(--error-text)' : 'var(--text-muted)' },
        { label: 'Inactive Devices', value: inactiveDevices,               color: inactiveDevices > 0 ? 'var(--error-text)' : 'var(--text-muted)' },
        { label: 'Emergency',        value: emergencyCount,                color: emergencyCount > 0 ? 'var(--error-text)' : 'var(--text-muted)' },
        { label: 'Max Cable Temp',   value: `${maxTempSeen.toFixed(0)} °C`, color: maxTempSeen >= TEMP_DANGER_C ? 'var(--error-text)' : maxTempSeen >= TEMP_WARNING_C ? 'var(--warn-text)' : 'var(--ok-text)' },
      ];
    }
    return [];
  })();

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: '1.25rem', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 className="section-title" style={{ fontSize: 18 }}>
            {current.label} — All Stations
          </h1>
          <p className="section-subtitle">
            {allData.length} stations
            {filtered.length !== allData.length && ` · ${filtered.length} shown`}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {/* Sort toggle */}
          <div style={{ display: 'flex', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
            <button
              onClick={() => setSort('az')}
              style={{
                padding: '5px 12px', fontSize: 11, fontFamily: 'var(--font-geist-mono), monospace',
                cursor: 'pointer', border: 'none',
                background: sort === 'az' ? 'var(--info-bg)' : 'transparent',
                color: sort === 'az' ? 'var(--info-text)' : 'var(--text-secondary)',
                fontWeight: sort === 'az' ? 600 : 400,
                borderRight: '1px solid var(--border)',
              }}
            >
              A-Z
            </button>
            <button
              onClick={() => setSort('problems')}
              style={{
                padding: '5px 12px', fontSize: 11, fontFamily: 'var(--font-geist-mono), monospace',
                cursor: 'pointer', border: 'none',
                background: sort === 'problems' ? 'var(--error-bg)' : 'transparent',
                color: sort === 'problems' ? 'var(--error-text)' : 'var(--text-secondary)',
                fontWeight: sort === 'problems' ? 600 : 400,
              }}
            >
              Problems First
            </button>
          </div>
          {/* Search */}
          <input
            type="text"
            className="input"
            placeholder="Search stations..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ width: 200, fontSize: 12 }}
          />
        </div>
      </div>

      {/* Type switcher tabs */}
      <div className="tabs" style={{ marginBottom: '1.25rem' }}>
        {OVERVIEW_TYPES.map(t => (
          <Link key={t.id} href={`/overview/${t.id}`} style={{ textDecoration: 'none' }}>
            <button className={`tab ${type === t.id ? 'tab-active' : ''}`}>
              {t.label}
            </button>
          </Link>
        ))}
      </div>

      {/* Stats — "หมดประกันแล้ว" (every tab) and every Meter- / Power Module-tab card filter the cards below */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
        {stats.map(s => {
          const body = (
            <>
              <div className="stat-value" style={{ color: s.color, fontSize: 22 }}>{s.value}</div>
              <div className="stat-label">{s.label}</div>
            </>
          );
          // Power Module tab: click = show only those stations, click again = all. One card at a
          // time, "หมดประกันแล้ว" included (user 2026-12-18 "การ์ด filter ได้ทีละอันพอ").
          if ('pmFilter' in s && s.pmFilter) {
            const f = s.pmFilter;
            const on = pmFilter === f;
            const tone = PM_FILTER_TONE[f];
            return (
              <button
                key={s.label}
                type="button"
                className="card"
                aria-pressed={on}
                onClick={() => { setPmFilter(v => (v === f ? 'all' : f)); setExpiredOnly(false); }}
                title={on ? 'แสดงทุกสถานี' : `แสดงเฉพาะสถานีที่ ${PM_FILTER_LABEL[f]}`}
                style={{
                  padding: '0.875rem', textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer',
                  borderColor: on ? tone.b : undefined,
                  background: on ? tone.bg : undefined,
                }}
              >
                {body}
              </button>
            );
          }
          if (!('filter' in s) || !s.filter) {
            return <div key={s.label} className="card" style={{ padding: '0.875rem' }}>{body}</div>;
          }
          // Meter tab: Total shows every station (and clears the warranty filter); the others toggle.
          const f = s.filter;
          const on = f !== 'all' && meterFilter === f;
          const tone = f === 'normal' ? { b: 'var(--ok)', bg: 'var(--ok-bg)' } : { b: 'var(--warn)', bg: 'var(--warn-bg)' };
          return (
            <button
              key={s.label}
              type="button"
              className="card"
              aria-pressed={f === 'all' ? undefined : on}
              onClick={() => {
                if (f === 'all') { setMeterFilter('all'); setExpiredOnly(false); }
                else setMeterFilter(v => (v === f ? 'all' : f));
              }}
              title={f === 'all' ? 'แสดงทุกสถานี' : on ? 'แสดงทุกสถานี' : `แสดงเฉพาะสถานีที่${f === 'normal' ? 'ปกติทุกหัว' : 'ไม่มี session จบ > 2 วัน'}`}
              style={{
                padding: '0.875rem', textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer',
                borderColor: on ? tone.b : undefined,
                background: on ? tone.bg : undefined,
              }}
            >
              {body}
            </button>
          );
        })}
        {type === 'meter' && (
          <button
            type="button"
            className="card"
            aria-pressed={meterFilter === 'anomaly'}
            onClick={() => setMeterFilter(v => (v === 'anomaly' ? 'all' : 'anomaly'))}
            title={meterFilter === 'anomaly' ? 'แสดงทุกสถานี' : 'แสดงเฉพาะสถานีที่ค่า meter ผิดปกติ'}
            style={{
              padding: '0.875rem', textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer',
              borderColor: meterFilter === 'anomaly' ? 'var(--error)' : undefined,
              background: meterFilter === 'anomaly' ? 'var(--error-bg)' : undefined,
            }}
          >
            <div className="stat-value" style={{ color: anomalyStations.length > 0 ? 'var(--error)' : 'var(--text-muted)', fontSize: 22 }}>
              {meterAnomalies.data ? anomalyStations.length : '…'}
            </div>
            <div className="stat-label">สถานีที่ค่าผิดปกติ</div>
            {anomalyStations.length > 0 && (
              <div style={{ fontSize: 11, color: 'var(--error-text)', marginTop: 2 }}>
                วิกฤต {anomalyBySeverity.critical} · เตือน {anomalyBySeverity.warning} · ตั้งค่า {anomalyBySeverity.config}
              </div>
            )}
          </button>
        )}
        <button
          type="button"
          className="card"
          aria-pressed={expiredOnly}
          // Clears the Power Module card filter: one filter card at a time there.
          onClick={() => { setPmFilter('all'); setExpiredOnly(v => !v); }}
          title={expiredOnly ? 'แสดงทุกสถานี' : 'แสดงเฉพาะสถานีที่หมดประกันแล้ว'}
          style={{
            padding: '0.875rem', textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer',
            borderColor: expiredOnly ? 'var(--error)' : undefined,
            background: expiredOnly ? 'var(--error-bg)' : undefined,
          }}
        >
          <div className="stat-value" style={{ color: expiredCount > 0 ? 'var(--error)' : 'var(--text-muted)', fontSize: 22 }}>{expiredCount}</div>
          <div className="stat-label">หมดประกันแล้ว</div>
        </button>
      </div>

      {type === 'meter' && (
        <MeterAnomalyPanel
          findings={visibleFindings}
          stationName={id => stationNames.get(id) ?? id}
          generatedAt={meterAnomalies.data?.generatedAt ?? null}
          loading={meterAnomalies.loading}
          error={meterAnomalies.error}
        />
      )}

      {/* No results — only show when not loading */}
      {sorted.length === 0 && !fleetLoading && (
        <div className="card" style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)' }}>
          {search.trim()
            ? `No stations match "${search}"${expiredOnly ? ' (หมดประกันแล้ว)' : ''}${tabFilterLabel ? ` (${tabFilterLabel.trim()})` : ''}`
            : expiredOnly && tabFilterLabel ? `ไม่มีสถานีที่หมดประกันแล้วและ${tabFilterLabel}`
            : expiredOnly ? 'ไม่มีสถานีที่หมดประกันแล้ว'
            : tabFilterLabel ? `ไม่มีสถานีที่${tabFilterLabel}`
            : 'No stations configured. Add one in Config.'}
        </div>
      )}

      {/* Cards grid */}
      {/* Power Module: every card as tall as the tallest one (user 2026-12-14 "ทำกรอบให้เท่ากัน"). */}
      <div className="overview-grid" style={type === 'powermodule' ? { gridAutoRows: '1fr' } : undefined}>
        {sorted.map(({ station, data }) => {
          if (type === 'heartbeat')   return <HeartbeatCard    key={station.id} station={station} data={data} />;
          if (type === 'powermodule') return <PowerModuleCard  key={station.id} station={station} data={data} />;
          if (type === 'meter')       return <MeterCard        key={station.id} station={station} data={data} findings={findingsByStation.get(station.id)} />;
          if (type === 'temperature') return <TemperatureCard  key={station.id} station={station} data={data} />;
          if (type === 'fanrpm')      return <FanRPMCard       key={station.id} station={station} data={data} />;
          if (type === 'device')      return <DeviceStatusCard key={station.id} station={station} data={data} />;
          if (type === 'scripts')     return <ScriptsCard      key={station.id} station={station} data={data} />;
          return null;
        })}
      </div>
    </div>
  );
}
