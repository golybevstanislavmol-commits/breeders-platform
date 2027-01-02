'use strict';
import type {Access,Db,Env} from './v2Types.cts';
const access:Access=require('./liveAccess.cts');
const {shopper}:typeof import('./roles.mts')=require('./roles.mts');
const {normalize}:typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const {production,productionHost}:typeof import('./publicHost.mts')=require('./publicHost.mts');
const {cipher}:import('./store.cts').Module=require('./store.cts');
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {single}:import('./v2Sql.cts').Module=require('./v2Sql.cts');
const {guid}=require('../src/onec/identity');
const {mobile,sendMessage}=require('../src/phones');
type Details=Record<string,unknown>;
type Contact={key:'buyer'|'recipient';label:string;phone:string};
type Input={actor:number;uid:number|null;order:string;number:string;url:string;expiresAt:number;
  details:Details;recipient:string;valid:()=>boolean};
const error=(status:number,message:string)=>Object.assign(Error(message),{public:true,status});
const unavailable=()=>error(409,'Обновите карточку заказа и проверьте ссылку на оплату.');

function enabled(env:Env){
  const configured=(s:string|undefined)=>!!s?.trim()&&!s.includes('${{');
  if(!configured(env.V2_SMSC_LOGIN)||!configured(env.V2_SMSC_PASSWORD)||
    env.V2_SMSC_SENDER&&!configured(env.V2_SMSC_SENDER)||!env.SHADOW_KEY)return false;
  try{cipher(env.SHADOW_KEY);return true}catch{return false}
}
function live(env:Env){
  try{return production(env)&&require('./v2Database.cts').mode(env)==='v2'}catch{return false}
}

// The form selects a key, never a phone. Keep the buyer first even when
// a separate delivery contact can also receive this order's payment link.
function contacts(d:Details):Contact[]{
  const phone=normalize(d.buyer_phone);
  if(!phone||phone!==d.buyer_phone||!mobile(phone))return [];
  const list:Contact[]=[{key:'buyer',label:'Покупатель · …'+phone.slice(-4),phone}];
  const recipient=d.recipientOther===true&&normalize(d.recipientPhone,true);
  if(recipient&&recipient!==phone&&mobile(recipient))
    list.push({key:'recipient',label:'Получатель · …'+recipient.slice(-4),phone:recipient});
  return list;
}

// Check both the phone and any profiles linked to it. A reviewed number
// can be released, so only the latest CRM action for each subject counts.
const blockedContact=`SELECT FROM v2.disabled_trial_clients WHERE phone=$1 OR 'u'||user_id IN (SELECT subject FROM subjects)
  UNION ALL SELECT FROM v2.access_reviews WHERE phone=$1 OR subject IN (SELECT subject FROM subjects)
  UNION ALL SELECT FROM subjects s WHERE (SELECT result FROM public.analytics_actions
    WHERE subject=s.subject ORDER BY id DESC LIMIT 1)='stop'`;

// A delivery contact does not need a site account. Existing restrictions
// still apply and must not make the buyer's own number unavailable.
async function eligibleRecipient(db:Db,d:Details):Promise<boolean>{
  const [,to]=contacts(d);
  if(!to)return false;
  const mode=await single<{retired:boolean;cases:boolean;staff:boolean}>(db,`SELECT
    to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
    to_regclass('public.iam_identity_cases') IS NOT NULL AS cases,
    to_regclass('v2.staff_contact_numbers') IS NOT NULL AS staff`);
  if(!mode)return false;
  const blocked=await single(db,`WITH profiles AS (
      SELECT id FROM public.users WHERE phone IN ($1,substr($1,2))
      UNION SELECT uid FROM public.verified_phones WHERE phone=$1
      UNION SELECT id FROM v2.client_accounts WHERE phone=$1
      UNION SELECT id FROM v2.desk_clients WHERE phone=$1
    ), subjects(subject) AS (
      SELECT 'u'||id FROM profiles
      UNION SELECT 'c'||id FROM public.archive_contacts WHERE phone=$1
    )
    ${blockedContact}
    UNION ALL SELECT FROM public.users u JOIN profiles p ON p.id=u.id
      WHERE u.is_admin OR u.staff_login IS NOT NULL OR u.role='staff_disabled' OR to_jsonb(u)->>'home_closed_at' IS NOT NULL
    UNION ALL SELECT FROM public.archive_contacts WHERE phone=$1 AND (suspect OR disposition NOT IN ('pending','customer'))
    ${mode.staff?'UNION ALL SELECT FROM v2.staff_contact_numbers WHERE phone=$1':''}
    ${mode.retired?'UNION ALL SELECT FROM public.iam_retired_phones WHERE phone=$1':''}
    ${mode.cases?'UNION ALL SELECT FROM public.iam_identity_cases WHERE decision IS NULL AND (phone=$1 OR old_phone=$1)':''}
    LIMIT 1`,[to.phone]);
  return !blocked;
}

