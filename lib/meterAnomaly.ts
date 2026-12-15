/**
 * Meter anomaly rules ("ค่า meter แปลก") — pure functions, no Mongo.
 * Used by app/api/meter-anomalies (overview Meter page + station Meter tab).
 *
 * What the charger sends (CP.py, read 2026-12-14): `OCPP/<seg>/meter` is published only from
 * send_stop_transaction(), so one message = one finished session. meter1 / meter2 are lifetime Wh
 * read over Modbus. The head that just stopped gets a fresh value and timestampN (Asia/Bangkok,
 * no zone); the other head repeats its last known value and time. `timestamp` = UTC with "Z".
 * A station that publishes on a timer instead (the integration spec says every 30–60 s) is
 * detected from its message gaps (`periodic`) and the rules that only make sense per session are
 * skipped for it.
 */

export type MeterRule =
  | 'restartZero' | 'otherHead' | 'decrease' | 'jump'      // events (critical)
  | 'frozen' | 'equalHeads' | 'clock' | 'burst'            // states (warning)
  | 'noTopic' | 'topicMismatch' | 'noCollection';          // station config

export type MeterSeverity = 'critical' | 'warning' | 'config';

export const METER_RULES: MeterRule[] = [
  'restartZero', 'otherHead', 'decrease', 'jump', 'frozen', 'equalHeads', 'clock', 'burst', 'noTopic', 'topicMismatch', 'noCollection',
];

export const RULE_SEVERITY: Record<MeterRule, MeterSeverity> = {
  restartZero: 'critical', otherHead: 'critical', decrease: 'critical', jump: 'critical',
  frozen: 'warning', equalHeads: 'warning', clock: 'warning', burst: 'warning',
  noTopic: 'config', topicMismatch: 'config', noCollection: 'config',
};

/** Event rules stay listed for EVENT_OPEN_MS after the event unless acknowledged. */
export const EVENT_RULES: MeterRule[] = ['restartZero', 'otherHead', 'decrease', 'jump'];

/** Thresholds. Not editable from the UI yet (the Settings page saves nothing). */
export const METER_ANOMALY_LIMITS = {
  decreaseWh:          100,            // a drop of more than 0.1 kWh
  otherHeadMatchWh:    1_000,          // value within 1 kWh of the other head's …
  otherHeadAwayWh:     1_000_000,      // … and more than 1,000 kWh away from this head's own value
  headKw:              180,            // assumed head maximum (PLC maxPower is not used)
  maxPowerFactor:      1.2,            // energy ÷ time > 120 % of headKw
  maxSessionWh:        300_000,        // or more than 300 kWh in one session
  frozenSessions:      3,              // finished sessions in a row with no increase …
  frozenMinSpanMs:     6 * 3_600_000,  // … spread over at least 6 h (a burst of failed starts is not a stuck meter)
  equalMessages:       3,              // messages in a row with meter1 == meter2 > 0
  clockSkewMs:         10 * 60_000,    // payload `timestamp` vs server receivedAt
  burstPerHour:        12,             // messages in the last hour …
  burstBaselineFactor: 3,              // … and more than 3× the station's usual hourly rate
  freshReadMs:         2 * 60_000,     // timestampN this close to `timestamp` = the head that just stopped
  periodicGapMs:       10 * 60_000,    // median gap below this = station publishes on a timer
  periodicMinDocs:     10,
  eventOpenMs:         7 * 86_400_000,
  windowMs:            30 * 86_400_000,
  maxDocs:             300,
} as const;

// ── Inputs ────────────────────────────────────────────────────────────────────

export interface MeterDocLike {
  _id?: unknown;
  payload?: Record<string, unknown> | null;
  receivedAt?: Date | string | null;
}

export interface MeterStationLike {
  id: string;
  name?: string;
  chargerHeads?: number;
  mqttTopics?: { meter?: string; heartbeat?: string } | null;
  mongoCollections?: { meter?: string } | null;
}

// ── Outputs ───────────────────────────────────────────────────────────────────

