'use strict';
const {production,railwayHost}:typeof import('./publicHost.mts')=require('./publicHost.mts');
import type { Row, Db, Connect } from './serverTypes.cts';

type Input = {
  binding: string; identity?: string | null; purpose?: string;
  id?: string; ip?: string; form?: Row; phone?: string; code?: string;
};
const {randomUUID,randomInt,timingSafeEqual}: typeof import('node:crypto')=require('node:crypto');
const {mobile,sendMessage,withinSmsLimits}=require('../src/phones');
const smsTemplates=require('../src/smsTemplates');
const {transaction}=require('./v2Ledger.cts');
const {cipher}=require('./store.cts');
const {guid}=require('../src/onec/identity');

const minute=60_000, lifetime=5*minute, cooldown=15*minute, maxErrors=5;
const failure=(status: number,message: string)=>Object.assign(Error(message),{public:true,status});
const unavailable=()=>failure(503,'Не удалось отправить СМС. Попробуйте позже.');
const expired=()=>failure(409,'Код уже недействителен. Запросите новый код.');
const blocked=()=>failure(429,'Слишком много неверных кодов. Попробуйте через 15 минут.');
const one=async(db: Db,sql: string,args: unknown[])=>(await db.query(sql,args)).rows[0];
function purposeOf({purpose='register'}){
  if(purpose!=='register'&&purpose!=='access')throw expired();
  return purpose;
}

function shadowTarget(env: NodeJS.ProcessEnv){
  const host=railwayHost;
  try{
    if(env.V2_PUBLIC_HOST)return production(env)&&require('./v2Database.cts').mode(env)==='v2';
    return env.RAILWAY_PUBLIC_DOMAIN===host&&env.SHADOW_PUBLIC_HOST===host&&
      env.RAILWAY_PROJECT_NAME==='breeders-platform'&&env.RAILWAY_ENVIRONMENT_NAME==='production'&&
      env.RAILWAY_SERVICE_NAME==='ll-shadow'&&env.RAILWAY_GIT_BRANCH==='integration/ll-v2'&&
      require('./v2Database.cts').mode(env)==='v2';
  }catch{return false}
}

async function install(db: Db){
  // One row per attempted send, including failures. Retain only keyed rate
  // counters after verification or expiry. No outbox of plaintext messages.
  await db.query(`CREATE TABLE IF NOT EXISTS v2.registration_sms(
    id uuid PRIMARY KEY, phone text NOT NULL, browser text NOT NULL, network text NOT NULL,
    created bigint NOT NULL, pending boolean NOT NULL DEFAULT true,
    payload bytea, digest text, attempts integer NOT NULL DEFAULT 0, failed_at bigint,
    CHECK ((payload IS NULL)=(digest IS NULL)))`);
  // Existing challenges remain registration-only across deployments.
  await db.query(`ALTER TABLE v2.registration_sms ADD COLUMN IF NOT EXISTS purpose text
    NOT NULL DEFAULT 'register' CHECK (purpose IN ('register','access'))`);
}

async function prune(db: Db,now=Date.now()){
  await db.query('DELETE FROM v2.registration_sms WHERE created<=$1',[now-24*60*minute]);
  await db.query(`UPDATE v2.registration_sms SET payload=NULL,digest=NULL,pending=false
    WHERE (payload IS NOT NULL OR pending) AND created<=$1`,[now-lifetime]);
}

