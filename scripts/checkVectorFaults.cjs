// Read-only check: do the Vector cabinets' fault statuses reach Mongo?   Run: node scripts/checkVectorFaults.cjs
//
// 1. Broker: subscribes to OCPP/+/FaultStatus/+ for 6 s — the retained per-connector states every cabinet's CP.py
//    has ever published arrive at once (= which cabinets send FaultStatus, whatever the dashboard does).
// 2. Mongo (Station DB): for every station with controllerType "vector": heartbeat topic → OCPP station name
//    (the backend subscribes FaultStatus only when the heartbeat topic is OCPP/<name>/heartbeat), docs in
//    _fault_status / _fault_status_log, the vSECC error now in _plc_data, OCPP log seen (_ocpp_log_status).
// Writes nothing (no publish, no DB writes).
const fs = require('fs');
const path = require('path');
const root = process.cwd();

function env(name) {
  if (process.env[name]) return process.env[name];
  for (const f of ['.env.local', '.env']) {
    try {
      const m = fs.readFileSync(path.join(root, f), 'utf8').match(new RegExp(`^${name}\\s*=\\s*(.+)$`, 'm'));
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch { /* no file */ }
  }
  return null;
}

const MONGO_URI = env('MONGO_URI');
const MQTT_URL = env('MQTT_URL');
if (!MONGO_URI) { console.log('no MONGO_URI in .env.local'); process.exit(1); }

const segOf = t => { const m = /^OCPP\/([^/+#]+)\/heartbeat$/.exec(String(t || '').trim()); return m ? m[1] : null; };
const fmt = d => (d instanceof Date ? new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '—');

async function brokerRetained() {
  const out = new Map();   // OCPP station name → [{ c, fault }]
  if (!MQTT_URL) { console.log('no MQTT_URL in .env.local — broker check skipped'); return null; }
  const mqtt = require(path.join(root, 'node_modules/mqtt'));
  let connected = false;
  await new Promise(resolve => {
    const cl = mqtt.connect(MQTT_URL, { connectTimeout: 8000, reconnectPeriod: 0, clean: true });
    let timer = setTimeout(finish, 9000);
    let done = false;
    function finish() { if (done) return; done = true; clearTimeout(timer); try { cl.end(true); } catch { /* closed */ } resolve(); }
    cl.on('connect', () => {
      connected = true;
      cl.subscribe('OCPP/+/FaultStatus/+');
      clearTimeout(timer);
      timer = setTimeout(finish, 6000);
    });
    cl.on('message', (topic, buf) => {
      const m = /^OCPP\/([^/]+)\/FaultStatus\/(\d+)$/.exec(topic);
      if (!m) return;
      let p = null;
      try { p = JSON.parse(buf.toString()); } catch { /* not JSON */ }
      const list = out.get(m[1]) || [];
      list.push({ c: Number(m[2]), fault: p && p.fault === true });
      out.set(m[1], list);
    });
    cl.on('error', e => { if (!done) console.log('MQTT error:', e.message); finish(); });
  });
  if (!connected) { console.log('broker not reachable — broker column shows "?"'); return null; }
  return out;
}

(async () => {
  console.log(`MQTT ${MQTT_URL || '—'} · Mongo ${MONGO_URI.replace(/\/\/[^@]*@/, '//***@').split('/')[2]}\n`);
  const retained = await brokerRetained();
  if (retained) console.log(`broker: retained FaultStatus from ${retained.size} cabinet(s)\n`);

  const { MongoClient } = require(path.join(root, 'node_modules/mongodb'));
  const c = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 10_000 });
  await c.connect();
  const db = c.db('Station');
  const since7 = new Date(Date.now() - 7 * 864e5);

  const stations = await db.collection('_stations')
    .find({}, { projection: { _id: 0, id: 1, name: 1, controllerType: 1, 'mqttTopics.heartbeat': 1 } }).toArray();
  const vector = stations.filter(s => s.controllerType === 'vector');
  const allSegs = new Set(stations.map(s => segOf(s.mqttTopics && s.mqttTopics.heartbeat)).filter(Boolean));

  const rows = [];
  for (const s of vector) {
    const hb = s.mqttTopics && s.mqttTopics.heartbeat;
    const seg = segOf(hb);
    const [statusN, statusLast, logN, log7, logLast, plc, ocppLog] = await Promise.all([
      db.collection('_fault_status').countDocuments({ stationId: s.id }),
      db.collection('_fault_status').find({ stationId: s.id }).sort({ updatedAt: -1 }).limit(1).next(),
      db.collection('_fault_status_log').countDocuments({ stationId: s.id }),
      db.collection('_fault_status_log').countDocuments({ stationId: s.id, receivedAt: { $gte: since7 } }),
      db.collection('_fault_status_log').find({ stationId: s.id }).sort({ receivedAt: -1 }).limit(1).next(),
      db.collection('_plc_data').findOne({ stationId: s.id }, { projection: { _id: 0, updatedAt: 1, 'payload.errorMessage1': 1, 'payload.errorMessage2': 1 } }),
      db.collection('_ocpp_log_status').findOne({ stationId: s.id }).catch(() => null),
    ]);
    const onBroker = retained ? (seg && retained.get(seg) ? retained.get(seg).map(x => `${x.c}${x.fault ? '!' : ''}`).sort().join(',') : 'no') : '?';
    const errs = [plc && plc.payload && plc.payload.errorMessage1, plc && plc.payload && plc.payload.errorMessage2].filter(Boolean);
    rows.push({
      station: s.id,
      'heartbeat → OCPP name': seg || `NOT OCPP/<name>/heartbeat (${hb || 'empty'})`,
      'broker FaultStatus/<n>': onBroker,
      _fault_status: statusN ? `${statusN} · ${fmt(statusLast && statusLast.updatedAt)}` : 0,
      'log all / 7d': `${logN} / ${log7}`,
      'last log (TH)': fmt(logLast && logLast.receivedAt),
      'vSECC err now': errs.join(' · ') || '—',
      'OCPP /log': ocppLog ? `since ${fmt(ocppLog.firstSeenAt)}` : '—',
    });
  }
  console.log(`Vector stations: ${vector.length}  (connectors "1!" = Faulted now on the broker)`);
  console.table(rows);

  const noSeg = rows.filter(r => r['heartbeat → OCPP name'].startsWith('NOT'));
  const brokerNotMongo = rows.filter(r => r['broker FaultStatus/<n>'] !== 'no' && r['broker FaultStatus/<n>'] !== '?' && !r._fault_status);
  const neither = rows.filter(r => r['broker FaultStatus/<n>'] === 'no' && !r._fault_status && !r['heartbeat → OCPP name'].startsWith('NOT'));
  const logOnly = rows.filter(r => !r._fault_status && !r['log all / 7d'].startsWith('0 '));
  console.log(`\nheartbeat topic not OCPP/<name>/heartbeat (backend does not subscribe FaultStatus): ${noSeg.length}${noSeg.length ? ' — ' + noSeg.map(r => r.station).join(', ') : ''}`);
  console.log(`cabinet publishes FaultStatus but nothing in _fault_status (backend not subscribed / not restarted): ${brokerNotMongo.length}${brokerNotMongo.length ? ' — ' + brokerNotMongo.map(r => r.station).join(', ') : ''}`);
  console.log(`no FaultStatus on the broker for this name (cabinet does not send it, or sends it under another name): ${neither.length}${neither.length ? ' — ' + neither.map(r => r.station).join(', ') : ''}`);
  console.log(`rows in _fault_status_log but no _fault_status doc (Fault tab ignores these): ${logOnly.length}${logOnly.length ? ' — ' + logOnly.map(r => r.station).join(', ') : ''}`);
  if (retained) {
    const orphan = [...retained.keys()].filter(seg => !allSegs.has(seg));
    console.log(`cabinets on the broker whose name matches no station heartbeat topic: ${orphan.length}${orphan.length ? ' — ' + orphan.join(', ') : ''}`);
  }
  await c.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