export interface MeterFinding {
  stationId: string;
  rule: MeterRule;
  severity: MeterSeverity;
  /** null = whole station */
  head: 1 | 2 | null;
  /** events: when it happened · states: since when (ISO) */
  at: string | null;
  /** latest occurrence / latest message that still shows it (ISO) */
  lastAt: string | null;
  /** true = state still present in the latest data; false = event */
  ongoing: boolean;
  /** events in the open window / sessions in the streak / messages */
  count: number;
  fromWh?: number;
  toWh?: number;
  deltaWh?: number;
  gapMs?: number;
  impliedKw?: number;
  limitKw?: number;
  skewMs?: number;
  perHour?: number;
  baselinePerHour?: number;
  topic?: string;
  heartbeatTopic?: string;
  /** otherHead: the head whose value was sent */
  sourceHead?: 1 | 2;
  /** restartZero: when the charger program started (the time sent with the 0), ISO */
  startedAt?: string;
  /** Mongo _id (string) of the message that shows it */
  docId?: string;
  /** the message itself — station view only */
  raw?: { payload: unknown; receivedAt: string | null };
}

export type SessionResult = 'start' | 'ok' | 'zero' | 'carry' | 'restartZero' | 'otherHead' | 'decrease' | 'jump';

export interface HeadReading {
  head: 1 | 2;
  /** when the charger read the value (timestampN, else receivedAt), ISO */
  at: string | null;
  receivedAt: string | null;
  valueWh: number;
  deltaWh: number | null;
  gapMs: number | null;
  /** deltaWh ÷ gap — the lowest average power that fits (kW) */
  minKw: number | null;
  /** read when this head stopped (not a value repeated after a CP.py restart) */
  fresh: boolean;
  result: SessionResult;
  docId?: string;
}

export interface MeterAnalysis {
  findings: MeterFinding[];
  /** newest first, per head */
  readings: { 1: HeadReading[]; 2: HeadReading[] };
  periodic: boolean;
  docsChecked: number;
  lastMessageAt: string | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const ZONE_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Parse a meter timestamp. Strings without a zone are the charger's local time (Asia/Bangkok,
 * UTC+7, no DST). Python's 6-digit fractions are cut to 3 so every JS engine parses them.
 */
export function parseMeterTime(v: unknown): number | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s) return null;
  s = s.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  if (!ZONE_RE.test(s)) s += '+07:00';
  const t = Date.parse(s);
  return isNaN(t) ? null : t;
}

const iso = (t: number | null): string | null => (t == null ? null : new Date(t).toISOString());

