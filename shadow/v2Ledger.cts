'use strict';
import type { Db, Target } from './v2Types.cts';
type Cutover={
  confirmed_at:Date|null;imported_through:number|null;last_id:number|null;
  imported:number|null;linked:number|null;highest:number|null;ready:boolean;
};
type Activation={confirmedStopped?:boolean;finalNumber?:string|undefined};


// One dedicated client from the V2 database. No connection setup, legacy
// writers, heartbeat timers, HTTP routes or network transports in this module.
const number=(id:number)=>'KM-'+String(id).padStart(6,'0');
const positive=(n:number)=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const check=(ok:unknown,message:string)=>{if(!ok)throw Object.assign(Error(message),{public:true})};
const {single}:import('./v2Sql.cts').Module=require('./v2Sql.cts');
// Avoid interleaved BEGINs if the caller shares a client. The singleton
// row lock below provides exclusion *across* clients and service replicas.
const pending=new WeakMap<Db,Promise<unknown>>();
async function transaction<T>(db:Db,fn:()=>Promise<T>){
  const last=pending.get(db)||Promise.resolve();
  const next=last.catch(()=>{}).then(async()=>{
    await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    try{
      await db.query("SET LOCAL search_path=pg_catalog");
      const result=await fn();
      await db.query('COMMIT');
      return result;
    }catch(e){
      await db.query('ROLLBACK');
      throw e;
    }
  });
  pending.set(db,next);
  try{return await next}finally{if(pending.get(db)===next)pending.delete(db)}
}

async function install(db:Db){
  // The importer creates v2 on the separate target before calling us.
  // Never reset the high-water mark, including during rolling deployments.
  await db.query(`
    CREATE TABLE IF NOT EXISTS v2.order_cutover (
      singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
      confirmed_at timestamptz,
      imported_through integer,
      last_id integer,
      CHECK ((confirmed_at IS NULL AND imported_through IS NULL AND last_id IS NULL)
        OR (confirmed_at IS NOT NULL AND imported_through IS NOT NULL AND imported_through>0
          AND last_id IS NOT NULL AND last_id>=imported_through))
    );
    INSERT INTO v2.order_cutover(singleton) VALUES(true) ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS v2.order_consumers (
      target text PRIMARY KEY CHECK(target IN ('onec','bank')),
      ready boolean NOT NULL,
      checked_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS v2.orders (
      id integer PRIMARY KEY CHECK(id>0),
      number text UNIQUE NOT NULL CHECK(number='KM-'||lpad(id::text,greatest(length(id::text),6),'0')),
      checkout_key uuid UNIQUE NOT NULL,
      request_hash text NOT NULL CHECK(length(request_hash)=64),
      channel text NOT NULL CHECK(channel IN ('desk','shop')),
      actor_id integer NOT NULL CHECK(actor_id>0),
      actor_role text NOT NULL CHECK(actor_role IN ('admin','lead','manager','breeder','owner')),
      acting boolean NOT NULL,
      user_id integer NOT NULL CHECK(user_id>0),
      kind text NOT NULL CHECK(kind IN ('breeder','owner')),
      items jsonb NOT NULL CHECK(jsonb_typeof(items)='array' AND jsonb_array_length(items)>0),
      details jsonb NOT NULL CHECK(jsonb_typeof(details)='object'),
      goods_cents bigint NOT NULL CHECK(goods_cents>0),
      fee_cents bigint CHECK(fee_cents>=0),
      total_cents bigint NOT NULL CHECK(total_cents=goods_cents+coalesce(fee_cents,0) AND total_cents<100000000000000),
      status text NOT NULL DEFAULT 'new',
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX IF NOT EXISTS v2_orders_buyer ON v2.orders(user_id,id DESC);
    CREATE TABLE IF NOT EXISTS v2.queue (
      order_id integer NOT NULL REFERENCES v2.orders(id),
      target text NOT NULL CHECK(target IN ('onec','bank')),
      job_key text UNIQUE NOT NULL,
      state text NOT NULL CHECK(state IN ('queued','held','processing','review','done','cancelled')),
      reason text,
      attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
      due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(order_id,target)
    );
    CREATE INDEX IF NOT EXISTS v2_dispatch_due ON v2.queue(target,due_at,order_id) WHERE state='queued'
  `);
  await installChanges(db);
}

