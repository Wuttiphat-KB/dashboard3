'use client';

import { Fragment } from 'react';
import { PowerModuleHead, PlcData } from '@/lib/types';
import { fmtTs, timeSince } from '@/lib/formatTime';
import { modulesOfHead, sumKw, type PmDetailView, type PmModule } from '@/lib/pmDetail';

interface Props {
  heads: PowerModuleHead[];
  stationId: string;
  expectedPmHead1?: number;
  expectedPmHead2?: number;
  /** @deprecated kept for backward compat */
  expectedPmPerHead?: number;
  plcData?: PlcData;
  /** Per-module data (Vector cabinets running PM Debug Monitor); null/undefined elsewhere. */
  detail?: PmDetailView | null;
  /** Station Config → MongoDB Collections → Power Module Collection ('' = not set). */
  pmCollection?: string;
  /** Station name — the collection the page reads when pmCollection is not set. */
  stationName?: string;
  controllerType?: string;
}

// ── Per-module rows (lib/pmDetail.ts) ─────────────────────────────────────────
const VIEW_BADGE: Record<string, string> = {
  DELIVERING: 'badge-ok',
  READY:      'badge-info',
  BOOTING:    'badge-warn',
  AC_OFF:     'badge-offline',
  NO_COMM:    'badge-error',
  NO_DATA:    'badge-error',
  FAULT:      'badge-error',
};
const HEALTH_COLOR: Record<string, string> = {
  fault:      'var(--error)',
  no_comm:    'var(--error)',
  delivering: 'var(--ok)',
  ready:      'var(--ok)',
  booting:    'var(--warn)',
};
const fmtNum = (v: number | null, digits = 1) => (v === null ? '—' : v.toFixed(digits));
// A module that is not answering has no reading: show "—", not the 0 it is reported with.
const SILENT_VIEWS = new Set(['AC_OFF', 'NO_COMM', 'NO_DATA']);
const reading = (m: PmModule, v: number | null, digits = 1) => (SILENT_VIEWS.has(m.view ?? '') ? '—' : fmtNum(v, digits));

