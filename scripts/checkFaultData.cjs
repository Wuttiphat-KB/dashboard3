// Check what is in the charger fault collections (read-only). Run: node scripts/checkFaultData.cjs
const fs=require('fs');const path=require('path');
const root=process.cwd();
let uri=process.env.MONGO_URI;
for (const f of ['.env.local','.env']) { try { const m=fs.readFileSync(path.join(root,f),'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m); if(m&&!uri) uri=m[1].trim().replace(/^["']|["']$/g,''); } catch {} }
if(!uri){console.log('no MONGO_URI');process.exit(0)}
console.log('host:', uri.replace(/\/\/[^@]*@/,'//***@').split('/')[2]);
const {MongoClient}=require(path.join(root,'node_modules/mongodb'));
(async()=>{const c=new MongoClient(uri,{serverSelectionTimeoutMS:8000});await c.connect();const db=c.db('Station');
const since=new Date(Date.now()-7*864e5);
console.log('fault_status docs', await db.collection('_fault_status').countDocuments());
console.log('stations in fault_status', (await db.collection('_fault_status').distinct('stationId')));
console.log('faulted now', await db.collection('_fault_status').countDocuments({fault:true}));
console.log('log total', await db.collection('_fault_status_log').countDocuments());
console.log('log 7d', await db.collection('_fault_status_log').countDocuments({timestamp:{$gte:since}}));
console.log('log fault:true ever', await db.collection('_fault_status_log').countDocuments({fault:true}));
console.log('last log rows', JSON.stringify(await db.collection('_fault_status_log').find({},{projection:{_id:0,stationId:1,connectorId:1,fault:1,status:1,errorCode:1,vendorErrorCode:1,timestamp:1,episodeId:1,source:1}}).sort({receivedAt:-1}).limit(5).toArray()));
console.log('status docs', JSON.stringify(await db.collection('_fault_status').find({},{projection:{_id:0,stationId:1,connectorId:1,fault:1,status:1,errorCode:1,timestamp:1,updatedAt:1}}).limit(10).toArray()));
const st=await db.collection('_stations').find({},{projection:{_id:0,id:1,'mqttTopics.heartbeat':1}}).toArray();
const ok=st.filter(s=>/^OCPP\/[^/]+\/heartbeat$/.test(s.mqttTopics?.heartbeat||''));
console.log('stations',st.length,'with OCPP/<seg>/heartbeat topic',ok.length, ok.slice(0,10).map(s=>s.id));
await c.close();})().catch(e=>{console.log('ERR',e.message)});
