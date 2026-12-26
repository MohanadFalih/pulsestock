'use strict';
// Pure simulation. No imports, network, filesystem, credentials or live dispatch.
function shadow() {
  const slots=['0700','0830','0900','0930','1000','1100'];
  const local=t=>new Date(Date.parse(t)+10800000).toISOString().slice(0,23)+'+03:00';
  const stamp=t=>typeof t==='string' && /T\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(t)&&Number.isFinite(Date.parse(t));
  const fresh=(t,n,h)=>stamp(t)&&Date.parse(t)<=Date.parse(n)&&Date.parse(n)-Date.parse(t)<h*3600000;
  const clean=(s,max=80)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=max&&!/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(s);
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const code=/^(?:[HKLT]-[0-9]{3,6}|Q-00[0-9]{2}|M-(?:[0-9]{2,6}[A-Z]{1,8}[0-9]{0,6}|[A-Z]{1,6}[0-9]{3,6}))$/;
  function check(plan,data,now,origin) {
    const day=local(now).slice(0,10), problems=[], held=[], warnings=[];
    const result={problems,held,warnings,selected:[]};
    const fail=s=>{problems.push(s);return result};
    if(!plan)return fail('MISSING');
    if(plan.day!==day)return fail('WRONG_DAY');
    if(!['fixture','Leila-Daily'].includes(origin)||plan.origin!==origin||plan.approver!=='Leila'||
       plan.status!=='approved'||!count(plan.version)||!plan.version||!clean(plan.sourceVersion)||
       !stamp(plan.approvedAt)||!plan.approvedAt.endsWith('+03:00')||
       local(plan.approvedAt).slice(0,10)!==day||Date.parse(plan.approvedAt)>Date.parse(now))return fail('UNVERIFIED');
    if(plan.approvedAt.slice(11,19)>'08:30:00')warnings.push('LATE_APPROVAL');
    if(!['ordered','none'].includes(plan.substitution)||!Array.isArray(plan.items)||!plan.items.length||
       plan.items.length>13||plan.items.some(x=>!x||!['main','reserve'].includes(x.group)||!count(x.rank)||!x.rank)||
       new Set(plan.items.map(x=>x.group+x.rank)).size!==plan.items.length)return fail('BAD_PLAN');
    const mains=plan.items.filter(x=>x.group==='main').length;
    if(!mains||mains>10||plan.items.length-mains>3)return fail('BAD_SIZE');
    if(!data||!fresh(data.liveAt,now,3)||!fresh(data.indexAt,now,24)||!Array.isArray(data.products)||
       !data.models||!Array.isArray(data.log))return fail('STALE_OR_MISSING_DATA');
    const ordered=[...plan.items].sort((a,b)=>a.rank-b.rank), reserves=[];
    function reason(x){
      const k=x.code;
      if(!clean(k)||!code.test(k)||/(MSA980|BLU797)$/.test(k))return 'BAD_CODE';
      if(plan.items.filter(y=>y.code===k).length!==1)return 'DUPLICATE_CODE';
      if(x.condition!==null)return 'CONDITIONAL';
      if(!clean(x.color,40)||x.color==='ريل'||!clean(x.note,500))return 'MISSING_DETAIL';
      if(!count(x.price)||!x.price)return 'BAD_PRICE';
      const ps=data.products.filter(p=>p.sku===k);
      if(ps.length!==1)return 'UNIQUE_PRODUCT_REQUIRED';
      const p=ps[0];
      if(p.unitPrice!==x.price)return 'PRICE_MISMATCH';
      const since=new Date(Date.parse(day)-(k.startsWith('M-')?14:5)*86400000).toISOString().slice(0,10);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(data.models[k]?.last||''))return 'HISTORY_UNKNOWN';
      if(data.models[k].last>=since||data.log.some(l=>l.kind!=='story'&&l.model===k&&l.day>=since))return 'RECENT';
      if(!count(p.del)||!count(p.ret))return 'RETURNS_UNKNOWN';
      if(p.ret+p.del>=8&&p.ret/(p.ret+p.del)>.25)return 'RETURNS';
      if(k.startsWith('M-')){
        const rs=(data.radar||[]).filter(r=>r.pid&&r.pid===x.radarPid&&'M-'+r.code===k);
        const r=rs[0];
        if(rs.length!==1||!r.factory||!k.endsWith(r.factory)||r.last_seen!==day||
          !fresh(r.size_checked_at,now,6)||r.size_status!=='verified'||!(r.stock_total>=20&&r.sizes_in>=1)||
          !fresh(data.radarAt,now,6)||r.basketPrice!==x.price||r.confirmedColor!==x.color)return 'SELVIM_UNVERIFIED';
      }else{
        const s=p.supplierStock;
        if(!s||s.status!=='available'||!fresh(s.lastChecked,now,24)||!Array.isArray(s.variants)||
          s.variants.some(v=>!count(v.qty)||!clean(v.color))||s.variants.reduce((n,v)=>n+v.qty,0)!==s.qty||
          s.qty<40||s.variants.filter(v=>v.color.split('/')[0].trim()===x.color).reduce((n,v)=>n+v.qty,0)<10)return 'STOCK_OR_COLOR';
      }
      return null;
    }
    for(const x of ordered){
      let problem;
      try{problem=reason(x)}catch{problem='MALFORMED_EVIDENCE'}
      if(problem)held.push({code:clean(x.code)?x.code:null,reason:problem,rank:x.rank,group:x.group});
      else (x.group==='main'?result.selected:reserves).push(x);
    }
    if(plan.substitution==='ordered')result.selected.push(...reserves.slice(0,mains-result.selected.length));
    if(result.selected.length<10)warnings.push('BELOW_TARGET');
    if(!result.selected.length)problems.push('EMPTY');
    return result;
  }
  // Project in memory only. No raw orders, messages or customer fields in outputs.
  function project(plan,live,index,log,radar){
    const day=plan.day, keys=new Set(plan.items.map(x=>x.code));
    const products=live.products.filter(p=>keys.has(p.sku)).map(({sku,unitPrice,supplierStock})=>{
      let del=0,ret=0;
      for(const o of live.ordersDetail){
        const age=(Date.parse(day)-Date.parse(o.d))/86400000;
        if(o.st==='cancel'||!(age>=14&&age<=90))continue;
        for(const l of o.lines)if(l.sku===sku&&l.route==='turkey'&&l.qty>0&&(l.discPct||0)<100){
          del+=l.del??0;ret+=l.ret??0;
        }
      }
      return {sku,unitPrice,supplierStock,del,ret};
    });
    return {liveAt:live.syncedAt,indexAt:index.generatedAt?.replace(/(T\d\d:\d\d)(?=Z|[+-])/,"$1:00"),products,models:index.models,log,
      radarAt:radar?.syncedAt,radar:radar?.rows};
  }
  function fixture(day,now){
    const at=day+'T08:25:00+03:00';
    const items=Array.from({length:13},(_,i)=>({code:'H-'+(900000+i),rank:i%10+1,group:i<10?'main':'reserve',
      color:'نيلي',price:50000,condition:null,note:'بيانات اصطناعية للمحاكاة فقط'}));
    const plan={origin:'fixture',approver:'Leila',status:'approved',sourceVersion:'synthetic-v1',day,
      version:1,approvedAt:at,substitution:'ordered',items};
    const data={liveAt:now,indexAt:now,log:[],models:Object.fromEntries(items.map(x=>[x.code,{last:'2026-01-01'}])),
      products:items.map(x=>({sku:x.code,unitPrice:x.price,ret:0,del:10,supplierStock:{status:'available',
        lastChecked:now,qty:50,variants:[{color:x.color,qty:50}]}}))};
    return {plan,data};
  }
  function step({day,slot,now,history=[],enabled=false,plan,data,origin,observed={}}){
    if(!slots.includes(slot)||!stamp(now)||local(now).slice(0,10)!==day)throw Error('CLOCK');
    const prefix=origin==='Leila-Daily'?'SIM-CANDIDATE-':'SIM-'; const at=local(now), id=prefix+day+'-'+slot;
    const old=history.find(x=>x.id===id);
    if(old){
      if(plan&&JSON.stringify(plan)!==JSON.stringify(old.plan))throw Error('CONFLICT');
      return old;
    }
    if(history.some(x=>x.day!==day||x.mode!=='SIMULATION_ONLY'||x.slot>=slot||x.at>at)||
      new Set(history.map(x=>x.slot)).size!==history.length)throw Error('CONFLICT');
    const event={mode:'SIMULATION_ONLY',id,day,slot,at,observed,errors:[]};
    const stop=why=>{event.errors.push(why);return event};
    if(enabled!==true)return stop('STOPPED');
    const delta=Date.parse(now)-Date.parse(day+'T'+slot.slice(0,2)+':'+slot.slice(2)+':00+03:00');
    if(delta<0||delta>=1800000)return stop('OUTSIDE_WINDOW');
    if(slot==='0700')return event;
    if(slot==='1100'){
      const previous=history.find(x=>x.slot==='1000');
      if(!previous?.receipt||previous.receipt.kind!=='SIMULATED'||previous.receipt.id!==prefix+day+'-1000'||
        JSON.stringify(previous.receipt.items)!==JSON.stringify(previous.review?.selected)||
        !previous.receipt.items?.length)return stop('NO_VERIFIED_RECEIPT');
      event.reader='NOOR_TEST_ONLY';
      event.reviewed=previous.receipt.id;
      event.missingSlots=slots.slice(0,-1).filter(s=>!history.some(h=>h.slot===s&&!h.errors.length));
      return event;
    }
    if(!plan)return stop('MISSING');
    event.plan=plan;
    const first=history.find(x=>x.plan);
    if(first&&JSON.stringify(first.plan)!==JSON.stringify(plan))return stop('VERSION_CONFLICT');
    event.review=check(plan,data,now,origin);
    if(event.review.problems.length){event.errors.push(...event.review.problems);return event}
    if(!first&&slot>'0830')event.review.warnings.push('LATE_ARRIVAL');
    if(slot==='1000'){
      if(!history.some(h=>['0900','0930'].includes(h.slot)&&h.plan&&!h.errors.length))return stop('NO_PREFLIGHT');
      event.receipt={kind:'SIMULATED',id,simulatedAt:at,day,sourceVersion:plan.sourceVersion,
        version:plan.version,origin,items:event.review.selected,eligibleForMetaAudit:false};
    }
    return event;
  }
  return {check,project,fixture,step,slots,local};
}
module.exports=shadow();
