'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Client}=require('pg');
const {openStore}=require('../store');
const {attach}=require('../statePostgres');
async function setup(t){
  const u=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&u.pathname==='/postgres');
  const pg=async()=>{const c=new Client({connectionString:u.href});await c.connect();return c};
  const owner=await pg(),name='state_'+randomUUID().replaceAll('-','');
  await owner.query('CREATE DATABASE '+name);
  u.pathname='/'+name;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-state-'));
  const file=path.join(dir,'source.sqlite'),secret=randomBytes(32).toString('base64url');
  const db=await pg();await db.query('CREATE SCHEMA v2');
  t.after(async()=>{
    await db.end();
    await owner.query('DROP DATABASE '+name+' WITH (FORCE)');
    await owner.end();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const state={file,secret,origin:'source-a',destination:'dest'};
  const open=async(opts={})=>attach(await pg(),{...state,...opts});
  const old=openStore(file,secret);
  old.bind('source',state.origin);
  const now=Date.now();
  const record={id:'7',order:{id:7,total:45},events:[]};
  old.page([record]);old.publish({source:state.origin,readOnly:true,count:1},'before');
  old.page([{...record,events:[{type:'changed'}]}]);old.publish({source:state.origin,readOnly:true,count:1},'now');
  old.draft('7',2,{test:42});
  old.profiles.set('cart/test',{version:1,lines:[{id:99,qty:3}]});
  old.profiles.set('catalog/discounts/v1',{revision:7});
  old.saveTrial({id:'one',buyerSubject:'u5'});
  old.changes.save('7',1,2,{origin:'before'});
  const sid=randomBytes(32).toString('base64url');
  old.sessions.save(sid,{origin:'x',identity:{id:'42'},role:'owner',expires:now+3600000});
  old.profiles.set('personal/acting.owner/'+old.sessions.previewId(sid),{mock:true});
  old.close();
  return {db,open,state,sid,url:u.href};
}
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL){
  test('PostgreSQL V2 · verified initial import, single writer, commits and restore without the source volume',async t=>{
    const {db,open,state,sid}=await setup(t);
    const store=await open();
    assert.equal(store.summary.phase,'imported');
    assert.equal(store.summary.counts.shadow_profiles,3);
    assert.deepEqual(store.get(7).draft,{test:42});
    assert.equal(store.history(7).length,1);
    assert.equal(store.trial('one').buyerSubject,'u5');
    assert.equal(store.changes.get('7').version,2);
    assert.equal(store.sessions.load(sid,Date.now()).role,'owner');
    await assert.rejects(open(),/V2_STATE_BUSY/);
    store.profiles.set('cart/test',{version:2});
    store.saveTrial({id:'two',buyerSubject:'u5'});
    store.sessions.delete(sid);
    const one=store.drain();
    store.profiles.set('cart/test',{version:3});
    store.profiles.set('catalog/discounts/v1',null);
    assert.ok(store.reviseTrial({id:'one',buyerSubject:'u5',total:102},1));
    store.page([]);store.publish({readOnly:true,count:0,source:state.origin},'after');
    await Promise.all([one,store.drain()]);
    assert.equal(store.drain(),null);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_sessions')).rows[0].n,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_profiles')).rows[0].n,1);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_versions')).rows[0].n,2);
    await store.close();
    const original=openStore(state.file,state.secret);
    assert.equal(original.profiles.get('cart/test').version,1);
    original.close();
    fs.renameSync(state.file,state.file+'.retired');
    await assert.rejects(open({destination:'wrong'}),/V2_STATE_BINDING/);
    const again=await open();
    assert.equal(again.summary.phase,'restored');
    assert.equal(again.profiles.get('cart/test').version,3);
    assert.equal(again.get(7).removed,true);
    assert.deepEqual(again.customerTrials('u5').map(x=>x.id).sort(),['one','two']);
    assert.equal(again.trial('one').total,102);
    assert.equal(again.sessions.load(sid,Date.now()),null);
    await again.close();
    await db.query('UPDATE v2.state_manifest SET batch=batch-1');
    await assert.rejects(open(),/V2_STATE_BINDING/);
    await db.query('UPDATE v2.state_manifest SET batch=batch+1');
    await db.query('DELETE FROM v2.state_profiles');
    await assert.rejects(open(),/V2_STATE_INCOMPLETE/);
  });
  test('Warehouse audit and profile share COMMIT, including a rejected settings update and a missing watermark',async t=>{
    const {db,open,state}=await setup(t);
    await db.query('CREATE TABLE v2.event(note text)');
    const store=await open();
    const write=name=>store.withProfile(async db=>{
      await db.query('INSERT INTO v2.event VALUES ($1)',[name]);
      return name;
    },value=>store.profiles.set('warehouse',{value}));
    await assert.rejects(store.withProfile(async()=>{throw Error('stale')},()=>assert.fail()),/stale/);
    await Promise.all([write('first'),write('second')]);
    await store.drain();
    assert.equal(store.profiles.get('warehouse').value,'second');
    await db.query('ALTER TABLE v2.state_profiles ADD CONSTRAINT reject_changes CHECK (false) NOT VALID');
    await assert.rejects(write('third'));
    await store.close();
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.event')).rows[0].n,2);
    const check=await open();
    assert.equal(check.profiles.get('warehouse').value,'second');
    await check.close();
    fs.renameSync(state.file+'.pg-v1',state.file+'.unmounted');
    await assert.rejects(open(),/V2_STATE_BINDING/);
  });
  test('Проверочные логины и сессии учитываются при старте только общими числами',async t=>{
    const {open}=await setup(t);
    const store=await open();
    store.profiles.set('manager',{hash:'test'});
    store.profiles.set('owner',{hash:null});
    store.profiles.set('history/access/42',{hash:'test'});
    for(const id of ['shadow.manager','customer.42']){
      store.sessions.save(randomBytes(32).toString('base64url'),{identity:{id},role:id==='shadow.manager'?'manager':'owner',
        expires:Date.now()+3600000});
    }
    await store.close();
    const next=await open();
    assert.deepEqual(next.summary.review,{roleKeys:1,customerKeys:1,roleSessions:1,customerSessions:1});
    assert.doesNotMatch(JSON.stringify(next.summary),/shadow\.manager|customer\.42/);
    await next.close();
  });
  test('The bounded reader pool preserves read-only isolation and discards failed transactions',async t=>{
    const {url}=await setup(t);
    const {enableReadPool,readOnly}=require('../source');
    const close=enableReadPool(url);
    try{
      const read=work=>readOnly(url,undefined,work);
      const inspect=async db=>(await db.query("SELECT pg_backend_pid() pid, current_setting('transaction_read_only') ro")).rows[0];
      const first=await read(inspect);
      assert.equal(first.ro,'on');
      assert.deepEqual(await read(inspect),first);
      await assert.rejects(read(db=>db.query('CREATE TABLE v2.forbidden(id int)')),/source_read/);
      assert.notEqual((await read(inspect)).pid,first.pid);
      const parallel=await Promise.all(Array.from({length:24},()=>read(inspect)));
      assert.ok(new Set(parallel.map(r=>r.pid)).size<=6);
      assert.ok(parallel.every(r=>r.ro==='on'));
    }finally{await close()}
  });
  test('PostgreSQL V2 · wrong key, wrong source and failed commit never authorize a partial restore',async t=>{
    const {db,open}=await setup(t);
    await assert.rejects(open({secret:randomBytes(32).toString('base64url')}),/V2_STATE_SOURCE/);
    await assert.rejects(open({origin:'invalid'}),/V2_STATE_SOURCE/);
    assert.equal((await db.query("SELECT to_regclass('v2.state_manifest') AS t")).rows[0].t,null);
    let fatal=0;
    const store=await open({onFatal:()=>fatal++});
    await db.query('ALTER TABLE v2.state_profiles ADD CONSTRAINT prevent_update CHECK (false) NOT VALID');
    store.saveTrial({id:'two',buyerSubject:'u5'});
    store.profiles.set('cart/test',{version:2});
    await assert.rejects(store.drain());
    assert.equal(store.available(),false);
    assert.equal(fatal,1);
    assert.equal((await db.query('SELECT count(*)::int n FROM v2.state_trials')).rows[0].n,1);
    await store.close();
    const next=await open();
    assert.equal(next.profiles.get('cart/test').version,1);
    await next.close();
  });
}


test('Повтор с той же ревизией корзины и без цены возвращает только свой принятый заказ',t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const save=require('../priceOrders').save;
  const input={key:randomUUID(),actor:{id:5},customer:{id:5,phone:'+79000000005',name:'Клиент'},
    record:{details:{kind:'owner'},items:[{id:31,unit:null,qty:1}]}};
  const first=save(store,input);
  assert.deepEqual(save(store,input),first);
  assert.throws(()=>save(store,{...input,actor:{id:6}}));
  assert.throws(()=>save(store,{...input,customer:{...input.customer,id:8}}));
  assert.throws(()=>save(store,{...input,record:{...input.record,items:[{id:31,unit:null,qty:2}]}}));
  assert.equal(store.trials().length,1);
});
