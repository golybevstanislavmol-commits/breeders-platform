// One-off private cutover job. Never starts a listener, dispatches an order,
// switches the ledger or calls a bank or 1C. V1 must already be quiescent.
// Rehearsal executes the same database changes, then unconditionally rolls back.
import {createRequire} from 'node:module';
import type {Db} from '../v2Types.cts';
const require=createRequire(import.meta.url);
const source:import('../source.cts').Module=require('../source.cts');
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const ledger:import('../v2Ledger.cts').Module=require('../v2Ledger.cts');
const customers:import('../v2CustomersDelta.cts').Module=require('../v2CustomersDelta.cts');
const delta:import('../v2Delta.cts').Module=require('../v2Delta.cts');
const {compareTable}:import('../v2Compare.cts').Module=require('../v2Compare.cts');
const {tables}:import('../v2Tables.cts').Module=require('../v2Tables.cts');
const {quote}:import('../v2Import.cts').Module=require('../v2Import.cts');

let stage='configuration';
let committing=false;
const env=process.env;
const mode=env.CUTOVER_RUN;
const commit=mode==='commit';
const expected=env.CUTOVER_LAST_KM;
const info:Record<string,unknown>={};
const log=(data:Record<string,unknown>)=>console.log('Cutover merge '+JSON.stringify(data));

async function legacy(db:Db){
  const {rows:[row]}=await db.query<{id:number;orders:number;busy:number;polling:number}>(`
    WITH jobs AS (SELECT state,coalesce(
      job->>'action'='poll' AND nullif(btrim(job->>'ref'),'') IS NOT NULL
      AND job->>'orderCheckpoint' IS NULL AND job->>'invoiceStep' IS NULL,false) AS poll
      FROM public.ut_orders)
    SELECT (SELECT max(id)::integer FROM public.orders) AS id,
      (SELECT count(*)::integer FROM public.orders) AS orders,
      count(*) FILTER (WHERE NOT poll AND state NOT IN ('done','cancelled','stopped'))::int AS busy,
      count(*) FILTER (WHERE poll)::int AS polling FROM jobs`);
  if(!row||!Number.isSafeInteger(row.id)||row.id<=0)throw Error();
  const result={lastKM:ledger.number(row.id),orders:row.orders,busy:row.busy,polling:row.polling};
  info.legacy=result;
  if(commit&&(row.busy!==0||result.lastKM!==expected)){
    stage=row.busy?'legacy_queue':'legacy_number';
    throw Error();
  }
  return result;
}

async function checkDestination(db:Db){
  const state=await ledger.status(db);
  const {rowCount}=await db.query(`SELECT 1 WHERE EXISTS (SELECT FROM v2.orders)
    OR EXISTS (SELECT FROM v2.queue) OR EXISTS (SELECT FROM v2.onec_documents)
    OR EXISTS (SELECT FROM v2.bank_payments)`);
  if(rowCount!==0||state.activated||state.lastId||!state.consistent)throw Error();
  return state;
}

async function run(){
  const from=env.V1_COMPARE_URL,to=env.V2_COMPARE_URL;
  if(process.argv.length!==2||env.RAILWAY_SERVICE_NAME!=='ll-cutover-check'||
    (mode!=='rehearse'&&!commit)||!from||!to||(commit&&!/^KM-\d{6,10}$/.test(expected||'')))throw Error();
  const config={SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,
    SHADOW_LIVE_URL:to,SHADOW_LIVE_PG_CA:env.V2_COMPARE_CA};
  // mode validates both private hosts, the destination database and ports.
  if(target.mode(config)!=='copy')throw Error();
  const binding={origin:source.sourceId(from),destination:source.sourceId(to)};
  stage='connect';
  return target.connect(config,async dst=>{
    await dst.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    try{
      stage='binding';
      await dst.query("SET LOCAL TIME ZONE 'UTC'");
      await dst.query("SET LOCAL lock_timeout='5s'");
      await dst.query('SELECT pg_advisory_xact_lock(867021)');
      await dst.query('LOCK TABLE v2.snapshot IN SHARE MODE');
      const snapshot=await target.manifest(dst);
      if(snapshot.origin!==binding.origin||snapshot.destination!==binding.destination||
        binding.origin===binding.destination)throw Error();
      stage='destination';
      await ledger.lock(dst);
      await dst.query('LOCK TABLE v2.orders,v2.queue,v2.bank_payments,v2.onec_documents IN SHARE MODE');
      await checkDestination(dst);
      stage='source';
      const report=await source.readOnly(from,env.V1_COMPARE_CA,async src=>{
        stage='legacy';
        const initial=await legacy(src);
        stage='customers';
        let people,orders;
        try{
          people=await customers.apply(src,dst,{mapGuests:true});
          const guestIds=await customers.guestIds(dst);
          stage='delta';
          orders=await delta.apply(src,dst,{...binding,guestIds});
        }catch(cause){
          const key=cause instanceof Error?cause.message:'';
          if(/^V2_(?:CUSTOMERS_(?:CONFLICT|INVALID)|DELTA_[a-z_.]+)$/.test(key))stage=key;
          throw Error();
        }
        // Everything outside the two explicit merge lists must already match.
        // Keep optional relations optional, but never ignore a one-sided one.
        let checkedOther=0;
        for(const [name,spec] of Object.entries(tables)){
          if(Object.hasOwn(orders.tables,name)||Object.hasOwn(people,name))continue;
          stage='unchanged.'+name;
          const path='public.'+quote(name);
          if((await dst.query('SELECT to_regclass($1) AS present',[path])).rows[0]?.present)
            await dst.query('LOCK TABLE '+path+' IN SHARE MODE');
          const d=await compareTable(src,dst,name,spec);
          if(d.schemaChanged||d.changed||d.targetOnly||d.sourceOnly){
            info.difference={name,...d};
            throw Error();
          }
          checkedOther++;
        }
        stage='links';
        const {inspectOpen}=await import('./legacyPayments.mts');
        const links=await inspectOpen(dst);
        stage='prelaunch';
        const trials:import('../disabledTrials.cts').Module=require('../disabledTrials.cts');
        const disabled=await trials.ignorePrelaunch(dst);
        if(disabled!==2)throw Error();
        console.log('Cutover isolated '+JSON.stringify({disabled,links}));
        stage='verification';
        const final=await checkDestination(dst);
        if(people.conflicts||orders.lastKM!==initial.lastKM||final.importedNumber!==initial.lastKM||
          orders.tables.orders.count!==initial.orders)throw Error();
        return {legacy:initial,lastKM:orders.lastKM,customers:people,tables:orders.tables,checkedOther};
      });
      if(commit){
        // A fresh read catches jobs or orders created since the import snapshot.
        // It is an additional check, not a replacement for stopping V1 writers.
        stage='recheck';
        const fresh=await source.readOnly(from,env.V1_COMPARE_CA,legacy);
        if(fresh.orders!==report.legacy.orders||fresh.lastKM!==report.lastKM)throw Error();
        stage='commit';
        committing=true;
        const result=await dst.query('COMMIT');
        if(!('command' in result)||result.command!=='COMMIT')throw Error();
      }else{
        stage='rollback';
        await dst.query('ROLLBACK');
      }
      return report;
    }catch(error){
      await dst.query('ROLLBACK').catch(()=>{});
      throw error;
    }
  });
}
try{
  const result=await run();
  log({ok:true,mode,committed:commit,...result});
}catch{
  log({ok:false,stage,committed:committing?'unconfirmed':false,...info});
  process.exitCode=1;
}
