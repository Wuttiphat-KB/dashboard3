'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';

/**
 * Manager Log tab — every `Station._logvector_*` collection of this station, raw (the ingest writes more than
 * kit 0.2.0 describes: boots, chunks, hlc_events, pcapparts …, schemas not fixed yet). One button per collection
 * with "this station / total", newest docs as a table with auto-picked columns, row click → full JSON.
 * Data: GET /api/logvector/raw (lib/logvector.ts: stationFilter, docTime, cleanDoc).
 */

interface CollInfo { name: string; total: number; matched: number | null; lastAt: number | null; gridfsChunks?: boolean }
type Doc = Record<string, unknown>;

const PREFIX = '_logvector_';
const LABEL: Record<string, string> = {
  sessions: 'session', chunks: 'ชุด event (chunks)', hlc_events: 'HLC events', boots: 'บูต', pcap_prestart: 'pcap ก่อนเริ่ม',
  pcapparts: 'pcap parts', 'pcap.files': 'ไฟล์ pcap (GridFS)', 'pcap.chunks': 'pcap chunks (GridFS)',
};
const PREFERRED = ['kind', 'type', 'event', 'name', 'state', 'connector', 'id', 'seq', 'part', 'status', 'reason', 'msg', 'message',
  'stationId', 'station', 'fb', 'version', 'filename', 'length', 'n', 'bytes', 'packets', 'files_id'];
const SKIP = new Set(['_id', 'v', 'key', 'at', 'startAt', 'start', 't0', 'ts', 'time', 'recvAt', 'uploadDate', 'createdAt', 'updatedAt']);
const LIMITS = [50, 100, 300] as const;

const fmt = (t: number | null | undefined) => {
  if (t === null || t === undefined) return '—';
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? '—'
    : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Bangkok' });
};
const cell = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string') return v.length > 60 ? `${v.slice(0, 60)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.length}]`;
  const o = v as Doc;
  if (typeof o.$binary === 'number') return `${o.$binary} bytes`;
  return `{${Object.keys(o).length}}`;
};

/** Up to 7 columns: preferred scalar keys first, then other keys found in the docs. */
function pickColumns(docs: Doc[]): string[] {
  const seen = new Map<string, number>();
  for (const d of docs.slice(0, 50)) for (const [k, v] of Object.entries(d)) {
    if (SKIP.has(k)) continue;
    const scalar = v === null || ['string', 'number', 'boolean'].includes(typeof v) || (typeof v === 'object' && v !== null && '$binary' in (v as Doc));
    seen.set(k, (seen.get(k) ?? 0) + (scalar ? 2 : 1));
  }
  const keys = [...seen.keys()];
  const pref = PREFERRED.filter(k => seen.has(k));
  const rest = keys.filter(k => !pref.includes(k)).sort((a, b) => (seen.get(b)! - seen.get(a)!));
  return [...pref, ...rest].slice(0, 7);
}