function idOf(doc: MeterDocLike): string | undefined {
  const id = doc._id;
  if (id == null) return undefined;
  if (typeof id === 'string') return id;
  const hex = (id as { toHexString?: () => string }).toHexString;
  return typeof hex === 'function' ? hex.call(id) : String(id);
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Middle segment of OCPP/<seg>/<leaf>, else null. */
export function ocppSegment(topic: string | undefined | null, leaf: string): string | null {
  const m = /^OCPP\/([^/]+)\/([^/]+)$/.exec((topic || '').trim());
  return m && m[2] === leaf ? m[1] : null;
}

// ── Station config rules ──────────────────────────────────────────────────────

export function configFindings(st: MeterStationLike): MeterFinding[] {
  const base = { stationId: st.id, head: null, at: null, lastAt: null, ongoing: true, count: 1 } as const;
  const topic = (st.mqttTopics?.meter || '').trim();
  const hb = (st.mqttTopics?.heartbeat || '').trim();
  if (!topic) return [{ ...base, rule: 'noTopic', severity: 'config' }];

  const out: MeterFinding[] = [];
  const segMeter = ocppSegment(topic, 'meter');
  const segHb = ocppSegment(hb, 'heartbeat');
  if (segMeter && segHb && segMeter !== segHb) {
    out.push({ ...base, rule: 'topicMismatch', severity: 'config', topic, heartbeatTopic: hb });
  }
  // server/index.ts registers mongoCollections.meter with no fallback: empty = nothing stored.
  if (!(st.mongoCollections?.meter || '').trim()) {
    out.push({ ...base, rule: 'noCollection', severity: 'config', topic });
  }
  return out;
}

// ── Message rules ─────────────────────────────────────────────────────────────

interface Msg {
  doc: MeterDocLike;
  id?: string;
  rx: number | null;            // receivedAt (server clock)
  sent: number | null;          // payload.timestamp (charger clock)
  vals: [number | null, number | null];
  tsStr: [string, string];
  ts: [number | null, number | null];
}

function toMsg(doc: MeterDocLike): Msg {
  const p = (doc.payload || {}) as Record<string, unknown>;
  const s1 = typeof p.timestamp1 === 'string' ? p.timestamp1 : '';
  const s2 = typeof p.timestamp2 === 'string' ? p.timestamp2 : '';
  return {
    doc,
    id: idOf(doc),
    rx: parseMeterTime(doc.receivedAt ?? null),
    sent: parseMeterTime(p.timestamp),
    vals: [numOrNull(p.meter1), numOrNull(p.meter2)],
    tsStr: [s1, s2],
    ts: [parseMeterTime(s1), parseMeterTime(s2)],
  };
}

function rawOf(m: Msg): MeterFinding['raw'] {
  return { payload: m.doc.payload ?? null, receivedAt: iso(m.rx) };
}

/**
 * Run the message rules on one station's meter documents (any order; newest `maxDocs` are used)
 * plus its config rules. `now` = the check time.
 */
export function analyzeMeterDocs(
  st: MeterStationLike,
  docs: MeterDocLike[],
  now: number,
  opts: { withRaw?: boolean } = {},
): MeterAnalysis {
  const L = METER_ANOMALY_LIMITS;
  const heads = (Number(st.chargerHeads) || 2) >= 2 ? 2 : 1;
  const findings: MeterFinding[] = [...configFindings(st)];
  const withRaw = !!opts.withRaw;

  const msgs = docs.map(toMsg)
    .filter(m => m.rx == null || m.rx >= now - L.windowMs)
    .sort((a, b) => (a.rx ?? 0) - (b.rx ?? 0) || String(a.id ?? '').localeCompare(String(b.id ?? '')))
    .slice(-L.maxDocs);

  const readings: MeterAnalysis['readings'] = { 1: [], 2: [] };
  const last = msgs[msgs.length - 1];
  if (!last) return { findings, readings, periodic: false, docsChecked: 0, lastMessageAt: null };

  // Timer-driven publisher? (median gap between messages)
  const gaps: number[] = [];
  for (let i = 1; i < msgs.length; i++) {
    const a = msgs[i - 1].rx, b = msgs[i].rx;
    if (a != null && b != null) gaps.push(b - a);
  }
  const med = median(gaps);
  const periodic = msgs.length >= L.periodicMinDocs && med != null && med < L.periodicGapMs;

  // ── Per head: readings, decrease, jump, frozen ──
  for (const h of (heads === 2 ? [1, 2] : [1]) as (1 | 2)[]) {
    const k = h - 1;
    // prev = last real reading (baseline for Δ); seen = last message's value/time for this head
    // (to tell a new reading from a repeat). They differ while a carried 0 is being repeated.
    let prev: { m: Msg; value: number } | null = null;
    let seen: { ts: string; value: number } | null = null;
    // Message where this head's value last changed: the energy of a session can only have been
    // added after it. Readings with no increase in between (0-kWh stops, StopTransaction with
    // transactionId 0, times changed by other events) are not trusted as session boundaries.
    let changed: Msg | null = null;
    let zeroNow = false;
    const events: { restartZero: MeterFinding[]; otherHead: MeterFinding[]; decrease: MeterFinding[]; jump: MeterFinding[] } = { restartZero: [], otherHead: [], decrease: [], jump: [] };
    const o = (h === 1 ? 2 : 1) as 1 | 2;
    let otherLast: number | null = null;   // the other head's last non-zero value before this message
    let zeroStreak: Msg[] = [];
    let streakValue = 0;
    const list: HeadReading[] = [];

    for (const m of msgs) {
      const value = m.vals[k];
      const otherNow = heads === 2 ? m.vals[o - 1] : null;
      const otherBefore = otherLast;
      if (otherNow != null && otherNow > 0) otherLast = otherNow;
      if (value == null) continue;
      const isReading = !seen || m.tsStr[k] !== seen.ts || value !== seen.value;
      seen = { ts: m.tsStr[k], value };
      if (!isReading) continue;

      const readAt = m.ts[k] ?? m.rx;
      // Fresh = this head was read for this message (its time matches the message time).
      const ref = m.sent ?? m.rx;
      const fresh = m.ts[k] != null && ref != null && Math.abs(m.ts[k]! - ref) <= L.freshReadMs;

      // Restart zero: older CP.py starts with meter = 0 for both heads, so after each program
      // restart the head that has not stopped yet is sent as 0 (with the program start time).
      // The meter itself is not 0: report the cabinet, keep the last real value as baseline.
      if (prev && value === 0 && prev.value > 0 && !fresh) {
        events.restartZero.push({
          stationId: st.id, rule: 'restartZero', severity: 'critical', head: h,
          at: iso(m.rx ?? readAt), lastAt: iso(m.rx ?? readAt), ongoing: false, count: 1,
          fromWh: prev.value, toWh: 0, startedAt: iso(m.ts[k]) ?? undefined, docId: m.id,
          ...(withRaw ? { raw: rawOf(m) } : {}),
        });
        list.push({ head: h, at: iso(readAt), receivedAt: iso(m.rx), valueWh: 0, deltaWh: -prev.value, gapMs: null, minKw: null, fresh, result: 'restartZero', docId: m.id });
        zeroNow = true;
        continue;
      }
      zeroNow = false;

      // Other head's value: the cabinet put the other head's reading in this head's field (seen
      // after a program restart, when the session that was running is closed). The meter is fine:
      // report the cabinet and keep this head's last real value as baseline.
      if (prev && value > 0 && Math.abs(value - prev.value) > L.otherHeadAwayWh) {
        const match = [otherNow, otherBefore].some(v => v != null && v > 0 && Math.abs(value - v) <= L.otherHeadMatchWh);
        if (match) {
          events.otherHead.push({
            stationId: st.id, rule: 'otherHead', severity: 'critical', head: h, sourceHead: o,
            at: iso(m.rx ?? readAt), lastAt: iso(m.rx ?? readAt), ongoing: false, count: 1,
            fromWh: prev.value, toWh: value, docId: m.id,
            ...(withRaw ? { raw: rawOf(m) } : {}),
          });
          list.push({ head: h, at: iso(readAt), receivedAt: iso(m.rx), valueWh: value, deltaWh: value - prev.value, gapMs: null, minKw: null, fresh, result: 'otherHead', docId: m.id });
          continue;
        }
      }

      if (!prev && value === 0 && !fresh) {
        // A carried 0 before any real value in the window: no baseline yet.
        list.push({ head: h, at: iso(readAt), receivedAt: iso(m.rx), valueWh: 0, deltaWh: null, gapMs: null, minKw: null, fresh, result: 'carry', docId: m.id });
        continue;
      }
      if (!prev) {
        list.push({ head: h, at: iso(readAt), receivedAt: iso(m.rx), valueWh: value, deltaWh: null, gapMs: null, minKw: null, fresh, result: 'start', docId: m.id });
        prev = { m, value };
        changed = m;
        continue;
      }

      const delta = value - prev.value;
      const base = changed ?? prev.m;
      const prevReadAt = base.ts[k] ?? base.rx;
      const gapTs = readAt != null && prevReadAt != null ? readAt - prevReadAt : null;
      const gapRx = m.rx != null && base.rx != null ? m.rx - base.rx : null;
      // The larger of the two clocks: a charger clock step or a value carried into a later
      // message must not shrink the gap and fake a jump.
      const gap = [gapTs, gapRx].filter((g): g is number => g != null && g > 0).reduce((a, b) => Math.max(a, b), 0) || null;
      const minKw = delta > 0 && gap ? (delta / 1000) / (gap / 3_600_000) : null;

      let result: SessionResult = delta > 0 ? 'ok' : fresh ? 'zero' : 'carry';
      const limitKw = L.headKw * L.maxPowerFactor;

      if (-delta > L.decreaseWh) {
        result = 'decrease';
        events.decrease.push({
          stationId: st.id, rule: 'decrease', severity: 'critical', head: h,
          at: iso(m.rx ?? readAt), lastAt: iso(m.rx ?? readAt), ongoing: false, count: 1,
          fromWh: prev.value, toWh: value, deltaWh: delta, docId: m.id,
          ...(withRaw ? { raw: rawOf(m) } : {}),
        });
      } else if (delta > L.maxSessionWh || (minKw != null && minKw > limitKw)) {
        result = 'jump';
        events.jump.push({
          stationId: st.id, rule: 'jump', severity: 'critical', head: h,
          at: iso(m.rx ?? readAt), lastAt: iso(m.rx ?? readAt), ongoing: false, count: 1,
          fromWh: prev.value, toWh: value, deltaWh: delta, gapMs: gap ?? undefined,
          impliedKw: minKw ?? undefined, limitKw: L.headKw, docId: m.id,
          ...(withRaw ? { raw: rawOf(m) } : {}),
        });
      }

      // Frozen: finished sessions (fresh readings) that added nothing, in a row.
      if (fresh && delta === 0) {
        if (zeroStreak.length === 0) streakValue = value;
        zeroStreak.push(m);
      } else if (delta !== 0) {
        zeroStreak = [];
      }

      list.push({ head: h, at: iso(readAt), receivedAt: iso(m.rx), valueWh: value, deltaWh: delta, gapMs: gap, minKw, fresh, result, docId: m.id });
      prev = { m, value };
      if (delta !== 0) changed = m;
    }

    // Events: newest one per rule, if within the open window; count = events in that window.
    for (const rule of ['restartZero', 'otherHead', 'decrease', 'jump'] as const) {
      const recent = events[rule].filter(e => e.at && Date.parse(e.at) >= now - L.eventOpenMs);
      if (recent.length) {
        const latest = recent[recent.length - 1];
        // restartZero stays "ongoing" while this head is still being sent as 0.
        findings.push({ ...latest, count: recent.length, ongoing: rule === 'restartZero' && zeroNow });
      }
    }

    const streakSpan = zeroStreak.length ? (zeroStreak[zeroStreak.length - 1].rx ?? 0) - (zeroStreak[0].rx ?? 0) : 0;
    if (!periodic && zeroStreak.length >= L.frozenSessions && streakSpan >= L.frozenMinSpanMs) {
      const first = zeroStreak[0], lastZ = zeroStreak[zeroStreak.length - 1];
      findings.push({
        stationId: st.id, rule: 'frozen', severity: 'warning', head: h,
        at: iso(first.ts[k] ?? first.rx), lastAt: iso(lastZ.ts[k] ?? lastZ.rx), ongoing: true,
        count: zeroStreak.length, fromWh: streakValue, toWh: streakValue, docId: lastZ.id,
        ...(withRaw ? { raw: rawOf(lastZ) } : {}),
      });
    }

    readings[h] = list.reverse();
  }

  // ── Station: equal heads ──
  if (heads === 2) {
    let n = 0;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const [a, b] = msgs[i].vals;
      if (a != null && b != null && a > 0 && a === b) n++; else break;
    }
    if (n >= L.equalMessages) {
      const first = msgs[msgs.length - n];
      findings.push({
        stationId: st.id, rule: 'equalHeads', severity: 'warning', head: null,
        at: iso(first.rx), lastAt: iso(last.rx), ongoing: true, count: n,
        fromWh: last.vals[0] ?? undefined, toWh: last.vals[1] ?? undefined, docId: last.id,
        ...(withRaw ? { raw: rawOf(last) } : {}),
      });
    }
  }

  // ── Station: charger clock (latest message) ──
  if (last.sent != null && last.rx != null && Math.abs(last.sent - last.rx) > L.clockSkewMs) {
    let since = last;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.sent != null && m.rx != null && Math.abs(m.sent - m.rx) > L.clockSkewMs) since = m; else break;
    }
    findings.push({
      stationId: st.id, rule: 'clock', severity: 'warning', head: null,
      at: iso(since.rx), lastAt: iso(last.rx), ongoing: true, count: 1,
      skewMs: last.sent - last.rx, docId: last.id,
      ...(withRaw ? { raw: rawOf(last) } : {}),
    });
  }

  // ── Station: burst (last hour vs the station's usual rate) ──
  const hourAgo = now - 3_600_000;
  const inHour = msgs.filter(m => m.rx != null && m.rx >= hourAgo);
  const before = msgs.filter(m => m.rx != null && m.rx < hourAgo);
  let baseline = 0;
  if (before.length >= 2) {
    const span = (before[before.length - 1].rx! - before[0].rx!) / 3_600_000;
    baseline = span > 0 ? before.length / span : 0;
  }
  if (inHour.length > L.burstPerHour && inHour.length > L.burstBaselineFactor * baseline) {
    findings.push({
      stationId: st.id, rule: 'burst', severity: 'warning', head: null,
      at: iso(inHour[0].rx), lastAt: iso(last.rx), ongoing: true, count: inHour.length,
      perHour: inHour.length, baselinePerHour: Math.round(baseline * 10) / 10, docId: last.id,
      ...(withRaw ? { raw: rawOf(last) } : {}),
    });
  }

  return { findings, readings, periodic, docsChecked: msgs.length, lastMessageAt: iso(last.rx) };
}

