'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const settings=require('../v2Settings.cts');
const runtime=require('../v2Runtime.cts');
const url='postgres://local:fixture@postgres-gegq.railway.internal/ligalap_v2';
const env={SHADOW_MODE:'mirror',SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_IMPORT:'off',
  RAILWAY_PUBLIC_DOMAIN:'ll-shadow-production.up.railway.app',SHADOW_KEY:randomBytes(32).toString('base64url')};
async function fixture(t){
  const db=await openMemory();
  t.after(()=>db.close());
  await db.query(`CREATE SCHEMA v2;
    INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000000011','Тест','!','code');
    INSERT INTO orders(id,user_id,items,address,total) VALUES (112,1,'[]','A',100)`);
  await ledger.install(db);
  return {db,connect:fn=>fn(db)};
}
test('Independent deployment restores only encrypted application settings without web or old PostgreSQL',async t=>{
  const {db,connect}=await fixture(t);
  const snapshot={destination:'v2-here'};
  const original={...env,V2_SETTINGS:'capture',SHADOW_PHONE:'+79000000011',SHADOW_ONEC_PASSWORD:randomUUID(),
    SHADOW_ONEC_USER:'one-user',SHADOW_ONEC_URL:'https://example.invalid/',
    SHADOW_PICKUP_WAREHOUSES:JSON.stringify({city:randomUUID()}),SHADOW_YANDEX_SUGGEST_KEY:randomUUID(),
    UNRELATED_SECRET:'excluded',V2_SBER_PASSWORD:randomUUID()};
  await settings.resolve(original,snapshot,connect);
  const body=(await db.query('SELECT body FROM v2.integration_settings')).rows[0].body;
  assert.equal(Buffer.from(body).includes(original.SHADOW_ONEC_PASSWORD),false);
  const fresh={...env,V2_SETTINGS:'local',SHADOW_PHONE:'+79000000012',
    SHADOW_ONEC_URL:'https://old.invalid',SHADOW_ONEC_USER:'changed',SHADOW_ONEC_PASSWORD:'changed'};
  const saved=await settings.resolve(fresh,snapshot,connect);
  assert.equal(saved.SHADOW_ONEC_PASSWORD,original.SHADOW_ONEC_PASSWORD);
  assert.equal(saved.SHADOW_PHONE,original.SHADOW_PHONE);
  assert.equal(saved.SHADOW_ONEC_URL,original.SHADOW_ONEC_URL);
  assert.equal(saved.SHADOW_ONEC_USER,original.SHADOW_ONEC_USER);
  assert.equal((await settings.resolve({...env,V2_SETTINGS:'local'},snapshot,connect)).SHADOW_PHONE,original.SHADOW_PHONE);
  assert.equal(saved.V2_SBER_PASSWORD,undefined);
  assert.equal(saved.UNRELATED_SECRET,undefined);
  const shipping={...fresh,V2_DELIVERY_ACCESS:'local'},key=randomUUID();
  await settings.resolve({...shipping,V2_DADATA_TOKEN:key},snapshot,connect);
  const protectedKey=(await db.query('SELECT body FROM v2.delivery_credentials')).rows[0].body;
  assert.equal(Buffer.from(protectedKey).includes(key),false);
  assert.equal((await settings.resolve(shipping,snapshot,connect)).V2_DADATA_TOKEN,key);
  await assert.rejects(settings.resolve(fresh,{destination:'another'},connect));
  await assert.rejects(settings.resolve({...original,SHADOW_ONEC_USER:'other'},snapshot,connect));
});
test('Prepared service cannot issue KM, call the bank, write to 1C or consume callbacks before cutover',async t=>{
  const {connect,db}=await fixture(t);
  for(const conf of [env,{...env,V2_SBER_ENABLED:'1',V2_ONEC_ENABLED:'1'},
    {...env,V2_ORDER_MODE:'live',V2_FINAL_KM:'KM-000112'},
    {...env,V2_ORDER_MODE:'live',V2_PREVIOUS_EXCHANGE:'stopped',V2_FINAL_KM:'KM-000112'}]){
    const s=await runtime.create(conf,{connect});
    const stop=s.start();
    assert.equal(s.health().importedNumber,'KM-000112');
    assert.equal(s.health().enabled,false);
    assert.equal(s.health().confirmed,false);
    assert.equal(s.health().jobs,0);
    assert.equal(s.health().payments,0);
    assert.equal(s.health().documents,0);
    await assert.rejects(s.submit({}),{public:true});
    assert.equal(await s.payment({path:'/v2/pay/'+'a'.repeat(43),post:false,send:n=>n}),404);
    await stop();
  }
  assert.equal((await db.query('SELECT count(*)::int AS n FROM v2.order_consumers')).rows[0].n,0);
  await assert.rejects(runtime.create({...env,SHADOW_SOURCE_URL:url.replace('postgres-gegq','postgres')},{connect}));
});
test('Wrong KM cannot activate an otherwise ready pair of workers',async t=>{
  const {connect,db}=await fixture(t);
  const never=()=>assert.fail('no outgoing calls');
  const s=await runtime.create({...env,V2_ORDER_MODE:'live',V2_PREVIOUS_EXCHANGE:'stopped',
    V2_FINAL_KM:'KM-000113'},{connect,onecApi:{install:require('../v2Onec.cts').install,create:()=>({ready:true,heartbeat:never,runOnce:never})},
    bankApi:{install:require('../v2Bank.cts').install,create:()=>({ready:true,tick:never})}});
  const stop=s.start();
  await stop();
  assert.equal((await ledger.status(db)).activated,false);
  assert.equal(s.health().enabled,false);
});