// Version 1 is the original checkout. Do not alter the shape of existing
// order rows: it is part of the fingerprint of already issued bank links.
async function installChanges(db:Db){
  await db.query(`ALTER TABLE v2.queue
    ADD COLUMN IF NOT EXISTS revision_due_at timestamptz,
    ADD COLUMN IF NOT EXISTS warehouse_clear boolean,
    ADD COLUMN IF NOT EXISTS edit_request jsonb`);
  await require('./clientIntake.cts').install(db);
  await require('./staffTasks.cts').install(db);
  await require('./registrationSms.cts').install(db);
  await require('./smsAccess.cts').install(db);
  await db.query(`CREATE TABLE IF NOT EXISTS v2.order_confirmations (
    order_id integer PRIMARY KEY REFERENCES v2.orders(id),
    request_hash text NOT NULL CHECK(length(request_hash)=64),
    actor_id integer NOT NULL CHECK(actor_id>0),
    actor_role text NOT NULL CHECK(actor_role IN ('admin','lead','manager')),
    acting boolean NOT NULL,
    employee_id integer CHECK(employee_id>0),
    confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`);
  await db.query(`CREATE TABLE IF NOT EXISTS v2.order_changes (
    order_id integer NOT NULL REFERENCES v2.orders(id),
    version integer NOT NULL CHECK(version>1),
    before_hash text NOT NULL CHECK(length(before_hash)=64),
    after_hash text NOT NULL CHECK(length(after_hash)=64),
    before_cents bigint NOT NULL CHECK(before_cents>0),
    after_cents bigint NOT NULL CHECK(after_cents>0),
    actor_id integer NOT NULL CHECK(actor_id>0),
    actor_name text NOT NULL,
    actor_role text NOT NULL CHECK(actor_role IN ('admin','lead','manager')),
    acting boolean NOT NULL,
    label text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(order_id,version)
  )`);
}

// Internal worker hook only. A deployment flag or restarting the web process
// is not a signal of readiness. Consumers must renew their own heartbeat.
async function heartbeat(db:Db,target:Target,ready:boolean){
  if(!['onec','bank'].includes(target)||typeof ready!=='boolean')throw Error('V2_CONSUMER');
  await db.query(`INSERT INTO v2.order_consumers(target,ready,checked_at) VALUES($1,$2,clock_timestamp())
    ON CONFLICT(target) DO UPDATE SET ready=excluded.ready,checked_at=excluded.checked_at`,[target,ready]);
}
const lock=(db:Db)=>db.query('SELECT singleton FROM v2.order_cutover WHERE singleton FOR UPDATE');
async function status(db:Db){
  // V1 generated KM from the site order ID. ut_orders.job.number belongs
  // to 1C's own number series and must never be interpreted as a KM number.
  const row=await single<Cutover>(db,`SELECT confirmed_at,imported_through,last_id,
    (SELECT max(id) FROM public.orders) AS imported,
    (SELECT max(order_id) FROM public.ut_orders) AS linked,
    (SELECT max(id) FROM v2.orders) AS highest,
    (SELECT count(*)::int=2 FROM v2.order_consumers WHERE ready
      AND checked_at BETWEEN clock_timestamp()-interval '90 seconds' AND clock_timestamp()) AS ready
    FROM v2.order_cutover WHERE singleton`);
  if(!row)throw Error('V2_CUTOVER_MISSING');
  const importedMax=Number(row.imported);
  const activated=!!row.confirmed_at;
  const consistent=positive(importedMax)&&Number(row.linked)<=importedMax&&
    (activated?row.imported_through===importedMax&&row.last_id===(row.highest??importedMax):row.highest==null);
  return {activated,consistent,ready:row.ready,enabled:activated&&consistent&&row.ready,
    importedMax,importedNumber:positive(importedMax)?number(importedMax):null,
    lastId:row.last_id,lastNumber:row.last_id?number(row.last_id):null};
}

// Internal cutover command, never called by install/startup or checkout.
// Subsequent confirmation is a check only and cannot rewind a live counter.
async function activate(db:Db,{confirmedStopped,finalNumber}:Activation={}){
  check(confirmedStopped===true&&typeof finalNumber==='string','Подтвердите остановку прежнего обмена и последний номер KM.');
  return transaction(db,async()=>{
    await lock(db);
    const s=await status(db);
    check(s.consistent&&s.importedNumber===finalNumber,'Последний номер KM не совпадает с импортом. Повторите сверку.');
    check(s.ready,'Ожидаем подтверждение готовности обработчиков 1С и банка.');
    if(!s.activated){
      // Only the first explicit cutover, with an empty ledger, can change
      // this invariant. Startup and later confirmations do not alter orders.
      await db.query(`ALTER TABLE v2.orders
        ADD CONSTRAINT orders_staff_contact CHECK(user_id IS NOT NULL OR (
          channel='desk' AND actor_role IN ('admin','lead','manager') AND kind='breeder'
          AND coalesce(details->>'buyerSubject','') ~ '^c[1-9][0-9]{0,9}$'
          AND coalesce(details->>'buyer_phone','') ~ '^[+]7[0-9]{10}$')),
        ALTER COLUMN user_id DROP NOT NULL`);
      await db.query(`UPDATE v2.order_cutover SET confirmed_at=clock_timestamp(),
        imported_through=$1,last_id=$1 WHERE singleton AND confirmed_at IS NULL`,[s.importedMax]);
    }
    return status(db);
  });
}
const api={install,installChanges,status,activate,heartbeat,transaction,lock,number};
export type Module=typeof api;
module.exports=api;
