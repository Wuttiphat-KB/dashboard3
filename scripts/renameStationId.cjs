// Change a station's `id` in Mongo (DB "Station") and move all its data to the new id.
//
//   node scripts/renameStationId.cjs --from EV240-26006 --to TestStation            ← dry run: shows what would change
//   node scripts/renameStationId.cjs --from EV240-26006 --to TestStation --apply    ← changes it
//   node scripts/renameStationId.cjs --from EV240-26006 --to TestStation --leftovers [--apply]
//       ← after the rename: docs the backend still wrote with the old id (it was running during --apply).
//         Collections with one doc per key (latest values, hourly / daily totals): the old doc is deleted when the
//         new id already has that key (the new one is newer), else moved. Event / log collections: moved.
//
// Stop the backend (server-loop.bat / npm run server) before --apply and start it again after:
// it writes data with the station id it registered at start, and re-reads station configs from the
// per-station collections when it starts.
//
// What has the id:
//   - the station config: `_stations` (mirror) + `Station.<station name>` (canonical doc, field `id`)
//   - every doc with `stationId: <id>` in any collection of DB Station (_fault_status*, _ocpp_*, _plc_data,
//     _device_status, _charge_daily, _alerts, _logvector_* …) — found by scanning all collections.
// Not changed: `_audit_log` (history, `target` keeps the old id); collections named after the station
// *name* (meter, power module, StatePLC, legacy FaultStatus) — the name does not change here.
// Stops before writing when: the old id does not exist, the new id is already a station, a collection holds
// data of both ids (could collide), or another collection holds a config doc with the old id (left over from a
// rename). Data already stored under the new id alone (e.g. Manager Log sent with that name) is fine.
const fs = require('fs');
const path = require('path');
const root = process.cwd();

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const FROM = (arg('--from') || '').trim();
const TO = (arg('--to') || '').trim();
const APPLY = process.argv.includes('--apply');
const LEFTOVERS = process.argv.includes('--leftovers');
/** Collections holding one doc per key (written with upsert): the key fields besides stationId. */
const KEYED = {
  _pm_data: [], _meter_latest: [], _router_data: [], _plc_data: [], _fan_data: [], _ocpp_log_status: [],
  _device_status: ['device'], _script_status: ['script'], _fault_status: ['connectorId'],
  _peak_hourly: ['hour'], _charge_daily: ['date'],
};
if (!FROM || !TO || FROM === TO) {
  console.log('usage: node scripts/renameStationId.cjs --from <old id> --to <new id> [--apply]');
  process.exit(1);
}

