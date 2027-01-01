'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Client}=require('pg');
const {sourceId,readOnly,scan,readCatalog}=require('../source.cts');
const {copyOnce}=require('../v2Import.cts');
const {mode}=require('../v2Database.cts');
const ledger=require('../v2Ledger.cts');
const {tables}=require('../v2Tables.cts');
const initial='postgres://u:p@postgres.railway.internal/railway';
const target='postgresql://u:p@postgres-gegq.railway.internal:5432/ligalap_v2';
test('Import requires the isolated private database, standalone service never falls back to V1',()=>{
  const conf={SHADOW_MODE:'mirror',SHADOW_SOURCE_URL:initial,SHADOW_LIVE_URL:target,SHADOW_IMPORT:'once'};
  assert.equal(mode(conf),'copy');
  assert.equal(mode({...conf,SHADOW_SOURCE_URL:target,SHADOW_IMPORT:'off'}),'v2');
  for(const mod of [{SHADOW_LIVE_URL:initial},{SHADOW_MODE:'training'},{SHADOW_IMPORT:'off'},
    {SHADOW_SOURCE_URL:target},{SHADOW_LIVE_URL:target+'?host=postgres.railway.internal'},
    {SHADOW_LIVE_URL:target.replace('ligalap_v2','railway')},{SHADOW_LIVE_URL:target.replace('5432','5433')}]){
    assert.throws(()=>mode({...conf,...mod}));
  }
});
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('V2 full schema import is transactional, lossless and single-use',async()=>{
  const u=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(u.protocol==='postgres:'&&u.hostname==='127.0.0.1'&&u.pathname==='/postgres'&&!u.search&&!u.hash);
  const setup=new Client({connectionString:u.href}),clients=[],names=[];
  await setup.connect();
  async function create(){
    const name='ll_import_'+randomBytes(10).toString('hex');
    await setup.query('CREATE DATABASE '+name);
    names.push(name);
    u.pathname='/'+name;
    const db=new Client({connectionString:u.href});
    await db.connect();
    clients.push(db);
    return [db,u.href];
  }
  try{
    const [src,from]=await create(),[dst,to]=await create();
    await require('../../src/db').applySchema(src,true);
    await src.query(`INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000000001','Имя','!','private');
      INSERT INTO products(brand,name,price,sku,onec_units,search_doc) VALUES ('B','C',700,'K-11',6,to_tsvector('simple','sample'));
      INSERT INTO orders(user_id,items,address,total,manager_note,status)
        SELECT 1,'[{"name":"Товар","qty":1,"price":500.45,"token":"private"}]'::jsonb,
          'Новая, 2','500.45','Доставка /pay#private','new' FROM generate_series(1,202);
      INSERT INTO order_events(order_id,actor,status) VALUES(100,1,'new')`);
    await dst.query("SET search_path=pg_catalog");
    const input={origin:sourceId(from),destination:sourceId(to),read:work=>readOnly(from,null,work),tables,install:ledger.install};
    await assert.rejects(copyOnce(dst,{...input,install:()=>{throw Error('simulate')}}),/simulate/);
    assert.equal((await dst.query("SELECT to_regclass('public.orders') AS x")).rows[0].x,null);
    const result=await copyOnce(dst,input);
    assert.equal(result.counts.orders,202);
    assert.equal((await scan(to,()=>{},{audit:{}})).count,202);
    await readCatalog(to,{search:true});
    await require('../historySource.cts').readHistory(work=>readOnly(to,null,work));
    const {rows:[stored]}=await dst.query('SELECT * FROM public.orders LIMIT 1');
    assert.doesNotMatch(JSON.stringify(stored),/private/);
    assert.equal(Number(stored.total),500.45);
    assert.equal((await ledger.status(dst)).enabled,false);
    assert.equal((await copyOnce(dst,{...input,read:assert.fail})).skipped,true);
    await assert.rejects(copyOnce(dst,{...input,origin:'x'.repeat(64)}),/binding/);
    assert.equal((await src.query('SELECT items FROM orders LIMIT 1')).rows[0].items[0].token,'private');
  }finally{
    for(const db of clients)await db.end();
    for(const name of names)await setup.query('DROP DATABASE '+name);
    await setup.end();
  }
});
