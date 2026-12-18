// Read-only: what fault data is actually stored in Mongo (DB "Station").   Run: node scripts/checkFaultStorage.cjs
//
//   _fault_status / _fault_status_log   CP.py FaultStatus (OCPP/<name>/FaultStatus…)      server/modules/faultStatus.ts
//   _vsecc_faults                       Vector vSECC faults from vectorState              server/modules/vseccFaults.ts
//   _ocpp_tx_log / _ocpp_log_status     cabinet OCPP log (OCPP/<name>/log) → idTag         server/modules/ocppLog.ts
//   _ocpp_offline_log                   cabinet offline events (same topic) → tab OCPP Log  server/modules/ocppLog.ts
// Times printed in Thai time. Writes nothing.
const fs = require('fs');
const path = require('path');
const root = process.cwd();

let uri = process.env.MONGO_URI;
for (const f of ['.env.local', '.env']) {
  if (uri) break;
  try {
    const m = fs.readFileSync(path.join(root, f), 'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m);
    if (m) uri = m[1].trim().replace(/^["']|["']$/g, '');
  } catch { /* no file */ }
}
if (!uri) { console.log('no MONGO_URI in .env.local'); process.exit(1); }

const th = d => (d instanceof Date ? new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '—');
const ago = d => (d instanceof Date ? `${Math.round((Date.now() - d.getTime()) / 60000)} นาทีที่แล้ว` : '');

(async () => {
  const { MongoClient } = require(path.join(root, 'node_modules/mongodb'));
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await c.connect();
  const db = c.db('Station');
  console.log(`Mongo ${uri.replace(/\/\/[^@]*@/, '//***@').split('/')[2]} · DB Station\n`);
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(x => x.name));
  const since7 = new Date(Date.now() - 7 * 864e5);

  async function summary(col, timeField, extra = {}) {
    if (!names.has(col)) { console.log(`${col}: ไม่มี collection นี้ (ยังไม่เคยเขียน)`); return; }
    const total = await db.collection(col).countDocuments();
    const last7 = await db.collection(col).countDocuments({ [timeField]: { $gte: since7 } });
    const stations = await db.collection(col).distinct('stationId');
    const lastDoc = await db.collection(col).find({}).sort({ [timeField]: -1 }).limit(1).next();
    const more = [];
    for (const [label, filter] of Object.entries(extra)) more.push(`${label} ${await db.collection(col).countDocuments(filter)}`);
    console.log(`${col}: ${total} doc · 7 วันล่าสุด ${last7} · ${stations.length} สถานี · ล่าสุด ${th(lastDoc && lastDoc[timeField])} ${ago(lastDoc && lastDoc[timeField])}${more.length ? ' · ' + more.join(' · ') : ''}`);
    return stations;
  }

  console.log('── CP.py FaultStatus ──');
  await summary('_fault_status', 'updatedAt', { 'Faulted ตอนนี้': { fault: true } });
  await summary('_fault_status_log', 'receivedAt');

  console.log('\n── vSECC (vectorState ของตู้ Vector) ──');
  const vs = await summary('_vsecc_faults', 'start', { 'ยังเกิดอยู่': { open: true } });
  if (vs && vs.length) {
    const rows = await db.collection('_vsecc_faults').aggregate([
      { $match: { start: { $gte: since7 } } },
      { $group: { _id: { stationId: '$stationId', code: '$code' }, n: { $sum: 1 }, last: { $max: '$start' }, open: { $max: '$open' } } },
      { $sort: { n: -1 } }, { $limit: 20 },
    ]).toArray();
    console.table(rows.map(r => ({ station: r._id.stationId, code: r._id.code, 'ครั้ง (7 วัน)': r.n, 'ล่าสุด': th(r.last), 'ยังเกิดอยู่': r.open ? 'ใช่' : '' })));
  }

  console.log('\n── OCPP log (idTag) ──');
  await summary('_ocpp_tx_log', 'receivedAt', { StartTransaction: { action: 'StartTransaction', kind: 'call' } });
  await summary('_ocpp_offline_log', 'receivedAt', { offlineStart: { event: 'offlineStart' }, offlineEnd: { event: 'offlineEnd' }, 'ย้อนหลัง': { buffered: true } });
  if (names.has('_ocpp_log_status')) {
    const st = await db.collection('_ocpp_log_status').find({}).sort({ lastSeenAt: -1 }).toArray();
    console.log(`_ocpp_log_status: ${st.length} สถานีที่เคยได้รับ OCPP/<ตู้>/log`);
    if (st.length) console.table(st.slice(0, 20).map(s => ({ station: s.stationId, topic: s.topic, 'เริ่มเก็บ': th(s.firstSeenAt), 'ล่าสุด': th(s.lastSeenAt) })));
  } else {
    console.log('_ocpp_log_status: ไม่มี collection นี้ (ยังไม่เคยได้รับ log)');
  }

  console.log('\n── ตู้ Vector: vectorState ยังเข้ามาไหม ──');
  const vector = await db.collection('_stations').find({ controllerType: 'vector' }, { projection: { _id: 0, id: 1 } }).toArray();
  const ids = vector.map(v => v.id);
  const live = await db.collection('_plc_data').countDocuments({ stationId: { $in: ids }, updatedAt: { $gte: new Date(Date.now() - 5 * 60e3) } });
  console.log(`ตู้ Vector ${ids.length} ตู้ · มี vectorState ใน 5 นาทีล่าสุด ${live} ตู้ (ตู้ที่ไม่มี = backend ไม่ได้รับ snapshot จึงเก็บ fault vSECC ไม่ได้)`);
  await c.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
