'use client';

import { useState } from 'react';
import Link from 'next/link';
import { use } from 'react';
import { useStations, useDashboard } from '@/lib/hooks/useStations';
import HeartbeatPanel   from '@/components/HeartbeatPanel';
import MeterPanel       from '@/components/MeterPanel';
import TempPanel        from '@/components/TempPanel';
import FanRPMPanel      from '@/components/FanRPMPanel';
import MqttScriptPanel  from '@/components/MqttScriptPanel';
import PlcPanel         from '@/components/PlcPanel';
import VseccSessionLogPanel from '@/components/VseccSessionLogPanel';
import OcppLogPanel from '@/components/OcppLogPanel';
import VectorRelayCard  from '@/components/VectorRelayCard';
import FaultPanel, { FaultBanner } from '@/components/FaultPanel';
import { useStationFaults, type FaultRange } from '@/lib/hooks/useFaults';
import CopyButton, { ZerotierCopy } from '@/components/ui/CopyButton';
import WarrantyBadge from '@/components/ui/WarrantyBadge';
import ChargerQrCode from '@/components/ui/ChargerQrCode';
import { qrCodeForHead } from '@/lib/chargerQr';
import { describeWarranty, formatWarrantyDate, formatWarrantyYears, warrantyStatus } from '@/lib/warranty';
import { useSessionAccess } from '@/components/SessionProvider';
import { useSearchParams } from 'next/navigation';
import { useStationMeterAnomalies } from '@/lib/hooks/useMeterAnomalies';
import { worstSeverity } from '@/lib/meterAnomaly';
import { SEV_STYLE } from '@/components/meter/meterAnomalyUi';
const TABS = [
  { id: 'fault',       label: '⚠  Fault'          },
  { id: 'heartbeat',   label: '♡  Heartbeat'     },
  { id: 'plc',         label: '▤  PLC'            },
  { id: 'meter',       label: '▣  Meter'          },
  { id: 'temperature', label: '◉  Temperature'    },
  { id: 'fanrpm',      label: '◎  Fan RPM'        },
  { id: 'scripts',     label: '◈  MQTT Scripts'   },
];
const VECTOR_TABS = [
  { id: 'vsecclog',    label: '☰  Manager Log'    },
];
// The cabinet's OCPP/<seg>/log (components/OcppLogPanel.tsx): for now the periods it was cut off from the CSMS.
const OCPP_TABS = [
  { id: 'ocpplog',     label: '⇄  OCPP Log'       },
];

