'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFleet, FleetStation } from '@/lib/hooks/useFleet';
import { useCharging } from '@/lib/hooks/useCharging';
import { useFleetFaults, useLatestAlerts } from '@/lib/hooks/useFaults';
import { classifyState, type CpLetter } from '@/lib/charging';
import { connectorLabel, formatDurationTh, type FleetFaultStation } from '@/lib/faultSummary';
import { faultedRows as buildFaultedRows, type FaultedRow, type HeadCp } from '@/lib/faultedHeads';
import WarrantyBadge from '@/components/ui/WarrantyBadge';
import { isWarrantyExpired, warrantyStatus } from '@/lib/warranty';

/**
 * Overview v1 — only data the backend already stores:
 *   station status / warranty (/api/fleet), charging now (/api/charging, PLC),
 *   faults (/api/faults ← new _fault_status / _fault_status_log, or the legacy FaultStatus DB for
 *   older stations), kWh today (_charge_daily),
 *   latest alerts (/api/alerts ← _alerts).
 * Replaces the old station card grid (2026-12-09).
 */

const PAGE_SIZE = 10;
const STATUS_RANK: Record<string, number> = { offline: 1, degraded: 2, online: 3 };

function Source({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8 }}>ที่มา: {children}</div>;
}

function Kpi({ label, value, unit, sub, color, source, onClick, expanded, controls }: {
  label: string; value: string; unit?: string; sub?: React.ReactNode; color?: string; source: string;
  /** Makes the card a button (e.g. opens a list below the KPI row). */
  onClick?: () => void; expanded?: boolean; controls?: string;
}) {
  const body = (
    <>
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={{ fontSize: 24, marginTop: 8, color: color || 'var(--text-primary)' }}>
        {value}{unit && <span className="stat-unit">{unit}</span>}
      </div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>{sub}</div>}
      {onClick && (
        <div style={{ fontSize: 11, color: 'var(--info-text)', marginTop: 6 }}>
          {expanded ? '▴ ซ่อนรายการ' : '▾ กดเพื่อดูรายการ'}
        </div>
      )}
      <Source>{source}</Source>
    </>
  );
  if (!onClick) return <div className="card" style={{ padding: '0.875rem 1rem' }}>{body}</div>;
  return (
    <button type="button" className="card" onClick={onClick} aria-expanded={expanded} aria-controls={controls}
      title={expanded ? 'กดเพื่อซ่อนรายการ' : 'กดเพื่อดูรายการ'}
      style={{
        // Flex column: a button centres its content vertically; the other KPI cards are top-aligned.
        display: 'flex', flexDirection: 'column', justifyContent: 'flex-start',
        padding: '0.875rem 1rem', width: '100%', textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit',
        ...(expanded ? { borderColor: 'var(--error)' } : null),
      }}>
      {body}
    </button>
  );
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
const fmtNum = (n: number) => n.toLocaleString('en-US');
/** "14:05" when it is the same Bangkok day as `ref`, else "18/12 14:05". */
const fmtSince = (iso: string, ref: number) => {
  const day = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  const t = new Date(iso).getTime();
  if (day(t) === day(ref)) return fmtTime(iso);
  const d = new Date(iso).toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Bangkok' });
  return `${d} ${fmtTime(iso)}`;
};

/** CP state letter → badge and meaning (IEC 61851 control pilot). */
const CP_INFO: Record<CpLetter, { text: string; badge: string; meaning: string }> = {
  E: { text: 'State E', badge: 'badge-error', meaning: 'CP 0 V — สาย CP ช็อตลง PE หรือไม่มีไฟ CP' },
  F: { text: 'State F', badge: 'badge-warn', meaning: 'CP −12 V — ตู้แจ้งว่าไม่พร้อมจ่ายไฟ' },
  A: { text: 'State A', badge: 'badge-offline', meaning: 'ไม่ได้เสียบสาย' },
  B: { text: 'State B', badge: 'badge-info', meaning: 'เสียบสายแล้ว ยังไม่ชาร์จ' },
  C: { text: 'State C', badge: 'badge-info', meaning: 'รถพร้อม / กำลังชาร์จ' },
  D: { text: 'State D', badge: 'badge-info', meaning: 'รถพร้อม / กำลังชาร์จ (ต้องระบายอากาศ)' },
};