test('Лимиты обмена, приоритет сверки и продолжение активных платежей при отказе 1С',async t=>{
  const {db,connect}=await fixture(t);
  const conf={...env,V2_ORDER_MODE:'live',V2_PREVIOUS_EXCHANGE:'stopped',V2_FINAL_KM:'KM-000112'};
  await ledger.heartbeat(db,'onec',true);
  await ledger.heartbeat(db,'bank',true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:conf.V2_FINAL_KM});
  const ids=Array.from({length:20},(_,i)=>i+1),orders=[],paid=[],calls=[];
  let reject='',beats=0,ticks=0,next,finished;
  const timers={
    setTimeout(fn,delay){assert.equal(delay,20000);next=fn;finished();return fn},
    clearTimeout(){next=null}
  };
  const step=async fn=>{
    const done=new Promise(resolve=>{finished=resolve});
    const stop=fn();
    await done;
    return stop;
  };
  const adapters={connect,timers,onecApi:{install:require('../v2Onec.cts').install,
    create:(_,options)=>({ready:true,async heartbeat(client){
      beats++;
      if(reject==='onec')options.onDenied();
      await ledger.heartbeat(client,'onec',!reject);
      return !reject;
    },async runOnce(){
      if(orders.length===ids.length)return {state:'idle'};
      calls.push('order');orders.push(ids[orders.length]);return {state:'done'};
    }})},bankApi:{install:require('../v2Bank.cts').install,create:(_,options)=>{
      async function poll(){
        ticks++;
        if(reject==='bank'){options.onDenied();return {state:'checking'}}
        if(paid.length===ids.length)return {state:'idle'};
        calls.push('poll');paid.push(ids[paid.length]);return {state:'paid'};
      }
      return {ready:true,pollDue:poll,tick:async()=>{assert.equal(reject,'');return poll()}};
    }}};
  let service=await runtime.create(conf,adapters);
  let stop=await step(service.start);
  assert.deepEqual([calls[0],orders.length,paid.length],['poll',4,4]);
  await step(next);
  assert.deepEqual([orders.length,paid.length],[8,8]);
  await stop();
  assert.equal(next,null);
  service=await runtime.create(conf,adapters);
  stop=await step(service.start);
  await step(next);await step(next);
  assert.deepEqual(paid,ids);
  assert.deepEqual(orders,ids);
  assert.equal(service.health().oldest_seconds,0);
  paid.length=12;
  reject='onec';
  await step(next);
  assert.equal(service.health().enabled,false);
  assert.deepEqual(service.health().paused,['onec']);
  const prior=beats;
  await step(next);
  assert.equal(beats,prior);
  assert.deepEqual(paid,ids);
  reject='bank';
  await step(next);
  assert.deepEqual(service.health().paused,['onec','bank']);
  const attempted=ticks;
  await step(next);
  assert.equal(ticks,attempted);
  await stop();
});
