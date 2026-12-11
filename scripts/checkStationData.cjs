// What the DB holds for one station, as the station page reads it (read-only).
// Run: node scripts/checkStationData.cjs EV240-26006
const fs=require('fs');const path=require('path');
const root=process.cwd();
const q=process.argv[2];
if(!q){console.log('usage: node scripts/checkStationData.cjs <station id or name>');process.exit(0)}
let uri=process.env.MONGO_URI;
for (const f of ['.env.local','.env']) { try { const m=fs.readFileSync(path.join(root,f),'utf8').match(/^MONGO_URI\s*=\s*(.+)$/m); if(m&&!uri) uri=m[1].trim().replace(/^["']|["']$/g,''); } catch {} }
if(!uri){console.log('no MONGO_URI');process.exit(0)}
const {MongoClient}=require(path.join(root,'node_modules/mongodb'));
const ago=(d)=>{ if(!d) return '-'; const t=new Date(d).getTime(); if(isNaN(t)) return String(d);
  const s=Math.round((Date.now()-t)/1000);
  const a=s<120?s+' s':s<7200?Math.round(s/60)+' min':s<172800?Math.round(s/3600)+' h':Math.round(s/86400)+' d';
  return new Date(t+7*3600e3).toISOString().slice(0,19).replace('T',' ')+' TH ('+a+' ago)'; };
const norm=(s)=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
(async()=>{
  const c=new MongoClient(uri,{serverSelectionTimeoutMS:8000}); await c.connect();
  const st=c.db('Station');
  let cfg=await st.collection('_stations').findOne({$or:[{id:q},{name:q}]});
  if(!cfg){
    const all=await st.collection('_stations').find({},{projection:{id:1,name:1}}).toArray();
    const hit=all.filter(s=>norm(s.id).includes(norm(q))||norm(s.name).includes(norm(q)));
    console.log('no exact match; similar:', hit.map(s=>s.id+' / '+s.name).join(', ')||'-');
    if(hit.length!==1){await c.close();return;}
    cfg=await st.collection('_stations').findOne({id:hit[0].id});
  }
  const id=cfg.id;
  console.log('station:', id, '/', cfg.name, '| controllerType:', cfg.controllerType||'(not set = phoenix)', '| heads:', cfg.chargerHeads, '| hasPi5:', cfg.hasPi5);
  console.log('mqttTopics:', JSON.stringify(cfg.mqttTopics||{}));
  console.log('mongoCollections:', JSON.stringify(cfg.mongoCollections||{}));
  console.log('-- live (written by the backend when MQTT arrives)');
  const live=await st.collection('_device_status').find({stationId:id}).toArray();
  if(!live.length) console.log('_device_status: none (no heartbeat / pi5 / router message ever)');
  for (const d of live) console.log('_device_status', d.device, 'lastSeen', ago(d.lastSeen));
  for (const s of await st.collection('_script_status').find({stationId:id}).toArray()) console.log('_script_status', s.script, 'lastSeen', ago(s.lastSeen));
  for (const col of ['_pm_data','_plc_data','_meter_latest','_router_data','_fan_data']) {
    const d=await st.collection(col).findOne({stationId:id});
    let extra='';
    if(d&&col==='_pm_data') extra=' head1.pmCount='+d.head1?.pmCount+' head2.pmCount='+d.head2?.pmCount;
    console.log(col, d?'updatedAt '+ago(d.updatedAt)+extra:'none');
  }
  console.log('-- history (same collections the station page reads)');
  const cols=cfg.mongoCollections||{};
  const list=[['Heartbeat',cols.heartbeatFallingEdge||cfg.name],['PowerModule',cols.powerModule||cfg.name],['meter',cols.meter||cfg.name],['Router',cols.router||cfg.name],['StatePLC',cols.statePlc||cfg.name]];
  for (const [dbn,colName] of list) {
    if(!colName){console.log(dbn+': no collection set');continue}
    const exists=(await c.db(dbn).listCollections({name:colName},{nameOnly:true}).toArray()).length>0;
    if(!exists){console.log(dbn+'.'+colName+': collection does not exist');continue}
    const col=c.db(dbn).collection(colName);
    const last=await col.find().sort({_id:-1}).limit(1).maxTimeMS(10000).toArray();
    let extra='';
    if(dbn==='PowerModule'){
      const p1=await col.findOne({'payload.PM1':{$exists:true}},{sort:{_id:-1},maxTimeMS:10000});
      extra=' | last doc with PM1: '+(p1?ago(p1._id.getTimestamp())+' PM1='+p1.payload.PM1:'none');
    }
    console.log(dbn+'.'+colName+': last doc '+(last[0]?ago(last[0]._id.getTimestamp())+' topic='+(last[0].topic||'-'):'none')+extra);
  }
  await c.close();
})().catch(e=>console.log('ERR',e.message));
