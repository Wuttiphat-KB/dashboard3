/**
 * OCPP message log of the cabinet — MQTT → MongoDB (DB "Station").
 *
 *   OCPP/<OCPPSTATION>/log   every OCPP 1.6J message cabinet ↔ CSMS, published QoS 1 (subscribed QoS 1), not retained
 *     → _ocpp_tx_log       only Authorize / Start- / StopTransaction / RemoteStart- / RemoteStopTransaction
 *                          (call, answer, error), 1 doc per message — the station Fault tab's idTag column
 *     → _ocpp_offline_log  `event` messages the cabinet sends while cut off from the CSMS (offlineStart … offlineEnd,
 *                          live or later with buffered: true), 1 doc per event, deduplicated — station tab "OCPP Log"
 *     → _ocpp_log_status   1 doc per station: first / last log message seen (written at most once a minute)
 *
 * <OCPPSTATION> = middle segment of the station's OCPP/<seg>/heartbeat topic (as for FaultStatus); the topic
 * is registered per station in server/index.ts (registerStationConfig). See lib/ocppLog.ts and
 * lib/ocppOffline.ts for the format.
 */

import { getStationDb } from '../mongo';
import { onMessage } from '../mqtt';
import {
  COL_OCPP_LOG_STATUS,
  COL_OCPP_TX_LOG,
  OCPP_LOG_KEY,
  PendingCalls,
  createOcppLogIndexes,
  isTxAction,
  parseOcppLog,
  txRecord,
} from '../../lib/ocppLog';
import {
  COL_OCPP_OFFLINE_LOG,
  createOcppOfflineIndexes,
  offlineEventDoc,
  type OcppOfflineEventDoc,
} from '../../lib/ocppOffline';

const pending = new PendingCalls();
let ready: Promise<void> = Promise.resolve();

const SEEN_EVERY_MS = 60_000;
const lastSeenWrite = new Map<string, number>();
const lastWarn = new Map<string, number>();

function warnRateLimited(key: string, text: string): void {
  const now = Date.now();
  if (now - (lastWarn.get(key) ?? 0) < 10 * 60_000) return;
  lastWarn.set(key, now);
  console.warn(text);
}

function touchSeen(stationId: string, topic: string): void {
  const now = Date.now();
  if (now - (lastSeenWrite.get(stationId) ?? 0) < SEEN_EVERY_MS) return;
  lastSeenWrite.set(stationId, now);
  const at = new Date(now);
  getStationDb().collection(COL_OCPP_LOG_STATUS)
    .updateOne({ stationId }, { $setOnInsert: { stationId, firstSeenAt: at }, $set: { lastSeenAt: at, topic } }, { upsert: true })
    .catch(err => console.error(`[ocpp-log] status write failed (${stationId}):`, err?.message || err));
}

/** One doc per event; the same event sent twice (cabinet power cut while sending) is kept once. */
async function storeOfflineEvent(doc: OcppOfflineEventDoc): Promise<void> {
  const { stationId, key, ...rest } = doc;
  try {
    const r = await getStationDb().collection(COL_OCPP_OFFLINE_LOG)
      .updateOne({ stationId, key }, { $setOnInsert: rest }, { upsert: true });
    if (r.upsertedCount && (doc.event === 'offlineStart' || doc.event === 'offlineEnd')) {
      console.log(`[ocpp-log] ${stationId} ${doc.event} at ${doc.at.toISOString()}${doc.buffered ? ' (buffered)' : ''}`);
    }
  } catch (err) {
    // Two copies of the same event upserted at the same moment: the unique index keeps one.
    if ((err as { code?: number } | null)?.code === 11000) return;
    throw err;
  }
}

async function handle(stationId: string, topic: string, payload: unknown): Promise<void> {
  // Pair calls and answers in arrival order (before any await), then wait for the indexes.
  const msg = parseOcppLog(payload);
  if (!msg) {
    warnRateLimited(`${stationId}|${topic}`, `[ocpp-log] ignored an unusable message on ${topic} (${stationId})`);
    return;
  }
  let call = null;
  if (msg.type === 2 && msg.uniqueId && isTxAction(msg.action)) {
    pending.remember(stationId, msg.uniqueId, { action: msg.action, at: msg.at, data: msg.data });
  } else if ((msg.type === 3 || msg.type === 4) && msg.uniqueId) {
    call = pending.take(stationId, msg.uniqueId);
  }
  const rec = txRecord(stationId, msg, call);
  const offline = offlineEventDoc(stationId, payload, new Date());

  await ready;
  touchSeen(stationId, topic);
  if (offline) await storeOfflineEvent(offline);
  if (!rec) return;
  await getStationDb().collection(COL_OCPP_TX_LOG).insertOne({ ...rec, receivedAt: new Date() });
  if (rec.kind === 'call' && (rec.action === 'StartTransaction' || rec.action === 'StopTransaction')) {
    console.log(`[ocpp-log] ${stationId} ${rec.action}${rec.connectorId != null ? ` connector ${rec.connectorId}` : ''}${rec.transactionId != null ? ` txn ${rec.transactionId}` : ''}${rec.idTag ? ` idTag ${rec.idTag}` : ''}`);
  }
}

/** Register the MQTT handler. Topics are registered per station in server/index.ts (registerStationConfig). */
export function initOcppLogHandler(): void {
  const db = getStationDb();
  ready = Promise.all([createOcppLogIndexes(db), createOcppOfflineIndexes(db)])
    .then(rs => {
      const failed = rs.flatMap(r => r.failed);
      if (failed.length) console.error(`[ocpp-log] index creation failed: ${failed.join('; ')}`);
    })
    .catch(err => console.error('[ocpp-log] index creation failed:', err?.message || err));

  onMessage(OCPP_LOG_KEY, (stationId, topic, payload) => {
    handle(stationId, topic, payload).catch(err =>
      console.error(`[ocpp-log] write failed (${stationId}, ${topic}):`, err?.message || err),
    );
  });
}
