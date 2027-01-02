'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Client}=require('pg');
const source=require('../source.cts');
const ledger=require('../v2Ledger.cts');
const {copyOnce}=require('../v2Import.cts');
const {tables}=require('../v2Tables.cts');
const {compile,customerOrder}=require('../history.cts');
const {project}=require('../staffOrder.mts');

if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Сверка выданных до переключения ссылок и отображение оплаты',async t=>{
  const u=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(u.protocol==='postgres:'&&u.hostname==='127.0.0.1'&&u.pathname==='/postgres'&&!u.search&&!u.hash);
  assert.notEqual(process.env.CUTOVER_RUN,'links');
  const {reconcile}=await import('../checks/legacyPayments.mts');
  const setup=new Client({connectionString:u.href}),clients=[],names=[];
  await setup.connect();
  t.after(async()=>{
    for(const db of clients)await db.end();
    for(const name of names)await setup.query('DROP DATABASE '+name+' WITH (FORCE)');
    await setup.end();
  });
  async function create(){
    const name='ll_links_'+randomBytes(10).toString('hex');
    await setup.query('CREATE DATABASE '+name);
    names.push(name);
    u.pathname='/'+name;
    const db=new Client({connectionString:u.href});
    await db.connect();
    clients.push(db);
    return [db,u.href];
  }
  const [src,from]=await create(),[dst,to]=await create();
  await require('../../src/db').applySchema(src,true);
  await src.query(`INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000000001','A','!','private');
    INSERT INTO products(brand,name,price,sku,onec_units,search_doc) VALUES ('B','C',700,'K-11',6,to_tsvector('simple','sample'));
    INSERT INTO orders(user_id,items,address,total,manager_note,status,details)
      SELECT 1,'[]','X',100,'','confirmed','{"payment":"online","method":"pickup"}' FROM generate_series(1,3);
    INSERT INTO ut_orders(order_id,state,job) SELECT id,'synced',jsonb_build_object('ref',gen_random_uuid()) FROM orders;
    INSERT INTO order_payment_links(order_id,code,bank_id,bank_number,bank_state,bank_checked_at,expires_at,
        managed,ut_ref,edit_revision,amount_kopecks,total_kopecks,form_url,actor)
      SELECT order_id,'private'||order_id,gen_random_uuid(),'operation'||order_id,'pending',now(),now()+interval '1 hour',
        order_id<>3,(job->>'ref')::uuid,0,10000,10000,'https://private/secret',1 FROM ut_orders;
    INSERT INTO order_payment_pages(order_id,code,ut_ref) SELECT order_id,code,ut_ref FROM order_payment_links;
    INSERT INTO order_payment_checks(order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      SELECT order_id,bank_id,bank_number,edit_revision,amount_kopecks,bank_state FROM order_payment_links`);
  await copyOnce(dst,{origin:source.sourceId(from),destination:source.sourceId(to),tables,install:ledger.install,
    read:work=>source.readOnly(from,undefined,work)});
  const sync=()=>reconcile(dst,from,to);
  const inspect=async()=>{
    const rows=[];
    await source.scan(to,page=>rows.push(...page),{independent:true});
    const idx=compile({customers:[],orders:[],contacts:[],managers:[]},{profiles:new Map(),currentOrders:()=>rows});
    return idx.visible.map(e=>[e.row.order.id,project(e).pay,customerOrder(e,null).pay]).sort();
  };
  await assert.rejects(sync(),/activation/);
  await ledger.heartbeat(dst,'bank',true);
  await ledger.heartbeat(dst,'onec',true);
  await ledger.activate(dst,{confirmedStopped:true,finalNumber:'KM-000003'});
  await assert.rejects(reconcile(dst,to,from),/binding/);
  const before=async()=>JSON.stringify((await dst.query('SELECT * FROM public.orders ORDER BY id')).rows);
  const initial=await before();
  assert.deepEqual(await sync(),{pending:2,closed:0,paid:0,review:0});
  assert.deepEqual((await inspect())[0],[1,'Ожидается','Ожидается']);
  // An accounting settlement on the old order can outlive its original
  // summary. The acquiring attempt is still open and has no capture.
  const page=async id=>(await dst.query('SELECT settled_revision AS r FROM public.order_payment_pages WHERE order_id=$1',[id])).rows[0].r;
  await src.query(`UPDATE order_payment_checks SET state='review' WHERE order_id=2;
    UPDATE order_payment_pages SET settled_revision=0 WHERE order_id=2;
    UPDATE order_payment_links SET bank_checked_at=now() WHERE order_id=2`);
  assert.deepEqual(await sync(),{pending:2,closed:0,paid:0,review:0});
  assert.equal(await page(2),null);
  assert.deepEqual((await inspect())[1],[2,'Ожидается','Ожидается']);
  await src.query('UPDATE order_payment_pages SET settled_revision=1 WHERE order_id=2');
  await assert.rejects(sync(),/conflict/);
  await src.query(`UPDATE order_payment_links SET bank_state='paid',paid_at=now(),closed_at=now(),bank_checked_at=now();
    UPDATE order_payment_checks SET state='paid';
    UPDATE order_payment_pages SET settled_revision=0;
    UPDATE order_payment_links SET amount_kopecks=9999 WHERE order_id=2`);
  await assert.rejects(sync(),/conflict/);
  await src.query(`UPDATE order_payment_links SET amount_kopecks=10000,bank_checked_at=now()-interval '1 hour' WHERE order_id=2`);
  await assert.rejects(sync(),/conflict/);
  assert.equal((await dst.query("SELECT count(*) AS n FROM public.order_payment_links WHERE bank_state='paid'")).rows[0].n,'0');
  await src.query(`UPDATE order_payment_links SET bank_state='pending',closed_at=NULL,paid_at=NULL,bank_checked_at=now() WHERE order_id=2;
    UPDATE order_payment_checks SET state='review' WHERE order_id=2`);
  assert.deepEqual(await sync(),{pending:1,closed:1,paid:1,review:0});
  assert.equal(await page(2),null);
  assert.deepEqual((await inspect())[0],[1,'Оплачен','Оплачен']);
  assert.deepEqual(await sync(),{pending:1,closed:0,paid:0,review:0});
  await src.query(`UPDATE order_payment_links SET bank_state='expired',closed_at=now(),bank_checked_at=now() WHERE order_id=2;
    UPDATE order_payment_checks SET state='expired' WHERE order_id=2`);
  assert.deepEqual(await sync(),{pending:0,closed:1,paid:0,review:0});
  assert.equal(await page(2),null);
  assert.deepEqual(await inspect(),[[1,'Оплачен','Оплачен'],[2,'Срок оплаты истёк','Срок оплаты истёк'],[3,'Ожидается','Ожидается']]);
  // The full bank capture settles the customer-facing balance immediately.
  // Changes in the accounting ledger do not change a confirmed acquiring payment.
  await dst.query(`INSERT INTO public.ut_payment_snapshots(ref,state,total,paid,due,closed,stale,source_version,checked_at,next_check)
    SELECT ut_ref,'unpaid',10000,0,10000,false,false,'s:1:confirmed:0',now(),now()+interval '5 minutes'
      FROM public.order_payment_links WHERE order_id=1`);
  assert.deepEqual((await inspect())[0],[1,'Оплачен','Оплачен']);
  assert.equal((await dst.query('SELECT due FROM public.ut_payment_snapshots')).rows[0].due,'10000');
  await dst.query("UPDATE public.ut_payment_snapshots SET state='partial',paid=5,due=9995");
  assert.deepEqual((await inspect())[0],[1,'Оплачен','Оплачен']);
  await dst.query("UPDATE public.ut_payment_snapshots SET state='paid',paid=10000,due=0");
  assert.deepEqual((await inspect())[0],[1,'Оплачен','Оплачен']);
  assert.equal(await before(),initial);
  assert.equal((await dst.query('SELECT count(*) AS n FROM v2.queue')).rows[0].n,'0');
  assert.equal(await page(1),0);
  const guard=t.mock.method(source,'readOnly',()=>assert.fail('Unexpected source connection'));
  assert.deepEqual(await sync(),{pending:0,closed:0,paid:0,review:0});
  assert.equal(guard.mock.callCount(),0);
});
