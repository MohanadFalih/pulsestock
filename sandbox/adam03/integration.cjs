'use strict';
const engine=require('./engine.cjs'),run=require('./runner.cjs'),assert=require('node:assert/strict');
(async()=>{
  const db=new Map(),day='2026-12-27';
  let clock, writes=0;
  const io={clock:async()=>clock,enabled:async()=>true,read:async path=>db.get(path)||null,
    create:async(path,r)=>{assert.match(path,/^sandbox\/adam03\/runs\//);assert(!db.has(path));writes++;db.set(path,structuredClone(r))},
    daily:async()=>({version:'1',body:day+'-AM',modified:clock})};
  for(const d of [day,'2026-12-28']){
    for(const s of engine.slots){
      clock=d+'T'+s.slice(0,2)+':'+s.slice(2)+':09+03:00';
      const a=await run(engine,io);
      assert.equal(a.status,'VERIFIED');assert.deepEqual(a.record.fixture.errors,[]);
      if(s==='1100')assert.equal(a.record.fixture.reader,'NOOR_TEST_ONLY');
      if(s==='1000')assert(!a.record.candidate);
      assert.equal((await run(engine,io)).status,'ALREADY_RECORDED');
    }
  }
  assert.equal(writes,12);console.log('PASS 12 virtual checkpoints and replays');
  db.clear();clock=day+'T07:01:00+03:00';
  await assert.rejects(run(engine,{...io,create:async()=>{throw Error()}}),/WRITE_NOT_CONFIRMED/);
  assert.equal((await run(engine,{...io,create:async(p,r)=>{await io.create(p,r);throw Error()}})).status,'VERIFIED');
  console.log('PASS failed write, restart and lost acknowledgement');
  db.clear();
  await assert.rejects(run(engine,{...io,create:async(p,r)=>{await io.create(p,{...r,other:true});throw Error()}}),/CONCURRENT_WRITER/);
  console.log('PASS conflicting create');
  db.clear();assert.equal((await run(engine,{...io,enabled:async()=>false})).record.fixture.errors[0],'STOPPED');
  clock='2026-12-29T07:00:00+03:00';await assert.rejects(run(engine,io),/EXPIRED/);
  console.log('PASS stop and expiry');
  db.clear();
  for(const s of engine.slots){
    clock=day+'T'+s.slice(0,2)+':'+s.slice(2)+':09+03:00';
    const {plan,data}=engine.fixture(day,clock);plan.origin='Leila-Daily';
    const a=await run(engine,{...io,daily:async()=>({version:'1',body:day+'-AM\n```adam03-json\n'+JSON.stringify(plan)+'\n```'}),market:async()=>data});
    if(s==='1100')assert.equal(a.record.candidate.reviewed,'SIM-CANDIDATE-'+day+'-1000');
  }
  console.log('PASS structured submission transport (mock only)');
})().catch(e=>{console.error(e);process.exitCode=1});