// Use the same unique guest binding as phone login. Only a persisted order
// subject may select a guest. An unrelated contact or disputed/blocked
// profile is never a fallback for a disabled login.
async function guestCheck(db:Db,uid:number|null,d:Details,phone:string){
  const subject=d.buyerSubject;
  if(typeof subject!=='string'||!(uid&&subject==='u'+uid||/^c[1-9]\d{0,9}$/.test(subject)))return false;
  const source:import('./returningAccess.cts').GuestSource=require('./returningAccess.cts').guestSource;
  const guest=await source(db,phone);
  if(!guest||guest.pending||guest.id!==uid||guest.kind&&guest.kind!==d.kind||
    subject[0]==='c'&&subject!=='c'+guest.cid)return false;
  const subjects=[uid&&'u'+uid,guest.cid&&'c'+guest.cid].filter(Boolean);
  if(!subjects.length)return false;
  const blocked=await single(db,`WITH subjects(subject) AS (SELECT unnest($2::text[]))
    ${blockedContact} LIMIT 1`,[phone,subjects]);
  return !blocked;
}

// Called inside the receipt / send transaction. validateBuyer rechecks the
// purchasing role, current epoch, pending identity cases and retired phones.
// A desk decision is not phone verification. Its separate authorization
// depends on the unique active desk binding rechecked by validateBuyer.
// For imported accounts insist on an explicit primary phone verification.
async function buyerCheck(db:Db,uid:number|null,d:Details){
  const [to]=contacts(d);
  if(!to||uid!==null&&(!Number.isSafeInteger(uid)||uid<=0))return 'contact';
  // Old archive orders can predate the buyer's permanent user id.
  const archived=uid===null&&typeof d.buyerSubject==='string'&&/^c[1-9]\d{0,9}$/.test(d.buyerSubject);
  if(archived){
    const linked=await single<{id:number}>(db,`SELECT c.id FROM v2.client_accounts c
      JOIN v2.client_applications a ON a.user_id=c.id AND a.phone=c.phone AND a.epoch=c.epoch
      JOIN public.archive_contacts x ON x.phone=a.phone AND 'c'||x.id=a.match_subject
      WHERE c.phone=$1 AND a.match_subject=$2 AND a.status='approved' AND a.reviewer='desk_account'
        AND NOT x.suspect AND x.disposition IN ('pending','customer')
        AND NOT EXISTS(SELECT FROM v2.access_reviews WHERE subject=$2)
        AND (SELECT result FROM public.analytics_actions WHERE subject=$2 ORDER BY id DESC LIMIT 1)
          IS DISTINCT FROM 'stop'`,
      [to.phone,d.buyerSubject]);
    if(linked)uid=linked.id;
  }
  type Buyer=NonNullable<Awaited<ReturnType<Access['validateBuyer']>>> & {prepared?:boolean;match_subject?:string};
  const buyer:Buyer|null=uid&&shopper(d.kind)?await access.validateBuyer(db,uid,d.kind):null;
  if(!buyer&&d.buyerSubject&&await guestCheck(db,uid,d,to.phone))return 'ok';
  if(!buyer||buyer.id!==uid||buyer.phone!==to.phone)return 'account';
  if(archived&&buyer.match_subject!==d.buyerSubject)return 'account';
  if(buyer.prepared){
    if(!buyer.decision||d.buyerSubject!=null&&d.buyerSubject!=='u'+uid&&d.buyerSubject!==buyer.match_subject)
      return 'account';
    return 'ok';
  }
  const result=await single<{clear:boolean;verified:boolean}>(db,`SELECT
    NOT EXISTS(SELECT FROM v2.disabled_trial_clients WHERE user_id=$1 OR phone=$2)
    AND NOT EXISTS(SELECT FROM v2.access_reviews WHERE phone=$2 OR subject='u'||$1::integer)
    AND (SELECT result FROM public.analytics_actions WHERE subject='u'||$1::integer ORDER BY id DESC LIMIT 1)
      IS DISTINCT FROM 'stop'
    AND NOT EXISTS(SELECT FROM public.users WHERE id<>$1 AND phone IN ($2,substr($2,2)))
    AND NOT EXISTS(SELECT FROM public.verified_phones WHERE (phone=$2 OR (uid=$1 AND main))
      AND (phone<>$2 OR uid<>$1 OR NOT main))
    AND ($3::boolean OR NOT EXISTS(SELECT FROM v2.client_accounts WHERE phone=$2 OR id=$1)) AS clear,
    ($3::boolean OR EXISTS(SELECT FROM public.verified_phones WHERE uid=$1 AND phone=$2 AND main))
      AS verified`,[uid,to.phone,!!buyer.decision]);
  if(!result?.clear)return 'review';
  return result.verified===true?'ok':'unverified';
}
async function eligibleBuyer(db:Db,uid:number|null,d:Details):Promise<boolean>{
  return await buyerCheck(db,uid,d)==='ok';
}

