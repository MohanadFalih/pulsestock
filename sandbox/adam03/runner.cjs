'use strict';
// Inject narrow read and create-only capabilities. Never fall back to main for evidence.
module.exports=async function run(engine,io){
  const now=await io.clock(), local=engine.local(now), day=local.slice(0,10);
  if(!['2026-12-27','2026-12-28'].includes(day))throw Error('EXPIRED');
  const slot=local.slice(11,13)+(local.slice(14,16)<'30'?'00':'30');
  if(!engine.slots.includes(slot))throw Error('OUTSIDE_WINDOW');
  const path=s=>'sandbox/adam03/runs/'+day+'/'+s+'.json';
  const previous=[];
  for(const s of engine.slots){
    if(s>slot)break;
    const r=await io.read(path(s)); // null only on verified absence
    if(!r)continue;
    if(r.day!==day||r.slot!==s||r.mode!=='SHADOW_ONLY'||r.fixture?.id!=='SIM-'+day+'-'+s)throw Error('CORRUPT_HISTORY');
    if(s===slot)return {status:'ALREADY_RECORDED',record:r};
    previous.push(r);
  }
  const record={day,slot,mode:'SHADOW_ONLY',observedAt:local,issues:[],sources:{}};
  const enabled=await io.enabled();
  const history=previous.map(x=>x.fixture);
  const original=history.find(h=>h.plan)?.plan;
  const synthetic=engine.fixture(day,now);
  const common={day,slot,now,enabled};
  record.fixture=engine.step({...common,history,origin:'fixture',plan:original||synthetic.plan,data:synthetic.data});
  if(enabled){
    for(const role of slot==='1100'?['Leila','Noor']:['Leila']){
      try{
        const source=await io.daily(role);
        const marker=source.body.includes(day+'-AM');
        record.sources[role]={version:source.version,modified:source.modified,hasDayMarker:marker};
        if(!marker)record.issues.push(role+'_ENTRY_NOT_OBSERVED');
        if(role==='Leila'&&slot!=='0700'&&slot!=='1100'){
          // No inference from prose. Only one explicit machine-readable submission.
          const blocks=[...source.body.matchAll(/^```adam03-json\s*\n([\s\S]*?)\n```\s*$/gm)].map(m=>JSON.parse(m[1])).filter(p=>p.day===day);
          if(blocks.length!==1||!marker){record.issues.push('NO_UNIQUE_STRUCTURED_SUBMISSION');continue}
          const plan=blocks[0];
          if(plan.origin!=='Leila-Daily'||plan.items?.length>13||!Array.isArray(plan.items))throw Error('SOURCE');
          const allowed=['origin','day','approver','status','sourceVersion','version','approvedAt','substitution','items'];
          if(Object.keys(plan).some(k=>!allowed.includes(k))||plan.items.some(x=>Object.keys(x).some(k=>!['code','color','group','rank','price','condition','note','radarPid'].includes(k))))throw Error('SOURCE');
          const data=await io.market(plan);
          record.candidate=engine.step({...common,plan,data,history:previous.map(x=>x.candidate).filter(Boolean),origin:'Leila-Daily'});
          record.sources.market={liveAt:data.liveAt,indexAt:data.indexAt,revision:data.revision};
        }
      }catch{record.issues.push(role+'_SOURCE_OR_DATA_ERROR')}
    }
    if(slot==='1100'){
      record.candidate=engine.step({...common,history:previous.map(x=>x.candidate).filter(Boolean),origin:'Leila-Daily'});
      record.issues.push('TEST_READER_ONLY_NOT_NOOR_ACK');
    }
  }else record.issues.push('STOPPED');
  record.completedAt=engine.local(await io.clock());
  if(enabled&&!(await io.enabled()))throw Error('STOPPED_BEFORE_COMMIT');
  if(record.completedAt.slice(0,10)!==day||record.completedAt.slice(11,13)!==slot.slice(0,2)||
    (record.completedAt.slice(14,16)<'30'?'00':'30')!==slot.slice(2))throw Error('WINDOW_CLOSED');
  const same=r=>JSON.stringify(r)===JSON.stringify(record);
  try{await io.create(path(slot),record)}catch{
    const observed=await io.read(path(slot));
    if(!observed)throw Error('WRITE_NOT_CONFIRMED');
    if(!same(observed))throw Error('CONCURRENT_WRITER');
  }
  if(!same(await io.read(path(slot))))throw Error('READBACK_FAILED');
  return {status:'VERIFIED',record};
};
