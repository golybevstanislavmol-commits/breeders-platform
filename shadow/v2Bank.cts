'use strict';
import type { Db, Env, Order, OrderLine, PaymentProof, QueueState } from './v2Types.cts';

const {observation}:typeof import('./paymentObservation.mts')=require('./paymentObservation.mts');
type Observation=import('./paymentObservation.mts').BankObservation;
import type { Changes, Intent } from './v2PaymentEdits.mts';
const {sendEdit,matchesIntent}:typeof import('./v2PaymentEdits.mts')=require('./v2PaymentEdits.mts');
type Options={
  changes?:Changes;
  transport?:typeof fetch;onDenied?:()=>void;
  verify?(db:Db,order:Order):Promise<PaymentProof|undefined>;
};
type State='checking'|'pending'|'paid'|'expired'|'review';
type Payment={
  decline_attempted_at:Date|string|null;
  order_id:number;bank_number:string;bank_id:string|null;state:State;order_hash:string;terminal_hash:string;
  document_ref:string;document_number:string;document_version:string;invoice_ref:string;
  total_cents:number|string;credit_cents:number|string;amount_cents:number|string;
  page_hash:string;callback_hash:string;form_url:string|null;revision:number;expires_at:Date|string;
  checked_at:Date|string|null;
  verified_at:Date|string;page_number:string|null;suspended:boolean;
  request_hash:string|null;buyer_hash:string|null;invoice_version:string|null;
};
type Capture=Pick<Payment,'bank_id'|'bank_number'|'amount_cents'>;
type Snapshot={source:'bank';total:number;paid:number;due:number;checkedAt:string};
type Found={o:Order;p:Payment;active:boolean;canRenew:boolean;revising:boolean;observed:Observation|null;snapshot:Snapshot|null};
type Counts={daily:string|number;recent:string|number;shared:string|number};
type BankReply={
  amount?:number;currency?:string|number;orderId?:string;formUrl?:string;orderStatus?:number;actionCode?:number;
  paymentAmountInfo?:{approvedAmount?:number;paymentState?:string};
};
type Gateway={
  call(command:'register'|'decline'|'getOrderStatusExtended',args:Record<string,string|number>):Promise<BankReply>;
};
type GatewayApi={
  createOrderGateway(config:Env,request:typeof fetch):Gateway;
  inspectStatus(reply:BankReply,expected:{orderNumber:string;orderId:string|undefined;amount:number}):
    {state:State|'reversed'|'refunded'|'partial';orderId?:string;refunded:number};
  liveForm(value:unknown,id:unknown):value is string;
};
type PublicItem=Pick<OrderLine,'name'|'brand'|'sku'|'pack'|'qty'|'unit'>;
export type Contents={status:400|403|404|429}|{status:200;number:string;items:PublicItem[];delivery:number;total:number};
export type Balance={amount:number;paid:number;total:number;expiresAt:number};
export type Summary=Balance&{number:string;detail?:Observation['state']|'updating';state:State;formUrl?:string;ticket?:string;overpaid?:number};
export type Offer=Balance&{url:string};
export type Bank=ReturnType<typeof create>;


// Only the V2 ledger and its authorized online jobs are payment sources.
// The legacy payment worker and sberRegistration both depend on the legacy
// pool. Reuse only the stateless transport and strict bank status decoder.
const {createHash,createHmac,randomBytes}:typeof import('node:crypto')=require('node:crypto');
const {createOrderGateway,inspectStatus,liveForm}:GatewayApi=require('../src/payments/gateway');
const {guid}:{guid(id:unknown):id is string}=require('../src/onec/identity');
const {transaction,number}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {paymentOrigin}:typeof import('./publicHost.mts')=require('./publicHost.mts');
const tokenOK=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const {single}:import('./v2Sql.cts').Module=require('./v2Sql.cts');
const cents=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=999999999999;
const states=new Set(['paid','expired','review']);
const live=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&!/[\0\r\n]/.test(s);
const running=new WeakSet<Db>();

async function install(db:Db){
  await db.query(`CREATE TABLE IF NOT EXISTS v2.bank_payments (
    order_id integer PRIMARY KEY REFERENCES v2.orders(id),
    bank_number text NOT NULL UNIQUE CHECK(bank_number ~ '^LL2-KM-[0-9]{6,10}-[0-9a-f]{16}$'),
    bank_id uuid UNIQUE,
    state text NOT NULL CHECK(state IN ('checking','pending','paid','expired','review')),
    order_hash text NOT NULL,
    terminal_hash text NOT NULL,
    document_ref uuid UNIQUE NOT NULL,
    document_number text NOT NULL,
    document_version text NOT NULL,
    invoice_ref uuid UNIQUE NOT NULL,
    total_cents bigint NOT NULL CHECK(total_cents>0),
    credit_cents bigint NOT NULL CHECK(credit_cents>=0),
    amount_cents bigint NOT NULL CHECK(amount_cents BETWEEN 1 AND 999999999999),
    page_hash text NOT NULL UNIQUE,
    callback_hash text NOT NULL UNIQUE,
    form_url text,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    verified_at timestamptz NOT NULL,
    checked_at timestamptz,
    CHECK(total_cents=credit_cents+amount_cents),
    CHECK(state NOT IN ('paid','pending') OR bank_id IS NOT NULL)
  )`);
  await db.query('ALTER TABLE v2.bank_payments ADD COLUMN IF NOT EXISTS reflected_at timestamptz');
  await db.query(`ALTER TABLE v2.bank_payments
    ADD COLUMN IF NOT EXISTS request_hash text,
    ADD COLUMN IF NOT EXISTS buyer_hash text,
    ADD COLUMN IF NOT EXISTS invoice_version text,
    ADD COLUMN IF NOT EXISTS page_number text,
    ADD COLUMN IF NOT EXISTS decline_attempted_at timestamptz,
    ADD COLUMN IF NOT EXISTS suspended boolean NOT NULL DEFAULT false`);
  await db.query(`ALTER TABLE v2.queue
    ADD COLUMN IF NOT EXISTS edit_request jsonb,
    ADD COLUMN IF NOT EXISTS revision_due_at timestamptz,
    ADD COLUMN IF NOT EXISTS payment_snapshot jsonb,
    ADD COLUMN IF NOT EXISTS bank_observation jsonb,
    ADD COLUMN IF NOT EXISTS onec_snapshot jsonb,
    ADD COLUMN IF NOT EXISTS balance_due_at timestamptz`);
  // Keep a single active registration. Archive only terminal attempts
  // without a public token or bank form. The order's page persists.
  await db.query(`CREATE TABLE IF NOT EXISTS v2.bank_retired (
    bank_number text PRIMARY KEY,bank_id uuid NOT NULL UNIQUE,order_id integer NOT NULL REFERENCES v2.orders(id),
    document_ref uuid NOT NULL,invoice_ref uuid NOT NULL,credit_cents bigint NOT NULL,amount_cents bigint NOT NULL,
    created_at timestamptz NOT NULL,checked_at timestamptz NOT NULL
  )`);
  await db.query('ALTER TABLE v2.bank_retired ADD COLUMN IF NOT EXISTS captured boolean NOT NULL DEFAULT false');
  await db.query('CREATE INDEX IF NOT EXISTS v2_bank_captures ON v2.bank_retired(order_id) WHERE captured');
  // Before bank-only reconciliation the 1C adapter wrote this exact
  // untagged shape. Keep it for administrative history only.
  await db.query(`UPDATE v2.queue SET onec_snapshot=payment_snapshot
    WHERE target='bank' AND onec_snapshot IS NULL AND jsonb_typeof(payment_snapshot)='object'
      AND payment_snapshot ?& ARRAY['total','paid','due','checkedAt']
      AND (payment_snapshot-ARRAY['total','paid','due','checkedAt'])='{}'::jsonb`);
  // Preserve confirmed captures and still-active attempts only when the
  // entire original credit is backed by recorded acquiring receipts.
  // Do not reopen a suspended, expired or previously settled link.
  await db.query(`UPDATE v2.queue q SET payment_snapshot=jsonb_build_object('source','bank',
      'total',b.total_cents,'paid',CASE WHEN b.state='paid' THEN b.total_cents ELSE b.credit_cents END,
      'due',CASE WHEN b.state='paid' THEN 0 ELSE b.amount_cents END,'checkedAt',b.checked_at)
    FROM v2.bank_payments b JOIN v2.orders o ON o.id=b.order_id
    WHERE q.order_id=b.order_id AND q.target='bank' AND q.attempts=1
      AND q.payment_snapshot->>'source' IS DISTINCT FROM 'bank'
      AND b.checked_at IS NOT NULL AND b.bank_id IS NOT NULL AND b.total_cents=o.total_cents
      AND b.credit_cents=(SELECT coalesce(sum(r.amount_cents),0) FROM v2.bank_retired r
        WHERE r.order_id=b.order_id AND r.document_ref=b.document_ref AND r.captured)
      AND ((q.state='done' AND q.reason='bank_paid' AND b.state='paid') OR
        (q.state='processing' AND q.reason='bank_pending' AND b.state='pending'
         AND NOT b.suspended AND b.expires_at>clock_timestamp() AND b.form_url IS NOT NULL))`);
  await db.query(`CREATE INDEX IF NOT EXISTS v2_bank_due ON v2.queue(due_at,order_id)
    WHERE target='bank' AND state IN ('held','processing')`);
  await db.query(`CREATE INDEX IF NOT EXISTS v2_revisions_due ON v2.queue(revision_due_at,order_id)
    WHERE target='bank' AND revision_due_at IS NOT NULL`);
  await db.query(`CREATE INDEX IF NOT EXISTS v2_bank_recheck ON v2.queue(balance_due_at,order_id)
    WHERE target='bank' AND attempts=1`);
  // No phone numbers, submitted digits or IP addresses in the attempts ledger.
  await db.query(`CREATE TABLE IF NOT EXISTS v2.bank_item_attempts(
    order_id integer NOT NULL REFERENCES v2.bank_payments(order_id) ON DELETE CASCADE,
    network text NOT NULL, created timestamptz NOT NULL DEFAULT clock_timestamp()
  )`);
}