export default function StationPage({ params }: { params: Promise<{ id: string }> }) {
  const { canEdit, canOperate } = useSessionAccess();
  const { id }      = use(params);
  const searchParams = useSearchParams();
  // ?tab=<id> opens that tab (the Meter overview's anomaly table links with ?tab=meter).
  const [tab, setTab] = useState(() => {
    const t = searchParams.get('tab');
    return t && [...TABS, ...VECTOR_TABS, ...OCPP_TABS].some(x => x.id === t) ? t : 'fault';
  });

  const { stations, loading: stationsLoading } = useStations();
  const { data, loading: dashLoading, plcLive } = useDashboard(id);

  const station = stations.find(s => s.id === id || s.name === id);
  const [faultRange, setFaultRange] = useState<FaultRange>({ days: 7 });
  // Station links carry the station id, so the fault data starts loading with the page (not after the
  // station list has arrived). Once the list is in, the matched station's id is used.
  const faults  = useStationFaults(station?.id ?? (stationsLoading ? id : null), faultRange);
  // Meter anomalies (lib/meterAnomaly.ts): dot on the Meter tab + cards / tables inside it.
  const meterAnomalies = useStationMeterAnomalies(station?.id ?? (stationsLoading ? id : null));
  const meterFindings = meterAnomalies.data?.findings ?? [];
  const meterWorst = worstSeverity(meterFindings);
  const meterHeadFlagged = (head: 1 | 2) => meterFindings.some(f => f.head === head && f.severity !== 'config');
  // null while /api/dashboard is still loading: the header and the Fault tab show without waiting for it.
  const status  = data ? (
    data.heartbeats.every(h => h.online) ? 'online'
    : data.heartbeats.every(h => !h.online) ? 'offline'
    : 'degraded'
  ) as 'online' | 'degraded' | 'offline' : null;

  if (!station && stationsLoading) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
        Loading station data...
      </div>
    );
  }

  if (!station) {
    return (
      <div>
        <Link href="/" style={{ fontSize: 12, color: 'var(--info-text)', textDecoration: 'none' }}>← Overview</Link>
        <div className="card" style={{ marginTop: '1rem', textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>
          Station &quot;{id}&quot; not found. {canEdit && <Link href="/config" style={{ color: 'var(--info-text)' }}>Add in Config</Link>}
        </div>
      </div>
    );
  }

  const statusMap = {
    online:   { badge: 'badge-ok',    led: 'led-ok led-pulse'   },
    degraded: { badge: 'badge-warn',  led: 'led-warn led-pulse'  },
    offline:  { badge: 'badge-error', led: 'led-error'           },
  };
  const { badge, led } = status ? statusMap[status] : { badge: 'badge-offline', led: '' };

  const warranty = warrantyStatus(station.commissioningDate, station.warrantyYears);
  const qrHeads  = Array.from({ length: Math.max(1, station.chargerHeads || 1) }, (_, i) => i + 1)
    .map(head => ({ head, code: qrCodeForHead(station.qrCodes, head) }));
  const hasQr    = qrHeads.some(q => q.code);
  const latest  = data ? data.meterHistory[data.meterHistory.length - 1] : undefined;
  const pmTotal = data ? data.powerModuleHeads.reduce((s, h) => s + (h.online ? h.pmCount : 0), 0) : 0;
  const pmPower = data ? data.powerModuleHeads.reduce((s, h) => s + (h.online ? h.powerKw : 0), 0) : 0;
  const fanCount = data ? Object.values(data.fanData.fans).filter(r => r > 0).length : 0;
  const fanTotal = data ? Object.keys(data.fanData.fans).length : 0;

  return (
    <div>
      {/* Breadcrumb */}
      <div style={{ marginBottom: '1rem', fontSize: 11, color: 'var(--text-muted)' }}>
        <Link href="/" style={{ color: 'var(--info-text)', textDecoration: 'none' }}>Overview</Link>
        <span style={{ margin: '0 6px' }}>›</span>
        <span>{station.displayName}</span>
      </div>

      {/* Station header */}
      <div className="card" style={{ marginBottom: '1.5rem', padding: '1rem 1.25rem' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <h1 style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>{station.displayName}</h1>
              <ZerotierCopy ip={station.zerotierIp} size={20} />
              <span className={`badge ${badge}`}>
                {led && <span className={`led ${led}`} />}
                {status ? status.toUpperCase() : dashLoading ? 'LOADING…' : 'NO DATA'}
              </span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
              {station.chargerHeads} charger head{station.chargerHeads > 1 ? 's' : ''} · Router: {data ? data.routerData.connstate : '…'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <span style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>ZeroTier</span>
              {station.zerotierIp ? (
                <span style={{
                  fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-geist-mono), monospace',
                  color: 'var(--text-secondary)', background: 'var(--bg-elevated)',
                  padding: '3px 8px', borderRadius: 'var(--radius-sm)',
                }}>
                  {station.zerotierIp}
                </span>
              ) : canOperate ? (
                <Link href={`/config?edit=${station.id}`} style={{ fontSize: 11, color: 'var(--text-muted)', textDecoration: 'none' }}>
                  not set — add in Config
                </Link>
              ) : <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>not set</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
              <span style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>ChargeBox ID</span>
              {station.chargeBoxId ? (
                <>
                  <span style={{
                    fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-geist-mono), monospace',
                    color: 'var(--text-secondary)', background: 'var(--bg-elevated)',
                    padding: '3px 8px', borderRadius: 'var(--radius-sm)', overflowWrap: 'anywhere',
                  }}>
                    {station.chargeBoxId}
                  </span>
                  <CopyButton value={station.chargeBoxId} title={`Copy ChargeBox ID — ${station.chargeBoxId}`} size={20} />
                </>
              ) : canOperate ? (
                <Link href={`/config?edit=${station.id}`} style={{ fontSize: 11, color: 'var(--text-muted)', textDecoration: 'none' }}>
                  not set — add in Config
                </Link>
              ) : <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>not set</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Warranty</span>
              {warranty.state !== 'unknown' ? (
                <>
                  <WarrantyBadge commissioningDate={station.commissioningDate} warrantyYears={station.warrantyYears} showActive />
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {describeWarranty(warranty)}
                    {' · '}Commissioned {formatWarrantyDate(station.commissioningDate)}
                    {station.warrantyYears != null && ` · ประกัน ${formatWarrantyYears(station.warrantyYears)}`}
                  </span>
                </>
              ) : canEdit ? (
                <Link href={`/config?edit=${station.id}`} style={{ fontSize: 11, color: 'var(--text-muted)', textDecoration: 'none' }}>
                  not set — add in Config
                </Link>
              ) : <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>not set</span>}
            </div>
            <div style={{ display: 'flex', alignItems: hasQr ? 'flex-start' : 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', paddingTop: hasQr ? 4 : 0 }}>QR Code</span>
              {hasQr ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {qrHeads.map(({ head, code }) => code ? (
                    <ChargerQrCode key={head} value={code} head={head} stationName={station.name} caption={station.name} />
                  ) : (
                    <div key={head} style={{ fontSize: 11, color: 'var(--text-muted)', padding: 8 }}>Head {head}: not set</div>
                  ))}
                </div>
              ) : canEdit ? (
                <Link href={`/config?edit=${station.id}`} style={{ fontSize: 11, color: 'var(--text-muted)', textDecoration: 'none' }}>
                  not set — add in Config
                </Link>
              ) : <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>not set</span>}
            </div>
          </div>
          {canEdit && <Link href={`/config?edit=${station.id}`} className="btn btn-secondary btn-sm">◧ Config</Link>}
        </div>

        {/* Quick stats (need /api/dashboard) */}
        {!data ? (
          <div style={{ marginTop: 16, fontSize: 11, color: dashLoading ? 'var(--text-muted)' : 'var(--error-text)' }}>
            {dashLoading ? 'กำลังโหลดข้อมูลสถานี…' : 'โหลดข้อมูลสถานีไม่ได้ (จะลองใหม่อัตโนมัติ)'}
          </div>
        ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8, marginTop: 16 }}>
          {[
            {
              label: 'Heartbeats',
              value: `${data.heartbeats.filter(h => h.online).length}/${data.heartbeats.length}`,
              ok: data.heartbeats.every(h => h.online),
            },
            // Offline → unknown; the PM data on hand is only the last report.
            {
              label: 'Active PM',
              value: status === 'offline' ? '—' : `${pmTotal} modules`,
              ok: pmTotal > 0 || status === 'offline',
            },
            {
              label: 'Total Power',
              value: status === 'offline' ? '—' : `${pmPower.toFixed(1)} kW`,
              ok: true,
            },
            {
              label: station.chargerHeads >= 2 ? 'Meter 1' : 'Meter',
              value: latest ? `${(latest.meter1Wh / 1000).toFixed(0)} kWh` : '—',
              ok: !meterHeadFlagged(1),
            },
            ...(station.chargerHeads >= 2 ? [{
              label: 'Meter 2',
              value: latest ? `${(latest.meter2Wh / 1000).toFixed(0)} kWh` : '—',
              ok: !meterHeadFlagged(2),
            }] : []),
            {
              label: 'Fans',
              // Offline → no current readings (the API sends none).
              value: status === 'offline' ? '—' : `${fanCount}/${fanTotal}`,
              ok: status === 'offline' || fanCount === fanTotal,
            },
            {
              label: 'Scripts',
              value: `${data.scripts.filter(s => s.online).length}/${data.scripts.length}`,
              ok: data.scripts.every(s => s.online),
            },
            {
              label: 'Router Temp',
              value: data.routerData.online ? `${(data.routerData.tempRaw / 10).toFixed(1)} °C` : '—',
              ok: (data.routerData.tempRaw / 10) < 80,
            },
          ].map(m => (
            <div key={m.label} style={{ background: 'var(--bg-elevated)', borderRadius: 6, padding: '8px 10px' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: m.ok ? 'var(--text-primary)' : 'var(--warn-text)' }}>
                {m.value}
              </div>
              <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: 2 }}>
                {m.label}
              </div>
            </div>
          ))}
        </div>
        )}
      </div>

      <FaultBanner data={faults.data} />

      {/* Tabs */}
      <div className="tabs">
        {[...TABS, ...(station.controllerType === 'vector' ? VECTOR_TABS : []), ...OCPP_TABS].map(t => (
          <button key={t.id} className={`tab ${tab === t.id ? 'tab-active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === 'meter' && meterWorst && (
              <span
                role="img"
                aria-label="มีค่า meter ผิดปกติ"
                style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', marginLeft: 6, verticalAlign: 'middle', background: SEV_STYLE[meterWorst].border }}
              />
            )}
          </button>
        ))}
      </div>

      {/* Panel content */}
      <div style={{ paddingTop: '0.5rem' }}>
        {tab === 'fault'       && <FaultPanel stationId={station.id} data={faults.data} loading={faults.loading} error={faults.error} range={faultRange} onRangeChange={setFaultRange}
          refreshing={faults.refreshing} updatedAt={faults.updatedAt} onRefresh={faults.refresh} />}
        {/* The other tabs need /api/dashboard */}
        {tab !== 'fault' && tab !== 'vsecclog' && tab !== 'ocpplog' && !data && (
          <div className="card" style={{ textAlign: 'center', padding: '3rem', color: dashLoading ? 'var(--text-muted)' : 'var(--error-text)' }}>
            {dashLoading ? 'Loading station data...' : 'โหลดข้อมูลสถานีไม่ได้ (จะลองใหม่อัตโนมัติ)'}
          </div>
        )}
        {tab === 'heartbeat'   && data && <HeartbeatPanel   heartbeats={data.heartbeats} />}
        {tab === 'meter'       && data && <MeterPanel        history={data.meterHistory}   meterLive={data.meterLive} stationId={station.id} chargerHeads={station.chargerHeads}
          anomalies={meterAnomalies.data} anomaliesError={meterAnomalies.error} />}
        {tab === 'temperature' && data && <TempPanel         routerData={data.routerData}  tempHistory={data.tempHistory} stationId={station.id} />}
        {tab === 'fanrpm'      && data && <FanRPMPanel       fanData={data.fanData}        stationId={station.id} />}
        {tab === 'scripts'     && data && <MqttScriptPanel   scripts={data.scripts}        stationId={station.id} />}
        {/* Manager Log = vSECC Session Log from Mongo (_logvector_*), no ZeroTier. Old ZeroTier panel: components/VseccLogPanel.tsx (unused). */}
        {tab === 'vsecclog'    && station.controllerType === 'vector' && <VseccSessionLogPanel stationId={station.id} />}
        {/* OCPP Log = OCPP/<seg>/log of the cabinet from Mongo (_ocpp_offline_log): periods cut off from the CSMS. */}
        {tab === 'ocpplog'     && <OcppLogPanel stationId={station.id} />}
        {/* Vector only, admin + cs: Reset relay → MQTT OCPP/<OCPPSTATION>/RelayResetVSECC.
            (Reboot controller via vSECC API = components/VectorRebootCard.tsx, parked 2026-12-14.) */}
        {tab === 'plc' && canOperate && station.controllerType === 'vector' && (
          <VectorRelayCard stationId={station.id}
            heads={[data?.plcData?.head1, data?.plcData?.head2].slice(0, station.chargerHeads || 2)
              .map(h => ({ state: h?.chargeState ?? '', powerKw: h?.powerKw ?? 0 }))} />
        )}
        {/* PLC tab also holds the power modules (the Power Module tab was merged in) */}
        {tab === 'plc'         && data && <PlcPanel          plcData={data.plcData}        stationId={station.id} chargerHeads={station.chargerHeads} plcLive={plcLive}
          pm={{
            heads: data.powerModuleHeads,
            expectedPmHead1: station.expectedPmHead1 ?? station.expectedPmPerHead,
            expectedPmHead2: station.expectedPmHead2 ?? station.expectedPmPerHead,
            detail: data.pmDetail ?? null,
            pmCollection: station.mongoCollections?.powerModule ?? '',
            stationName: station.name,
            controllerType: station.controllerType,
          }} />}
      </div>
    </div>
  );
}