export default function VseccLogCollections({ stationId, tick }: { stationId: string; tick: number }) {
  const [colls, setColls] = useState<CollInfo[] | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [limit, setLimit] = useState<number>(50);
  const [docs, setDocs] = useState<{ t: number | null; doc: Doc }[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadSummary = useCallback(async (signal: AbortSignal) => {
    try {
      const res = await fetch(`/api/logvector/raw?stationId=${encodeURIComponent(stationId)}`, { cache: 'no-store', signal });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setColls(body.collections);
      setNames(body.matchedNames ?? []);
      setSel(cur => cur ?? (body.collections as CollInfo[]).find(c => (c.matched ?? 0) > 0)?.name ?? (body.collections as CollInfo[])[0]?.name ?? null);
      setError(null);
    } catch (e) { if (!signal.aborted) setError(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ'); }
  }, [stationId]);

  const loadDocs = useCallback(async (signal: AbortSignal) => {
    if (!sel) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/logvector/raw?stationId=${encodeURIComponent(stationId)}&coll=${encodeURIComponent(sel)}&limit=${limit}`, { cache: 'no-store', signal });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setDocs(body.docs);
      setError(null);
    } catch (e) { if (!signal.aborted) setError(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ'); }
    finally { if (!signal.aborted) setLoading(false); }
  }, [stationId, sel, limit]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => { void loadSummary(ctrl.signal); }, 0);
    return () => { ctrl.abort(); clearTimeout(t); };
  }, [loadSummary, tick]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => { setOpen(null); void loadDocs(ctrl.signal); }, 0);
    return () => { ctrl.abort(); clearTimeout(t); };
  }, [loadDocs, tick]);

  const rows = (docs ?? []).map(d => d.doc);
  const cols = pickColumns(rows);

  return (
    <section className="card" style={{ overflowX: 'auto' }}>
      <h2 className="section-title" style={{ marginTop: 0 }}>ข้อมูลทุก collection (Station._logvector_*)</h2>
      {error && <div style={{ fontSize: 12, color: 'var(--error-text)', marginBottom: 6 }}>โหลดไม่สำเร็จ: {error}</div>}
      {!colls && !error && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading…</div>}
      {colls && colls.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>ไม่พบ collection ที่ขึ้นต้นด้วย {PREFIX} ใน DB Station</div>}
      {colls && colls.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          {colls.map(c => {
            const short = c.name.slice(PREFIX.length);
            const active = sel === c.name;
            return (
              <button key={c.name} type="button" onClick={() => setSel(c.name)} aria-pressed={active} className="btn btn-secondary btn-sm"
                title={`${c.name}${c.lastAt ? ` · ล่าสุด ${fmt(c.lastAt)}` : ''}`}
                style={{ fontSize: 11, padding: '3px 8px', ...(active ? { background: 'var(--info-bg)', color: 'var(--info-text)' } : {}), ...((c.matched ?? 0) === 0 && !c.gridfsChunks ? { opacity: 0.6 } : {}) }}>
                {LABEL[short] ?? short}{' '}
                <span style={{ color: 'var(--text-muted)' }}>{c.gridfsChunks ? `${c.total}` : `${c.matched ?? '?'}/${c.total}`}</span>
              </button>
            );
          })}
        </div>
      )}
      {sel && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6, flexWrap: 'wrap' }}>
          <code>{sel}</code>
          <span>· ล่าสุด</span>
          {LIMITS.map(l => (
            <button key={l} type="button" onClick={() => setLimit(l)} aria-pressed={limit === l} className="btn btn-secondary btn-sm"
              style={{ fontSize: 11, padding: '1px 6px', ...(limit === l ? { background: 'var(--info-bg)', color: 'var(--info-text)' } : {}) }}>{l}</button>
          ))}
          <span>รายการ</span>
          {loading && <span style={{ color: 'var(--info-text)' }}>กำลังโหลด…</span>}
        </div>
      )}
      {docs && docs.length === 0 && !loading && (
        <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
          ไม่มีข้อมูลของสถานีนี้ใน <code>{sel}</code> (หาจากชื่อ {names.map((n, i) => <span key={n}>{i ? ', ' : ''}<code>{n}</code></span>)} ใน stationId / station / metadata / id)
        </div>
      )}
      {docs && docs.length > 0 && (
        <table style={{ minWidth: 800, fontSize: 12 }}>
          <thead><tr><th>เวลา</th>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {docs.map((d, i) => (
              <Fragment key={i}>
                <tr onClick={() => setOpen(open === i ? null : i)} style={{ cursor: 'pointer' }} title="กดเพื่อดู JSON ทั้งหมด">
                  <td style={{ whiteSpace: 'nowrap' }} suppressHydrationWarning>{open === i ? '▾' : '▸'} {fmt(d.t)}</td>
                  {cols.map(c => <td key={c} style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cell(d.doc[c])}</td>)}
                </tr>
                {open === i && (
                  <tr>
                    <td colSpan={cols.length + 1} style={{ background: 'var(--bg-elevated)' }}>
                      <pre style={{ margin: 0, fontSize: 11, maxHeight: 420, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(d.doc, null, 2)}</pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8 }}>
        ตัวเลขบนปุ่ม = ของสถานีนี้ / ทั้งหมดใน collection · เรียงตามลำดับที่ ingest เขียน (ใหม่สุดก่อน) · เวลาไทย · ข้อมูลไบนารีแสดงเป็นจำนวน bytes · pcap/HLC มี MAC ของรถ — อย่าส่งต่อภายนอก
      </div>
    </section>
  );
}