// No public.* reads, even to look up the last imported order. That boundary
// was fixed by the explicit cutover, never by merely starting a consumer.
const source=`FROM v2.orders o
  JOIN v2.queue q ON q.order_id=o.id AND q.target='bank' AND q.job_key='bank/'||o.number
  JOIN v2.queue u ON u.order_id=o.id AND u.target='onec' AND u.job_key='onec/'||o.number
  JOIN v2.order_cutover c ON c.singleton AND o.created_at>=c.confirmed_at
    AND o.id>c.imported_through AND o.id<=c.last_id`;
const eligible=`u.state='done' AND o.status IN ('new','confirmed','warehouse','to_ship','prepared') AND o.fee_cents IS NOT NULL
  AND o.details->>'payment'='online' AND o.details->>'version'='2'
  AND o.details->>'kind'=o.kind AND o.request_hash ~ '^[0-9a-f]{64}$'
  AND (o.channel='desk' AND o.actor_role IN ('manager','lead','admin') OR
       o.channel='shop' AND o.actor_role=o.kind AND (o.actor_id=o.user_id OR o.acting))
  AND NOT (o.details ?| ARRAY['trial','draft','preview','test','payment_review'])`;
const consumers=`(SELECT count(*)=2 FROM v2.order_consumers WHERE ready AND
  checked_at BETWEEN clock_timestamp()-interval '90 seconds' AND clock_timestamp())`;
const waiting=`q.revision_due_at IS NULL AND q.state='held' AND q.reason='awaiting_reconciliation' AND q.attempts=0
  AND q.payment_snapshot IS NULL AND NOT EXISTS (SELECT FROM v2.bank_retired WHERE order_id=o.id)
  AND NOT EXISTS (SELECT FROM v2.bank_payments WHERE order_id=o.id) AND ${consumers}`;
const processing="q.state='processing' AND q.attempts=1";
const readOrder=(db:Db,id:number,condition:string,stamp?:string)=>single<Order>(db,`SELECT o.* ${source}
  WHERE o.id=$1 AND ${eligible} AND ${condition} FOR UPDATE OF q,o,u`,stamp?[id,stamp]:[id]);
// Moving a verified order from confirmation into assembly changes its
// status, not its composition. Status is gated separately on every read.
const fingerprint=({status,...o}:Order)=>hash(JSON.stringify(o));
const buyerHash=(o:Order)=>hash(JSON.stringify([o.id,o.number,o.checkout_key,o.user_id,o.kind,
  o.channel,o.actor_id,o.details.buyerSubject,o.details.buyer_phone]));
const fields=(p:Payment,o:Order)=>p.order_hash===fingerprint(o)&&
  (Number(p.total_cents)===Number(o.total_cents)||(p.state==='paid'||p.state==='expired')&&p.request_hash===o.request_hash);
function proof(o:Order,d:PaymentProof|undefined,allowUncovered=false):d is PaymentProof{
  const total=Number(o.total_cents),age=Date.now()-Number(d?.checkedAt);
  return o.number===number(o.id)&&o.details.version===2&&
    cents(total)&&total>0&&o.details.feeCents===Number(o.fee_cents)&&Number(o.goods_cents)+Number(o.fee_cents)===total&&
    o.items.every(i=>Number.isInteger(i.qty)&&i.qty>0&&i.qty<=999&&cents(i.unit)&&i.unit>0)&&
    o.items.reduce((sum,i)=>sum+i.unit*i.qty,0)===Number(o.goods_cents)&&
    d?.posted===true&&(d.covered===true||allowUncovered&&d.covered===false)&&!d.closed&&!d.deleted&&!d.cancelled&&!d.ambiguous&&
    guid(d.ref)&&d.external===o.number&&live(d.number)&&live(d.version)&&d.currency==='643'&&d.total===total&&
    guid(d.invoice?.ref)&&d.invoice.posted===true&&!d.invoice.annulled&&!d.invoice.deleted&&d.invoice.total===total&&
    d.checkedAt instanceof Date&&age>=-5000&&age<=60000;
}
const sameDocument=(p:Payment,d:PaymentProof)=>p.document_ref===d.ref.toLowerCase()&&p.invoice_ref===d.invoice.ref.toLowerCase()&&
  p.document_number===d.number&&p.document_version===d.version&&(!p.invoice_version||p.invoice_version===d.invoice.version);
