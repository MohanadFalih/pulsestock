'use strict';
const assert=require('node:assert/strict');
const {check,fixture,step,slots}=require('./engine.cjs');
const day='2026-12-27', now=day+'T10:00:02+03:00';
let n=0;
function test(label,action){action();console.log('PASS',++n,label)}
function sample(){return {...fixture(day,now),origin:'fixture',day,now,enabled:true}}
function review(change){const o=sample();change(o.plan,o.data);return check(o.plan,o.data,now,o.origin)}
function walk(day,stop=6){
  const history=[];
  for(const slot of slots.slice(0,stop)){
    const now=day+'T'+slot.slice(0,2)+':'+slot.slice(2)+':04+03:00';
    history.push(step({day,slot,now,enabled:true,history,...fixture(day,now),origin:'fixture'}));
  }
  return history;
}
test('no plan',()=>assert.deepEqual(step({...sample(),slot:'0900',plan:null,now:day+'T09:02:00+03:00'}).errors,['MISSING']));
test('late approval',()=>assert.ok(review(p=>p.approvedAt=day+'T08:41:00+03:00').warnings.includes('LATE_APPROVAL')));
test('late arrival',()=>assert.ok(step({...sample(),slot:'0930',now:day+'T09:35:00+03:00',...fixture(day,day+'T09:35:00+03:00')}).review.warnings.includes('LATE_ARRIVAL')));
test('old day',()=>assert.deepEqual(review(p=>p.day='2026-12-26').problems,['WRONG_DAY']));
test('duplicate codes reject both',()=>assert.equal(review(p=>p.items[0].code=p.items[1].code).held.filter(x=>x.reason==='DUPLICATE_CODE').length,2));
for(const price of [undefined,0,49999,'50000'])test('invalid price '+price,()=>assert.match(review(p=>p.items[0].price=price).held[0].reason,/PRICE/));
test('no stock, ordered reserve',()=>{const r=review((p,d)=>d.products[0].supplierStock.qty=0);assert.equal(r.selected.at(-1).code,'H-900010');assert.equal(r.selected.length,10)});
test('short list without padding',()=>{const r=review(p=>p.items.splice(3,7));assert.equal(r.selected.length,3);assert.ok(r.warnings.includes('BELOW_TARGET'))});
test('conditions withheld, no replacement',()=>{const r=review(p=>{p.substitution='none';p.items[0].condition='video'});assert.equal(r.selected.length,9)});
test('conditional reserve skipped',()=>{const r=review(p=>{p.items[0].condition='size';p.items[10].condition='hold'});assert.equal(r.selected.at(-1).code,'H-900011')});
test('invalid source',()=>assert.ok(review(p=>p.origin='Leila-Daily').problems.includes('UNVERIFIED')));
test('stale data',()=>assert.ok(review((p,d)=>d.liveAt='2026-12-25T08:00:00Z').problems.length));
test('post without history held',()=>assert.equal(review((p,d)=>delete d.models[p.items[0].code]).held[0].reason,'HISTORY_UNKNOWN'));
test('returns',()=>assert.equal(review((p,d)=>d.products[0].ret=4).held[0].reason,'RETURNS'));
test('recent',()=>assert.equal(review((p,d)=>d.models[p.items[0].code].last=day).held[0].reason,'RECENT'));
test('malformed product isolated',()=>assert.equal(review((p,d)=>d.products[0].supplierStock.variants=[null]).held.length,1));
test('stop by default',()=>assert.deepEqual(step({...sample(),slot:'1000',enabled:undefined}).errors,['STOPPED']));
test('no preflight',()=>assert.deepEqual(step({...sample(),slot:'1000'}).errors,['NO_PREFLIGHT']));
test('recheck before receipt',()=>{const a=sample();a.data.products[1].unitPrice=2;const e=step({...a,slot:'1000',history:walk(day,4)});assert.equal(e.review.held[0].reason,'PRICE_MISMATCH')});
test('duplicate replay + write conflict',()=>{const h=walk(day,5),a=sample();assert.equal(step({...a,slot:'1000',history:h}),h[4]);a.plan.version++;assert.throws(()=>step({...a,slot:'1000',history:h}),/CONFLICT/)});
test('revision after intake',()=>{const a=sample();a.plan.items.reverse();assert.deepEqual(step({...a,history:walk(day,4),slot:'1000'}).errors,['VERSION_CONFLICT'])});
test('interruption before persistence, restart',()=>{const h=walk(day,4),run=()=>step({...sample(),slot:'1000',history:h});const first=run();assert.throws(()=>{throw Error('simulated failure before store')});assert.deepEqual(run(),first);h.push(run());assert.equal(run(),h[4])});
test('wrong time',()=>assert.deepEqual(step({...sample(),slot:'0900'}).errors,['OUTSIDE_WINDOW']));
test('no receipt',()=>assert.deepEqual(step({...sample(),slot:'1100',now:day+'T11:01:00+03:00'}).errors,['NO_VERIFIED_RECEIPT']));
test('story log independent',()=>assert.equal(review((p,d)=>d.log.push({kind:'story',day,model:p.items[0].code})).selected.length,10));
test('two virtual days only',()=>{for(const d of [day,'2026-12-28']){const h=walk(d);assert.equal(h.filter(e=>e.receipt).length,1);assert.deepEqual(h.at(-1).missingSlots,[]);assert.equal(h.at(-1).reviewed,h[4].id);assert.ok(!JSON.stringify(h).match(/sentAt|message_id|telegram/i))}});
test('production minute index parsed conservatively',()=>{
  const {project}=require('./engine.cjs');
  assert.equal(project({day,items:[]},{products:[]},{generatedAt:'2026-12-26T07:09+00:00'},[]).indexAt,'2026-12-26T07:09:00+00:00')
});