async function install(db:Db){
  const destination="CONSTRAINT staff_payment_sms_destination CHECK(recipient IN ('buyer','recipient'))";
  await db.query(`CREATE TABLE IF NOT EXISTS v2.staff_payment_sms(
    id bigserial PRIMARY KEY, actor integer NOT NULL CHECK(actor>0),
    order_hash text NOT NULL, phone_hash text NOT NULL,
    recipient text NOT NULL ${destination},
    requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    outcome text NOT NULL DEFAULT 'reserved' CHECK(outcome IN ('reserved','cancelled','accepted','unconfirmed'))
  )`);
  // Replace the original auto-named CHECK atomically, once. Keep the audit
  // log and historical rate limits intact across upgrades and restarts.
  await db.query(`DO $$ BEGIN
    IF EXISTS(SELECT FROM pg_constraint WHERE conrelid='v2.staff_payment_sms'::regclass
      AND conname='staff_payment_sms_recipient_check' AND contype='c') THEN
      ALTER TABLE v2.staff_payment_sms DROP CONSTRAINT staff_payment_sms_recipient_check, ADD ${destination};
    END IF;
  END $$`);
  await db.query('CREATE INDEX IF NOT EXISTS staff_payment_sms_recent ON v2.staff_payment_sms(requested_at)');
}

// Authorization and the bank check belong to the caller. Bind the already
// verified URL to its route here. Never generate, renew or open a link.
function check(input:Input){
  const {actor,order,number,url,expiresAt}=input;
  if(!Number.isSafeInteger(actor)||actor<=0||actor>2147483647||input.valid()!==true)
    throw error(403,'Войдите в кабинет заново.');
  if(typeof number!=='string'||!/^[1-9]\d{0,9}$/.test(number)||Number(number)>2147483647||
    typeof order!=='string'||typeof url!=='string'||!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()+60000)
    throw unavailable();
  const prefix='https://'+productionHost+'/v2/pay/';
  if(order==='import:'+number&&require('./legacySettlement.cts').validUrl(url,number))return;
  if(order.startsWith('ledger:')&&guid(order.slice(7))&&url.startsWith(prefix)&&
    /^[A-Za-z0-9_-]{43}$/.test(url.slice(prefix.length)))return;
  throw unavailable();
}

async function send(db:Db,env:Env,input:Input,request:typeof fetch=globalThis.fetch):Promise<string>{
  if(!enabled(env)||request===globalThis.fetch&&!live(env))throw error(503,'Отправка СМС недоступна.');
  check(input);
  const to=contacts(input.details).find(c=>c.key===input.recipient);
  if(!to)throw error(400,'Проверьте номер для отправки СМС.');
  const {hash}=cipher(env.SHADOW_KEY!);
  const args=[hash(['payment-sms-phone',to.phone]),hash(['payment-sms-order',input.order.toLowerCase()]),input.actor];
  // Serialize the old limits across replicas. A lost response still consumes
  // a slot. Release the database lock before contacting SMSC.
  const id=await transaction(db,async()=>{
    await db.query('SELECT pg_advisory_xact_lock(915347)');
    await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
    check(input);
    if(!await eligibleBuyer(db,input.uid,input.details)||
      to.key==='recipient'&&!await eligibleRecipient(db,input.details))throw unavailable();
    const limits=await single<{recent:string;personal:string;staff:string}>(db,`SELECT
      count(*) FILTER(WHERE (phone_hash=$1 OR order_hash=$2) AND requested_at>statement_timestamp()-interval '1 minute') AS recent,
      count(*) FILTER(WHERE phone_hash=$1 OR order_hash=$2) AS personal,
      count(*) FILTER(WHERE actor=$3) AS staff
      FROM v2.staff_payment_sms WHERE requested_at>statement_timestamp()-interval '1 day' AND outcome<>'cancelled'`,args);
    if(!limits)throw unavailable();
    if(+limits.recent)throw error(429,'Подождите минуту перед повторной отправкой.');
    if(+limits.personal>=5||+limits.staff>=200)throw error(429,'Достигнут суточный лимит СМС со ссылками.');
    const row=await single<{id:string}>(db,`INSERT INTO v2.staff_payment_sms(phone_hash,order_hash,actor,recipient)
      VALUES($1,$2,$3,$4) RETURNING id`,[...args,to.key]);
    if(!row)throw unavailable();
    return row.id;
  });
  const finish=(outcome:string)=>transaction(db,()=>
    db.query('UPDATE v2.staff_payment_sms SET outcome=$2 WHERE id=$1',[id,outcome]));
  try{check(input)}catch(e){await finish('cancelled');throw e}
  const accepted=await sendMessage(to.phone,'№'+input.number+' '+input.url,request,{
    SMSC_LOGIN:env.V2_SMSC_LOGIN,SMSC_PASSWORD:env.V2_SMSC_PASSWORD,SMSC_SENDER:env.V2_SMSC_SENDER
  }).catch(()=>false);
  await finish(accepted?'accepted':'unconfirmed');
  if(!accepted)throw error(502,'СМСЦ не подтвердил отправку ссылки. Проверьте получение перед повтором.');
  return 'СМСЦ принял СМС со ссылкой на оплату · '+to.label;
}
const api={install,contacts,buyerCheck,eligibleBuyer,eligibleRecipient,send,enabled};
export type Module=typeof api;
module.exports=api;
