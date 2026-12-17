'use client';

import { useMemo, useState } from 'react';
import {
  bangkokDateKey,
  connectorLabel,
  formatDurationTh,
  type FaultEpisodeJson,
  type StationFaultConnector,
  type StationFaultDetail,
} from '@/lib/faultSummary';
import { describeFault, meaningText, type FaultInfo } from '@/lib/faultCatalog';
import type { FaultRange } from '@/lib/hooks/useFaults';
import { withVehicle, type HeadStateAtFault, type HeadStateName } from '@/lib/faultHeadState';
import type { IdTagAtFault } from '@/lib/ocppLog';

/**
 * Station page — Fault tab + the red banner above the tabs.
 * Data: /api/faults/<id> (← _fault_status / _fault_status_log, or the legacy FaultStatus DB).
 * The page fetches once and passes it
 * to both, so the banner and the tab always agree.
 */

const PAGE_SIZE = 10;

const fmtDateTime = (iso: string | null) => {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('th-TH', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Bangkok',
  });
};
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Bangkok' });
const fmtDay = (date: string) =>
  new Date(`${date}T00:00:00+07:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' });
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 90;   // same limit as faultWindow in lib/faultSummary.ts
const dayMs = (date: string) => new Date(`${date}T00:00:00+07:00`).getTime();
/** "1 ธ.ค. – 10 ธ.ค." for the window of the data. */
const windowText = (data: StationFaultDetail) => (data.from === data.to ? fmtDay(data.from) : `${fmtDay(data.from)} – ${fmtDay(data.to)}`);
const sinceSec = (iso: string | null) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)) : null);

function Source({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8 }}>ที่มา: {children}</div>;
}

/** Red banner shown above the tabs while a connector is Faulted. */
export function FaultBanner({ data }: { data: StationFaultDetail | null }) {
  if (!data) return null;
  const faulted = data.connectors.filter(c => c.fault);
  if (faulted.length === 0) return null;
  const first = faulted[0];
  const todayOfConnector = data.episodes.filter(e => e.connectorId === first.connectorId).length;

  return (
    <div role="alert" style={{
      display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between',
      background: 'var(--error-bg)', border: '1px solid var(--error)', borderRadius: 'var(--radius)',
      padding: '12px 16px', marginBottom: '1rem',
    }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <b style={{ color: 'var(--error-text)', fontSize: 14 }}>
          {faulted.map(c => connectorLabel(c.connectorId)).join(', ')} Faulted · {first.errorCode || first.vendorErrorCode || 'Unknown'}
        </b>
        <span style={{ fontSize: 12, color: 'var(--text-primary)' }} suppressHydrationWarning>
          ตั้งแต่ {fmtDateTime(first.faultSince)} · นาน {formatDurationTh(sinceSec(first.faultSince))}
          {first.vendorErrorCode && ` · vendorErrorCode ${first.vendorErrorCode}`}
          {todayOfConnector > 0 && ` · ${data.to === bangkokDateKey(new Date(data.generatedAt)) ? `${data.days} วันล่าสุด` : windowText(data)} เกิด ${todayOfConnector} ครั้ง`}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 16, fontSize: 12, flexWrap: 'wrap' }}>
        {data.connectors.map(c => (
          <span key={c.connectorId}>
            {connectorLabel(c.connectorId)}{' '}
            <b style={{ color: c.fault ? 'var(--error-text)' : 'var(--ok-text)' }}>{c.fault ? 'FAULTED' : 'ปกติ'}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

function ConnectorCard({ c, last, legacy }: { c: StationFaultConnector; last: FaultEpisodeJson | undefined; legacy: boolean }) {
  if (legacy) {
    // Legacy DB. Old Auto_reset_plc.py: only "fault came on" messages, so the state is unknown.
    // New script (fault on and off recorded): stateKnown, and `fault` is the real state.
    const lines: [string, string][] = [
      ['fault ล่าสุด', c.errorCode || 'ไม่มีในช่วงนี้'],
      [c.stateSource === 'script' && c.fault ? 'เกิดตั้งแต่' : 'เวลา', c.stateSource === 'script' && c.fault ? `${fmtDateTime(c.faultSince)} · นาน ${formatDurationTh(sinceSec(c.faultSince))}` : fmtDateTime(c.faultSince)],
      ['ข้อความล่าสุด', `${c.status || '—'} · ${fmtDateTime(c.updatedAt)}`],
      ...(c.stateSource !== 'script' && c.liveState ? [['สถานะหัวตอนนี้ (PLC)', c.liveState] as [string, string]] : []),
    ];
    const stateTitle = c.stateSource === 'plc'
      ? `จากสถานะหัวชาร์จที่ PLC ส่งมาตอนนี้: ${c.liveState ?? ''} (ระบบเดิมไม่บันทึกตอน fault หาย)`
      : c.stateSource === 'script' ? 'จาก Auto_reset_plc.py รุ่นใหม่ (บันทึกทั้งตอนเกิดและตอนหาย)' : undefined;
    return (
      <div className="card" style={{ flex: '1 1 260px', minWidth: 0, borderColor: c.stateKnown && c.fault ? 'var(--error)' : 'var(--border)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <b>{c.connectorId === 0 ? 'ทั้งตู้ (connector 0)' : `Head ${c.connectorId}`}</b>
          {c.stateKnown
            ? <span className={`badge ${c.fault ? 'badge-error' : 'badge-ok'}`} title={stateTitle}>{c.fault ? 'FAULTED' : 'ปกติ'}</span>
            : <span className="badge badge-offline" title={`ระบบเดิมบันทึกเฉพาะตอนเกิด fault และตอนนี้ไม่มีสถานะสดจาก PLC${c.liveState ? ` (${c.liveState})` : ''}`}>สถานะตอนนี้: ไม่ทราบ</span>}
        </div>
        {lines.map(([k, v]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, padding: '5px 0', borderBottom: '1px solid var(--border-subtle)' }}>
            <span style={{ color: 'var(--text-secondary)' }}>{k}</span>
            <span style={{ textAlign: 'right', overflowWrap: 'anywhere' }} suppressHydrationWarning>{v}</span>
          </div>
        ))}
      </div>
    );
  }
  const lines: [string, string][] = c.fault
    ? [
        ['status', c.status || 'Faulted'],
        ['errorCode', c.errorCode || '—'],
        ['vendorErrorCode', c.vendorErrorCode || '—'],
        ['info', c.info || '—'],
        ['faultSince', fmtDateTime(c.faultSince)],
        ['อัปเดตล่าสุด', fmtDateTime(c.updatedAt)],
      ]
    : [
        ['status', c.status || '—'],
        ['errorCode', c.errorCode || '—'],
        ['fault ล่าสุด', last ? `${fmtDateTime(last.start)} · ${formatDurationTh(last.durationSec)}` : 'ไม่มีในช่วงนี้'],
        ['อัปเดตล่าสุด', fmtDateTime(c.updatedAt)],
      ];
  return (
    <div className="card" style={{ flex: '1 1 260px', minWidth: 0, borderColor: c.fault ? 'var(--error)' : 'var(--border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <b>{c.connectorId === 0 ? 'ทั้งตู้ (connector 0)' : `Head ${c.connectorId}`}</b>
        <span className={`badge ${c.fault ? 'badge-error' : 'badge-ok'}`}>{c.fault ? 'FAULTED' : 'ปกติ'}</span>
      </div>
      {lines.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, padding: '5px 0', borderBottom: '1px solid var(--border-subtle)' }}>
          <span style={{ color: 'var(--text-secondary)' }}>{k}</span>
          <span style={{ textAlign: 'right', overflowWrap: 'anywhere' }} suppressHydrationWarning>{v}</span>
        </div>
      ))}
    </div>
  );
}

/** Tooltip: where the meaning comes from. */
function docTitle(info: FaultInfo | null): string {
  if (!info) return 'ไม่ใช่บิต fault ของ PLC';
  return info.refs ?? info.note ?? '';
}

/** "บิต" and "ความหมาย" cells of the history table (lib/faultCatalog.ts = sheet สรุปสั้น of Fault_codes_summary.xlsx). */
function BitCells({ info }: { info: FaultInfo | null }) {
  return (
    <>
      <td style={{ whiteSpace: 'nowrap', color: info ? undefined : 'var(--text-muted)' }}>{info?.bit ?? '—'}</td>
      <td style={{ color: info?.meaning ? 'var(--text-secondary)' : 'var(--text-muted)', minWidth: 220 }} title={docTitle(info)}>
        {meaningText(info)}
      </td>
    </>
  );
}

/** Same colours as the Charging page: Charging amber, a plugged-in vehicle blue, Available green. */
const HEAD_STATE_BADGE: Record<HeadStateName, string> = {
  Charging: 'badge-warn',
  Preparing: 'badge-info',
  Finishing: 'badge-info',
  Available: 'badge-ok',
  Faulted: 'badge-error',
};

/** "สถานะหัวตอนเกิด" as text, for the CSV: "Charging", or "H1 Charging / H2 Available" for the whole cabinet. */
function headStateText(states: (HeadStateAtFault | null)[] | undefined): string {
  if (!states) return '';
  const one = (s: HeadStateAtFault | null) => s?.state ?? 'unknown';
  return states.length === 1 ? one(states[0]) : states.map((s, i) => `H${s?.head ?? i + 1} ${one(s)}`).join(' / ');
}
const headStateRaw = (states: (HeadStateAtFault | null)[] | undefined) =>
  (states ?? []).map(s => (s ? `H${s.head}: ${s.raw}` : '')).filter(Boolean).join(' / ');

/**
 * "สถานะหัวตอนเกิด" cell: the head's PLC state just before the fault (lib/faultHeadState.ts).
 * `missing` = why there is no value at all for this row.
 */
function HeadStateCell({ states, missing, pending }: { states: (HeadStateAtFault | null)[] | undefined; missing: string; pending?: boolean }) {
  if (!states && pending) {
    return <td style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }} title="กำลังอ่านสถานะหัวจาก StatePLC — จะแสดงในอีกไม่กี่วินาที">กำลังโหลด…</td>;
  }
  if (!states) return <td style={{ color: 'var(--text-muted)' }} title={missing}>—</td>;
  const many = states.length > 1;
  return (
    <td style={{ whiteSpace: 'nowrap' }}>
      <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
        {states.map((s, i) => s ? (
          <span key={i} className={`badge ${HEAD_STATE_BADGE[s.state]}`} style={{ fontSize: 11 }}
            title={`PLC: ${s.raw} · ข้อมูล ${fmtDateTime(s.at)}${withVehicle(s.state) ? ' · มีรถเสียบอยู่' : ''}`}>
            {many ? `H${s.head} ` : ''}{s.state}
          </span>
        ) : (
          <span key={i} className="badge badge-offline" style={{ fontSize: 11 }} title="ไม่มีข้อมูล PLC ใน 15 นาทีก่อนเกิด fault (สถานี offline หรือ PLC ไม่ส่งข้อมูล)">
            {many ? `H${i + 1} ` : ''}ไม่ทราบ
          </span>
        ))}
      </span>
    </td>
  );
}

/** "vSECC" mark on rows that come from the Vector controller's own snapshot (lib/vseccFaults.ts). */
function VseccBadge() {
  return (
    <span className="badge badge-info" style={{ fontSize: 10, marginRight: 6 }}
      title="fault ที่ controller Vector (vSECC) รายงานเอง — จาก vectorState: err_code / active_failures / E-stop / ฉนวน-IMD / เซนเซอร์อุณหภูมิ (ไม่ใช่ FaultStatus ของ CP.py)">
      vSECC
    </span>
  );
}

const ID_TAG_VIA: Record<IdTagAtFault['via'], string> = {
  session: 'ระหว่างชาร์จ (มี transaction)',
  remoteStart: 'สั่งเริ่มจากแอป/ระบบ (RemoteStartTransaction) ยังไม่เริ่มชาร์จ',
  authorize: 'แตะบัตร (Authorize) ยังไม่เริ่มชาร์จ',
};

/** "idTag" as text, for the CSV: "04A1B2C3D4", or "H1 AAA / H2 BBB" for the whole cabinet. */
function idTagText(tags: IdTagAtFault[] | undefined): string {
  if (!tags) return '';
  return tags.map(t => (tags.length > 1 && t.connectorId != null ? `H${t.connectorId} ${t.idTag}` : t.idTag)).join(' / ');
}
const idTagVia = (tags: IdTagAtFault[] | undefined) => (tags ?? []).map(t => t.via).join(' / ');
const idTagTxn = (tags: IdTagAtFault[] | undefined) =>
  (tags ?? []).map(t => (t.transactionId != null ? String(t.transactionId) : '')).filter(Boolean).join(' / ');

function idTagTitle(t: IdTagAtFault): string {
  const parts = [ID_TAG_VIA[t.via]];
  if (t.via === 'session') {
    parts.push(`เริ่ม ${fmtDateTime(t.at)}`);
    if (t.transactionId != null) parts.push(`transactionId ${t.transactionId}`);
    parts.push(t.stop ? `หยุด ${fmtDateTime(t.stop)}${t.reason ? ` (${t.reason})` : ''}` : 'ยังไม่ได้รับ StopTransaction');
    if (t.kwh != null) parts.push(`${t.kwh.toFixed(2)} kWh`);
  } else {
    parts.push(`เวลา ${fmtDateTime(t.at)}`);
  }
  if (t.status) parts.push(`CSMS ตอบ ${t.status}`);
  return parts.join(' · ');
}

/**
 * "idTag" cell: from the cabinet's OCPP log (lib/ocppLog.ts idTagsAtFault).
 * undefined = no log for that time (`missing` says why) · [] = log covers it, nobody found.
 */
function IdTagCell({ tags, missing }: { tags: IdTagAtFault[] | undefined; missing: string }) {
  if (!tags) return <td style={{ color: 'var(--text-muted)' }} title={missing}>—</td>;
  if (tags.length === 0) {
    return (
      <td style={{ color: 'var(--text-muted)' }}
        title="log OCPP ไม่มี session / RemoteStart / การแตะบัตรของหัวนี้ในเวลานั้น (หัวว่างอยู่ หรือข้อความ OCPP หายระหว่างทาง — log ส่งแบบ QoS 0)">
        ไม่มี
      </td>
    );
  }
  return (
    <td style={{ whiteSpace: 'nowrap' }}>
      {tags.map((t, i) => (
        <div key={i} title={idTagTitle(t)}>
          {tags.length > 1 && t.connectorId != null && <span style={{ color: 'var(--text-muted)' }}>H{t.connectorId} </span>}
          <span>{t.idTag}</span>
          {t.via !== 'session' && <span style={{ color: 'var(--text-muted)', fontSize: 10 }}> · ก่อนเริ่มชาร์จ</span>}
          {t.status && t.status !== 'Accepted' && <span className="badge badge-warn" style={{ fontSize: 10, marginLeft: 4 }}>{t.status}</span>}
        </div>
      ))}
    </td>
  );
}

/**
 * "transactionId" cell: of the transaction running on the head when the fault started (same lookup as idTag).
 * A start request without a transaction yet shows "—"; a transaction whose StartTransaction answer was not seen, "ไม่ทราบ".
 */
function TxnCell({ tags, missing }: { tags: IdTagAtFault[] | undefined; missing: string }) {
  if (!tags || tags.length === 0) {
    return <td style={{ color: 'var(--text-muted)' }} title={tags ? 'ไม่มี transaction บนหัวนี้ตอนเกิด fault' : missing}>—</td>;
  }
  return (
    <td style={{ whiteSpace: 'nowrap' }}>
      {tags.map((t, i) => {
        const known = t.via === 'session' && t.transactionId != null;
        const title = t.via !== 'session'
          ? 'ยังไม่เริ่มชาร์จ (มีแค่การแตะบัตร / RemoteStart) จึงยังไม่มี transaction'
          : known ? idTagTitle(t) : 'ไม่ได้รับคำตอบ StartTransaction จาก CSMS ใน log (ข้อความหาย) จึงไม่รู้เลข transaction';
        return (
          <div key={i} title={title} style={known ? undefined : { color: 'var(--text-muted)' }}>
            {tags.length > 1 && t.connectorId != null && <span style={{ color: 'var(--text-muted)' }}>H{t.connectorId} </span>}
            {t.via !== 'session' ? '—' : known ? t.transactionId : 'ไม่ทราบ'}
          </div>
        );
      })}
    </td>
  );
}

function toCsv(episodes: FaultEpisodeJson[]): string {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['start', 'end', 'durationSec', 'connector', 'source', 'head_state_at_fault', 'head_state_plc', 'idTag', 'idTag_source', 'errorCode', 'vendorErrorCodes', 'transactionId', 'bit', 'meaning', 'meaning_source', 'info', 'open', 'endUnknown'];
  const lines = episodes.map(e => {
    const d = describeFault(e.errorCode, e.vendorErrorCodes);
    return [e.start, e.end, e.durationSec, e.connectorId, e.source === 'vsecc' ? 'vSECC' : 'CP.py', headStateText(e.headStates), headStateRaw(e.headStates), idTagText(e.idTags), idTagVia(e.idTags), e.errorCode, e.vendorErrorCodes.join(' '), idTagTxn(e.idTags), d?.bit, meaningText(d), d?.sourceLabel, e.info, e.open, e.endUnknown].map(esc).join(',');
  });
  return [head.join(','), ...lines].join('\n');
}

const RANGES = [7, 14, 30] as const;

const dateInputStyle: React.CSSProperties = {
  fontSize: 11, fontFamily: 'inherit', padding: '2px 2px', border: 'none', background: 'transparent', color: 'var(--text-primary)',
};

export default function FaultPanel({ stationId, data, loading, error, range, onRangeChange, refreshing = false, updatedAt = null, onRefresh }: {
  stationId: string;
  /** While `loading` with data: the previous range's data, kept on screen until the new range arrives. */
  data: StationFaultDetail | null;
  loading: boolean;
  error: string | null;
  /** Window shown (last N days, or from–to dates), and how to change it — the page owns it because it fetches the data. */
  range: FaultRange;
  onRangeChange: (range: FaultRange) => void;
  /** A request is running; when the shown data was received; refresh now. */
  refreshing?: boolean;
  updatedAt?: number | null;
  onRefresh?: () => void;
}) {
  const [head, setHead] = useState<number | 'all'>('all');
  const [day, setDay] = useState<string | null>(null);   // YYYY-MM-DD (Bangkok) or null = every day
  const [page, setPage] = useState(1);

  // A day outside the loaded window (range shortened) is ignored.
  const activeDay = day && data?.perDay.some(d => d.date === day) ? day : null;

  const dayEpisodes = useMemo(
    () => (data?.episodes ?? []).filter(e => !activeDay || bangkokDateKey(new Date(e.start)) === activeDay),
    [data, activeDay],
  );
  const episodes = useMemo(
    () => dayEpisodes.filter(e => head === 'all' || e.connectorId === head),
    [dayEpisodes, head],
  );
  // Legacy: the table lists every message (faults + head status such as INACTIVE), like Telegram.
  const logRows = useMemo(
    () => (data?.log ?? []).filter(r =>
      (!activeDay || bangkokDateKey(new Date(r.at)) === activeDay) && (head === 'all' || r.connectorId === head)),
    [data, activeDay, head],
  );
  // Frequent codes follow the selected day.
  const byLabel = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of dayEpisodes) m.set(e.label, (m.get(e.label) ?? 0) + 1);
    return [...m.entries()].map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 8);
  }, [dayEpisodes]);
  const pickDay = (d: string | null) => { setDay(d); setPage(1); };
  const preset = 'days' in range ? range.days : null;
  const today = bangkokDateKey(new Date());
  /** Start / end date picked: both Bangkok days included; swapped if reversed, at most today and 90 days. */
  const pickRange = (from: string, to: string) => {
    if (!from || !to) return;
    let [a, b] = from <= to ? [from, to] : [to, from];
    if (b > today) b = today;
    if (a > b) a = b;
    if ((dayMs(b) - dayMs(a)) / DAY_MS + 1 > MAX_RANGE_DAYS) a = bangkokDateKey(new Date(dayMs(b) - (MAX_RANGE_DAYS - 1) * DAY_MS));
    onRangeChange({ from: a, to: b });
    setPage(1);
  };

  if (loading && !data) {
    return <div className="card" style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>Loading fault data...</div>;
  }
  if (!data) {
    return <div className="card" style={{ textAlign: 'center', padding: '2rem', color: 'var(--error-text)' }}>โหลดข้อมูล fault ไม่ได้{error ? `: ${error}` : ''}</div>;
  }
  if (!data.hasFaultData) {
    return (
      <div className="card" style={{ padding: '1.5rem', color: 'var(--text-secondary)', fontSize: 13 }}>
        สถานีนี้ไม่มีข้อมูล fault: ไม่มีใน <code>_fault_status</code> (CP.py ส่ง <code>OCPP/&lt;station&gt;/FaultStatus</code>) และไม่มี collection ชื่อเดียวกับสถานีใน DB <code>FaultStatus</code> เดิม
      </div>
    );
  }

  const heads = [...new Set([...data.connectors.map(c => c.connectorId), ...data.episodes.map(e => e.connectorId)])].sort((a, b) => a - b);
  const maxDay = Math.max(1, ...data.perDay.map(d => d.count));
  const legacy = data.source === 'legacy';
  const rowCount = legacy ? logRows.length : episodes.length;
  const pages = Math.max(1, Math.ceil(rowCount / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = episodes.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const pageLog = logRows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const download = () => {
    const csv = legacy
      ? ['time,connector,source,head_state_at_fault,head_state_plc,idTag,idTag_source,message,transactionId,bit,meaning,meaning_source,counted_as_fault', ...logRows.map(r => {
          const d = describeFault(r.text);
          const q = (v: string | undefined) => `"${(v ?? '').replace(/"/g, '""')}"`;
          return [r.at, r.connectorId, r.source === 'vsecc' ? 'vSECC' : 'FaultStatus', q(headStateText(r.headStates)), q(headStateRaw(r.headStates)), q(idTagText(r.idTags)), q(idTagVia(r.idTags)), q(r.text), q(idTagTxn(r.idTags)), q(d?.bit), q(meaningText(d)), q(d?.sourceLabel ?? ''), r.fault].join(',');
        })].join('\n')
      : toCsv(episodes);
    const blob = new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeDay
      ? `faults_${stationId}_${activeDay}.csv`
      : `faults_${stationId}_${data.perDay[0]?.date}_${data.perDay[data.perDay.length - 1]?.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const todayKey = bangkokDateKey(new Date(data.generatedAt));
  const stateMissing = data.headState?.note
    ?? 'ไม่ได้อ่านสถานะหัว (อ่านเฉพาะ 400 ครั้งล่าสุดต่อการโหลด หรืออ่าน StatePLC ไม่สำเร็จ)';
  const rangeLabel = preset !== null ? `${data.days} วัน` : windowText(data);
  const idTagMissing = data.ocppLog?.note
    ?? (data.ocppLog?.firstSeenAt
      ? `เริ่มเก็บ log OCPP ของตู้นี้เมื่อ ${fmtDateTime(data.ocppLog.firstSeenAt)} — fault ก่อนหน้านั้นไม่มีข้อมูล idTag`
      : 'ไม่มีข้อมูล log OCPP');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
        แหล่งข้อมูล: {data.source === 'vsecc'
          ? 'vSECC (vectorState ของตู้ Vector) · ตู้นี้ยังไม่มี FaultStatus จาก CP.py'
          : data.source !== 'legacy'
          ? `CP.py · _fault_status / _fault_status_log${data.vsecc ? ' + vSECC (vectorState)' : ''}`
          : data.connectors.some(c => c.stateSource === 'script')
            ? 'DB FaultStatus (Auto_reset_plc.py รุ่นใหม่ · บันทึกทั้งตอนเกิด fault และตอนหาย)'
            : `DB FaultStatus เดิม (Auto_reset_plc.py · 1 ข้อความ = ตอนเกิด fault 1 ครั้ง เหมือนที่แจ้ง Telegram · ไม่มีเวลาที่หาย)${data.connectors.some(c => c.stateSource === 'plc') ? ' · สถานะตอนนี้ดูจากสถานะหัวชาร์จที่ PLC ส่งมา' : ''}`}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-secondary)' }}>
        {loading ? (
          <span style={{ color: 'var(--info-text)' }}>กำลังโหลดช่วงที่เลือก… (ระหว่างนี้แสดงข้อมูล {rangeLabel} เดิม)</span>
        ) : (
          <span suppressHydrationWarning>
            ข้อมูล ณ {fmtTime(data.generatedAt)}
            {updatedAt !== null && Math.abs(updatedAt - new Date(data.generatedAt).getTime()) > 5_000 && ` · รับเมื่อ ${fmtTime(new Date(updatedAt).toISOString())}`}
            {' · อัปเดตอัตโนมัติทุก 30 วินาที'}
          </span>
        )}
        {refreshing && !loading && <span style={{ color: 'var(--info-text)' }}>กำลังอัปเดต…</span>}
        {onRefresh && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRefresh} disabled={refreshing}
            style={{ fontSize: 11, padding: '2px 8px' }} title="โหลดข้อมูล fault ใหม่ตอนนี้">
            ↻ รีเฟรช
          </button>
        )}
        {!!data.headState?.pending && (
          <span style={{ color: 'var(--text-muted)' }}>กำลังอ่านสถานะหัวตอนเกิดอีก {data.headState.pending} แถว…</span>
        )}
      </div>
      {error && <div style={{ fontSize: 11, color: 'var(--error-text)' }}>รีเฟรชไม่สำเร็จ: {error} (แสดงข้อมูลล่าสุดที่โหลดได้)</div>}

      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {data.connectors.map(c => (
            <ConnectorCard key={c.connectorId} c={c} legacy={data.source === 'legacy'} last={data.episodes.find(e => e.connectorId === c.connectorId && !e.open)} />
          ))}
        </div>
        {data.connectors.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {data.source === 'vsecc'
              ? 'ยังไม่ได้รับ FaultStatus จาก CP.py ของตู้นี้ จึงไม่มีสถานะรายหัว — สถานะหัวตอนนี้ดูได้ที่แท็บ PLC'
              : `ไม่มีเหตุการณ์ในช่วง ${rangeLabel}`}
          </div>
        )}
        <Source>{data.source === 'legacy' ? 'FaultStatus DB (ข้อความล่าสุดของแต่ละหัว)' : data.source === 'vsecc' ? '—' : '_fault_status (1 แถวต่อหัว)'}</Source>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'stretch' }}>
        <section className="card" style={{ flex: '2 1 420px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <h2 className="section-title" style={{ margin: 0 }}>จำนวน fault {rangeLabel}</h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>กดแท่งเพื่อดูประวัติวันนั้น</span>
              <div style={{ display: 'flex', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
                {RANGES.map(r => (
                  <button key={r} onClick={() => { onRangeChange({ days: r }); setPage(1); }} aria-pressed={preset === r} style={{
                    padding: '4px 10px', fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', border: 'none',
                    background: preset === r ? 'var(--info-bg)' : 'transparent',
                    color: preset === r ? 'var(--info-text)' : 'var(--text-secondary)',
                    fontWeight: preset === r ? 600 : 400,
                  }}>{r} วัน</button>
                ))}
              </div>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 4, padding: '2px 6px', fontSize: 11, color: 'var(--text-secondary)',
                background: preset === null ? 'var(--info-bg)' : 'var(--bg-elevated)',
                border: `1px solid ${preset === null ? 'var(--info)' : 'var(--border)'}`, borderRadius: 'var(--radius-sm)',
              }} title={`เลือกวันที่เริ่มและวันที่จบ (ไม่เกิน ${MAX_RANGE_DAYS} วัน)`}>
                <input type="date" aria-label="วันที่เริ่ม" value={'from' in range ? range.from : data.from} max={today}
                  onChange={e => pickRange(e.target.value, 'to' in range ? range.to : data.to)} style={dateInputStyle} />
                <span>–</span>
                <input type="date" aria-label="วันที่จบ" value={'to' in range ? range.to : data.to} max={today}
                  onChange={e => pickRange('from' in range ? range.from : data.from, e.target.value)} style={dateInputStyle} />
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: data.perDay.length > 14 ? 3 : 10, flex: '1 1 auto', minHeight: 140, marginTop: 14 }}>
            {data.perDay.map((d, i) => {
              const isToday = d.date === todayKey;
              const selected = activeDay === d.date;
              const dimmed = activeDay !== null && !selected;
              const showLabel = data.perDay.length <= 14 || isToday || (data.perDay.length - 1 - i) % 5 === 0;
              return (
                <button key={d.date} type="button" onClick={() => pickDay(selected ? null : d.date)} aria-pressed={selected}
                  title={`${fmtDay(d.date)}: ${d.count} ครั้ง — กดเพื่อดูประวัติวันนี้`}
                  style={{
                    flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', gap: 4,
                    height: '100%', padding: '0 0 2px', border: 'none', borderRadius: 4, cursor: 'pointer', font: 'inherit', color: 'inherit',
                    background: selected ? 'var(--bg-elevated)' : 'transparent', opacity: dimmed ? 0.45 : 1,
                  }}>
                  <b style={{ fontSize: 11 }}>{d.count}</b>
                  <span style={{
                    display: 'block', width: '100%', maxWidth: 36, height: `${Math.max(2, (d.count / maxDay) * 90)}px`, borderRadius: '3px 3px 0 0',
                    background: isToday || selected ? 'var(--error)' : 'var(--error-bg)',
                    border: isToday || selected ? 'none' : '1px solid var(--error)',
                    outline: selected ? '2px solid var(--info)' : 'none', outlineOffset: 2,
                  }} />
                  <span style={{ fontSize: 10, color: selected ? 'var(--info-text)' : 'var(--text-secondary)', fontWeight: selected ? 700 : 400, whiteSpace: 'nowrap', visibility: showLabel || selected ? 'visible' : 'hidden' }}>
                    {isToday ? 'วันนี้' : fmtDay(d.date)}
                  </span>
                </button>
              );
            })}
          </div>
          <Source>{data.source === 'legacy' ? 'FaultStatus DB' : '_fault_status_log'} (นับครั้งที่เกิด fault ต่อวัน)</Source>
        </section>
        <section className="card" style={{ flex: '1 1 260px', minWidth: 0 }}>
          <h2 className="section-title" style={{ margin: 0 }}>รหัสที่เกิดบ่อย ({activeDay ? fmtDay(activeDay) : rangeLabel})</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12, fontSize: 12 }}>
            {byLabel.map(b => (
              <div key={b.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ overflowWrap: 'anywhere' }}>{b.label}</span>
                <b>{b.count}</b>
              </div>
            ))}
            {byLabel.length === 0 && <span style={{ color: 'var(--text-muted)' }}>ไม่มี fault ในช่วงนี้</span>}
          </div>
          <Source>{data.source === 'legacy' ? 'FaultStatus DB' : '_fault_status_log'}</Source>
        </section>
      </div>

      <section className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="section-title" style={{ margin: 0 }}>ประวัติ fault</h2>
            {activeDay ? (
              <span className="badge badge-info" style={{ gap: 6 }}>
                {fmtDay(activeDay)} · fault {episodes.length} ครั้ง
                <button type="button" aria-label="ดูทุกวัน" onClick={() => pickDay(null)}
                  style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, font: 'inherit' }}>✕</button>
              </span>
            ) : (
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>ทุกวันในช่วง {rangeLabel} · fault {episodes.length} ครั้ง</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
              {(['all', ...heads] as const).map(h => (
                <button key={String(h)} onClick={() => { setHead(h); setPage(1); }} style={{
                  padding: '5px 10px', fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', border: 'none',
                  background: head === h ? 'var(--info-bg)' : 'transparent',
                  color: head === h ? 'var(--info-text)' : 'var(--text-secondary)',
                  fontWeight: head === h ? 600 : 400,
                }}>{h === 'all' ? 'ทุกหัว' : connectorLabel(h)}</button>
              ))}
            </div>
            <button className="btn btn-secondary btn-sm" onClick={download} disabled={rowCount === 0}>Export CSV</button>
          </div>
        </div>
        <div className="table-wrapper" style={{ marginTop: 10 }}>
          <table style={{ minWidth: legacy ? 1010 : 1290, fontSize: 12 }}>
            {data.source === 'legacy' ? (
              <thead><tr><th>เวลา</th><th>หัว</th><th title="สถานะหัวชาร์จจาก PLC ก่อนเกิด fault">สถานะหัวตอนเกิด</th><th title="idTag จาก log OCPP ของตู้: ของ transaction ที่ชาร์จอยู่บนหัวนั้นตอนเกิด fault หรือการแตะบัตร / RemoteStart ไม่เกิน 10 นาทีก่อน ที่ยังไม่เริ่มชาร์จ">idTag</th><th>fault</th><th title="เลข transaction ที่ชาร์จอยู่บนหัวนั้นตอนเกิด fault (CSMS ตอบกลับ StartTransaction ใน log OCPP)">transactionId</th><th>บิต</th><th>ความหมาย</th></tr></thead>
            ) : (
              <thead><tr><th>เริ่ม</th><th>จบ</th><th>นาน</th><th>หัว</th><th title="สถานะหัวชาร์จจาก PLC ก่อนเกิด fault">สถานะหัวตอนเกิด</th><th title="idTag จาก log OCPP ของตู้: ของ transaction ที่ชาร์จอยู่บนหัวนั้นตอนเกิด fault หรือการแตะบัตร / RemoteStart ไม่เกิน 10 นาทีก่อน ที่ยังไม่เริ่มชาร์จ">idTag</th><th>errorCode</th><th>vendorErrorCode</th><th title="เลข transaction ที่ชาร์จอยู่บนหัวนั้นตอนเกิด fault (CSMS ตอบกลับ StartTransaction ใน log OCPP)">transactionId</th><th>บิต</th><th>ความหมาย</th><th>info</th></tr></thead>
            )}
            <tbody>
              {legacy ? pageLog.map((r, i) => (
                <tr key={`${r.at}-${r.connectorId}-${i}`} style={r.fault ? undefined : { color: 'var(--text-secondary)' }}>
                  <td suppressHydrationWarning style={r.fault ? undefined : { color: 'var(--text-secondary)' }}>{fmtDateTime(r.at)}</td>
                  <td style={r.fault ? undefined : { color: 'var(--text-secondary)' }}>{connectorLabel(r.connectorId)}</td>
                  {r.fault ? <HeadStateCell states={r.headStates} missing={stateMissing} pending={r.headStatesPending} /> : <td />}
                  {r.fault ? <IdTagCell tags={r.idTags} missing={idTagMissing} /> : <td />}
                  <td style={r.fault ? undefined : { color: 'var(--text-secondary)' }}>
                    {r.source === 'vsecc' && <VseccBadge />}
                    {r.text}
                    {r.kind === 'clear'
                      ? <span className="badge badge-ok" style={{ marginLeft: 8 }} title="fault หายแล้ว (ไม่นับเป็น fault)">หายแล้ว{r.durationSec != null ? ` · นาน ${formatDurationTh(r.durationSec)}` : ''}</span>
                      : !r.fault && <span className="badge badge-offline" style={{ marginLeft: 8 }} title="สถานะของหัว ไม่นับเป็น fault">สถานะ</span>}
                  </td>
                  {r.fault ? <TxnCell tags={r.idTags} missing={idTagMissing} /> : <td />}
                  <BitCells info={describeFault(r.text)} />
                </tr>
              )) : pageRows.map(e => (
                <tr key={`${e.connectorId}-${e.start}`} style={e.open ? { background: 'var(--error-bg)' } : undefined}>
                  <td suppressHydrationWarning>{fmtDateTime(e.start)}</td>
                  <td suppressHydrationWarning title={e.endUnknown ? 'ไม่ได้รับข้อความจบ fault: ใช้เวลาข้อความสุดท้ายที่ได้รับ' : undefined}>
                    {e.open ? '—' : `${fmtDateTime(e.end)}${e.endUnknown ? ' *' : ''}`}
                  </td>
                  <td style={e.open ? { color: 'var(--error-text)', fontWeight: 700 } : undefined} suppressHydrationWarning>
                    {e.open ? `กำลังเกิด · ${formatDurationTh(sinceSec(e.start))}` : formatDurationTh(e.durationSec)}
                  </td>
                  <td>{connectorLabel(e.connectorId)}</td>
                  <HeadStateCell states={e.headStates} missing={stateMissing} pending={e.headStatesPending} />
                  <IdTagCell tags={e.idTags} missing={idTagMissing} />
                  <td>{e.source === 'vsecc' && <VseccBadge />}{e.errorCode || '—'}</td>
                  <td>{e.vendorErrorCodes.join(', ') || '—'}</td>
                  <TxnCell tags={e.idTags} missing={idTagMissing} />
                  <BitCells info={describeFault(e.errorCode, e.vendorErrorCodes)} />
                  <td style={{ color: 'var(--text-secondary)' }}>{e.info || ''}</td>
                </tr>
              ))}
              {(legacy ? pageLog.length : pageRows.length) === 0 && (
                <tr><td colSpan={legacy ? 8 : 12} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '1.5rem' }}>{activeDay ? `ไม่มี fault วันที่ ${fmtDay(activeDay)}` : `ไม่มี fault ในช่วง ${rangeLabel}`}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10, fontSize: 11, color: 'var(--text-secondary)' }}>
          <span>{data.source === 'legacy'
            ? '1 แถว = 1 ข้อความ ตรงกับ Telegram · ชื่อ fault ใช้ชุดเดียวกับ CP.py (ข้อความเก่าแปลงชื่อให้ เช่น INACTIVE → CP LOSS)'
            : `1 แถว = 1 ครั้งที่เข้า Faulted · หลายรหัสในครั้งเดียวรวมในแถวเดียว · * = ไม่ได้รับข้อความจบ fault${data.vsecc ? ' · ป้าย vSECC = controller Vector รายงานเอง (อาจซ้ำกับแถวของ CP.py ในเหตุการณ์เดียวกัน)' : ''}`}</span>
          {pages > 1 && (
            <nav aria-label="เปลี่ยนหน้า" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <button className="btn btn-secondary btn-sm" aria-label="หน้าก่อนหน้า" disabled={current <= 1} onClick={() => setPage(current - 1)}>‹</button>
              <span>{current} / {pages}</span>
              <button className="btn btn-secondary btn-sm" aria-label="หน้าถัดไป" disabled={current >= pages} onClick={() => setPage(current + 1)}>›</button>
            </nav>
          )}
        </div>
        <Source>{data.source === 'legacy'
          ? (data.connectors.some(c => c.stateSource === 'script')
            ? 'FaultStatus DB · Auto_reset_plc.py รุ่นใหม่บันทึกตอนบิต fault เปลี่ยน 0 → 1 และ 1 → 0 (- CLEARED) · ข้อความเก่าก่อนอัปเดตสคริปต์ไม่มีเวลาที่หาย'
            : 'FaultStatus DB · Auto_reset_plc.py บันทึก 1 ข้อความตอนบิต fault เปลี่ยน 0 → 1 (เหมือน Telegram) · ไม่บันทึกตอนหาย จึงไม่มีเวลาจบ / ระยะเวลา')
          : data.source === 'vsecc'
          ? '—'
          : '_fault_status_log (group by episodeId · จบ = ข้อความ fault:false · นาน = เวลาจบ − เวลาเริ่ม)'}</Source>
        {data.vsecc && (
          <Source>vSECC: _vsecc_faults · จาก vectorState ของตู้ (err_code, active_failures, E-stop, ฉนวน / IMD, เซนเซอร์อุณหภูมิเสีย) · เริ่ม = snapshot แรกที่เห็น · จบ = snapshot แรกที่หาย (ต้องเห็นติดกัน 2 snapshot) · เวลาตามที่ server ได้รับ · * = ตู้เงียบไปก่อน fault หาย</Source>
        )}
        <Source>สถานะหัวตอนเกิด: {data.headState?.collection
          ? `StatePLC.${data.headState.collection} · สถานะล่าสุดที่ PLC ส่งก่อนเวลาเกิด fault (ไม่เกิน 15 นาที) · ข้าม Fault ที่ PLC เห็นก่อน OCPP ไม่เกิน 60 วินาที · ชี้ที่ป้ายเพื่อดูค่าจาก PLC`
          : (data.headState?.note ?? '—')}</Source>
        <Source>idTag: {data.ocppLog?.firstSeenAt
          ? `${data.ocppLog.topic ?? 'log OCPP ของตู้'} · เก็บตั้งแต่ ${fmtDateTime(data.ocppLog.firstSeenAt)}${data.ocppLog.lastSeenAt ? ` · ข้อความล่าสุด ${fmtDateTime(data.ocppLog.lastSeenAt)}` : ''} · idTag ของ transaction ที่ชาร์จอยู่บนหัวนั้นตอนเกิด fault (StartTransaction → StopTransaction) หรือการแตะบัตร / RemoteStart ไม่เกิน 10 นาทีก่อนที่ยังไม่เริ่มชาร์จ (“ก่อนเริ่มชาร์จ”) · ชี้ที่ idTag เพื่อดู transactionId, kWh, เหตุที่หยุด`
          : (data.ocppLog?.note ?? '—')}</Source>
      </section>
    </div>
  );
}
