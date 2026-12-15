'use client';

import { useState, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { describeFinding, METER_RULES, RULE_LABEL, type MeterFinding, type MeterRule } from '@/lib/meterAnomaly';
import { fmtTs } from '@/lib/formatTime';
import { SeverityBadge, findingWhen } from './meterAnomalyUi';

// Collapsed or open: kept for the browser tab (survives leaving the page and coming back).
let openState = true;

// Header row stays visible while the table scrolls (the scroll box is the .table-wrapper below).
// A shadow draws the bottom line: with border-collapse the border would scroll away.
const stickyTh: CSSProperties = {
  position: 'sticky', top: 0, zIndex: 1,
  background: 'var(--bg-card)',
  boxShadow: 'inset 0 -1px 0 var(--border)',
};

/**
 * "ค่า METER ผิดปกติ" on /overview/meter: rule chips + one row per finding.
 * `findings` are already limited to the stations the page shows (search / filters).
 */
export default function MeterAnomalyPanel({ findings, stationName, generatedAt, loading, error }: {
  findings: MeterFinding[];
  stationName: (id: string) => string;
  generatedAt: string | null;
  loading: boolean;
  error: string | null;
}) {
  const router = useRouter();
  const [rule, setRule] = useState<MeterRule | null>(null);
  const [open, setOpenState] = useState(openState);
  const setOpen = (v: boolean) => { openState = v; setOpenState(v); };
  const stationHref = (id: string) => `/station/${encodeURIComponent(id)}?tab=meter`;
  const counts = new Map<MeterRule, number>();
  for (const f of findings) counts.set(f.rule, (counts.get(f.rule) ?? 0) + 1);
  const active = rule && counts.has(rule) ? rule : null;
  const rows = active ? findings.filter(f => f.rule === active) : findings;

  const chip = (on: boolean) => ({
    font: 'inherit', fontSize: 11, padding: '4px 10px', borderRadius: 12, cursor: 'pointer',
    border: `1px solid ${on ? 'var(--info)' : 'var(--border)'}`,
    background: on ? 'var(--info-bg)' : 'var(--bg-elevated)',
    color: on ? 'var(--info-text)' : 'var(--text-primary)',
  });

  return (
    <div className="card" style={{ marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title={open ? 'พับเก็บ' : 'แสดงรายการ'}
          style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit' }}
        >
          <span aria-hidden="true" style={{ display: 'inline-block', width: 10, fontSize: 10, color: 'var(--text-secondary)', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>▶</span>
          <span className="card-title">ค่า meter ผิดปกติ</span>
          {findings.length > 0 && (
            <span className="badge badge-error" style={{ fontSize: 11 }}>{findings.length}</span>
          )}
        </button>
        <span style={{ fontSize: 11, color: error ? 'var(--error-text)' : 'var(--text-muted)' }}>
          {error
            ? `ตรวจไม่ได้: ${error}`
            : generatedAt
              ? `ตรวจล่าสุด ${fmtTs(generatedAt)} · 300 ข้อความล่าสุดของแต่ละสถานี`
              : loading ? 'กำลังตรวจ…' : ''}
        </span>
      </div>

      {!open ? null : findings.length === 0 ? (
        !error && generatedAt && (
          <div style={{ fontSize: 12, color: 'var(--ok-text)' }}>ไม่พบค่า meter ผิดปกติ</div>
        )
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" aria-pressed={!active} onClick={() => setRule(null)} style={chip(!active)}>
              ทั้งหมด {findings.length}
            </button>
            {METER_RULES.filter(r => counts.has(r)).map(r => (
              <button key={r} type="button" aria-pressed={active === r} onClick={() => setRule(active === r ? null : r)} style={chip(active === r)}>
                {RULE_LABEL[r]} {counts.get(r)}
              </button>
            ))}
          </div>

          <div className="table-wrapper" style={{ maxHeight: 520, overflowY: 'auto' }}>
            <table style={{ minWidth: 900, fontSize: 12 }}>
              <thead>
                <tr>
                  <th style={{ ...stickyTh, width: '9%' }}>ระดับ</th>
                  <th style={{ ...stickyTh, width: '16%' }}>สถานี</th>
                  <th style={{ ...stickyTh, width: '5%' }}>หัว</th>
                  <th style={{ ...stickyTh, width: '18%' }}>ปัญหา</th>
                  <th style={{ ...stickyTh, width: '37%' }}>สิ่งที่เห็น</th>
                  <th style={{ ...stickyTh, width: '15%' }}>พบเมื่อ</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(f => {
                  const t = describeFinding(f);
                  const when = findingWhen(f);
                  const href = stationHref(f.stationId);
                  return (
                    <tr
                      key={`${f.stationId}|${f.rule}|${f.head ?? ''}`}
                      role="link"
                      tabIndex={0}
                      aria-label={`${stationName(f.stationId)} — ${t.title}`}
                      onClick={() => router.push(href)}
                      onKeyDown={e => { if (e.key === 'Enter') router.push(href); }}
                      style={{ cursor: 'pointer' }}
                    >
                      <td style={{ verticalAlign: 'top' }}><SeverityBadge severity={f.severity} /></td>
                      <td style={{ verticalAlign: 'top', fontWeight: 600, overflowWrap: 'anywhere' }}>{stationName(f.stationId)}</td>
                      <td style={{ verticalAlign: 'top' }}>{f.head ?? '—'}</td>
                      <td style={{ verticalAlign: 'top' }}>{t.title}</td>
                      <td style={{ verticalAlign: 'top', overflowWrap: 'anywhere' }}>
                        {t.detail}
                        <div style={{ color: 'var(--text-secondary)', marginTop: 3 }}>{t.hint}</div>
                      </td>
                      <td style={{ verticalAlign: 'top' }}>
                        {when.main}
                        {when.sub && <div style={{ color: 'var(--text-secondary)' }}>{when.sub}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
