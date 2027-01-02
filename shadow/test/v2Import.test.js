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
    await t.test('Дозагрузка V1 сохраняет изменения V2, не удаляет данные и не повторяет запись',async()=>{
      const {apply}=require('../v2Delta.cts');
      const [db,url]=await create();
      const binding={origin:sourceId(from),destination:sourceId(url)};
      const start=async()=>{
        await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await db.query('BEGIN');
      };
      const done=async()=>{
        await src.query('ROLLBACK');
        await db.query('ROLLBACK');
      };
      await src.query(`INSERT INTO order_payment_links(order_id,actor,code,bank_number,edit_revision,amount_kopecks,expires_at,form_url)
          VALUES (1,1,'private','KM-000001',0,100,now(),'https://secret.invalid');
        INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
          VALUES(1,gen_random_uuid(),'001',now(),true,'Закрыт',10,'RUB',ARRAY['+79000000001'],'{}')`);
      await db.query("SET search_path=pg_catalog");
      await copyOnce(db,{...input,...binding});
      await db.query(`ALTER TABLE public.orders DROP COLUMN payment_choice;
        UPDATE public.users SET name='Оставить';
        INSERT INTO public.settings(key,value) VALUES('custom','Оставить')`);
      await src.query(`INSERT INTO orders(user_id,items,address,total,payment_choice)
          VALUES(1,'[]','Новая, 3',25,'{"token":"private"}');
        UPDATE orders SET comment='Изменён' WHERE id=2;
        INSERT INTO order_events(order_id,actor,status) VALUES(1,1,'confirmed');
        INSERT INTO ut_orders(order_id,state,job) VALUES(1,'queued','{"number":"1","secret":"private"}');
        UPDATE order_payment_links SET closed_at=clock_timestamp() WHERE order_id=1;
        INSERT INTO order_payment_pages(order_id,code,ut_ref) VALUES(1,'private',gen_random_uuid());
        UPDATE archive_orders SET posted=false WHERE id=1;
        INSERT INTO onec_series(id,label,expiry) VALUES(gen_random_uuid(),'A',current_date);
        INSERT INTO onec_series_stock(item,variant,warehouse,lots,checked_at)
          VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'{}',now());`);
      // Failures roll back the entire delta even if the caller keeps its
      // outer transaction open to inspect previous work.
      const blocked=async(sql,reason)=>{
        await start();
        await db.query(sql);
        await assert.rejects(apply(src,db,binding),reason);
        assert.equal((await db.query('SELECT count(*) AS n FROM public.ut_orders')).rows[0].n,'0');
        assert.equal((await db.query("SELECT 1 FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_choice' AND NOT attisdropped")).rowCount,0);
        await done();
      };
      await assert.rejects(apply(src,db,binding),/guard/);
      await db.query('BEGIN');
      await assert.rejects(apply(src,db,binding),/guard/);
      await db.query('ROLLBACK');
      await start();
      await assert.rejects(apply(src,db,{...binding,origin:'0'.repeat(64)}),/guard/);
      await done();
      await blocked("UPDATE public.users SET phone='+79000000002'",/buyers/);
      await blocked("INSERT INTO public.orders(id) VALUES(555)",/merge.orders/);
      await blocked("UPDATE public.orders SET user_id=77 WHERE id=1",/merge.orders/);
      await blocked("UPDATE public.archive_orders SET ref=gen_random_uuid()",/merge.archive_orders/);
      await blocked("UPDATE public.order_payment_links SET order_id=2",/merge.order_payment_links/);
      await blocked("INSERT INTO public.order_payment_links SELECT * FROM public.order_payment_links",/merge.order_payment_links/);
      await blocked("INSERT INTO public.onec_series_stock(item,variant,warehouse) VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid())",/merge.onec_series_stock/);
      await blocked("UPDATE v2.order_cutover SET imported_through=203,last_id=203,confirmed_at=now()",/guard/);
      await blocked(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
        acting,user_id,kind,items,details,goods_cents,total_cents)
        VALUES(204,'KM-000204',gen_random_uuid(),repeat('0',64),'shop',1,'breeder',false,1,'breeder','[{}]','{}',100,100)`,/guard/);
      await src.query(`INSERT INTO users(id,name,phone,password_hash,referral_code,role,desk_guest,source)
         VALUES(1001,'Гость','79000000010','!','guest','breeder',true,'manager');
         UPDATE orders SET user_id=1001 WHERE id=204`);
      await db.query(`INSERT INTO public.users(id,name,phone,password_hash,role,desk_guest,source,is_admin)
         VALUES(1101,'Гость','79000000010','!','breeder',true,'manager',false)`);
      binding.guestIds=new Map([[1001,1101]]);
      await blocked("UPDATE public.users SET phone='79000000011' WHERE id=1101",/buyers/);
      await blocked("UPDATE public.users SET desk_guest=false WHERE id=1101",/buyers/);
      await src.query(`INSERT INTO products(brand,name,price,sku,onec_units,search_doc)
          SELECT 'Brand','Item',123.45,'L-'||n,6,to_tsvector('simple','sample')
          FROM generate_series(1,11000) n;`);
      await start();
      const result=await apply(src,db,binding);
      assert.equal(result.lastKM,'KM-000204');
      assert.deepEqual(result.tables.orders,{count:204,inserted:1,updated:1,addedColumns:['payment_choice']});
      assert.equal(result.tables.products.inserted,11000);
      assert.equal(result.tables.order_payment_links.updated,1);
      assert.equal(result.tables.order_payment_pages.inserted,1);
      assert.equal(result.tables.archive_orders.updated,1);
      assert.doesNotMatch(JSON.stringify(result),/secret|private|79000000001/);
      await db.query('COMMIT');
      await src.query('ROLLBACK');
      await start();
      const again=await apply(src,db,binding);
      for(const changes of Object.values(again.tables)){
        assert.equal(changes.inserted+changes.updated,0);
        assert.deepEqual(changes.addedColumns,[]);
      }
      assert.equal((await db.query("SELECT name FROM public.users WHERE id=1")).rows[0].name,'Оставить');
      assert.equal((await db.query("SELECT value FROM public.settings WHERE key='custom'")).rows[0].value,'Оставить');
      assert.deepEqual((await db.query("SELECT payment_choice,user_id FROM public.orders WHERE id=204")).rows[0],
        {payment_choice:true,user_id:1101});
      assert.equal((await src.query("SELECT user_id FROM public.orders WHERE id=204")).rows[0].user_id,1001);
      assert.deepEqual((await db.query("SELECT job FROM public.ut_orders")).rows[0].job,{number:'1'});
      assert.equal((await db.query('SELECT count(*) AS n FROM v2.queue')).rows[0].n,'0');
      assert.equal((await ledger.status(db)).activated,false);
      await done();
    });
  }finally{
    for(const db of clients)await db.end();
    for(const name of names)await setup.query('DROP DATABASE '+name);
    await setup.end();
  }
});
