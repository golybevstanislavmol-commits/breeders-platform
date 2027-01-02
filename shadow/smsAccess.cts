'use strict';
const trials:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
import type { Row, Db, Connect } from './serverTypes.cts';

const {randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {mobile}=require('../src/phones');
const {shopper,isPreparedAccount}: typeof import('./roles.mts')=require('./roles.mts');
const {normalize}: typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const access=require('./liveAccess.cts');
const one=async(db: Db,sql: string,params?: unknown[])=>(await db.query(sql,params)).rows[0];
const changed=()=>Object.assign(Error('Данные изменились. Подтвердите номер ещё раз.'),{public:true,status:409});
const reviewCount='SELECT count(*)::int AS n FROM v2.access_reviews';
const client=(role: string)=>shopper(role)||role==='applicant';

async function install(db: Db){
  await db.query(`CREATE TABLE IF NOT EXISTS v2.client_credentials(
    user_id integer PRIMARY KEY, source text NOT NULL, phone text NOT NULL, epoch integer NOT NULL,
    revision uuid NOT NULL, password_hash text NOT NULL, changed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS v2.access_reviews(
    id uuid PRIMARY KEY, phone text UNIQUE NOT NULL, requested_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE v2.access_reviews ADD COLUMN IF NOT EXISTS subject text`);
}

// Delivery recipients, staff and additional phones never own the login.
// Recheck the binding inside the transaction that consumes the code.
async function resolve(db: Db,phone: string,env: NodeJS.ProcessEnv,archiveService: Row,lock: boolean){
  const review: {state: string; identity?: never}={state:'review'};
  if(!mobile(phone)||phone===normalize(env.SHADOW_PHONE))return review;
  if(await trials.disabled(db,phone))throw changed();
  const record=await access.lookup(db,{phone},{lock});
  if(!record)return {state:'unregistered'};
  const {identity,user}=record;
  if(!client(identity.role)||user.phone!==phone||user.is_admin||user.desk_guest||user.staff_login)return review;
  const stopped=await one(db,'SELECT result FROM public.analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',['u'+user.id]);
  if(stopped?.result==='stop')return review;
  if(identity.version.startsWith('signup/')){
    const proof=await one(db,`SELECT id,user_id,epoch,identity_version,kind,reviewer,status,subject,match_subject,verified_at
      FROM v2.client_applications WHERE user_id=$1 AND phone=$2 AND epoch=$3 AND identity_version=$4
      ORDER BY created_at DESC LIMIT 1${lock?' FOR UPDATE':''}`,
      [user.id,phone,user.access_epoch,access.applicantIdentity(user.id,user.access_epoch).version]);
    if(user.prepared){
      if(!proof||proof.id!==user.decision||proof.kind!==identity.role||
        proof.match_subject!==user.match_subject||!isPreparedAccount(proof))return review;
      return {state:'prepared',identity,decisionId:proof.id,subject:proof.match_subject};
    }
    if(!proof?.verified_at)return review;
  }else{
    const {rows:bindings}=await db.query(`SELECT uid,phone,main FROM public.verified_phones
      WHERE phone=$1 OR (uid=$2 AND main)`,[phone,user.id]);
    if(bindings.some((v: Row)=>v.uid!==user.id||v.phone!==phone||!v.main))return review;
    const verified=bindings.length===1;
    if(await one(db,'SELECT 1 FROM v2.client_accounts WHERE phone=$1 OR id=$2',[phone,user.id]))return review;
    if(!verified){
      const index=archiveService?.current();
      const owners=index&&require('./clients.cts').directory(index).filter((c: Row)=>c.phone===phone||c.verified?.includes(phone));
      if(owners?.length!==1||owners[0].id!==user.id||owners[0].blocked||owners[0].phone!==phone||
        !owners[0].orders.some((o: Row)=>o.sale&&!o.duplicate&&!o.needsReview))return review;
    }
  }
  return {state:'active',identity};
}

function create({connect,env,sms,archiveService}: { connect: Connect; env: NodeJS.ProcessEnv; sms: Row; archiveService: Row }){
  const run: Connect=(fn)=>connect((db: Db)=>require('./v2Ledger.cts').transaction(db,()=>fn(db)));
  async function issue({binding,ip,phone,identity}: { binding: string; ip: string; phone: string; identity?: Row }){
    if(identity){
      const who=await run<Row | null>((db: Db)=>access.validate(db,identity,env));
      if(!who||!client(identity.role))throw changed();
      phone=who.phone;
    }
    if(!mobile(phone))throw Object.assign(Error('Укажите мобильный номер +7 9XX XXX-XX-XX.'),{public:true,status:422});
    const form=await run((db: Db)=>resolve(db,phone,env,archiveService,false));
    if(identity&&!access.same(identity,form))throw changed();
    return sms.issue({purpose:'access',phone,binding,ip,form});
  }
  async function verify(input: Row){
    const result=await sms.verify({...input,purpose:'access'},async(db: Db,{phone,form}: { phone: string; form: Row })=>{
      await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
      const now=await resolve(db,phone,env,archiveService,true);
      if(form.state!==now.state||now.identity&&!access.same(form.identity,now))return changed();
      if('decisionId' in now){
        if(form.decisionId!==now.decisionId||form.subject!==now.subject)return changed();
        // The SMS is consumed and the exact locked decision verified together.
        // Keep the customer id and decision so orders and the profile stay linked.
        const verified=await one(db,`UPDATE v2.client_applications SET verified_at=clock_timestamp()
          WHERE id=$1 AND user_id=$2 AND phone=$3 AND epoch=$4 AND status='approved'
            AND reviewer='desk_account' AND verified_at IS NULL RETURNING id`,
          [now.decisionId,now.identity.id,phone,now.identity.epoch]);
        if(!verified)throw changed();
        return {state:'active',identity:now.identity,phone};
      }
      if(now.state!=='unregistered')return {...now,phone};
      const claim=await require('./returningAccess.cts').claim(db,phone,archiveService);
      if(claim.state!=='active')return {state:claim.state,phone,subject:claim.candidate?.subject};
      const verified=await resolve(db,phone,env,archiveService,true);
      if(!shopper(verified.identity?.role)||Number(verified.identity.id)!==Number(claim.userId))throw changed();
      return {...verified,decision:claim.decision};
    });
    if(result.decision)archiveService.applicationApproved(result.decision);
    return result;
  }
  async function change(identity: Row,password: string){
    if(!identity?.live||!client(identity.role))throw changed();
    if(typeof password!=='string'||password.trim().length<8||Buffer.byteLength(password)>72)
      throw Object.assign(Error('Введите не менее 8 символов. Максимум 72 байта, например 36 русских букв.'),{public:true,status:422});
    const hash=await require('bcryptjs').hash(password,11);
    return run(async (db: Db)=>{
      await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
      const user=await access.validate(db,identity,env);
      if(!user||user.prepared||!mobile(user.phone)||
        !access.same(identity,await resolve(db,user.phone,env,archiveService,true)))throw changed();
      const revision=randomUUID();
      await db.query(`INSERT INTO v2.client_credentials(user_id,source,phone,epoch,password_hash,revision)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id) DO UPDATE SET
        source=excluded.source,phone=excluded.phone,epoch=excluded.epoch,password_hash=excluded.password_hash,
        revision=excluded.revision,changed_at=now()`,[user.id,identity.version.split('/')[0],user.phone,user.access_epoch,hash,revision]);
      return {identity:{...identity,passwordRevision:revision},phone:user.phone};
    });
  }
  const request=(phone: string,subject?: string)=>run((db: Db)=>db.query(`INSERT INTO v2.access_reviews(id,phone,subject) VALUES ($1,$2,$3)
    ON CONFLICT (phone) DO UPDATE SET id=excluded.id,subject=excluded.subject,requested_at=now()`,
    [randomUUID(),phone,subject??null]));
  const count=()=>run(async (db: Db)=>(await one(db,reviewCount))!.n);
  const recent="requested_at > now() - interval '24 hours'";
  const reviews=()=>run(async (db: Db)=>{
    const {rows}=await db.query(`SELECT id,phone,requested_at,CASE WHEN ${recent} THEN subject END AS subject
      FROM v2.access_reviews ORDER BY requested_at`);
    for(const row of rows)if(row.subject){
      const match=await require('./returningAccess.cts').inspect(db,row.phone,archiveService);
      if(match?.subject===row.subject)row.candidate=match;
    }
    return rows;
  });
  async function approve(id: string,kind: string,identity: Row){
    const result=await run<{decision: Row}>(async (db: Db)=>{
      await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
      if(identity?.role!=='admin'||!await access.validate(db,identity,env))throw changed();
      const row=await one(db,`SELECT subject,phone FROM v2.access_reviews WHERE id=$1 AND ${recent} FOR UPDATE`,[id]);
      if(!row?.subject)throw changed();
      const claim=await require('./returningAccess.cts').claim(db,row.phone,archiveService,
        {kind,subject:row.subject,adminId:identity.id});
      if(claim.state!=='active')throw changed();
      await db.query('DELETE FROM v2.access_reviews WHERE id=$1',[id]);
      return claim;
    });
    archiveService.applicationApproved(result.decision);
  }
  const close=(id: string)=>run((db: Db)=>db.query('DELETE FROM v2.access_reviews WHERE id=$1',[id]));
  return {issue,verify,change,request,reviews,count,approve,close};
}
module.exports={install,create,client,reviewCount};