const snapshot=(total:number,paid:number,at:Date|string):Snapshot=>
  ({source:'bank',total,paid,due:total-paid,checkedAt:new Date(at).toISOString()});
const verifiedRecently=(p:Payment)=>Date.now()-Number(new Date(p.verified_at))<6*60000;
const msk=3*3600000;
// One stable site URL can span several time-limited acquiring sessions.
const expiry=()=>new Date(Math.floor(Date.now()/1000)*1000+30*86400000);
const expiredQueue="q.state='review' AND q.reason='bank_expired' AND q.attempts=1";
async function queue(db:Db,id:number,state:QueueState,reason:string,delay=0){
  await db.query(`UPDATE v2.queue SET state=$2,reason=$3,due_at=clock_timestamp()+$4*interval '1 second'
    WHERE order_id=$1 AND target='bank' AND state IN ('held','processing')`,[id,state,reason,delay]);
}
async function acquire(db:Db,pollOnly:boolean){
  return transaction(db,async()=>{
    const order=await single<Order>(db,`SELECT o.* ${source}
      WHERE ${eligible} AND (${pollOnly?processing:`(${waiting}) OR (${processing})`}) AND q.due_at<=clock_timestamp()
      ORDER BY q.due_at,q.order_id LIMIT 1 FOR UPDATE OF q,o,u SKIP LOCKED`);
    if(!order)return null;
    // Lease a verification only. An expired lease never authorizes another
    // registration: the permanent payment row and attempt counter do that.
    const q=await single<{attempts:number}>(db,`UPDATE v2.queue SET due_at=clock_timestamp()+interval '60 seconds'
      WHERE order_id=$1 AND target='bank' RETURNING attempts`,[order.id]);
    return {order,sent:q!.attempts!==0};
  });
}

