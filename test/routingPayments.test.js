'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {Client} = require('pg');
const {service} = require('../src/payments/orderLinks');
const {callback} = require('../src/payments/managedLinks');
const {registration} = require('../src/payments/sberRegistration');

// Disposable session-local tables only. No schema bootstrap or real bank.
test('Сверка ранее выданных ссылок после callback без возврата клиента',async t=>{
  const url=new URL(process.env.TEST_DATABASE_URL);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.protocol,'postgres:');
  assert.equal(url.pathname,'/postgres');
  assert.equal(url.search,'');
  const db=new Client({connectionString:url.href});
  await db.connect();
  t.after(()=>db.end());
  await db.query(`
    SET search_path=pg_temp;
    CREATE TEMP TABLE orders(id int primary key,user_id int,details jsonb,status text,total int,points_used int,edit_revision int);
    CREATE TEMP TABLE users(id int,email text);
    CREATE TEMP TABLE ut_orders(order_id int,state text,job jsonb,observed_version text,error text,updated_at timestamptz);
    CREATE TEMP TABLE ut_payment_snapshots(ref uuid,state text,total int,paid int,due int,checked_at timestamptz,
      stale bool,next_check timestamptz,closed bool);
    CREATE TEMP TABLE ut_payment_sync(singleton boolean,last_scan timestamptz);
    CREATE TEMP TABLE order_payment_links(code text primary key,order_id int,managed bool default true,
      refused bool default false,bank_number text,bank_id uuid,bank_state text default 'pending',closed_at timestamptz,
      amount_kopecks bigint default 2300,credit_kopecks bigint default 0,total_kopecks bigint default 2300,
      next_check timestamptz default now(),created_at timestamptz default now(),bank_checked_at timestamptz,
      paid_at timestamptz,refunded_kopecks bigint,form_url text,ut_ref uuid,invalidated_at timestamptz);
    CREATE TEMP TABLE order_payment_pages(order_id int primary key,code text,by_number bool,ut_ref uuid,ut_paid bigint,
      ut_total bigint,ut_checked_at timestamptz,ut_ambiguous bool,settled_revision int);
    CREATE TEMP TABLE order_payment_sms(code text,accepted boolean,requested_at timestamptz);
    CREATE TEMP TABLE order_payment_checks(order_id int primary key,bank_id uuid,bank_number text,edit_revision int,
      amount_kopecks bigint,state text,checked_at timestamptz default now());
    CREATE TEMP TABLE order_events(order_id int,actor_name text,from_status text,status text,note text,source text);
    INSERT INTO orders SELECT id,1,'{"payment":"online"}','confirmed',23,0,0 FROM generate_series(1,6) id;
    INSERT INTO ut_orders(order_id,state,job) SELECT id,'synced',jsonb_build_object('ref',gen_random_uuid()) FROM orders;
    INSERT INTO order_payment_links(code,order_id,bank_number,bank_id,ut_ref,form_url)
      SELECT 'link-'||order_id,order_id,order_id::text,gen_random_uuid(),(job->>'ref')::uuid,'form' FROM ut_orders;
    INSERT INTO order_payment_pages(order_id,code,ut_ref) SELECT order_id,code,ut_ref FROM order_payment_links;
    UPDATE order_payment_links SET next_check=now()+interval '1 hour' WHERE order_id=1;
    UPDATE order_payment_links SET bank_id=NULL WHERE order_id=3;
    UPDATE order_payment_links SET closed_at=now(),bank_state='paid' WHERE order_id=4;
    UPDATE order_payment_links SET refused=true WHERE order_id=5;
    UPDATE order_payment_links SET managed=false WHERE order_id=6;
  `);
  const env={PUBLIC_URL:'https://www.ligalap.ru',SESSION_SECRET:randomUUID(),SBER_ORDER_LINKS:'1',
    SBER_ORDER_RETRY:'blocked',SBER_PROD_USERNAME:'test',SBER_PROD_PASSWORD:'test'};
  const calls=[];
  let failure=true;
  const bank={async call(op,{orderId}){
    calls.push(op);
    const {rows:[row]}=await db.query('SELECT bank_number FROM order_payment_links WHERE bank_id=$1',[orderId]);
    if(row.bank_number==='2' && failure) throw Error('timeout');
    return {errorCode:'0',orderId,orderNumber:row.bank_number,currency:'643',amount:2300,
      orderStatus:2,actionCode:0,paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:2300,refundedAmount:0}};
  }};
  const tx=async fn=>{
    await db.query('BEGIN');
    try {const result=await fn(db);await db.query('COMMIT');return result}
    catch(e){await db.query('ROLLBACK');throw e}
  };
  let unrelated=0;
  const no=()=>{unrelated++;throw Error('unexpected')};
  const payments=service({env,bank,db,tx,existingOnly:true,notify:no,send:no,verify:no,readPayments:no});
  assert.equal(payments.execute,undefined);
  const before=(await db.query('SELECT * FROM orders ORDER BY id')).rows;
  const token=registration({bank_number:'1',amount_kopecks:2300,code:'x'.repeat(22),
    expires_at:new Date(Date.now()+900000)},env).dynamicCallbackUrl.split('/').at(-1);
  assert.equal(await callback(token+'x',db,env),false);
  await payments.tick();
  assert.equal(calls.length,1);
  assert.equal(await callback(token,db,env),true);
  await payments.tick();
  const paid=async()=> (await db.query("SELECT order_id FROM order_payment_checks WHERE state='paid' ORDER BY order_id")).rows.map(r=>r.order_id);
  assert.deepEqual(await paid(),[1]);
  failure=false;
  await payments.tick();
  assert.equal(calls.length,2);
  await db.query('UPDATE order_payment_links SET next_check=now() WHERE order_id=2');
  await payments.tick();
  assert.deepEqual(await paid(),[1,2]);
  await callback(token,db,env);
  await payments.tick();
  assert.deepEqual(calls,Array(3).fill('getOrderStatusExtended'));
  assert.equal(unrelated,0);
  assert.deepEqual((await db.query('SELECT * FROM orders ORDER BY id')).rows,before);
  assert.equal((await db.query('SELECT count(*)::int n FROM order_events')).rows[0].n,2);
});