let uri = process.env.MONGO_URI;
for (const f of ['.env.local', '.env']) {
  if (uri) break;
  try {
    const m = fs.readFileSync(path.join(root, f), 'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m);
    if (m) uri = m[1].trim().replace(/^["']|["']$/g, '');
  } catch { /* no file */ }
}
if (!uri) { console.log('no MONGO_URI in .env.local'); process.exit(1); }

const SKIP = new Set(['_audit_log']);
const MAX_MS = 120_000;

(async () => {
  const { MongoClient } = require(path.join(root, 'node_modules/mongodb'));
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await c.connect();
  const db = c.db('Station');
  console.log(`Mongo ${uri.replace(/\/\/[^@]*@/, '//***@').split('/')[2]} · DB Station · ${APPLY ? 'APPLY' : 'DRY RUN (ไม่แก้อะไร)'}`);
  console.log(`id: "${FROM}" → "${TO}"\n`);

  if (LEFTOVERS) { await leftovers(db); await c.close(); return; }

  let problems = 0;
  const station = await db.collection('_stations').findOne({ id: FROM });
  if (!station) { console.log(`✗ ไม่พบสถานี id "${FROM}" ใน _stations`); problems++; }
  else console.log(`สถานี: name "${station.name}" · display "${station.displayName || ''}" · heartbeat ${station.mqttTopics && station.mqttTopics.heartbeat}`);
  const taken = await db.collection('_stations').findOne({ id: TO }, { projection: { _id: 0, id: 1, name: 1 } });
  if (taken) { console.log(`✗ id "${TO}" ถูกใช้แล้วโดยสถานี name "${taken.name}"`); problems++; }

  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(x => x.name).filter(n => !n.startsWith('system.')).sort();
  console.log(`ตรวจ ${names.length} collection…\n`);

  const configAt = [];   // collections with a config doc { id: FROM }
  const data = [];       // { col, from, to }
  for (const col of names) {
    if (SKIP.has(col)) continue;
    const coll = db.collection(col);
    try {
      const [cfg, cfgTo, from, to] = await Promise.all([
        coll.countDocuments({ id: FROM }, { maxTimeMS: MAX_MS }),
        coll.countDocuments({ id: TO, mqttTopics: { $exists: true } }, { maxTimeMS: MAX_MS }),
        coll.countDocuments({ stationId: FROM }, { maxTimeMS: MAX_MS }),
        coll.countDocuments({ stationId: TO }, { maxTimeMS: MAX_MS }),
      ]);
      if (cfg) configAt.push({ col, n: cfg });
      if (cfgTo) { console.log(`✗ ${col}: มี config ของ id "${TO}" อยู่แล้ว`); problems++; }
      if (from || to) data.push({ col, from, to });
    } catch (err) {
      console.log(`✗ ${col}: อ่านไม่ได้ (${err && err.message})`);
      problems++;
    }
  }

  const expected = new Set(['_stations', station && station.name].filter(Boolean));
  console.log('── config ของสถานี (field id) ──');
  for (const x of configAt) {
    const ok = expected.has(x.col);
    console.log(`  ${ok ? '✓' : '✗'} ${x.col}: ${x.n} doc${ok ? '' : '  ← collection อื่นที่มี config id เดิม (เหลือจากการเปลี่ยนชื่อ?) — ต้องดูก่อน'}`);
    if (!ok) problems++;
  }
  if (station && !configAt.some(x => x.col === station.name)) console.log(`  ! ไม่พบ config ใน collection "${station.name}" (มีแค่ใน _stations)`);

  console.log('\n── ข้อมูลที่ผูกกับ stationId ──');
  if (data.length === 0) console.log('  (ไม่มี)');
  for (const x of data) {
    // Both ids in one collection: moving could collide (one doc per station / per head). Only the new id: nothing to move.
    const clash = x.from > 0 && x.to > 0;
    const note = !x.to ? '' : clash ? `  ← มี stationId "${TO}" อยู่แล้ว ${x.to} doc — อาจชนกัน ต้องดูก่อน` : `  (มีของ "${TO}" อยู่แล้ว ${x.to} doc ไม่ต้องย้าย — หลังเปลี่ยนจะเห็นในสถานีนี้)`;
    console.log(`  ${clash ? '✗' : '•'} ${x.col}: ${x.from} doc${note}`);
    if (clash) problems++;
  }
  const audit = await db.collection('_audit_log').countDocuments({ target: FROM }).catch(() => 0);
  console.log(`\n_audit_log: ${audit} รายการของ "${FROM}" — ไม่แก้ (เป็นประวัติ)`);
  if (data.some(x => x.col.startsWith('_logvector') && x.from > 0)) {
    console.log(`! _logvector_* (Manager Log) ใช้ชื่อ STATION ที่ตั้งบนตู้ — ถ้าตู้ยังตั้งเป็น "${FROM}" ข้อมูลใหม่จะเข้า id เดิม`);
  }

  if (problems) {
    console.log(`\n✗ เจอ ${problems} ปัญหา — ${APPLY ? 'ไม่ได้แก้อะไร' : 'ถ้ารัน --apply จะหยุดก่อนแก้'}`);
    await c.close();
    process.exit(2);
  }
  if (!APPLY) {
    console.log('\nDRY RUN เท่านั้น — ปิด backend แล้วรันอีกครั้งพร้อม --apply เพื่อแก้จริง');
    await c.close();
    return;
  }

  console.log('\n── กำลังแก้ ──');
  for (const x of data) {
    if (!x.from) continue;
    const r = await db.collection(x.col).updateMany({ stationId: FROM }, { $set: { stationId: TO } });
    console.log(`  ✓ ${x.col}: ${r.modifiedCount} doc`);
  }
  for (const x of configAt) {
    const r = await db.collection(x.col).updateMany({ id: FROM }, { $set: { id: TO, updatedAt: new Date() } });
    console.log(`  ✓ config ${x.col}: ${r.modifiedCount} doc`);
  }
  await db.collection('_audit_log').insertOne({
    at: new Date(), username: 'scripts/renameStationId.cjs', role: 'admin', action: 'station_rename_id', target: TO,
    details: { from: FROM, to: TO, collections: data.filter(x => x.from).map(x => ({ col: x.col, docs: x.from })) }, ok: true,
  }).catch(() => {});
  console.log(`\nเสร็จ — เปิด backend ใหม่ แล้วหน้าสถานีจะเป็น /station/${TO}`);
  await c.close();
})().catch(err => { console.error(err); process.exit(1); });

async function leftovers(db) {
  const from = await db.collection('_stations').findOne({ id: FROM }, { projection: { _id: 0, name: 1 } });
  const to = await db.collection('_stations').findOne({ id: TO }, { projection: { _id: 0, name: 1 } });
  if (from || !to) {
    console.log(from ? `✗ ยังมีสถานี id "${FROM}" — ใช้ --leftovers หลังเปลี่ยน id แล้วเท่านั้น` : `✗ ไม่พบสถานี id "${TO}"`);
    process.exitCode = 2;
    return;
  }
  console.log(`── ข้อมูลที่ยังค้างที่ stationId "${FROM}" ──`);
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(x => x.name).filter(n => !n.startsWith('system.') && !SKIP.has(n)).sort();
  let total = 0;
  for (const col of names) {
    const coll = db.collection(col);
    const docs = await coll.find({ stationId: FROM }, { maxTimeMS: MAX_MS }).limit(50_000).toArray();
    if (!docs.length) continue;
    total += docs.length;
    const keys = KEYED[col];
    const move = [];
    const drop = [];
    for (const d of docs) {
      if (keys) {
        const filter = { stationId: TO };
        for (const k of keys) filter[k] = d[k];
        if (await coll.countDocuments(filter, { limit: 1, maxTimeMS: MAX_MS })) { drop.push(d._id); continue; }
      }
      move.push(d._id);
    }
    console.log(`  ${col}: ${docs.length} doc → ย้าย ${move.length}${drop.length ? ` · ลบ ${drop.length} (มีของ "${TO}" ที่ใหม่กว่าแล้ว)` : ''}`);
    if (!APPLY) continue;
    if (move.length) await coll.updateMany({ _id: { $in: move } }, { $set: { stationId: TO } });
    if (drop.length) await coll.deleteMany({ _id: { $in: drop } });
  }
  if (!total) { console.log('  (ไม่มี — เรียบร้อย)'); return; }
  console.log(APPLY ? '\nเสร็จ' : '\nDRY RUN เท่านั้น — รันอีกครั้งพร้อม --apply เพื่อแก้จริง');
}
