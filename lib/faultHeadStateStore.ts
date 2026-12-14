/**
 * Mongo side of lib/faultHeadState.ts: reads `StatePLC.<collection>` around each fault time.
 * Server-side only (API routes).
 *
 * StatePLC collections have only the `_id` index, so the time range is an ObjectId range
 * (ObjectId time = insert time on the backend's clock = `receivedAt`, to the second).
 *
 * Speed (2026-12-14): a lookup first reads only the newest FIRST_READ_DOCS snapshots before the fault
 * (the answer is almost always among them) and reads FULL_READ_DOCS only when none of those was usable.
 * All reads share one limiter (READ_CONCURRENCY at once over every request). A request waits at most
 * HEAD_STATE_BUDGET_MS for its lookups; the rest keep running in the background, land in the cache and
 * are served by the next request (the page asks again after 3 s while `pending` > 0).
 */
import { ObjectId, type Collection, type MongoClient } from 'mongodb';
import {
  HEAD_STATE_AFTER_MS,
  HEAD_STATE_LOOKBACK_MS,
  headStateAt,
  type HeadStateAtFault,
  type PlcSnapshot,
} from './faultHeadState';

const STATE_PLC_DB = 'StatePLC';
/** Faults looked up per request (newest first); older ones in a long window are left without a state. */
export const HEAD_STATE_MAX_LOOKUPS = 400;
/** First read per lookup: the newest snapshots before the fault. */
const FIRST_READ_DOCS = 20;
/** Second read, only when none of the first ones was usable and the window holds more. */
const FULL_READ_DOCS = 300;
/** StatePLC reads running at once, over all requests (background ones included). */
const READ_CONCURRENCY = 8;
/** How long a request waits for head states before answering with what it has. */
export const HEAD_STATE_BUDGET_MS = 2_500;
const CACHE_MAX = 20_000;

const PROJECTION = {
  receivedAt: 1,
  chargeState1: 1, chargeState2: 1, 'H1 chargeState': 1, 'H2 chargeState': 1,
  powerKw1: 1, powerKw2: 1, 'H1 powerKw': 1, 'H2 powerKw': 1,
  icp1: 1, icp2: 1, CPStatus1: 1, CPStatus2: 1,
} as const;

type States = (HeadStateAtFault | null)[];

/** History does not change, so results are kept. All state on globalThis (survives `next dev` reloads). */
const G = globalThis as typeof globalThis & {
  __faultHeadState?: Map<string, HeadStateAtFault | null>;
  __faultHeadStateInflight?: Map<string, Promise<States | undefined>>;
  __faultHeadStateLimiter?: { active: number; queue: (() => void)[] };
};
const cache: Map<string, HeadStateAtFault | null> = (G.__faultHeadState ??= new Map());
/** Lookups running now (`collection|time|heads`): a second request for the same fault joins it. */
const inflight: Map<string, Promise<States | undefined>> = (G.__faultHeadStateInflight ??= new Map());
const limiter = (G.__faultHeadStateLimiter ??= { active: 0, queue: [] });

const remember = (k: string, v: HeadStateAtFault | null) => {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(k, v);
};

/** Runs `fn` when one of the READ_CONCURRENCY slots is free (first come, first served). */
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (limiter.active >= READ_CONCURRENCY) await new Promise<void>(resolve => limiter.queue.push(resolve));   // slot handed over
  else limiter.active++;
  try {
    return await fn();
  } finally {
    const next = limiter.queue.shift();
    if (next) next();
    else limiter.active--;
  }
}