export function ModuleTable({ mods, live, receivedAt }: { mods: PmModule[]; live: boolean; receivedAt: string | null }) {
  const total = sumKw(mods);
  const feed  = mods.find(m => m.acFeed);
  const cell  = { padding: '5px 6px', fontFamily: 'monospace', fontSize: 11, textAlign: 'right' as const, color: 'var(--text-secondary)' };
  const head  = { ...cell, fontSize: 9, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' as const, letterSpacing: '0.05em' };
  return (
    <div style={{ marginBottom: 14, opacity: live ? 1 : 0.55 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
        <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Modules · bus {mods[0]?.bus ?? '?'}
          {feed && ` · AC ${feed.acFeed} ${feed.acOn === true ? 'on' : feed.acOn === false ? 'off' : '?'}`}
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, fontFamily: 'monospace', color: live ? 'var(--text-primary)' : 'var(--text-muted)' }}>
          {total === null ? '—' : `${total.toFixed(2)} kW`}
        </span>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ ...head, textAlign: 'left' }}>Module</th>
            <th style={{ ...head, textAlign: 'left' }}>State</th>
            <th style={head}>kW</th>
            <th style={head}>V</th>
            <th style={head}>A</th>
            <th style={head}>Load</th>
          </tr>
        </thead>
        <tbody>
          {mods.map((m, idx) => (
            <Fragment key={`${m.name}-${m.addr ?? idx}`}>
              <tr style={{ borderTop: '1px solid var(--border-subtle)' }}>
                <td style={{ ...cell, textAlign: 'left', color: 'var(--text-primary)', fontWeight: 600 }}>
                  {m.name}
                  {m.addr !== null && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> #{m.addr}</span>}
                </td>
                <td style={{ ...cell, textAlign: 'left' }}>
                  <span className={`badge ${VIEW_BADGE[m.view ?? ''] ?? 'badge-info'}`} style={{ fontSize: 9 }}>{m.view ?? '—'}</span>
                </td>
                <td style={{ ...cell, fontWeight: 700, color: m.view === 'DELIVERING' ? 'var(--ok-text)' : 'var(--text-secondary)' }}>
                  {reading(m, m.kw, 2)}
                </td>
                <td style={cell}>{reading(m, m.v)}</td>
                <td style={cell}>{reading(m, m.i)}</td>
                <td style={cell}>{SILENT_VIEWS.has(m.view ?? '') || m.loadPct === null ? '—' : `${Math.round(m.loadPct)}%`}</td>
              </tr>
              {(m.faults.length > 0 || m.warnings.length > 0) && (
                <tr>
                  <td colSpan={6} style={{ padding: '0 6px 6px', fontSize: 10, fontFamily: 'monospace' }}>
                    {m.faults.length > 0 && <div style={{ color: 'var(--error-text)' }}>fault: {m.faults.join(', ')}</div>}
                    {m.warnings.length > 0 && <div style={{ color: 'var(--warn-text)' }}>warning: {m.warnings.join(', ')}</div>}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {!live && (
        <div style={{ marginTop: 4, fontSize: 10, color: 'var(--text-muted)' }}>
          Not current — last received {fmtTs(receivedAt)} ({timeSince(receivedAt)})
        </div>
      )}
    </div>
  );
}

// PM bubble grid — green = active, grey = empty slot
function PmBubbles({ count, expected }: { count: number; expected: number }) {
  const slots = Math.max(count, expected, 1);
  const isFull = count >= expected && expected > 0;
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {Array.from({ length: slots }, (_, i) => {
        const active = i < count;
        return (
          <div key={i} style={{
            width: 44, height: 44, borderRadius: 8,
            background: active ? 'var(--ok-bg)' : 'var(--bg-base)',
            border: `2px solid ${active ? 'var(--ok)' : 'var(--border-subtle)'}`,
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            gap: 1,
          }}>
            {active ? (
              <>
                <span style={{ fontSize: 9, fontWeight: 800, color: 'var(--ok-text)' }}>PM</span>
                <span style={{ fontSize: 9, color: 'var(--ok-text)', opacity: 0.7 }}>{i + 1}</span>
              </>
            ) : (
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>—</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function HeadCard({ head, expected, plcHead, totalHeads, modules, detail }: {
  head: PowerModuleHead; expected: number; plcHead?: { chargeState: string; powerKw: number; soc: number }; totalHeads?: number;
  modules?: PmModule[]; detail?: PmDetailView | null;
}) {
  const isFull    = expected > 0 ? head.pmCount >= expected : head.pmCount > 0;
  const isOffline = !head.online;
  const liveModules = !!detail?.live && !!modules?.length;
  const borderColor = isOffline ? 'var(--border)' : isFull ? 'var(--ok)' : 'var(--error)';
  const pmColor     = isOffline ? 'var(--text-muted)' : isFull ? 'var(--ok)' : 'var(--error)';
  const bgColor     = isOffline ? 'var(--bg-card)' : isFull ? 'var(--ok-bg)' : 'var(--error-bg)';

  return (
    <div className="card" style={{ borderColor, opacity: isOffline && !liveModules ? 0.6 : 1 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 36, height: 36, borderRadius: 8,
            background: 'var(--info-bg)', color: 'var(--info-text)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 16, fontWeight: 700,
          }}>
            {head.head}
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>
              {totalHeads === 1 ? 'Charger' : `Charger Head ${head.head}`}
            </div>
            <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 1 }}>
              MQTT: PM{head.head} field
            </div>
          </div>
        </div>
        {isOffline ? (
          <span className="badge badge-offline">NO DATA</span>
        ) : (
          <span className={`badge ${isFull ? 'badge-ok' : 'badge-error'}`}>
            <span className={`led ${isFull ? 'led-ok led-pulse' : 'led-error'}`} />
            {isFull ? 'FULL' : 'INCOMPLETE'}
          </span>
        )}
      </div>

      {/* Charge state */}
      {plcHead && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 12px', marginBottom: 14,
          background: plcHead.chargeState === 'Charging' ? 'var(--warn-bg)' : plcHead.chargeState === 'Fault' ? 'var(--error-bg)' : 'var(--bg-elevated)',
          border: `1px solid ${plcHead.chargeState === 'Charging' ? 'var(--warn)' : plcHead.chargeState === 'Fault' ? 'var(--error)' : 'var(--border)'}`,
          borderRadius: 8,
        }}>
          <span className={`badge ${plcHead.chargeState === 'Charging' ? 'badge-warn' : plcHead.chargeState === 'Fault' ? 'badge-error' : 'badge-offline'}`}>
            <span className={`led ${plcHead.chargeState === 'Charging' ? 'led-warn led-pulse' : plcHead.chargeState === 'Fault' ? 'led-error' : ''}`} />
            {plcHead.chargeState}
          </span>
          {plcHead.chargeState === 'Charging' && (
            <span style={{ fontSize: 13, fontWeight: 700, fontFamily: 'monospace', color: 'var(--warn-text)' }}>
              {plcHead.powerKw} kW · SOC {plcHead.soc}%
            </span>
          )}
        </div>
      )}

      {/* Big PM count */}
      <div style={{
        background: bgColor,
        border: `1px solid ${borderColor}`,
        borderRadius: 10,
        padding: '16px 18px',
        marginBottom: 14,
        display: 'flex', alignItems: 'center', gap: 16,
      }}>
        <div style={{ textAlign: 'center', minWidth: 60 }}>
          <div style={{ fontSize: 52, fontWeight: 900, color: pmColor, lineHeight: 1 }}>
            {isOffline ? '—' : head.pmCount}
          </div>
          {expected > 0 && !isOffline && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              / {expected} expected
            </div>
          )}
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: 3 }}>
            Power Modules Active
          </div>
        </div>

        {!isOffline && (
          <div style={{ flex: 1 }}>
            <PmBubbles count={head.pmCount} expected={expected > 0 ? expected : head.pmCount} />
            {!isFull && expected > 0 && head.pmCount < expected && (
              <div style={{ marginTop: 8, fontSize: 11, color: 'var(--error-text)', fontWeight: 600 }}>
                {expected - head.pmCount} module{expected - head.pmCount > 1 ? 's' : ''} missing
              </div>
            )}
          </div>
        )}
      </div>

      {/* Per-module rows — live cache, independent of the PM count above */}
      {detail && modules && modules.length > 0 && (
        <ModuleTable mods={modules} live={detail.live} receivedAt={detail.receivedAt} />
      )}

      {/* Timestamp — from MongoDB */}
      <div style={{
        padding: '8px 12px',
        background: 'var(--bg-elevated)',
        borderRadius: 6,
        display: 'flex', flexDirection: 'column', gap: 2,
      }}>
        <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Last Data (MongoDB)
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11, fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-secondary)' }}>
            {fmtTs(head.timestamp)}
          </span>
          <span style={{ fontSize: 10, color: isOffline ? 'var(--error-text)' : 'var(--text-muted)' }}>
            {timeSince(head.timestamp)}
          </span>
        </div>
      </div>
    </div>
  );
}

export default function PowerModulePanel({ heads, expectedPmHead1, expectedPmHead2, expectedPmPerHead = 0, plcData, detail, pmCollection, stationName, controllerType }: Props) {
  const expectedFor = (head: number): number => {
    if (head === 1) return expectedPmHead1 ?? expectedPmPerHead;
    if (head === 2) return expectedPmHead2 ?? expectedPmPerHead;
    return expectedPmPerHead;
  };
  const totalPM     = heads.reduce((s, h) => s + (h.online ? h.pmCount : 0), 0);
  const onlineHeads = heads.filter(h => h.online).length;
  const allFull     = heads.every(h => {
    if (!h.online) return true;
    const exp = expectedFor(h.head);
    return exp === 0 ? h.pmCount > 0 : h.pmCount >= exp;
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Summary */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
        {[
          { label: 'Heads Online',    value: `${onlineHeads}/${heads.length}`, unit: '', color: onlineHeads === heads.length ? 'var(--ok)' : 'var(--warn)' },
          // No head with PM data → nothing to judge (was "FULL" because offline heads counted as full)
          onlineHeads === 0
            ? { label: 'Status', value: '—', unit: '', color: 'var(--text-muted)' }
            : { label: 'Status', value: allFull ? 'FULL' : 'INCOMPLETE', unit: '', color: allFull ? 'var(--ok)' : 'var(--error)' },
          ...(detail ? (() => {
            const dim = !detail.live;
            const kw  = detail.totalKw ?? sumKw(detail.modules);
            return [
              { label: 'Modules Output',     value: kw === null ? '—' : kw.toFixed(1), unit: kw === null ? '' : ' kW', color: dim ? 'var(--text-muted)' : 'var(--text-primary)' },
              { label: 'Modules Delivering', value: `${detail.delivering}/${detail.total}`, unit: '', color: dim ? 'var(--text-muted)' : detail.delivering > 0 ? 'var(--ok)' : 'var(--text-primary)' },
              { label: 'PM Health',          value: (detail.health ?? '—').toUpperCase().replace('_', ' '), unit: '', color: dim ? 'var(--text-muted)' : HEALTH_COLOR[detail.health ?? ''] ?? 'var(--text-secondary)' },
            ];
          })() : []),
        ].map(s => (
          <div key={s.label} className="card" style={{ padding: '0.875rem' }}>
            <div className="stat-value" style={{ color: s.color, fontSize: 20 }}>
              {s.value}<span className="stat-unit">{s.unit}</span>
            </div>
            <div className="stat-label">{s.label}</div>
          </div>
        ))}
      </div>

      {/* Per-module notes */}
      {detail?.live && detail.r6Closed === true && (
        <div className="card" style={{ padding: '0.6rem 1rem', background: 'var(--info-bg)', border: '1px solid var(--border-subtle)', fontSize: 11, color: 'var(--info-text)' }}>
          R6 closed — DC buses CN1 and CN2 are joined: modules of both buses can feed one head, so rows are grouped by bus, not by the head they deliver to.
        </div>
      )}
      {detail?.live && detail.problems.length > 0 && (
        <div className="card" style={{ padding: '0.6rem 1rem', background: 'var(--warn-bg)', border: '1px solid var(--warn)', fontSize: 11, color: 'var(--warn-text)', fontFamily: 'monospace' }}>
          {detail.problems.map((p, i) => <div key={i}>{p}</div>)}
        </div>
      )}
      {!detail && controllerType === 'vector' && (
        <div className="card" style={{ padding: '0.6rem 1rem', fontSize: 11, color: 'var(--text-muted)' }}>
          Per-module data (kW per module) is not sent by this cabinet. It needs PM Debug Monitor running in Node-RED
          (Monitor v9 then sends it as <code>power_module.detail</code>).
        </div>
      )}

      {/* Head cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '1rem' }}>
        {heads.map(head => {
          const plcHead = plcData ? (head.head === 1 ? plcData.head1 : plcData.head2) : undefined;
          return (
            <HeadCard key={head.head} head={head} expected={expectedFor(head.head)}
              totalHeads={heads.length}
              detail={detail} modules={detail ? modulesOfHead(detail, head.head) : undefined}
              plcHead={plcHead ? { chargeState: plcHead.chargeState, powerKw: plcHead.powerKw, soc: plcHead.soc } : undefined} />
          );
        })}
      </div>

      {/* Note */}
      {pmCollection ? (
        <div className="card" style={{ padding: '0.75rem 1rem', background: 'var(--info-bg)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 11, color: 'var(--info-text)', fontWeight: 600, marginBottom: 4 }}>MongoDB Integration Note</div>
          <div style={{ fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
            Power module data is forwarded to MongoDB on each MQTT message. The head cards load the latest document from
            <code style={{ background: 'var(--bg-base)', padding: '1px 4px', borderRadius: 3, margin: '0 3px' }}>
              PowerModule.{pmCollection}
            </code>
            immediately — no need to wait for the next MQTT publish.
            {detail && ' Module rows come from the live cache (_pm_data), not from this collection.'}
          </div>
        </div>
      ) : (
        <div className="card" style={{ padding: '0.75rem 1rem', background: 'var(--warn-bg)', border: '1px solid var(--warn)' }}>
          <div style={{ fontSize: 11, color: 'var(--warn-text)', fontWeight: 600, marginBottom: 4 }}>Power Module Collection not set</div>
          <div style={{ fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
            This station has no Power Module Collection in Station Config, so the backend saves no power module
            history and the head cards stay empty
            {stationName && <> (they read <code style={{ background: 'var(--bg-base)', padding: '1px 4px', borderRadius: 3 }}>PowerModule.{stationName}</code> instead)</>}.
            Set it under Station Config → MongoDB Collections.
            {detail && ' Module rows come from the live cache and work without it.'}
          </div>
        </div>
      )}
    </div>
  );
}
