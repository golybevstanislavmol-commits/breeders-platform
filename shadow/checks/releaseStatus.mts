// Read-only deployment rehearsal. Never log credentials, identifiers of people,
// document payloads, addresses, tokens or untrusted exception text.
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const source:import('../source.cts').Module=require('../source.cts');
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const onec:import('../v2Onec.cts').Module=require('../v2Onec.cts');
const {projection}:import('../v2Import.cts').Module=require('../v2Import.cts');
const {tables}:import('../v2Tables.cts').Module=require('../v2Tables.cts');
const env=process.env;
export let confirmedKM:string|null=null;
let stage='connections';
try{
  const from=env.V1_COMPARE_URL,to=env.V2_COMPARE_URL;
  if(!from||!to||target.mode({SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,SHADOW_LIVE_URL:to})!=='copy')
    throw Error();
  const result=await source.readOnly(to,env.V2_COMPARE_CA,async dst=>{
    const snapshot=await target.manifest(dst);
    if(snapshot.origin!==source.sourceId(from)||snapshot.destination!==source.sourceId(to))throw Error();
    return source.readOnly(from,env.V1_COMPARE_CA,async src=>{
      stage='legacy';
      const {rows:[numbers]}=await src.query<{id:number;ref:string|null}>(`SELECT o.id::int AS id, u.job->>'ref' AS ref
        FROM public.orders o LEFT JOIN public.ut_orders u ON u.order_id=o.id ORDER BY o.id DESC LIMIT 1`);
      if(!numbers)throw Error();
      const {rows:[stats]}=await src.query(`SELECT
        count(*)::int AS linked, count(*) FILTER(WHERE state='synced')::int AS synced,
        count(*) FILTER(WHERE state IN ('queued','working'))::int AS busy,
        count(*) FILTER(WHERE state='error')::int AS errors,
        count(*) FILTER(WHERE state NOT IN ('synced','queued','working','error'))::int AS other,
        (SELECT count(*)::int FROM public.order_payment_links
          WHERE closed_at IS NULL AND invalidated_at IS NULL AND paid_at IS NULL AND
          failed_at IS NULL AND expires_at>now()) AS open_links
        FROM public.ut_orders`);
      const {rows:[work]}=await dst.query(`SELECT
        (SELECT count(*)::int FROM v2.orders) AS orders,
        (SELECT count(*)::int FROM v2.queue) AS jobs,
        (SELECT count(*)::int FROM v2.bank_payments) AS payments,
        (SELECT count(*)::int FROM v2.onec_documents) AS documents`);
      console.log('Cutover queues '+JSON.stringify({legacy:stats,v2:work}));
      const jobs=await src.query(`SELECT
        CASE WHEN state IN ('working','queued','synced','error','stopped','draft','cancelled','review','done') THEN state ELSE 'other' END AS state,
        CASE WHEN job->>'action' IN ('poll','create','edit','payment','cancel','update','recoverDivision','post') THEN job->>'action' ELSE 'other' END AS action,
        count(*)::int AS n, count(*) FILTER(WHERE job->>'ref' IS NOT NULL)::int AS linked,
        count(*) FILTER(WHERE job->>'attempted'='true')::int AS attempted,
        count(*) FILTER(WHERE job->>'orderCheckpoint' IS NOT NULL OR job->>'invoiceStep' IS NOT NULL)::int AS checkpoints,
        count(*) FILTER(WHERE updated_at>now()-interval '10 minutes')::int AS updated
        FROM public.ut_orders GROUP BY 1,2 ORDER BY 1,2`);
      for(const job of jobs.rows)console.log('Cutover legacy '+JSON.stringify(job));
      const security=await dst.query(`SELECT
        to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
        to_regclass('public.iam_identity_cases') IS NOT NULL AS cases,
        to_regclass('v2.client_accounts') IS NOT NULL AS accounts,
        to_regclass('v2.desk_clients') IS NOT NULL AS desk,
        to_regclass('v2.client_credentials') IS NOT NULL AS credentials,
        to_regclass('v2.client_applications') IS NOT NULL AS applications,
        to_regclass('v2.access_reviews') IS NOT NULL AS reviews,
        to_regclass('v2.staff_contact_numbers') IS NOT NULL AS staff`);
      console.log('Cutover access '+JSON.stringify(security.rows[0]));
      for(const name of ['users','orders','archive_contacts','archive_orders'] as const){
        stage=name;
        const a=await projection(src,name,tables[name],()=>{});
        const b=await projection(dst,name,tables[name],()=>{},false);
        if(!a||!b)throw Error();
        const common=a.names.filter(k=>b.names.includes(k));
        const left=a.defs.filter(k=>!b.defs.includes(k)),right=b.defs.filter(k=>!a.defs.includes(k));
        const rows=async (db:typeof src,sql:string)=>(await db.query<{key:string;facts:Record<string,string>}>(
          `SELECT encode(sha256(convert_to(p.id::text,'UTF8')),'hex') AS key,
           (SELECT jsonb_object_agg(k, encode(sha256(convert_to(v::text,'UTF8')),'hex'))
             FROM jsonb_each(to_jsonb(p)) t(k,v) WHERE k=ANY($1::text[])) AS facts FROM (${sql}) p`,[common])).rows;
        const base=new Map((await rows(dst,b.sql)).map(x=>[x.key,x.facts]));
        const changes:Record<string,number>={};
        for(const {key,facts} of await rows(src,a.sql)){
          const before=base.get(key);
          if(before)for(const k of common)if(facts[k]!==before[k])changes[k]=(changes[k]||0)+1;
        }
        console.log('Cutover fields '+JSON.stringify({name,left,right,changes}));
      }
      stage='sites';
      for(const name of ['kennel_sites','animals','site_litters','offspring','photos']){
        const columns=name==='kennel_sites'?'id,user_id,slug,published':name==='photos'?
          "id,user_id,kennel_id,sha256(data),sha256(thumb)":'id,user_id,kennel_id';
        async function sites(db:typeof src,schema:string){
          const {rows:[r]}=await db.query<{n:number;sig:string}>(`SELECT count(*)::int AS n,
            encode(sha256(convert_to(string_agg(jsonb_build_array(${columns})::text,',' ORDER BY id),'UTF8')),'hex') AS sig FROM ${schema}.${name}`);
          return r!;
        }
        const old=await sites(src,'public'),next=await sites(dst,'ll_sites');
        console.log('Cutover sites '+JSON.stringify({name,before:old.n,after:next.n,same:old.sig===next.sig}));
        if(old.sig!==next.sig)process.exitCode=1;
      }
      stage='trials';
      const flags=await dst.query(`SELECT
        (SELECT count(*)::int FROM v2.state_trials) AS trials,
        (SELECT count(*)::int FROM v2.state_changes) AS changes,
        (SELECT count(*)::int FROM v2.client_accounts) AS clients,
        (SELECT count(*)::int FROM v2.client_applications WHERE status='approved') AS approved,
        (SELECT count(*)::int FROM v2.client_accounts WHERE name ~* '(тест|test|проверка)' OR phone LIKE '+700000%') AS suspected,
        (SELECT count(*)::int FROM v2.desk_clients) AS guests,
        (SELECT count(*)::int FROM public.users WHERE name ~* '(тест|test|проверка)' OR phone LIKE '700000%') AS legacy`);
      console.log('Cutover trials '+JSON.stringify(flags.rows[0]));
      const candidates=await dst.query(`SELECT count(*)::int AS all_v2,
        count(*) FILTER (WHERE a.name ~* '(тест|test|проверка)')::int AS marker_name,
        count(*) FILTER (WHERE a.name ~* '(^|[[:space:]])(тест|тестовый|тестовая|test|проверка)([[:space:]]|$)')::int AS exact_marker,
        count(*) FILTER (WHERE EXISTS(SELECT FROM public.archive_contacts h WHERE h.phone=a.phone))::int AS archive_matches,
        count(*) FILTER (WHERE a.phone LIKE '+700000%')::int AS marker_phone,
        count(*) FILTER (WHERE EXISTS(SELECT FROM v2.desk_clients d WHERE d.id=a.id AND d.phone=a.phone))::int AS linked_desk,
        count(*) FILTER (WHERE EXISTS(SELECT FROM public.users u WHERE u.id=a.id OR u.phone IN (a.phone,substr(a.phone,2))) OR
          EXISTS(SELECT FROM public.verified_phones WHERE phone=a.phone))::int AS clashes,
        count(*) FILTER (WHERE EXISTS(SELECT FROM v2.client_applications x WHERE x.user_id=a.id AND x.verified_at IS NOT NULL))::int AS verified
        FROM v2.client_accounts a`);
      console.log('Cutover candidates '+JSON.stringify(candidates.rows[0]));
      stage='customers';
      try{
        const clients:import('../v2CustomersDelta.cts').Module=require('../v2CustomersDelta.cts');
        console.log('Cutover customers '+JSON.stringify(await clients.audit(src,dst,{mapGuests:true})));
      }catch(e){
        console.error('Cutover customer audit incomplete '+(e&&typeof e==='object'&&'code' in e&&/^[0-9A-Z]{5}$/.test(String(e.code))?e.code:'validation'));
        process.exitCode=1;
      }
      return numbers;
    });
  });
  stage='onec';
  const settings=await onec.inspect(env);
  console.log('Cutover 1C '+JSON.stringify(settings));
  stage='numbers';
  const km=await onec.inspectNumbers(env,result.id,result.ref);
  console.log('Cutover KM '+JSON.stringify(km));
  if(km.confirmed&&km.nextFree&&settings.configured&&settings.retail)confirmedKM=km.highest;
}catch{
  console.error('Cutover incomplete '+stage);
  process.exitCode=1;
}