// ── Acknowledgements (event rules only) ──────────────────────────────────────

export interface MeterAck { stationId: string; rule: MeterRule; head: number | null; upTo: string | Date }

/** Drop events acknowledged up to (and including) their time. A later event shows again. */
export function applyAcks(findings: MeterFinding[], acks: MeterAck[]): MeterFinding[] {
  if (!acks.length) return findings;
  const upTo = new Map<string, number>();
  for (const a of acks) {
    const t = a.upTo instanceof Date ? a.upTo.getTime() : Date.parse(String(a.upTo));
    if (!Number.isFinite(t)) continue;
    const key = `${a.stationId}|${a.rule}|${a.head ?? ''}`;
    upTo.set(key, Math.max(upTo.get(key) ?? 0, t));
  }
  return findings.filter(f => {
    if (!EVENT_RULES.includes(f.rule)) return true;
    const t = upTo.get(`${f.stationId}|${f.rule}|${f.head ?? ''}`);
    return t == null || !f.at || Date.parse(f.at) > t;
  });
}

// ── Ordering + Thai text (shared by the overview and the station tab) ────────

const SEV_ORDER: Record<MeterSeverity, number> = { critical: 0, warning: 1, config: 2 };

export function sortFindings(fs: MeterFinding[]): MeterFinding[] {
  return [...fs].sort((a, b) =>
    SEV_ORDER[a.severity] - SEV_ORDER[b.severity]
    || (Date.parse(b.lastAt || b.at || '') || 0) - (Date.parse(a.lastAt || a.at || '') || 0)
    || a.stationId.localeCompare(b.stationId)
    || (a.head ?? 0) - (b.head ?? 0));
}

