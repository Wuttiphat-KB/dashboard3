// Why a station shows "⚠ PM ไม่ส่งข้อมูล N วัน" on /overview/powermodule (read-only).
// Run: node scripts/checkPmStale.cjs            -> every station with a stale PM head
//      node scripts/checkPmStale.cjs Amphawa1   -> one station (stale or not)
//
// The card judges age from timestamp1/2 INSIDE the PM payload (the cabinet's clock).
// This script compares it with the server's receive time (receivedAt in
// PowerModule.<collection>, updatedAt in _pm_data) to tell the two causes apart:
//   A) no PM message arrives any more            -> fix the topic / the PM sender at the cabinet
//   B) messages arrive but carry an old timestamp -> fix the clock / sender at the cabinet
const fs = require('fs'); const path = require('path');
const STALE_MS = 24 * 3600e3;          // same as PM_STALE_MS in lib/pmStatus.ts
const OFFLINE_MS = 60 * 60e3;          // "station quiet" hint only

// Timestamps without a timezone are Thai local time (same rule as lib/formatTime.ts).
function parseTs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.getTime();
  const s = String(v);
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(s)) { const t = new Date(s).getTime(); return isNaN(t) ? null : t; }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 7, +m[5], +m[6]);
}
function ago(t, now = Date.now()) {
  if (t == null) return '-';
  const s = Math.round((now - t) / 1000);
  const a = s < 120 ? s + ' วินาที' : s < 7200 ? Math.round(s / 60) + ' นาที' : s < 172800 ? Math.round(s / 3600) + ' ชม.' : Math.round(s / 86400) + ' วัน';
  return new Date(t + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' (' + a + 'ก่อน)';
}
const fresh = (t, now) => t != null && now - t <= STALE_MS;

/** Cause for one stale head. recvHead = server time of the last doc with PM<h>; recvAny = last PM doc of any head. */
function verdict({ hasCollection, recvHead, payloadTsHead, recvAny, pmUpdatedAt }, now = Date.now()) {
  if (hasCollection) {
    if (fresh(recvHead, now))
      return 'B: ตู้ยังส่ง PM มา (server ได้รับ ' + ago(recvHead, now) + ') แต่ timestamp ในข้อมูลเก่า (' + ago(payloadTsHead, now) + ') -> เช็คนาฬิกา/ตัวส่ง PM ที่ตู้';
    if (fresh(recvAny, now))
      return 'A (หัวนี้): ตู้ส่ง PM ของหัวอื่นมา แต่ไม่ส่งของหัวนี้ตั้งแต่ ' + ago(recvHead, now) + ' -> เช็คตัวส่ง PM ที่ตู้ / PLC หัวนี้';
    return 'A: ไม่มี PM message เข้ามาเลยตั้งแต่ ' + ago(recvAny, now) + ' -> เช็ค topic PowerModule ใน /config และตัวส่ง PM ที่ตู้';
  }
  // No history collection: only _pm_data.updatedAt (server time, either head) to go on.
  if (fresh(pmUpdatedAt, now))
    return 'น่าจะ B: _pm_data ยังอัปเดต (' + ago(pmUpdatedAt, now) + ') แต่ timestamp เก่า -> เช็คนาฬิกา/ตัวส่ง PM ที่ตู้ (ตั้ง Power Module Collection ใน /config จะยืนยันรายหัวได้)';
  return 'A: _pm_data ไม่อัปเดตตั้งแต่ ' + ago(pmUpdatedAt, now) + ' -> เช็ค topic PowerModule ใน /config และตัวส่ง PM ที่ตู้';
}

async function main() {
  const root = process.cwd();
  const q = process.argv[2] || '';
  let uri = process.env.MONGO_URI;
  for (const f of ['.env.local', '.env']) { try { const m = fs.readFileSync(path.join(root, f), 'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m); if (m && !uri) uri = m[1].trim().replace(/^["']|["']$/g, ''); } catch {} }
  if (!uri) { console.log('no MONGO_URI'); return; }
  const { MongoClient } = require(path.join(root, 'node_modules/mongodb'));
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9ก-๙]/g, '');
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 }); await c.connect();
  try {
    const now = Date.now();
    const st = c.db('Station');
    let stations = await st.collection('_stations').find({}, { projection: { id: 1, name: 1, controllerType: 1, mongoCollections: 1, mqttTopics: 1 } }).toArray();
    if (q) stations = stations.filter((s) => norm(s.id).includes(norm(q)) || norm(s.name).includes(norm(q)));
    if (!stations.length) { console.log('ไม่พบสถานี: ' + q); return; }
    const pmDocs = new Map((await st.collection('_pm_data').find({}).toArray()).map((d) => [d.stationId, d]));
    const seen = new Map();
    for (const d of await st.collection('_device_status').find({}, { projection: { stationId: 1, lastSeen: 1 } }).toArray()) {
      const t = parseTs(d.lastSeen); if (t != null && t > (seen.get(d.stationId) ?? 0)) seen.set(d.stationId, t);
    }
    let staleStations = 0;
    for (const cfg of stations) {
      const pm = pmDocs.get(cfg.id);
      const heads = [1, 2].map((h) => ({ h, ts: parseTs(pm?.[`head${h}`]?.timestamp), raw: pm?.[`head${h}`]?.timestamp }))
        .filter((x) => q || (x.ts != null && now - x.ts > STALE_MS));
      if (!heads.length) continue;
      staleStations++;
      const colName = cfg.mongoCollections?.powerModule || '';
      const lastSeen = seen.get(cfg.id) ?? null;
      console.log('\n== ' + cfg.name + ' (' + cfg.id + ')' + (cfg.controllerType === 'vector' ? ' [Vector]' : ''));
      console.log('   topic PowerModule: ' + (cfg.mqttTopics?.powerModule || '(ไม่ได้ตั้ง)') + ' | collection: ' + (colName ? 'PowerModule.' + colName : '(ไม่ได้ตั้ง)'));
      console.log('   สถานีส่งข้อมูลล่าสุด (heartbeat/pi5/router): ' + ago(lastSeen, now) + (lastSeen == null || now - lastSeen > OFFLINE_MS ? '  <- สถานีเงียบ/ออฟไลน์: แก้เน็ต/ไฟตู้ก่อน' : ''));
      console.log('   _pm_data.updatedAt (เวลา server): ' + ago(parseTs(pm?.updatedAt), now));
      let col = null;
      if (colName) {
        const exists = (await c.db('PowerModule').listCollections({ name: colName }, { nameOnly: true }).toArray()).length > 0;
        if (exists) col = c.db('PowerModule').collection(colName);
        else console.log('   PowerModule.' + colName + ': ไม่มี collection นี้');
      }
      let recvAny = null;
      if (col) {
        const last = await col.find({}).sort({ _id: -1 }).limit(1).maxTimeMS(15000).toArray().catch(() => []);
        if (last[0]) recvAny = parseTs(last[0].receivedAt) ?? last[0]._id.getTimestamp().getTime();
      }
      for (const { h, ts, raw } of heads) {
        let recvHead = null, payloadTsHead = null;
        if (col) {
          const d = await col.findOne({ [`payload.PM${h}`]: { $exists: true } }, { sort: { _id: -1 }, maxTimeMS: 15000 }).catch((e) => ({ err: e.message }));
          if (d?.err) console.log('   หัว ' + h + ': query error ' + d.err);
          else if (d) { recvHead = parseTs(d.receivedAt) ?? d._id.getTimestamp().getTime(); payloadTsHead = parseTs(d.payload?.[`timestamp${h}`] || d.payload?.timestamp); }
        }
        console.log('   หัว ' + h + ': timestamp ในข้อมูล ' + (raw ? ago(ts, now) : '(ไม่มี)') + ' | pmCount ' + (pm?.[`head${h}`]?.pmCount ?? '-'));
        if (ts == null || now - ts <= STALE_MS) { console.log('          ไม่เก่า'); continue; }
        console.log('          ' + verdict({ hasCollection: !!col, recvHead, payloadTsHead: payloadTsHead ?? ts, recvAny, pmUpdatedAt: parseTs(pm?.updatedAt) }, now));
      }
    }
    console.log('\nสถานีที่แสดง: ' + staleStations + (q ? '' : ' (มีหัวที่ PM เก่ากว่า 24 ชม.)'));
  } finally { await c.close(); }
}

module.exports = { parseTs, verdict };
if (require.main === module) main().catch((e) => console.log('ERR', e.message));
