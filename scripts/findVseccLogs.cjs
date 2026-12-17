// Read-only: find where vSECC Manager logs are kept in Mongo.   Run: node scripts/findVseccLogs.cjs [filter]
// Lists every database / collection whose name matches the filter (default: vsecc|log|manager), with the doc count,
// the newest document (long strings cut) and its field names. Writes nothing.
const fs = require('fs');
const path = require('path');
const root = process.cwd();
let uri = process.env.MONGO_URI;
for (const f of ['.env.local', '.env']) {
  if (uri) break;
  try { const m = fs.readFileSync(path.join(root, f), 'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m); if (m) uri = m[1].trim().replace(/^["']|["']$/g, ''); } catch { /* no file */ }
}
if (!uri) { console.log('no MONGO_URI in .env.local'); process.exit(1); }
const re = new RegExp(process.argv[2] || 'vsecc|log|manager', 'i');
const cut = v => JSON.stringify(v, (k, x) => (typeof x === 'string' && x.length > 160 ? x.slice(0, 160) + '…' : x), 1);

(async () => {
  const { MongoClient } = require(path.join(root, 'node_modules/mongodb'));
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  await c.connect();
  const { databases } = await c.db().admin().listDatabases({ nameOnly: true });
  for (const { name: dbName } of databases) {
    if (['admin', 'local', 'config'].includes(dbName)) continue;
    const db = c.db(dbName);
    const cols = (await db.listCollections({}, { nameOnly: true }).toArray()).map(x => x.name);
    const hits = re.test(dbName) ? cols : cols.filter(n => re.test(n));
    if (!hits.length) continue;
    console.log(`\n═ DB ${dbName} — ${hits.length} collection(s)${re.test(dbName) ? ' (DB name matches)' : ''}`);
    for (const col of hits.slice(0, 40)) {
      const n = await db.collection(col).estimatedDocumentCount();
      const last = await db.collection(col).find({}).sort({ _id: -1 }).limit(1).next();
      console.log(`\n  ${dbName}.${col}  (${n} docs)`);
      if (last) {
        console.log(`  fields: ${Object.keys(last).join(', ')}`);
        console.log('  newest: ' + cut(last).split('\n').join('\n  '));
      }
    }
    if (hits.length > 40) console.log(`  … and ${hits.length - 40} more`);
  }
  await c.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