export function worstSeverity(fs: MeterFinding[]): MeterSeverity | null {
  let best: MeterSeverity | null = null;
  for (const f of fs) if (best == null || SEV_ORDER[f.severity] < SEV_ORDER[best]) best = f.severity;
  return best;
}

export const RULE_LABEL: Record<MeterRule, string> = {
  restartZero:   'ตู้ส่งค่า 0 หลังโปรแกรมเริ่มใหม่',
  otherHead:     'ตู้ส่งค่าจากหัวอื่นมา',
  decrease:      'ค่าถอยหลัง',
  jump:          'กระโดดเกินจริง',
  frozen:        'จบ session แต่ค่าไม่เพิ่ม',
  equalHeads:    'หัว 1 = หัว 2',
  clock:         'นาฬิกาตู้เพี้ยน',
  burst:         'ส่งถี่ผิดปกติ',
  noTopic:       'ไม่ได้ตั้ง topic meter',
  topicMismatch: 'topic ไม่ตรง heartbeat',
  noCollection:  'ไม่ได้ตั้ง Meter Collection',
};

/** A few words, for the overview station cards (full text on hover). */
export const RULE_SHORT: Record<MeterRule, string> = {
  restartZero:   'ส่งค่า 0',
  otherHead:     'ค่าจากหัวอื่น',
  decrease:      'ค่าถอยหลัง',
  jump:          'ค่ากระโดด',
  frozen:        'ค่าไม่เพิ่ม',
  equalHeads:    'หัว 1 = หัว 2',
  clock:         'นาฬิกาเพี้ยน',
  burst:         'ส่งถี่',
  noTopic:       'ไม่มี topic',
  topicMismatch: 'topic ไม่ตรง',
  noCollection:  'ไม่มี collection',
};