function create({env,connect,request,clock=Date.now}: { env: NodeJS.ProcessEnv; connect: Connect; request?: typeof fetch; clock?: () => number }){
  const credentials={SMSC_LOGIN:env.V2_SMSC_LOGIN,SMSC_PASSWORD:env.V2_SMSC_PASSWORD,
    SMSC_SENDER:env.V2_SMSC_SENDER};
  const configured=(v: string | undefined)=>typeof v==='string'&&!!v.trim()&&!v.includes('${{');
  const enabled=!!env.SHADOW_KEY&&configured(credentials.SMSC_LOGIN)&&configured(credentials.SMSC_PASSWORD)&&
    (!credentials.SMSC_SENDER||configured(credentials.SMSC_SENDER))&&
    ((typeof request==='function'&&request!==globalThis.fetch)||shadowTarget(env));
  const vault=enabled&&cipher(env.SHADOW_KEY);
  const hash=(...parts: unknown[])=>vault.hash(['registration-sms',...parts]);
  const label=(id: string,browser: string,purpose: string)=>(purpose==='access'?'access-sms/':'registration-sms/')+id+'/'+browser;
  const digest=(id: string,browser: string,code: string | undefined)=>hash('code',id,browser,code);

  async function run<T>(work: (db: Db, now: number) => Promise<T>): Promise<Exclude<T, Error>>{
    if(!enabled)throw unavailable();
    const result=await connect<T>((db: Db)=>transaction(db,async()=>{
      // Serialize limits, rotation and consumption across replicas. Never
      // hold this lock (or a DB connection) while waiting for SMSC.
      await db.query('SELECT pg_advisory_xact_lock(915337)');
      const now=clock();
      await prune(db,now);
      return work(db,now);
    }));
    // Commit failed attempts and expiry cleanup before returning public errors.
    if(result instanceof Error)throw result;
    return result as Exclude<T, Error>;
  }
  function browserKey({binding,identity=null}: Input){
    if(typeof binding!=='string'||!binding||(identity!==null&&(typeof identity!=='string'||!identity)))throw expired();
    return hash('browser',binding,identity);
  }
  function info(row: Row,phone: string,latest=row.created){
    return {id:row.id,phone,expiresAt:Number(row.created)+lifetime,resendAt:Number(latest)+minute};
  }
  async function current(db: Db,input: Input,browser: string,purpose=purposeOf(input)){
    if(!guid(input.id))return;
    const row=await one(db,`SELECT id,phone,payload,digest,created,purpose FROM v2.registration_sms
      WHERE id=$1 AND browser=$2 AND purpose=$3 AND payload IS NOT NULL`,[input.id,browser,purpose]);
    if(!row)return;
    const data=vault.open(label(row.id,browser,row.purpose),row.payload);
    // Never reuse an old form to send another SMS after a revision change.
    if(row.purpose==='register'&&!require('./privacy.cts').currentConsent(data.form?.consent)){
      await db.query('UPDATE v2.registration_sms SET payload=NULL,digest=NULL WHERE id=$1',[row.id]);
      return;
    }
    return {row,data};
  }
  async function errors(db: Db,phone: string,now: number){
    const r=await one(db,`SELECT coalesce(sum(attempts),0) AS errors FROM v2.registration_sms
      WHERE phone=$1 AND failed_at>$2`,[phone,now-cooldown]);
    return Number(r!.errors);
  }
  async function invalidate(db: Db,phone: string,purpose: string){
    await db.query(`UPDATE v2.registration_sms SET payload=NULL,digest=NULL,pending=false
      WHERE phone=$1 AND purpose=$2 AND (payload IS NOT NULL OR pending)`,[phone,purpose]);
  }
  async function send(input: Input,repeat: boolean){
    const purpose=purposeOf(input);
    const reserved=await run(async(db: Db,now: number)=>{
      const browser=browserKey(input);
      const prior=repeat&&await current(db,input,browser,purpose);
      if(repeat&&!prior)return expired();
      const data=repeat?(prior as { data: Row }).data:{phone:input.phone,identity:input.identity??null,form:input.form??null};
      if(typeof data.phone!=='string'||!mobile(data.phone))return failure(400,'Укажите мобильный номер +7 9XX XXX-XX-XX.');
      const phone=hash('phone',data.phone),network=hash('ip',input.ip);
      if(await errors(db,phone,now)>=maxErrors)return blocked();
      const limits=await one(db,`SELECT count(*) AS total,
          count(*) FILTER(WHERE phone=$1 OR browser=$2) AS personal,
          count(*) FILTER(WHERE network=$3) AS network,
          count(*) FILTER(WHERE (phone=$1 OR browser=$2) AND created>$4) AS recent
        FROM v2.registration_sms`,[phone,browser,network,now-minute]);
      if(!withinSmsLimits(limits))return failure(429,'Подождите минуту между отправками. Если исчерпан дневной лимит, попробуйте завтра.');
      // Keep limits shared and codes distinct even with two active flows.
      const active=(await db.query(`SELECT id,browser,digest FROM v2.registration_sms
        WHERE phone=$1 AND digest IS NOT NULL`,[phone])).rows;
      const id=randomUUID();
      let code: string | undefined;
      do{code=String(randomInt(100000,1000000))}
      while(active.some((r: Row)=>digest(r.id,r.browser,code)===r.digest));
      // V2 excludes public from search_path. Scope the shared template loader
      // to the SMS settings on this connection only.
      const message=await smsTemplates.message(purpose==='access'?'recover':'register',code,{query:()=>db.query(
        "SELECT value::text FROM public.settings WHERE key='sms_templates'")});
      await db.query(`INSERT INTO v2.registration_sms(id,phone,browser,network,created,purpose)
        VALUES($1,$2,$3,$4,$5,$6)`,[id,phone,browser,network,now,purpose]);
      return {id,phone,created:now,recipient:data.phone,message,
        payload:vault.seal(label(id,browser,purpose),data),proof:digest(id,browser,code)};
    });
    const {id,phone,recipient,message,created,payload,proof}=reserved;
    const accepted=await sendMessage(recipient,message,request,credentials).catch(()=>false);
    return run(async (db: Db)=>{
      // A successful concurrent verification cancels in-flight resends too.
      // An SMSC failure leaves a previous valid code usable until expiry.
      const pending=await one(db,`UPDATE v2.registration_sms SET pending=false
        WHERE id=$1 AND pending RETURNING id`,[id]);
      if(!accepted)return unavailable();
      if(!pending||await one(db,'SELECT 1 FROM v2.registration_sms WHERE phone=$1 AND created>$2 AND purpose=$3',[phone,created,purpose]))return expired();
      await invalidate(db,phone,purpose);
      await db.query('UPDATE v2.registration_sms SET payload=$1,digest=$2 WHERE id=$3',[payload,proof,id]);
      return info(reserved,recipient);
    });
  }
  async function read(input: Input){
    return run(async (db: Db)=>{
      const record=await current(db,input,browserKey(input));
      if(!record)return expired();
      const {row,data}=record;
      const latest=await one(db,'SELECT max(created) AS ts FROM v2.registration_sms WHERE phone=$1',[row.phone]);
      return info(row,data.phone,latest!.ts);
    });
  }
  async function cancel(input: Input){
    return run(async (db: Db)=>{
      const browser=browserKey(input);
      const record=await current(db,input,browser);
      if(record)await db.query(`UPDATE v2.registration_sms SET payload=NULL,digest=NULL,pending=false
        WHERE phone=$1 AND browser=$2 AND purpose=$3`,[record.row.phone,browser,record.row.purpose]);
    });
  }
  async function verify<T>(input: Input,consume: (db: Db, proof: Row) => Promise<T>){
    return run(async(db: Db,now: number)=>{
      const browser=browserKey(input);
      const record=await current(db,input,browser);
      if(!record)return expired();
      const {row,data}=record;
      const count=await errors(db,row.phone,now);
      if(count>=maxErrors)return blocked();
      const code=input.code;
      if(typeof code!=='string'||!/^\d{6}$/.test(code)||
        !timingSafeEqual(Buffer.from(row.digest),Buffer.from(digest(row.id,browser,code)))){
        await db.query('UPDATE v2.registration_sms SET attempts=attempts+1,failed_at=$2 WHERE id=$1',[row.id,now]);
        if(count+1>=maxErrors){
          await invalidate(db,row.phone,row.purpose);
          return blocked();
        }
        return failure(400,'Неверный код из СМС. Проверьте цифры.');
      }
      await invalidate(db,row.phone,row.purpose);
      return await consume(db,data);
    });
  }
  // Only an explicit private Railway readiness check contacts the account
  // endpoint. No customer data, provider responses or balance are exposed.
  let probe: { until: number; checked: Promise<boolean> } | undefined;
  async function authenticate(){
    const body=new URLSearchParams({login:credentials.SMSC_LOGIN!,psw:credentials.SMSC_PASSWORD!,fmt:'3'});
    const response=await (request||fetch)('https://smsc.ru/sys/balance.php',{
      method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok)return false;
    const result=await response.json() as { error?: unknown; error_code?: unknown; balance?: string | number };
    return !result.error&&!result.error_code&&/^-?\d+(?:[.,]\d+)?$/.test(String(result.balance));
  }
  function checkAccess(){
    if(!enabled)return false;
    if(!probe||probe.until<=clock())probe={until:clock()+minute,checked:authenticate().catch(()=>false)};
    return probe.checked;
  }
  return {enabled,checkAccess,issue:(input: Input)=>send(input,false),resend:(input: Input)=>send(input,true),read,verify,cancel};
}

module.exports={install,create,prune};
