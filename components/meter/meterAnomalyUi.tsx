'use client';

import { describeFinding, RULE_SHORT, SEVERITY_LABEL, type MeterFinding, type MeterSeverity } from '@/lib/meterAnomaly';
import { fmtTs, timeSince } from '@/lib/formatTime';

/** Colours per severity — existing status tokens only (globals.css). */
export const SEV_STYLE: Record<MeterSeverity, { bg: string; text: string; border: string }> = {
  critical: { bg: 'var(--error-bg)', text: 'var(--error-text)', border: 'var(--error)' },
  warning:  { bg: 'var(--warn-bg)',  text: 'var(--warn-text)',  border: 'var(--warn)' },
  config:   { bg: 'var(--info-bg)',  text: 'var(--info-text)',  border: 'var(--info)' },
};

export function SeverityBadge({ severity, label }: { severity: MeterSeverity; label?: string }) {
  const s = SEV_STYLE[severity];
  return (
    <span className="badge" style={{ background: s.bg, color: s.text, fontSize: 11 }}>
      {label ?? SEVERITY_LABEL[severity]}
    </span>
  );
}

/** "พบเมื่อ" text: events → time + age, states → since, config → from config. */
export function findingWhen(f: MeterFinding): { main: string; sub: string } {
  if (f.severity === 'config') return { main: 'จาก config', sub: '' };
  if (f.ongoing) return { main: f.at ? `ตั้งแต่ ${fmtTs(f.at)}` : '—', sub: 'ยังเป็นอยู่' };
  return { main: f.at ? fmtTs(f.at) : '—', sub: f.at ? timeSince(f.at) : '' };
}

/** Short chip (overview station card, under the affected head); the full text is the tooltip. */
export function FindingLine({ f }: { f: MeterFinding }) {
  const s = SEV_STYLE[f.severity];
  const t = describeFinding(f);
  return (
    <span
      title={`${t.title} · ${t.detail}`}
      style={{ alignSelf: 'flex-start', fontSize: 11, fontWeight: 600, color: s.text, background: s.bg, borderRadius: 4, padding: '2px 8px' }}
    >
      {RULE_SHORT[f.rule]}
    </span>
  );
}