function create(env:Env={}, {transport,verify,onDenied,changes}:Options={}){
  const site=paymentOrigin(env);
  const {V2_SBER_ENABLED:enabled,V2_SBER_USERNAME:user,V2_SBER_PASSWORD:password,
    V2_SBER_SECRET:secret,V2_SBER_CA_PEM:ca}=env;
  const ready=enabled==='1'&&live(user)&&live(password)&&live(secret)&&secret.trim().length>=32&&
    typeof transport==='function'&&typeof verify==='function';
  // No default process.env or default network function. The gateway allows
  // only its built-in HTTPS host. Never forward the caller's whole environment.
  const bank=ready?createOrderGateway({SBER_PROD_USERNAME:user,SBER_PROD_PASSWORD:password,
    SBER_PROD_CA_PEM:ca,SBER_ORDER_LINKS:'1'},transport):undefined;
  function failureReason(error:unknown){
    return (error as {reason?:string}|null)?.reason;
  }
  function denied(error:unknown){
    if(['http_401','http_403','http_429','access_denied'].includes(failureReason(error)??''))onDenied?.();
  }
  const terminal=ready&&hash(user);
  const token=(purpose:string,n:string)=>createHmac('sha256',secret!).update('LL2/sber/'+purpose+'/'+n).digest('base64url');
  const page=(n:string)=>site+'/v2/pay/'+token('page',n);

  // This path only admits an order with no previous attempt. The 1C
  // adapter confirms the order and invoice, never a payment or credit.
  async function reserve(db:Db,order:Order,doc:PaymentProof|undefined){
    return transaction(db,async()=>{
      const o=await readOrder(db,order.id,waiting);
      if(!o||fingerprint(order)!==fingerprint(o)||!proof(o,doc))return null;
      await db.query(`UPDATE v2.queue SET payment_snapshot=$2::jsonb,balance_due_at=clock_timestamp()+interval '5 minutes'
        WHERE order_id=$1 AND target='bank'`,[o.id,JSON.stringify(snapshot(doc.total,0,doc.checkedAt))]);
      const n='LL2-'+o.number+'-'+randomBytes(8).toString('hex');
      const p=await single<Payment>(db,`INSERT INTO v2.bank_payments(order_id,bank_number,state,order_hash,terminal_hash,
          document_ref,document_number,document_version,invoice_ref,total_cents,credit_cents,
          amount_cents,page_hash,callback_hash,expires_at,verified_at,request_hash,buyer_hash,invoice_version)
        VALUES($1,$2,'checking',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT DO NOTHING RETURNING *`,[o.id,n,fingerprint(o),terminal,doc.ref,doc.number,
          doc.version,doc.invoice.ref,doc.total,0,doc.total,hash(token('page',n)),
          hash(token('callback',n)),expiry(),doc.checkedAt,o.request_hash,buyerHash(o),doc.invoice.version??null]);
      if(!p){
        await queue(db,o.id,'review','bank_document_duplicate');
        return null;
      }
      await db.query(`UPDATE v2.queue SET attempts=attempts+1,state='processing',reason='bank_check',
        due_at=clock_timestamp()+interval '60 seconds' WHERE order_id=$1 AND target='bank'`,[o.id]);
      return p;
    });
  }

  // A stale result must not overwrite a concurrent paid receipt. Retain no
  // raw response, exception, card data, credentials or callback content.
  async function save(db:Db,p:Payment,state:State,bankId=p.bank_id,form=p.form_url,
      observed:Observation|{state:'unavailable';checkedAt:string}|null=null){
    return transaction(db,async()=>{
      const o=await readOrder(db,p.order_id,processing);
      if(!o||!fields(p,o)||p.terminal_hash!==terminal)return null;
      const done=states.has(state);
      const saved=await single<Payment>(db,`UPDATE v2.bank_payments SET state=$3,bank_id=$4,form_url=$5,
          checked_at=clock_timestamp(),revision=revision+1
        WHERE order_id=$1 AND revision=$2 AND state IN ('checking','pending')
          AND NOT EXISTS (SELECT FROM v2.bank_retired WHERE bank_id=$4) RETURNING *`,
        [p.order_id,p.revision,state,bankId,done?null:form]);
      if(!saved)return null;
      // This diagnostic accompanies the same revision as the locked payment.
      // The money snapshot remains the sole basis for eligibility.
      await db.query(`UPDATE v2.queue SET bank_observation=$2::jsonb WHERE order_id=$1 AND target='bank'`,
        [p.order_id,observed&&JSON.stringify(observed)]);
      if(state==='paid'){
        // The gateway checked the exact registered amount. Count this
        // capture once plus only archived successful bank attempts.
        const previous=await single<{sum:string}>(db,`SELECT coalesce(sum(amount_cents),0) AS sum
          FROM v2.bank_retired WHERE order_id=$1 AND document_ref=$2 AND captured`,[p.order_id,p.document_ref]);
        const paid=Number(previous!.sum)+Number(saved.amount_cents);
        const balance=snapshot(Number(o.total_cents),paid,saved.checked_at!);
        const reason=balance.due>0?'bank_review':'bank_paid';
        await db.query(`UPDATE v2.queue SET state='done',reason=$2,payment_snapshot=$3::jsonb
          WHERE order_id=$1 AND target='bank'`,[o.id,reason,JSON.stringify(balance)]);
        return saved;
      }
      if(!done&&p.suspended){
        await db.query(`UPDATE v2.queue SET due_at=clock_timestamp()+interval '45 seconds'
          WHERE order_id=$1 AND target='bank'`,[p.order_id]);
      }else await queue(db,p.order_id,done?'review':'processing','bank_'+state,done?0:45);
      return saved;
    });
  }
  async function register(db:Db,p:Payment){
    try{
      const sent=await bank!.call('register',{
        orderNumber:p.bank_number,amount:Number(p.amount_cents),currency:'643',
        expirationDate:new Date(+new Date(p.expires_at)+msk).toISOString().slice(0,19),
        returnUrl:page(p.page_number||p.bank_number),
        dynamicCallbackUrl:site+'/v2/sber/'+token('callback',p.bank_number)
      });
      if((sent.amount===undefined||sent.amount===Number(p.amount_cents))&&
        (sent.currency===undefined||String(sent.currency)==='643')&&guid(sent.orderId)&&liveForm(sent.formUrl,sent.orderId))
        return save(db,p,'pending',sent.orderId,sent.formUrl);
    }catch(e){denied(e) /* A timeout may be an accepted registration. Reconcile by number. */}
    return save(db,p,'checking');
  }
  const untouched=(reply:BankReply,obs:Observation|null)=>obs?.state==='pending'&&reply.orderStatus===0&&
    !reply.paymentAmountInfo?.approvedAmount&&[undefined,'CREATED','REGISTERED'].includes(reply.paymentAmountInfo?.paymentState);
  async function poll(db:Db,p:Payment){
    if(!p||p.terminal_hash!==terminal||states.has(p.state))return null;
    const orderNumber=p.bank_number,orderId=p.bank_id||undefined,amount=Number(p.amount_cents);
    let reply;
    try{
      reply=await bank!.call('getOrderStatusExtended',{...(orderId?{orderId}:{orderNumber}),language:'ru'});
    }catch(e){
      denied(e);
      const absent=failureReason(e)==='order_not_found'&&!orderId;
      return save(db,p,absent?'review':'checking',p.bank_id,p.form_url,absent?null:{state:'unavailable',checkedAt:new Date().toISOString()});
    }
    const result=inspectStatus(reply,{orderNumber,orderId,amount});
    const id=orderId||result.orderId;
    const observed=observation(reply,result);
    const record=(state:State,bankId=p.bank_id,form=p.form_url)=>save(db,p,state,bankId,form,observed);
    // A local deadline, a hold or a transport timeout cannot release a new
    // payment. Require the bank to report closure without any captured funds.
    if(guid(id)&&(result.state==='expired'||result.state==='reversed')&&!reply.paymentAmountInfo?.approvedAmount)
      return record('expired',id);
    if(!guid(id)||result.state!=='paid'&&result.state!=='pending')return record('review');
    if(result.state!=='pending')return record(result.state,id);
    // Status 1 is a hold, 5 is in process. Do not offer the form again.
    const payable=untouched(reply,observed);
    const form=p.form_url||reply.formUrl;
    if(!payable)return record('checking',id);
    // Never fabricate a form URL from an ID recovered after a timeout.
    if(!liveForm(form,id))return record('review',id);
    return record('pending',id,form);
  }
  // A paid order may have a *separate*, already approved revision. Require
  // the exact transition plus the currently bound document and invoice. We
  // never edit the order or infer permission from a changed 1C total.
  async function approved(db:Db,o:Order,p:Payment,d:PaymentProof){
    if(p.state!=='paid'||!p.checked_at||!p.bank_id||!p.request_hash||p.buyer_hash!==buyerHash(o)||
       p.document_ref!==d.ref.toLowerCase()||p.document_number!==d.number||p.document_version===d.version||
       !live(d.invoice.version)||!p.invoice_version||
       p.invoice_ref===d.invoice.ref.toLowerCase()&&p.invoice_version===d.invoice.version)return false;
    return !!await single(db,`SELECT c.version FROM v2.order_changes c
      JOIN v2.onec_documents x ON x.order_id=c.order_id AND x.request_hash=c.after_hash AND x.stage='done'
      WHERE c.order_id=$1 AND c.before_hash=$2 AND c.after_hash=$3 AND c.before_cents=$4 AND c.after_cents=$5
        AND x.ref=$6 AND x.version=$7 AND x.invoice_ref=$8 AND x.invoice_version=$9
        AND x.external=$10 AND x.number=$11
        AND NOT EXISTS (SELECT FROM v2.order_changes newer WHERE newer.order_id=c.order_id AND newer.version>c.version)
      FOR SHARE OF c,x`,[o.id,p.request_hash,o.request_hash,p.total_cents,o.total_cents,d.ref,d.version,
        d.invoice.ref,d.invoice.version,d.external,d.number]);
  }
  // A top-up requires an approved change. Replacing an expired session
  // instead requires the identical document and exact unpaid balance.
  async function reconcile(db:Db,o:Order,p:Payment,d:PaymentProof,paid:number,revised:boolean,renew=false){
    return transaction(db,async()=>{
      const condition=renew?expiredQueue:revised?"q.state='done' AND q.reason='bank_review'":processing;
      const locked=await readOrder(db,o.id,condition+" AND q.revision_due_at IS NULL AND q.payment_snapshot->>'source'='bank' AND "+consumers);
      if(!locked||fingerprint(locked)!==fingerprint(o)||p.terminal_hash!==terminal||!proof(locked,d))return;
      if(revised?!await approved(db,locked,p,d):!fields(p,locked)||!sameDocument(p,d))return;
      const row=await single<Payment>(db,`SELECT * FROM v2.bank_payments
        WHERE order_id=$1 AND revision=$2 AND bank_number=$3 AND state=$4 FOR UPDATE`,
        [o.id,p.revision,p.bank_number,p.state]);
      if(!row||paid!==Number(revised?row.total_cents:row.credit_cents))return;
      const balance=snapshot(d.total,paid,d.checkedAt);
      if(renew&&(revised||row.state!=='expired'||!row.bank_id||row.suspended||
          row.bank_id!==p.bank_id||row.request_hash!==locked.request_hash||row.buyer_hash!==buyerHash(locked)||
          +new Date(row.expires_at)>Date.now()||balance.due!==Number(row.amount_cents)||balance.due<=0))return;
      return commitBalance(db,locked,row,d,balance,(revised||renew)&&balance.due>0);
    });
  }
  async function commitBalance(db:Db,o:Order,row:Payment,d:PaymentProof,balance:Snapshot,next:boolean){
      const paid=balance.paid;
      if(next&&(!row.bank_id||!['expired','paid'].includes(row.state)||balance.due<=0||!d.covered))
        throw Error('UNCONFIRMED_PAYMENT');
      const reason=next?'bank_check':balance.due<=0?'bank_paid':'bank_pending';
      await db.query(`UPDATE v2.queue SET payment_snapshot=$2::jsonb,reason=$3,
          bank_observation=CASE WHEN $4 THEN NULL ELSE bank_observation END,
          balance_due_at=clock_timestamp()+interval '5 minutes',
          state=CASE WHEN $4 THEN 'processing' WHEN $3='bank_paid' THEN 'done' ELSE state END,
          due_at=CASE WHEN $4 THEN clock_timestamp()+interval '60 seconds' ELSE due_at END
        WHERE order_id=$1 AND target='bank'`,[o.id,JSON.stringify(balance),reason,next]);
      if(next){
        await db.query(`INSERT INTO v2.bank_retired(bank_number,bank_id,order_id,document_ref,invoice_ref,
            credit_cents,amount_cents,created_at,checked_at,captured)
          SELECT bank_number,bank_id,order_id,document_ref,invoice_ref,credit_cents,amount_cents,created_at,checked_at,state='paid'
          FROM v2.bank_payments WHERE order_id=$1 AND state=$2`,[o.id,row.state]);
        const n='LL2-'+o.number+'-'+randomBytes(8).toString('hex');
        return single<Payment>(db,`UPDATE v2.bank_payments SET page_number=coalesce(page_number,bank_number),
            bank_number=$2,bank_id=NULL,state='checking',form_url=NULL,credit_cents=$3,amount_cents=$4,
            callback_hash=$5,created_at=clock_timestamp(),expires_at=$6,verified_at=$7,checked_at=NULL,
            suspended=false,decline_attempted_at=NULL,revision=revision+1,reflected_at=NULL,order_hash=$8,request_hash=$9,
            total_cents=$10,document_version=$11,invoice_ref=$12,invoice_version=$13
          WHERE order_id=$1 RETURNING *`,[o.id,n,paid,balance.due,hash(token('callback',n)),expiry(),d.checkedAt,
            fingerprint(o),o.request_hash,d.total,d.version,d.invoice.ref,d.invoice.version??null]);
      }
      // On a reduction preserve the exact amount captured by the gateway.
      // Bind the paid page to the approved revision without charging again.
      return single<Payment>(db,`UPDATE v2.bank_payments SET verified_at=$2,suspended=false,revision=revision+1,
          order_hash=$3,request_hash=$4,document_version=$5,invoice_ref=$6,invoice_version=$7 WHERE order_id=$1 RETURNING *`,
        [o.id,d.checkedAt,fingerprint(o),o.request_hash,d.version,d.invoice.ref,d.invoice.version??null]);
  }
  async function verifiedPaid(db:Db,o:Order,p:Payment,revised:boolean){
    const prior=(await db.query<Capture>(`SELECT bank_number,bank_id,amount_cents FROM v2.bank_retired
      WHERE order_id=$1 AND document_ref=$2 AND captured`,[o.id,p.document_ref])).rows;
    if(revised)prior.push(p);
    if(prior.length>8||new Set(prior.map(r=>r.bank_id)).size!==prior.length)return;
    let paid=0;
    for(const r of prior){
      const amount=Number(r.amount_cents);
      if(!r.bank_id||await checkImported({orderId:r.bank_id,orderNumber:r.bank_number,amount})!=='paid')return;
      paid+=amount;
    }
    // Never substitute the former balance from a mixed-source registration.
    if(!cents(paid)||paid!==Number(revised?p.total_cents:p.credit_cents))return;
    return paid;
  }
  async function verifiedBalance(db:Db,o:Order,p:Payment,revised:boolean){
    const paid=await verifiedPaid(db,o,p,revised);
    if(paid===undefined)return;
    const doc=await verify!(db,o);
    return doc&&{doc,paid};
  }
  async function refresh(db:Db,o:Order,p:Payment,revised=false){
    let result;
    try{result=await verifiedBalance(db,o,p,revised)}catch(error){await markRevision(db,o,error)}
    if(!result){
      // Do not expose the old offer or treat an outage as terminal. The
      // compare-and-set cannot suppress a concurrently captured payment.
      if(p.state==='pending')await db.query(`UPDATE v2.bank_payments SET suspended=true,revision=revision+1
        WHERE order_id=$1 AND revision=$2 AND state='pending' AND NOT suspended`,[o.id,p.revision]);
      return {state:'checking' as const};
    }
    const {doc:d,paid}=result;
    if(!proof(o,d)||!revised&&!sameDocument(p,d)){
      if(p.state==='pending')await save(db,p,'review');
      return {state:'review' as const};
    }
    const next=await reconcile(db,o,p,d,paid,revised);
    if(!next)return {state:'checking' as const};
    return {state:next.suspended?'review' as const:next.state,next};
  }
  // One independent lease per balance, shared by all replicas. A gateway
  // status poll must continue even when 1C is offline or on backoff.
  async function recheck(db:Db){
    const id=await single<{order_id:number;revised:boolean}>(db,`UPDATE v2.queue lease
      SET balance_due_at=clock_timestamp()+interval '5 minutes',
          reason=CASE WHEN picked.revised THEN 'bank_review' ELSE lease.reason END
      FROM (SELECT o.id,b.state='paid' AND b.request_hash<>o.request_hash AS revised ${source}
        JOIN v2.bank_payments b ON b.order_id=o.id
        WHERE ${eligible} AND ${consumers} AND q.revision_due_at IS NULL AND q.attempts=1 AND q.payment_snapshot->>'source'='bank' AND
          (q.balance_due_at IS NULL OR q.balance_due_at<=clock_timestamp() OR
           q.reason='bank_paid' AND b.request_hash<>o.request_hash) AND
          ((${processing} AND b.state='pending')
          OR (q.state='done' AND b.state='paid' AND b.request_hash<>o.request_hash AND q.reason IN ('bank_paid','bank_review')))
        ORDER BY q.balance_due_at NULLS FIRST,o.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED) picked
      WHERE lease.order_id=picked.id AND lease.target='bank' RETURNING lease.order_id,picked.revised`);
    if(!id)return {state:'idle'};
    const current=await find(db,'o.id',id.order_id,false,id.revised);
    if(!current)return {state:'review'};
    const {p,o}=current;
    const {state,next}=await refresh(db,o,p,id.revised);
    if(next&&next.bank_number!==p.bank_number)return {state:(await register(db,next))?.state||'checking'};
    return {state};
  }
  // Existing document polls signal work. No extra periodic per-order scan of 1C.
  async function markRevision(db:Db,o:Order,error:unknown){
    if(!changes||!(error instanceof Error)||!['ONEC_DOCUMENT','ONEC_INVOICE','ONEC_CHANGED'].includes(error.message))return;
    await db.query(`UPDATE v2.queue SET revision_due_at=coalesce(revision_due_at,clock_timestamp())
      WHERE target='bank' AND order_id=$1 AND EXISTS (SELECT FROM v2.orders WHERE id=$1 AND request_hash=$2)`,
      [o.id,o.request_hash]);
  }

  // A decline is only for an untouched, registered payment. Never try to
  // reverse, refund or cancel a hold. A lost reply is resolved by reading.
  async function finalAttempt(db:Db,o:Order,p:Payment,replace:boolean){
    if(!p.bank_id||p.terminal_hash!==terminal||!fields(p,o)||p.buyer_hash!==buyerHash(o)||p.request_hash!==o.request_hash)return;
    const expected={orderId:p.bank_id,orderNumber:p.bank_number,amount:Number(p.amount_cents)};
    const status=await importedStatus(expected);
    let outcome=status?.observed;
    if(!outcome)return;
    if(outcome.state==='pending'&&replace&&status?.untouched&&p.state==='pending'&&!p.decline_attempted_at){
      const claim=await single(db,`UPDATE v2.bank_payments b SET decline_attempted_at=clock_timestamp(),suspended=true,
          revision=revision+1 FROM v2.orders o,v2.queue q
        WHERE b.order_id=$1 AND b.revision=$2 AND b.bank_id=$3 AND b.state='pending' AND b.decline_attempted_at IS NULL
          AND o.id=b.order_id AND o.request_hash=$4 AND o.status IN ('new','confirmed','warehouse','to_ship','prepared')
          AND q.order_id=b.order_id AND q.target='bank' AND q.revision_due_at IS NOT NULL
        RETURNING b.revision`,[o.id,p.revision,p.bank_id,o.request_hash]);
      if(!claim)return;
      p.revision++;
      p.decline_attempted_at=new Date();
      try{await bank!.call('decline',{orderId:p.bank_id})}catch(e){denied(e)}
      outcome=await inspectImported(expected);
      if(!outcome)return;
    }
    if(outcome.state==='paid'){
      if(p.state!=='paid'){
        if(!['pending','checking'].includes(p.state))return;
        const paid=await save(db,p,'paid',p.bank_id,null,outcome);
        if(!paid)return;
        Object.assign(p,paid);
      }
    }else if(p.state==='paid')return;
    else if(outcome.state==='expired'||p.decline_attempted_at&&['declined','reversed'].includes(outcome.state)){
      if(p.state!=='expired'){
        if(!['pending','checking'].includes(p.state))return;
        const closed=await save(db,p,'expired',p.bank_id,null,outcome);
        if(!closed)return;
        Object.assign(p,closed);
      }
    }else if(!(outcome.state==='pending'&&status?.untouched&&!replace&&!p.decline_attempted_at&&p.state==='pending'))return;
    return verifiedPaid(db,o,p,p.state==='paid');
  }

  async function processRevision(db:Db,adapter:Changes){
    // A crash after a write is ambiguous. Never automatically treat a
    // document still carrying its former Posted flag as a confirmed edit.
    await db.query(`UPDATE v2.queue SET edit_request=edit_request||'{"stage":"review"}'::jsonb
      WHERE target='bank' AND revision_due_at<=clock_timestamp() AND edit_request->>'stage'='sending'`);
    const lease=await single<Order&{previous:Payment|null;intent:Intent|null;lease:string}>(db,`
      UPDATE v2.queue job SET revision_due_at=clock_timestamp()+interval '2 minutes'
      FROM (SELECT o.*,to_jsonb(b) AS previous,q.edit_request AS intent ${source}
        LEFT JOIN v2.bank_payments b ON b.order_id=o.id
        WHERE ${eligible} AND ${consumers} AND q.revision_due_at<=clock_timestamp()
          AND coalesce(q.edit_request->>'stage','') NOT IN ('review','sending')
          AND ((q.attempts=0 AND q.state='held' AND q.reason='awaiting_reconciliation' AND b.order_id IS NULL)
            OR (q.attempts=1 AND q.payment_snapshot->>'source'='bank' AND b.state IN ('pending','paid','expired')))
        ORDER BY q.revision_due_at,o.id LIMIT 1 FOR UPDATE OF o,u,q SKIP LOCKED) picked
      WHERE job.order_id=picked.id AND job.target='bank'
      RETURNING picked.*,job.revision_due_at::text AS lease`);
    if(!lease)return;
    const {previous:p,intent,lease:stamp,...o}=lease;
    const wait={state:'held'};
    if(intent?.stage==='queued'){
      if(p&&await finalAttempt(db,o,p,false)===undefined)return wait;
      await sendEdit(db,o,intent,adapter);
      return wait;
    }
    const edit=intent&&intent.stage!=='rejected'?intent:null;
    let revision;
    try{revision=await adapter.inspectRevision(db,o)}catch{return wait}
    if(!revision||edit&&(edit.before!==o.request_hash||!matchesIntent(edit,revision)))return wait;
    const d=revision.proof;
    const edited={...o,items:revision.items,total_cents:revision.total,goods_cents:revision.goods};
    if(!proof(edited,d,true)||p&&(p.document_ref!==d.ref.toLowerCase()||p.document_number!==d.number))return wait;
    const replace=!!p&&(!d.covered||Number(p.total_cents)!==revision.total);
    const paid=p?await finalAttempt(db,o,p,replace):0;
    if(paid===undefined||!proof(edited,d,true))return wait;
    // Lock the original order, read-back proof, and exact bank attempt together.
    // No network calls inside the transaction, including on a competing worker.
    const result=await transaction(db,async()=>{
      const locked=await readOrder(db,o.id,"q.revision_due_at=$2::timestamptz AND "+consumers,stamp);
      if(!locked||fingerprint(locked)!==fingerprint(o)||!proof(edited,d,true))return;
      const row=await single<Payment>(db,'SELECT * FROM v2.bank_payments WHERE order_id=$1 FOR UPDATE',[o.id]);
      if(p?(!row||row.revision!==p.revision||row.bank_id!==p.bank_id||row.state!==p.state):!!row)return;
      const next=await adapter.applyRevision(db,locked,revision,edit?.author);
      if(!proof(next,d,true)||buyerHash(next)!==buyerHash(o))throw Error('REVISION_MISMATCH');
      await db.query(`UPDATE v2.queue SET edit_request=NULL,revision_due_at=NULL WHERE order_id=$1 AND target='bank'`,[o.id]);
      if(!row){
        await db.query("UPDATE v2.queue SET due_at=clock_timestamp() WHERE order_id=$1 AND target='bank'",[o.id]);
        return;
      }
      const balance=snapshot(d.total,paid,d.checkedAt);
      const due=balance.due>0;
      if(due&&!d.covered){
        // The warehouse has released its documents. Save the confirmed items,
        // but do not offer payment until the new shipment covers every line.
        await db.query(`UPDATE v2.bank_payments SET revision=revision+1,suspended=true,
            order_hash=$2,request_hash=$3,document_version=$4,invoice_ref=$5,invoice_version=$6
          WHERE order_id=$1`,[o.id,fingerprint(next),next.request_hash,d.version,d.invoice.ref,d.invoice.version??null]);
        await db.query(`UPDATE v2.queue SET reason='bank_repricing',bank_observation=NULL,
            payment_snapshot=$2,revision_due_at=clock_timestamp()+interval '5 minutes'
          WHERE order_id=$1 AND target='bank'`,[o.id,balance]);
        return;
      }
      // A normal expiry still requires a visit to the public page. A
      // metadata-only revision must not turn it into a background renewal.
      if(due&&row.state==='expired'&&!row.decline_attempted_at&&!revision.changed&&!row.suspended){
        await db.query(`UPDATE v2.bank_payments SET document_version=$2,invoice_ref=$3,invoice_version=$4,
          revision=revision+1 WHERE order_id=$1`,[o.id,d.version,d.invoice.ref,d.invoice.version??null]);
        return;
      }
      const rotate=due&&row.state!=='pending';
      return commitBalance(db,next,row,d,balance,rotate);
    });
    if(result&&result.bank_number!==p?.bank_number)return {state:(await register(db,result))?.state||'checking'};
    return {state:result?.state||'held'};
  }

  async function tick(db:Db,pollOnly=false){
    if(!ready)return {state:'disabled'};
    // Each connection is dedicated to one worker cycle. Different processes
    // and connections still coordinate through row locks and unique keys.
    if(running.has(db))return {state:'idle'};
    running.add(db);
    try{return await processNext(db,pollOnly)}finally{running.delete(db)}
  }
  async function processNext(db:Db,pollOnly:boolean){
    if(!pollOnly&&changes){
      const revision=await processRevision(db,changes);
      if(revision)return revision;
    }
    const job=await acquire(db,pollOnly);
    if(!job)return pollOnly?{state:'idle'}:recheck(db);
    const {order:o,sent}=job;
    if(sent){
      const p=await single<Payment>(db,'SELECT * FROM v2.bank_payments WHERE order_id=$1',[o.id]);
      if(!p||!fields(p,o)||p.terminal_hash!==terminal){
        await queue(db,o.id,'review','bank_identity_changed');
        return {state:'review'};
      }
      return {state:(await poll(db,p))?.state||'checking'};
    }
    let d;
    try{d=await verify!(db,o)}catch(error){await markRevision(db,o,error);return {state:'held'}}
    const p=await reserve(db,o,d);
    return {state:p?(await register(db,p))?.state||'checking':'held'};
  }

  async function find(db:Db,where:'o.id'|'b.page_hash'|'b.callback_hash',value:number|string,lock=false,revised=false){
    const row=await single<Order&{payment:Payment;active:boolean;can_renew:boolean;revising:boolean;observed:Observation|null;snapshot:Snapshot|null}>(db,`SELECT o.*,to_jsonb(b) AS payment,
      q.payment_snapshot AS snapshot,q.bank_observation AS observed,q.revision_due_at IS NOT NULL AS revising,(${consumers} AND q.state='processing') AS active,
      (${expiredQueue} AND ${consumers} AND b.state='expired' AND b.expires_at<=clock_timestamp()
        AND (q.bank_observation IS NULL OR q.bank_observation->>'state'='expired')) AS can_renew ${source}
      JOIN v2.bank_payments b ON b.order_id=o.id
      WHERE ${eligible} AND ${where}=$1 AND q.attempts=1 AND q.state IN ('processing','review','done')
      ${lock?'FOR SHARE OF o,b,q,u':''}`,[value]);
    if(!row||row.snapshot?.source!=='bank')return null;
    const {payment:p,active,can_renew:canRenew,revising,observed,snapshot,...o}=row;
    if(p.terminal_hash!==terminal||(!fields(p,o)&&!(revised&&p.state==='paid'&&p.buyer_hash===buyerHash(o))))return null;
    return {o,p,active,canRenew,revising,observed,snapshot};
  }
  function payable(found:Found|null):found is Found&{p:{form_url:string}}{
    if(!found?.active||found.revising)return false;
    const {p,snapshot:s}=found;
    if(!s||s.total!==Number(p.total_cents)||s.paid!==Number(p.credit_cents)||s.due!==Number(p.amount_cents))return false;
    return p.state==='pending'&&!p.suspended&&verifiedRecently(p)&&+new Date(p.expires_at)>Date.now()&&
      p.page_hash===hash(token('page',p.page_number||p.bank_number))&&liveForm(p.form_url,p.bank_id);
  }
  const breakdown=(p:Payment):Balance=>({amount:Number(p.amount_cents),paid:Number(p.credit_cents),total:Number(p.total_cents),
    expiresAt:+new Date(p.expires_at)});
  async function offer(db:Db,id:number):Promise<Offer|null>{
    if(!ready||!Number.isSafeInteger(id)||id<1||id>2147483647)return null;
    const found=await find(db,'o.id',id);
    return payable(found)?{url:page(found.p.page_number||found.p.bank_number),...breakdown(found.p)}:null;
  }
  const link=async(db:Db,id:number)=>(await offer(db,id))?.url||null;
  async function lookup(db:Db,key:string,lock=false){
    if(!ready||!tokenOK(key))return null;
    const found=await find(db,'b.page_hash',hash(key),lock);
    return found&&token('page',found.p.page_number||found.p.bank_number)===key?found:null;
  }
  // Reproduce V1's per-order and network limits, shared across all replicas.
  // Only the order's buyer can unlock items, never the delivery recipient.
  async function contents(db:Db,key:string,digits:unknown,ip?:string):Promise<Contents>{
    if(!ready||!tokenOK(key))return {status:404};
    if(typeof digits!=='string'||!/^\d{4}$/.test(digits))return {status:400};
    return transaction(db,async()=>{
      const found=await lookup(db,key,true);
      if(!payable(found))return {status:404};
      const {o}=found;
      const phone=o.details.buyer_phone;
      if(typeof phone!=='string'||!/^\+?7\d{10}$/.test(phone))return {status:404};
      const args=[o.id,token('items-network',ip||'unknown')];
      await db.query('SELECT pg_advisory_xact_lock(915360)');
      await db.query("DELETE FROM v2.bank_item_attempts WHERE created<=now()-interval '1 day'");
      const limits=await single<Counts>(db,`SELECT count(*) FILTER(WHERE order_id=$1) AS daily,
        count(*) FILTER(WHERE order_id=$1 AND created>now()-interval '15 minutes') AS recent,
        count(*) FILTER(WHERE network=$2 AND created>now()-interval '15 minutes') AS shared
        FROM v2.bank_item_attempts WHERE order_id=$1 OR network=$2`,args);
      if(+limits!.daily>=20||+limits!.recent>=5||+limits!.shared>=30)return {status:429};
      if(phone.slice(-4)!==digits){
        await db.query('INSERT INTO v2.bank_item_attempts(order_id,network) VALUES($1,$2)',args);
        return {status:403};
      }
      const items=o.items.map(({name,brand,sku,pack,qty,unit})=>({name,brand,sku,pack,qty,unit}));
      return {status:200,number:o.number,items,delivery:Number(o.fee_cents),total:Number(o.total_cents)};
    });
  }
  function mayRenew(found:Found){
    const {o,p,snapshot:s}=found;
    return !found.revising&&found.canRenew&&!!p.bank_id&&!p.suspended&&p.state==='expired'&&
      p.buyer_hash===buyerHash(o)&&p.request_hash===o.request_hash&&
      !!s&&s.source==='bank'&&s.total===Number(o.total_cents)&&s.paid===Number(p.credit_cents)&&
      s.due===Number(p.amount_cents)&&s.due>0&&s.total===s.paid+s.due;
  }
  async function resumePage(db:Db,id:number){
    const found=ready&&await find(db,'o.id',id);
    if(!found||!mayRenew(found))return;
    const n=found.p.page_number||found.p.bank_number;
    if(found.p.page_hash===hash(token('page',n)))return page(n);
  }
  // Only opening the public payment page can roll over an expired session.
  // The worker, a callback, a status check or an old POST never registers it.
  const renewing=new Map<string,Promise<Summary>>();
  async function continueExpired(db:Db,found:Found,info:Balance&{number:string}):Promise<Summary>{
    const key=found.p.bank_number;
    const running=renewing.get(key);
    if(running)return running;
    const task=renewPage(db,found,info);
    renewing.set(key,task);
    try{return await task}finally{renewing.delete(key)}
  }
  async function renewPage(db:Db,found:Found,info:Balance&{number:string}):Promise<Summary>{
    const {o,p}=found;
    const wait:Summary={...info,state:'checking'};
    if(!mayRenew(found)||!p.bank_id)return {...info,state:'expired'};
    const receipt=await inspectImported({orderId:p.bank_id,orderNumber:p.bank_number,amount:info.amount});
    if(!receipt)return wait;
    if(receipt.state!=='expired')return {...info,state:'review'};
    let verified;
    try{verified=await verifiedBalance(db,o,p,false)}catch{return wait}
    if(!verified)return wait;
    // Lock and revalidate the exact order, payment revision and remaining
    // balance before retiring this attempt. Only the winning task registers.
    const next=await reconcile(db,o,p,verified.doc,verified.paid,false,true);
    if(!next)return wait;
    const saved=await register(db,next);
    if(!saved||saved.state!=='pending')return wait;
    const current=await find(db,'o.id',o.id);
    if(!payable(current)||saved.revision!==current.p.revision)return wait;
    return confirmation(current.p,o.number);
  }
  function confirmation(p:Payment&{form_url:string},number:string,ticket?:string):Summary{
    const expected=token('confirm',p.bank_number+'/'+p.amount_cents+'/'+p.bank_id+'/'+p.request_hash);
    return {number,...breakdown(p),state:'pending',...(ticket===expected?{formUrl:p.form_url}:{ticket:expected})};
  }
  async function open(db:Db,key:string,ticket?:string,allowRenewal=false):Promise<Summary|null>{
    const found=await lookup(db,key);
    if(!found)return null;
    const {o,p}=found;
    const info={number:o.number,...breakdown(p)};
    const settled=(s:Snapshot):Summary=>({...info,total:s.total,state:'paid',amount:0,paid:s.paid,
      ...(s.due<0?{overpaid:-s.due}:{})});
    if(found.revising){
      // The original attempt keeps its exact bank amount while the warehouse
      // confirms a revised order. Display only the balance for this revision.
      const total=Number(o.total_cents),s=found.snapshot;
      if(!s||s.total!==total||!cents(s.paid)||s.due!==total-s.paid)return null;
      return {...info,total,paid:s.paid,amount:Math.max(0,s.due),state:'checking',detail:'updating'};
    }
    if(p.state==='expired'&&['declined','reversed'].includes(found.observed?.state??'')&&found.snapshot&&found.snapshot.due>0)
      return {...info,state:'expired',detail:found.observed!.state};
    if(p.state==='expired'&&found.snapshot&&found.snapshot.due<=0)return settled(found.snapshot);
    const renew=allowRenewal&&ticket===undefined;
    if(renew&&p.state==='expired')return continueExpired(db,found,info);
    if(states.has(p.state)){
      if(p.state==='paid'&&found.snapshot)return found.snapshot.due<=0?settled(found.snapshot):
        {...info,state:'review',paid:found.snapshot.paid,amount:found.snapshot.due};
      return {...info,state:p.state};
    }
    if(!found.active)return {...info,state:'checking'};
    const latest=await poll(db,p);
    if(latest?.state==='paid'){
      const current=await find(db,'o.id',o.id);
      if(current?.p.state==='paid'&&current.snapshot&&current.snapshot.due<=0)return settled(current.snapshot);
      return {...info,state:'review'};
    }
    if(latest?.state==='expired'){
      const result=await lookup(db,key);
      if(result?.observed?.state==='declined'||result?.observed?.state==='reversed')
        return {...info,state:'expired',detail:result.observed.state};
      if(!renew||+new Date(latest.expires_at)>Date.now())return {...info,state:'expired'};
      if(result&&result.p.revision===latest.revision)return continueExpired(db,result,info);
      return {...info,state:'checking'};
    }
    if(latest?.state!=='pending')return {...info,state:latest?.state||'checking'};
    if(+new Date(latest.expires_at)<=Date.now())return {...info,state:'expired'};
    const {next:checked,state}=await refresh(db,o,latest);
    if(!checked)return {...info,state};
    const current=await find(db,'o.id',o.id);
    if(!payable(current)||current.p.revision!==checked.revision)return {...info,state:'checking'};
    // A public GET never returns the bank form. A separate confirmation
    // rechecks the same attempt with Sber and 1C before the redirect.
    return confirmation(current.p,o.number,ticket);
  }
  async function callback(db:Db,key:string){
    if(!ready||!tokenOK(key))return false;
    const found=await find(db,'b.callback_hash',hash(key));
    if(!found||token('callback',found.p.bank_number)!==key)return false;
    // The callback is only a wake-up. Never use amounts or states in its body.
    // Don't race an in-flight register operation. Before its result is
    // saved, the original lease already guarantees a later reconciliation.
    if(found.p.checked_at&&!states.has(found.p.state))await db.query(`UPDATE v2.queue SET due_at=clock_timestamp()
      WHERE target='bank' AND order_id=$1 AND state='processing' AND attempts=1`,[found.o.id]);
    return true;
  }
  // A manual check cannot register, reopen or send a bank operation.
  type Expected={orderId:string;orderNumber:string;amount:number};
  async function importedStatus(expected:Expected){
    if(!ready||!guid(expected.orderId)||!live(expected.orderNumber)||!cents(expected.amount)||expected.amount<=0)return;
    try{
      const reply=await bank!.call('getOrderStatusExtended',{orderId:expected.orderId,language:'ru'});
      const result=inspectStatus(reply,expected);
      const observed=observation(reply,result);
      return {state:result.state,observed,untouched:untouched(reply,observed)};
    }catch(error){denied(error);return {state:'checking' as const,observed:null}}
  }
  async function checkImported(expected:Expected){return (await importedStatus(expected))?.state}
  async function inspectImported(expected:Expected){return (await importedStatus(expected))?.observed??null}
  async function staffState(db:Db,id:number){
    const row=ready&&await find(db,'o.id',id);
    if(!row)return;
    const {p}=row;
    const state=p.state==='paid'&&row.snapshot&&row.snapshot.due>0?'review' as const:p.state;
    return {state:p.suspended&&state==='pending'?'checking' as const:state,checked:p.checked_at,reflected:null};
  }
  async function staffCheck(db:Db,id:number){
    if(!ready)return;
    const row=await find(db,'o.id',id);
    if(!row)return;
    const {o,p}=row;
    if(row.revising)return 'checking' as const;
    if(!row.active||states.has(p.state))return p.state;
    const latest=await poll(db,p);
    if(!latest)return 'checking' as const;
    if(latest.state!=='pending')return latest.state;
    return (await refresh(db,o,latest)).state;
  }
  return {ready,tick,pollDue:(db:Db)=>tick(db,true),open,link,offer,resumePage,contents,callback,staffCheck,staffState,checkImported,inspectImported};
}
const api={install,create};
export type Module=typeof api;
module.exports=api;