/** States of `heads` at `at`, from the snapshots just before it (see headStateAt). */
async function readStates(col: Collection, at: Date, heads: number[]): Promise<States> {
  const t = at.getTime();
  const from = ObjectId.createFromTime(Math.floor((t - HEAD_STATE_LOOKBACK_MS) / 1000));
  const to = ObjectId.createFromTime(Math.floor((t + HEAD_STATE_AFTER_MS) / 1000) + 1);
  const read = async (limit: number) => {
    const docs = await col
      .find({ _id: { $gte: from, $lt: to } }, { projection: PROJECTION, maxTimeMS: 5_000 })
      .sort({ _id: -1 })
      .limit(limit)
      .toArray();
    const snaps: PlcSnapshot[] = docs.map(d => ({
      at: d.receivedAt instanceof Date ? d.receivedAt : (d._id as ObjectId).getTimestamp(),
      payload: d as Record<string, unknown>,
    }));
    return { full: docs.length < limit, states: heads.map(h => headStateAt(snaps, h, at)) };
  };
  const first = await read(FIRST_READ_DOCS);
  if (first.full || first.states.every(Boolean)) return first.states;
  return (await read(FULL_READ_DOCS)).states;
}

export interface HeadStateRequest {
  /** Server-clock instant the fault started. */
  at: Date;
  heads: number[];
}

export interface HeadStatesResult {
  /**
   * Same order as the requests: one entry per head asked (null = no usable snapshot within 15 min
   * before). `undefined` for requests beyond HEAD_STATE_MAX_LOOKUPS, a failed read, or a pending one.
   */
  states: (States | undefined)[];
  /** Indexes of the requests still being read when the budget ran out (cached for the next request). */
  pending: Set<number>;
}

export async function headStatesAtFaults(
  client: MongoClient,
  collection: string,
  requests: HeadStateRequest[],
  budgetMs = HEAD_STATE_BUDGET_MS,
): Promise<HeadStatesResult> {
  const states: (States | undefined)[] = requests.map(() => undefined);
  const pending = new Set<number>();
  const col = client.db(STATE_PLC_DB).collection(collection);
  const ck = (t: number, h: number) => `${collection}|${t}|${h}`;

  // Newest first, capped; requests with the same time and heads share one read.
  const order = requests.map((_, i) => i).sort((a, b) => requests[b].at.getTime() - requests[a].at.getTime());
  const groups = new Map<string, number[]>();
  for (const i of order) {
    const r = requests[i];
    const t = r.at.getTime();
    if (r.heads.every(h => cache.has(ck(t, h)))) { states[i] = r.heads.map(h => cache.get(ck(t, h)) ?? null); continue; }
    const g = `${t}|${r.heads.join(',')}`;
    const list = groups.get(g);
    if (list) list.push(i);
    else if (groups.size < HEAD_STATE_MAX_LOOKUPS) groups.set(g, [i]);
  }
  if (groups.size === 0) return { states, pending };

  const jobs = [...groups.entries()].map(([g, idx]) => {
    const r = requests[idx[0]];
    const key = `${collection}|${g}`;
    let p = inflight.get(key);
    if (!p) {
      const t = r.at.getTime();
      p = limited(() => readStates(col, r.at, r.heads))
        .then(res => {
          // A miss right after the fault may still fill in (late inserts); keep only settled answers.
          const settled = Date.now() - t > 5 * 60_000;
          r.heads.forEach((h, k) => { if (res[k] || settled) remember(ck(t, h), res[k]); });
          return res as States | undefined;
        })
        .catch((err: unknown) => {
          console.warn(`[fault head state] ${collection}:`, err instanceof Error ? err.message : err);
          return undefined;
        })
        .finally(() => { inflight.delete(key); });
      inflight.set(key, p);
    }
    const job = { idx, done: false, res: undefined as States | undefined, wait: Promise.resolve() };
    job.wait = p.then(res => { job.done = true; job.res = res; });
    return job;
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(jobs.map(j => j.wait)),
    new Promise<void>(resolve => { timer = setTimeout(resolve, budgetMs); }),
  ]);
  clearTimeout(timer);

  for (const j of jobs) {
    for (const i of j.idx) {
      if (j.done) states[i] = j.res;
      else pending.add(i);
    }
  }
  return { states, pending };
}