function CpBadges({ cps, showHead }: { cps: HeadCp[] | null; showHead: boolean }) {
  if (!cps) return <span style={{ color: 'var(--text-muted)' }} title="ยังไม่ได้ข้อมูล PLC (/api/charging)">…</span>;
  if (!cps.length) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {cps.map(c => {
        const head = showHead ? `H${c.head} ` : '';
        if (!c.cp) {
          return <span key={c.head} style={{ color: 'var(--text-muted)', fontSize: 11 }} title={c.reason}>{head}—</span>;
        }
        const info = CP_INFO[c.cp];
        return (
          <span key={c.head} className={`badge ${info.badge}`} title={`${info.meaning}\nค่าจาก PLC: ${c.raw}`}>
            {head}{info.text}
          </span>
        );
      })}
    </span>
  );
}

/** Tooltip of the "Fault ล่าสุด" cell: name and start time. */
function lastFaultTitle(label: string, start: string): string {
  return `${label}\nเริ่ม ${fmtTime(start)}`;
}

interface Row {
  item: FleetStation;
  fault: FleetFaultStation | undefined;
  name: string;
  warrantyExpired: boolean;
}

export default function Overview() {
  const router = useRouter();
  const { fleet, loading, error } = useFleet();
  const { stations: charging } = useCharging();
  const faults = useFleetFaults();
  const alerts = useLatestAlerts();

  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'faults' | 'az'>('faults');
  const [page, setPage] = useState(1);
  const [openLabel, setOpenLabel] = useState<string | null>(null);
  const [showAllLabels, setShowAllLabels] = useState(false);
  const [showFaulted, setShowFaulted] = useState(false);
  // false during SSR / hydration, true on the client: avoids a hydration mismatch on the loading text.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);

  const faultById = useMemo(
    () => new Map((faults.data?.stations ?? []).map(s => [s.stationId, s])),
    [faults.data],
  );

  // ── KPIs ──
  const online   = fleet.filter(f => f.status === 'online').length;
  const degraded = fleet.filter(f => f.status === 'degraded').length;
  const offline  = fleet.filter(f => f.status === 'offline').length;
  const expired  = fleet.filter(f => isWarrantyExpired(f.station.commissioningDate, f.station.warrantyYears)).length;
  const pct = (n: number) => (fleet.length ? (n / fleet.length) * 100 : 0);

  let chargingHeads = 0;
  let chargingKw = 0;
  for (const s of charging) {
    if (!s.live) continue;
    for (const h of s.heads) {
      if (classifyState(h.state) === 'charging') { chargingHeads++; chargingKw += h.powerKw; }
    }
  }
  const t = faults.data?.totals;

  // ── Station table ──
  const rows: Row[] = useMemo(() => fleet.map(item => ({
    item,
    fault: faultById.get(item.station.id),
    name: item.station.displayName || item.station.name || item.station.id,
    warrantyExpired: isWarrantyExpired(item.station.commissioningDate, item.station.warrantyYears),
  })), [fleet, faultById]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? rows.filter(({ item: { station } }) => [station.id, station.name, station.displayName].some(v => (v || '').toLowerCase().includes(q)))
      : [...rows];
    const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
    if (sort === 'az') return list.sort(byName);
    // Most faults today first; ties: Faulted now, then offline / degraded, then A-Z.
    return list.sort((a, b) =>
      (b.fault?.faultsToday ?? 0) - (a.fault?.faultsToday ?? 0)
      || (b.fault?.faultedNow.length ?? 0) - (a.fault?.faultedNow.length ?? 0)
      || STATUS_RANK[a.item.status] - STATUS_RANK[b.item.status]
      || byName(a, b));
  }, [rows, search, sort]);

  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = shown.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const pageButtons = useMemo(() => {
    const set = new Set([1, pages, current - 1, current, current + 1]);
    return [...set].filter(p => p >= 1 && p <= pages).sort((a, b) => a - b);
  }, [pages, current]);

  // ── Latest alerts: `_alerts` rows + Faulted periods started today ──
  const latest = useMemo(() => {
    const nameOf = (id: string) => rows.find(r => r.item.station.id === id)?.name || id;
    const list: { key: string; time: string; stationId: string; station: string; text: string; type: string; critical: boolean }[] = [];
    for (const a of (alerts.data ?? []).slice(0, 10)) {
      list.push({ key: `a-${a.id ?? a._id}`, time: a.timestamp, stationId: a.stationId, station: a.stationName || nameOf(a.stationId), text: a.message, type: a.type, critical: a.severity === 'critical' });
    }
    for (const e of (faults.data?.recent ?? [])) {
      list.push({
        key: `f-${e.stationId}-${e.connectorId}-${e.start}`, time: e.start, stationId: e.stationId, station: nameOf(e.stationId),
        text: `${connectorLabel(e.connectorId)} ${e.open ? 'Faulted' : 'fault'} · ${e.label}`, type: 'fault', critical: e.open,
      });
    }
    return list.filter(x => x.time).sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime()).slice(0, 6);
  }, [alerts.data, faults.data, rows]);

  const labels = faults.data?.byLabel ?? [];
  const maxLabel = Math.max(1, ...labels.map(b => b.count));
  const visibleLabels = showAllLabels ? labels : labels.slice(0, 8);
  const nameById = useMemo(() => new Map(rows.map(r => [r.item.station.id, r.name])), [rows]);

  // ── Heads Faulted now (KPI card → list): CP State E first, then F, other states, unknown; newest fault first ──
  const faultedRows: FaultedRow[] | null = useMemo(() => {
    const list = faults.data?.faultedHeads;
    return list ? buildFaultedRows(list, charging, id => nameById.get(id)) : null;
  }, [faults.data, charging, nameById]);
  const stateECount = faultedRows?.filter(r => r.rank === 0).length ?? 0;
  const refTime = faults.data ? new Date(faults.data.generatedAt).getTime() : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Header */}
      <div>
        <h1 className="section-title" style={{ fontSize: 18 }}>Overview</h1>
        <p className="section-subtitle" suppressHydrationWarning>
          {!mounted ? ' ' : loading ? 'Loading stations...' : `${fleet.length} stations`}
          {mounted && faults.data && ` · อัปเดต ${fmtTime(faults.data.generatedAt)}`}
          {mounted && error && <span style={{ color: 'var(--error-text)' }}> · API error: {error}</span>}
          {mounted && faults.error && <span style={{ color: 'var(--error-text)' }}> · Fault API: {faults.error}</span>}
        </p>
      </div>

      {/* KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.75rem' }}>
        <div className="card" style={{ padding: '0.875rem 1rem' }}>
          <div className="stat-label">ตู้ออนไลน์</div>
          <div className="stat-value" style={{ fontSize: 24, marginTop: 8 }}>
            {online}<span className="stat-unit">/ {fleet.length}</span>
          </div>
          <div style={{ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 10, background: 'var(--bg-elevated)' }}>
            <div style={{ width: `${pct(online)}%`, background: 'var(--ok)' }} />
            <div style={{ width: `${pct(degraded)}%`, background: 'var(--warn)' }} />
            <div style={{ width: `${pct(offline)}%`, background: 'var(--error)' }} />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
            {degraded} degraded · {offline} offline · {expired} หมดประกัน
          </div>
          <Source>/api/fleet</Source>
        </div>
        <Kpi label="Fault วันนี้" value={t ? fmtNum(t.faultsToday) : '—'} color={t?.faultsToday ? 'var(--error-text)' : undefined}
          sub={t ? `ใน ${t.stationsWithFaultToday} ตู้ · มีข้อมูล fault ${t.stationsWithFaultData}/${fleet.length} ตู้ (ใหม่ ${t.stationsOcpp} · เดิม ${t.stationsLegacy})` : undefined}
          source="_fault_status_log + FaultStatus DB" />
        <Kpi label="หัวที่ Faulted ตอนนี้" value={t ? fmtNum(t.faultedConnectorsNow) : '—'} color={t?.faultedConnectorsNow ? 'var(--error-text)' : undefined}
          sub={t ? `ยังไม่หายจาก fault · นับได้เฉพาะ ${t.stationsOcpp + t.stationsLegacyTracked} ตู้ที่บันทึกตอน fault หาย` : 'ยังไม่หายจาก fault'} source="_fault_status + FaultStatus DB"
          onClick={() => setShowFaulted(v => !v)} expanded={showFaulted} controls="faulted-heads" />
        <Kpi label="กำลังชาร์จตอนนี้" value={fmtNum(chargingHeads)} unit="หัว" sub={`รวม ${fmtNum(Math.round(chargingKw))} kW`} source="/api/charging (PLC)" />
        <Kpi label="พลังงานวันนี้" value={t ? fmtNum(t.kwhToday) : '—'} unit="kWh"
          sub={faults.data ? `วันที่ ${faults.data.energyDate} (UTC)` : undefined} source="_charge_daily" />
      </div>

      {/* Heads Faulted now — opened from the KPI card */}
      {showFaulted && (
        <section className="card" id="faulted-heads">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <h2 className="section-title" style={{ margin: 0 }}>
                หัวที่ Faulted ตอนนี้ {faultedRows && <span style={{ color: 'var(--text-secondary)', fontWeight: 400 }}>· {faultedRows.length} หัว{stateECount ? ` · State E ${stateECount} หัว` : ''}</span>}
              </h2>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                เรียง State E ก่อน แล้ว State F, State อื่น, ไม่ทราบ State · ในกลุ่มเดียวกันเรียงจาก fault ล่าสุด · State = CP ของหัวจาก PLC ตอนนี้
              </div>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowFaulted(false)} aria-label="ปิดรายการหัวที่ Faulted">✕ ปิด</button>
          </div>
          <div className="table-wrapper" style={{ marginTop: 10 }}>
            <table style={{ minWidth: 640 }}>
              <thead>
                <tr><th>สถานี</th><th>หัว</th><th>CP State</th><th>Fault</th><th>ตั้งแต่</th><th>นาน</th></tr>
              </thead>
              <tbody>
                {(faultedRows ?? []).map(r => (
                  <tr key={`${r.stationId}#${r.connectorId}`} style={{ cursor: 'pointer' }} title="กดเพื่อดูแท็บ Fault ของสถานี"
                    onClick={e => {
                      if ((e.target as HTMLElement).closest('a')) return;
                      router.push(`/station/${r.stationId}`);
                    }}>
                    <td><Link href={`/station/${r.stationId}`} style={{ color: 'var(--info-text)', textDecoration: 'none', fontWeight: 600 }}>{r.name}</Link></td>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: 700, color: 'var(--error-text)' }}>{connectorLabel(r.connectorId)}</td>
                    <td><CpBadges cps={r.cps} showHead={r.connectorId === 0} /></td>
                    <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={[r.label, r.source === 'legacy' ? 'ข้อมูลจาก DB FaultStatus เดิม' : 'ข้อมูลจาก _fault_status'].filter(Boolean).join('\n')}>
                      {r.label ?? <span style={{ color: 'var(--text-muted)' }}>—</span>}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }} suppressHydrationWarning>{r.since ? fmtSince(r.since, refTime) : '—'}</td>
                    <td style={{ whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                      {r.since ? formatDurationTh(Math.max(0, Math.round((refTime - new Date(r.since).getTime()) / 1000))) : '—'}
                    </td>
                  </tr>
                ))}
                {faultedRows && faultedRows.length === 0 && (
                  <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '1.5rem' }}>ไม่มีหัวที่ Faulted ตอนนี้</td></tr>
                )}
                {!faultedRows && (
                  <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '1.5rem' }}>
                    {faults.data ? 'กำลังโหลดรายการ… (เซิร์ฟเวอร์ยังส่งข้อมูลรูปแบบเดิม จะอัปเดตเองในไม่กี่วินาที)' : 'กำลังโหลด…'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          <Source>_fault_status + FaultStatus DB · CP State: /api/charging (_plc_data)</Source>
        </section>
      )}

      {/* Station table */}
      <section className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h2 className="section-title" style={{ margin: 0 }}>สรุปรายวัน ตามสถานี</h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ display: 'flex', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
              {([['faults', 'Fault มากสุด'], ['az', 'A-Z']] as const).map(([id, label]) => (
                <button key={id} onClick={() => { setSort(id); setPage(1); }} style={{
                  padding: '5px 12px', fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', border: 'none',
                  background: sort === id ? 'var(--info-bg)' : 'transparent',
                  color: sort === id ? 'var(--info-text)' : 'var(--text-secondary)',
                  fontWeight: sort === id ? 600 : 400,
                }}>{label}</button>
              ))}
            </div>
            <input type="text" className="input" placeholder="Search stations..." aria-label="ค้นหาสถานี"
              value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} style={{ width: 200, fontSize: 12 }} />
          </div>
        </div>

        <div className="table-wrapper" style={{ marginTop: 10 }}>
          <table style={{ minWidth: 540 }}>
            <thead>
              <tr><th>สถานี</th><th>Fault วันนี้</th><th>Fault ล่าสุด</th><th>kWh วันนี้</th><th>ประกัน</th></tr>
            </thead>
            <tbody>
              {pageRows.map(({ item, fault, name }) => {
                const noData = !!faults.data && !fault?.hasFaultData;
                return (
                  <tr key={item.station.id} style={{ cursor: 'pointer' }} title="กดเพื่อดูรายละเอียดสถานี"
                    onClick={e => {
                      // The name is a real link (keyboard, middle-click, new tab); a click on it navigates by itself.
                      if ((e.target as HTMLElement).closest('a')) return;
                      router.push(`/station/${item.station.id}`);
                    }}>
                    <td><Link href={`/station/${item.station.id}`} style={{ color: 'var(--info-text)', textDecoration: 'none', fontWeight: 600 }}>{name}</Link></td>
                    <td style={fault?.faultsToday ? { color: 'var(--error-text)', fontWeight: 700 } : noData ? { color: 'var(--text-muted)', fontSize: 11 } : undefined}
                      title={noData ? 'ไม่มีข้อมูล fault ทั้งแบบใหม่และ DB FaultStatus เดิม' : fault?.source === 'legacy' ? 'ข้อมูลจาก DB FaultStatus เดิม' : fault?.source === 'ocpp' ? 'ข้อมูลจาก CP.py (_fault_status)' : undefined}>
                      {!faults.data ? '…' : noData ? 'ไม่มีข้อมูล' : fault?.faultsToday ?? 0}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }} title={fault?.lastFault ? lastFaultTitle(fault.lastFault.label, fault.lastFault.start) : undefined}>
                      {fault?.faultedNow.length ? (
                        <span style={{ color: 'var(--error-text)', fontWeight: 700 }}>{fault.faultedNow.map(connectorLabel).join(', ')} · กำลังเกิด</span>
                      ) : fault?.lastFault ? (
                        <span style={{ color: 'var(--text-secondary)' }} suppressHydrationWarning>
                          {connectorLabel(fault.lastFault.connectorId)} · {fmtTime(fault.lastFault.start)}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>—</span>
                      )}
                    </td>
                    <td>{fault?.kwhToday != null ? fmtNum(fault.kwhToday) : '—'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {warrantyStatus(item.station.commissioningDate, item.station.warrantyYears).state === 'unknown'
                        ? <span style={{ color: 'var(--text-muted)', fontSize: 11 }} title="ยังไม่ได้ใส่วันเริ่มใช้งาน / จำนวนปีประกันใน Station Config">ไม่ได้ระบุ</span>
                        : <WarrantyBadge commissioningDate={item.station.commissioningDate} warrantyYears={item.station.warrantyYears} showActive />}
                    </td>
                  </tr>
                );
              })}
              {!loading && pageRows.length === 0 && (
                <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>
                  {search.trim() ? `No stations match "${search}"` : 'No stations configured.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            {shown.length ? `แสดง ${(current - 1) * PAGE_SIZE + 1}–${Math.min(current * PAGE_SIZE, shown.length)} จาก ${shown.length} สถานี` : ' '}
          </div>
          <nav aria-label="เปลี่ยนหน้า" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button className="btn btn-secondary btn-sm" aria-label="หน้าก่อนหน้า" disabled={current <= 1} onClick={() => setPage(current - 1)}>‹</button>
            {pageButtons.map((p, i) => (
              <span key={p} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                {i > 0 && p - pageButtons[i - 1] > 1 && <span style={{ color: 'var(--text-secondary)', padding: '0 2px' }}>…</span>}
                <button className={`btn btn-sm ${p === current ? 'btn-primary' : 'btn-secondary'}`} aria-current={p === current ? 'page' : undefined} onClick={() => setPage(p)}>{p}</button>
              </span>
            ))}
            <button className="btn btn-secondary btn-sm" aria-label="หน้าถัดไป" disabled={current >= pages} onClick={() => setPage(current + 1)}>›</button>
          </nav>
        </div>
        <Source>/api/fleet + /api/faults (_fault_status, _fault_status_log, FaultStatus DB, _charge_daily)</Source>
      </section>

      {/* Fault by code + latest alerts */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'stretch' }}>
        <section className="card" style={{ flex: '3 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="section-title" style={{ margin: 0 }}>Fault วันนี้ แยกตามรหัส</h2>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>กดที่รหัสเพื่อดูสถานี</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14, fontSize: 12 }}>
            {visibleLabels.map(b => {
              const isOpen = openLabel === b.label;
              return (
                <div key={b.label}>
                  <button type="button" onClick={() => setOpenLabel(isOpen ? null : b.label)} aria-expanded={isOpen}
                    title="กดเพื่อดูว่าสถานีไหนเกิดบ้าง"
                    style={{
                      display: 'grid', gridTemplateColumns: '12px minmax(160px, 340px) 1fr 32px', gap: 10, alignItems: 'center',
                      width: '100%', padding: '4px 6px', border: 'none', borderRadius: 6, cursor: 'pointer',
                      background: isOpen ? 'var(--bg-elevated)' : 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left',
                    }}>
                    <span aria-hidden="true" style={{ color: 'var(--text-secondary)', fontSize: 10 }}>{isOpen ? '▾' : '▸'}</span>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.label}>{b.label}</span>
                    <span style={{ height: 10, background: 'var(--bg-base)', borderRadius: 5 }}>
                      <span style={{ display: 'block', width: `${(b.count / maxLabel) * 100}%`, height: 10, background: 'var(--error)', borderRadius: 5 }} />
                    </span>
                    <b style={{ textAlign: 'right' }}>{b.count}</b>
                  </button>
                  {isOpen && (
                    <div style={{ margin: '6px 0 6px 18px', paddingLeft: 12, borderLeft: '2px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{b.stations.length} สถานี · รวม {b.count} ครั้ง</div>
                      {b.stations.map(st => (
                        <div key={st.stationId} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' }}>
                          <Link href={`/station/${st.stationId}`} style={{ flex: '1 1 160px', minWidth: 0, color: 'var(--info-text)', fontWeight: 600, textDecoration: 'none' }}>
                            {nameById.get(st.stationId) || st.stationId}
                          </Link>
                          <span style={{ color: 'var(--text-secondary)' }}>{st.connectors.map(connectorLabel).join(', ')}</span>
                          <span style={{ color: 'var(--text-secondary)' }} suppressHydrationWarning>ล่าสุด {fmtTime(st.lastStart)}</span>
                          {st.open && <span className="badge badge-error">ยังเกิดอยู่</span>}
                          <b style={{ minWidth: 52, textAlign: 'right' }}>{st.count} ครั้ง</b>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {labels.length > 8 && (
              <button type="button" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setShowAllLabels(v => !v)}>
                {showAllLabels ? 'แสดงน้อยลง' : `แสดงทั้งหมด (${labels.length} รหัส)`}
              </button>
            )}
            {faults.data && labels.length === 0 && (
              <div style={{ color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                วันนี้ยังไม่มี fault จาก {faults.data.totals.stationsWithFaultData} ตู้ที่มีข้อมูล fault
              </div>
            )}
          </div>
          <div style={{ marginTop: 'auto' }}><Source>_fault_status_log + FaultStatus DB (นับครั้งที่เข้า Faulted วันนี้)</Source></div>
        </section>

        <section className="card" style={{ flex: '2 1 300px', minWidth: 0 }}>
          <h2 className="section-title" style={{ margin: 0 }}>แจ้งเตือนล่าสุด</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9, marginTop: 12, fontSize: 12 }}>
            {latest.map(a => (
              <div key={a.key} style={{ display: 'flex', gap: 8 }}>
                <span className={`led ${a.critical ? 'led-error' : 'led-warn'}`} style={{ marginTop: 5, flexShrink: 0 }} />
                <div style={{ minWidth: 0 }}>
                  <Link href={`/station/${a.stationId}`} style={{ color: 'var(--text-primary)', fontWeight: 700, textDecoration: 'none' }}>{a.station}</Link>{' '}
                  <span>{a.text}</span>
                  <div style={{ color: 'var(--text-secondary)', fontSize: 11 }} suppressHydrationWarning>{fmtTime(a.time)} · {a.type}</div>
                </div>
              </div>
            ))}
            {!alerts.loading && !faults.loading && latest.length === 0 && (
              <div style={{ color: 'var(--text-muted)' }}>ไม่มีแจ้งเตือน</div>
            )}
          </div>
          <Source>_alerts + _fault_status_log + FaultStatus DB</Source>
        </section>
      </div>
    </div>
  );
}