export const SEVERITY_LABEL: Record<MeterSeverity, string> = { critical: 'วิกฤต', warning: 'เตือน', config: 'ตั้งค่า' };

const kwh = (wh: number | undefined) =>
  wh == null ? '—' : (wh / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const min = Math.round(Math.abs(ms) / 60_000);
  if (min < 60) return `${min} น.`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 48) return m ? `${h} ชม. ${String(m).padStart(2, '0')} น.` : `${h} ชม.`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `${d} วัน ${hh} ชม.` : `${d} วัน`;
}

/** HH:MM dd/mm in Bangkok time, for text inside a finding. */
function fmtLocal(isoStr: string): string {
  const t = Date.parse(isoStr);
  if (!Number.isFinite(t)) return isoStr;
  const d = new Date(t + 7 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export interface FindingText { title: string; detail: string; hint: string; effect?: string }

export function describeFinding(f: MeterFinding): FindingText {
  switch (f.rule) {
    case 'restartZero':
      return {
        title: RULE_LABEL.restartZero,
        detail: `ส่ง 0 แทน ${kwh(f.fromWh)} kWh${f.startedAt ? ` · โปรแกรมบนตู้เริ่มเมื่อ ${fmtLocal(f.startedAt)}` : ''}${f.count > 1 ? ` · ${f.count} ครั้งใน 7 วัน` : ''}`,
        hint: 'CP.py เวอร์ชันเก่าตั้งค่า meter เป็น 0 ตอนเริ่มโปรแกรม (มิเตอร์จริงไม่ได้เป็น 0) · ต้องให้อ่านค่ามิเตอร์ตอนเริ่ม',
        effect: 'gauge / กราฟแสดง 0 และ kWh รายวันนับเกินเมื่อค่ากลับมา',
      };
    case 'otherHead':
      return {
        title: f.sourceHead ? `ตู้ส่งค่าจากหัว ${f.sourceHead} มา` : RULE_LABEL.otherHead,
        detail: `ส่ง ${kwh(f.toWh)} kWh (ค่าของหัว ${f.sourceHead ?? 'อื่น'}) แทนค่าจริงประมาณ ${kwh(f.fromWh)} kWh${f.count > 1 ? ` · ${f.count} ครั้งใน 7 วัน` : ''}`,
        hint: 'CP.py ใส่ค่าผิดหัว เช่น ตอนปิด session ที่ค้างจากก่อนโปรแกรมเริ่มใหม่ · มิเตอร์จริงปกติ',
        effect: 'กราฟหัวนี้กระโดดขึ้นลง และ kWh รายวันของหัวนี้สูงเกินจริง',
      };
    case 'decrease':
      return {
        title: RULE_LABEL.decrease,
        detail: `${kwh(f.fromWh)} → ${kwh(f.toWh)} kWh${f.count > 1 ? ` · ${f.count} ครั้งใน 7 วัน` : ''}`,
        hint: 'อาจเปลี่ยนมิเตอร์ใหม่ มิเตอร์ถูก reset หรืออ่าน Modbus ผิดตัว',
        effect: 'kWh รายวันไม่นับ session นี้ (ค่าติดลบถูกข้าม) และ session ถัดไปนับต่อจากค่าใหม่',
      };
    case 'jump':
      return {
        title: RULE_LABEL.jump,
        detail: `+${kwh(f.deltaWh)} kWh${f.gapMs ? ` ใน ${fmtDuration(f.gapMs)}` : ''}${f.impliedKw ? ` ≈ ${Math.round(f.impliedKw).toLocaleString('en-US')} kW` : ''}${f.count > 1 ? ` · ${f.count} ครั้งใน 7 วัน` : ''}`,
        hint: `เกินกว่าที่หัวจ่ายได้ (ตั้งไว้ ${f.limitKw ?? METER_ANOMALY_LIMITS.headKw} kW) · อาจอ่านค่า Modbus ผิด`,
        effect: 'kWh รายวันของวันนั้นสูงเกินจริง',
      };
    case 'frozen':
      return {
        title: RULE_LABEL.frozen,
        detail: `${f.count} session ติดกัน ค่าค้างที่ ${kwh(f.fromWh)} kWh`,
        hint: 'มิเตอร์หรือสาย RS485 อาจค้าง',
        effect: 'kWh ของ session เหล่านี้เป็น 0',
      };
    case 'equalHeads':
      return {
        title: RULE_LABEL.equalHeads,
        detail: `ทั้งสองหัว ${kwh(f.fromWh)} kWh เท่ากัน ${f.count} ข้อความล่าสุด`,
        hint: 'อาจอ่านมิเตอร์ตัวเดียวกันทั้งสองหัว (slave address ซ้ำ)',
        effect: 'kWh แยกรายหัวไม่ถูกต้อง',
      };
    case 'clock': {
      const skew = f.skewMs ?? 0;
      // Exactly ±7 h: Thai time sent as UTC ("Z") or the other way round, not a wrong clock.
      const zoneMix = Math.abs(Math.abs(skew) - 7 * 3_600_000) <= 15 * 60_000;
      return {
        title: RULE_LABEL.clock,
        detail: `เวลาในข้อความ${skew > 0 ? 'เร็ว' : 'ช้า'}กว่า server ${fmtDuration(skew)}`,
        hint: zoneMix
          ? 'ต่างพอดี 7 ชม. — น่าจะส่งเวลาไทยแต่ระบุเป็น UTC (Z) หรือกลับกัน'
          : 'ตั้งเวลา / NTP บน Pi5',
        effect: 'kWh รายวันอาจไปลงผิดวัน',
      };
    }
    case 'burst':
      return {
        title: RULE_LABEL.burst,
        detail: `${f.perHour} ข้อความใน 1 ชม. ล่าสุด (ปกติ ~${f.baselinePerHour ?? 0}/ชม.)`,
        hint: 'session เริ่ม-จบวนซ้ำ หรือ StopTransaction ส่งซ้ำ',
      };
    case 'noTopic':
      return { title: RULE_LABEL.noTopic, detail: 'หน้า Meter ของสถานีนี้จะว่างตลอด', hint: 'ตั้ง Meter Topic ใน Config' };
    case 'topicMismatch':
      return { title: RULE_LABEL.topicMismatch, detail: `meter: ${f.topic}`, hint: `heartbeat: ${f.heartbeatTopic}` };
    case 'noCollection':
      return { title: RULE_LABEL.noCollection, detail: 'backend ไม่เก็บประวัติ meter ของสถานีนี้ (ค่าล่าสุดยังแสดง)', hint: 'ตั้ง Meter Collection ใน Config' };
  }
}
