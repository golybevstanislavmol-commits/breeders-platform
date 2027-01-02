'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Client}=require('pg');
const {spawnSync}=require('node:child_process');
const {compare}=require('../v2Compare.cts');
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
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('V2 full schema import is transactional, lossless and single-use',async t=>{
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
    await t.test('Сверка проекций читает обе БД без повторного импорта и считает изменения по ключам',async()=>{
      const env={NODE_ENV:'test',V1_COMPARE_URL:from,V2_COMPARE_URL:to};
      const cli=options=>spawnSync(process.execPath,[require.resolve('../checks/compareSnapshot.mts')],
        {env:options,encoding:'utf8'});
      const initial=cli(env);
      assert.equal(initial.status,0,initial.stderr);
      const report=JSON.parse(initial.stdout);
      assert.equal(report.readOnly,true);
      assert.equal(report.same,true);
      assert.equal(report.numberMatches,true);
      assert.equal(report.v1.lastKM,'KM-000202');
      assert.equal(report.tables.orders.equal,202);
      await src.query(`UPDATE orders SET total=700 WHERE id=2;
        UPDATE orders SET total=900,status='confirmed' WHERE id=2;
        UPDATE orders SET items=jsonb_set(items,'{0,token}','"other-secret"') WHERE id=3;
        INSERT INTO orders(user_id,items,address,total) VALUES(1,'[]','Закрытый адрес',100);
        INSERT INTO archive_exclusions(digest,removed_at)
          VALUES('a','2026-04-03'),('b','2026-04-03');`);
      await dst.query(`UPDATE public.orders SET total=800 WHERE id=2;
        INSERT INTO public.orders SELECT * FROM public.orders WHERE id=1;
        INSERT INTO public.archive_exclusions(removed_at) VALUES('2026-04-03');
        ALTER TABLE public.litters RENAME TO absent_litters;`);
      const result=cli(env);
      assert.equal(result.status,2,result.stderr);
      assert.doesNotMatch(result.stdout+result.stderr,/private|секрет|other-secret|Закрытый|Имя|79000000001|postgres:|localhost/);
      const diff=JSON.parse(result.stdout);
      assert.equal(diff.same,false);
      assert.equal(diff.numberMatches,false);
      assert.equal(diff.v1.lastKM,'KM-000203');
      assert.equal(diff.v2.lastKM,'KM-000202');
      assert.equal(diff.v1.statuses.confirmed,1);
      assert.deepEqual(diff.tables.orders,
        {method:'key',schemaChanged:false,sourceOnly:1,targetOnly:1,changed:1,equal:201});
      assert.deepEqual(diff.tables.archive_exclusions,
        {method:'multiset',schemaChanged:false,sourceOnly:1,targetOnly:0,changed:0,equal:1});
      assert.equal(diff.tables.litters.schemaChanged,true);
      assert.equal((await dst.query('SELECT total FROM public.orders WHERE id=2')).rows[0].total,'800');
      assert.equal((await src.query('SELECT total FROM orders WHERE id=2')).rows[0].total,'900.00');
      assert.equal((await ledger.status(dst)).activated,false);
      await assert.rejects(compare({...env,V1_COMPARE_URL:to}),/binding/);
      await dst.query("UPDATE v2.snapshot SET origin=repeat('0',64)");
      const failed=cli(env);
      assert.equal(failed.status,1);
      assert.equal(failed.stdout,'');
      assert.doesNotMatch(failed.stderr,/ll_import_|postgres:|127[.]0[.]0[.]1/);
    });
  }finally{
    for(const db of clients)await db.end();
    for(const name of names)await setup.query('DROP DATABASE '+name);
    await setup.end();
  }
});
