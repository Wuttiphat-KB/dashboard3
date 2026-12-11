// Read-only look at the legacy `FaultStatus` database (one collection per station, written outside this repo).
// Run from the dashboard3 folder:  node scripts/checkLegacyFaultDb.cjs
// Prints: collections, how many are still being written, the field names used, and the newest doc of a few stations.
const fs = require('fs');
const path = require('path');
const root = process.cwd();
let uri = process.env.MONGO_URI;
for (const f of ['.env.local', '.env']) {
  try {
    const m = fs.readFileSync(path.join(root, f), 'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m);
    if (m && !uri) uri = m[1].trim().replace(/^["']|["']$/g, '');
  } catch {}
}
if (!uri) { console.log('MONGO_URI not found in env/.env.local'); process.exit(1); }
const { MongoClient } = require(path.join(root, 'node_modules/mongodb'));

const short = (v, n = 400) => { const s = JSON.stringify(v); return s.length > n ? s.slice(0, n) + '…' : s; };

(async () => {
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await c.connect();
  const db = c.db('FaultStatus');
  const cols = (await db.listCollections().toArray()).map(x => x.name).filter(n => !n.startsWith('system.')).sort();
  console.log(`FaultStatus DB: ${cols.length} collections — reading the newest doc of each...`);
  const now = Date.now();
  const fresh = { d1: [], d7: [], older: [], empty: [] };
  const keys = new Map();
  const newest = [];
  // Newest doc of every collection, 10 at a time, with progress (198 collections over the network takes a while).
  const results = new Array(cols.length);
  let done = 0;
  const worker = async (start) => {
    for (let i = start; i < cols.length; i += 10) {
      const name = cols[i];
      try {
        results[i] = { name, doc: await db.collection(name).find({}, { maxTimeMS: 15000 }).sort({ _id: -1 }).limit(1).next() };
      } catch (e) {
        results[i] = { name, doc: null, err: e.message };
      }
      done++;
      if (done % 20 === 0 || done === cols.length) process.stdout.write(`  scanned ${done}/${cols.length}\n`);
    }
  };
  await Promise.all(Array.from({ length: 10 }, (_, k) => worker(k)));
  for (const { name, doc, err } of results) {
    if (err) { console.log(`  [${name}] error: ${err}`); continue; }
    if (!doc) { fresh.empty.push(name); continue; }
    const t = doc._id && doc._id.getTimestamp ? doc._id.getTimestamp().getTime() : NaN;
    const age = now - t;
    (age < 864e5 ? fresh.d1 : age < 7 * 864e5 ? fresh.d7 : fresh.older).push(name);
    const walk = (o, pre) => { for (const [k, v] of Object.entries(o || {})) { const p = pre ? `${pre}.${k}` : k; keys.set(p, (keys.get(p) || 0) + 1); if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v._bsontype) && pre.split('.').length < 2) walk(v, p); } };
    walk(doc, '');
    newest.push({ name, t, doc });
  }
  console.log(`written in last 24h: ${fresh.d1.length} | 1-7 days: ${fresh.d7.length} | older: ${fresh.older.length} | empty: ${fresh.empty.length}`);
  console.log('last 24h:', fresh.d1.join(', '));
  console.log('\nfield names (how many collections have them in the newest doc):');
  for (const [k, n] of [...keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`  ${k}: ${n}`);
  console.log('\nnewest doc of the 5 most recently written collections:');
  for (const x of newest.sort((a, b) => b.t - a.t).slice(0, 5)) {
    console.log(`\n[${x.name}] ${new Date(x.t).toISOString()}  docs≈${await db.collection(x.name).estimatedDocumentCount()}`);
    console.log(short(x.doc, 800));
  }
  // A few docs that look like a fault (any field containing "fault" = true/1 or an error code)
  const sample = newest.sort((a, b) => b.t - a.t)[0];
  if (sample) {
    const docs = await db.collection(sample.name).find().sort({ _id: -1 }).limit(5).toArray();
    console.log(`\nlast 5 docs of [${sample.name}]:`);
    for (const d of docs) console.log(short(d, 500));
  }
  const stations = await c.db('Station').collection('_stations').find({}, { projection: { _id: 0, id: 1, name: 1, controllerType: 1, 'mqttTopics.faultStatus': 1 } }).toArray();
  const colSet = new Set(cols);
  const match = stations.filter(s => colSet.has(s.name) || colSet.has(s.id));
  console.log(`\nstations: ${stations.length} | with a FaultStatus collection named like the station: ${match.length}`);
  console.log('stations without one (first 15):', stations.filter(s => !match.includes(s)).slice(0, 15).map(s => s.name).join(', '));
  await c.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
