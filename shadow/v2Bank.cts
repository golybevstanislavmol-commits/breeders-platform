'use strict';
import type { Db, Env, Order, OrderLine, PaymentProof, QueueState } from './v2Types.cts';

type Options={
  transport?:typeof fetch;onDenied?:()=>void;
  verify?(db:Db,order:Order):Promise<PaymentProof|undefined>;
};
type State='checking'|'pending'|'paid'|'expired'|'review';
type Payment={
  settled?:never;
  order_id:number;bank_number:string;bank_id:string|null;state:State;order_hash:string;terminal_hash:string;
  document_ref:string;document_number:string;document_version:string;invoice_ref:string;
  total_cents:number|string;credit_cents:number|string;amount_cents:number|string;
  page_hash:string;callback_hash:string;form_url:string|null;revision:number;expires_at:Date|string;
  checked_at:Date|string|null;
  reflected_at?:Date|string|null;
};
type Found={o:Order;p:Payment;active:boolean};
type Counts={daily:string|number;recent:string|number;shared:string|number};
type BankReply={
  amount?:number;currency?:string|number;orderId?:string;formUrl?:string;orderStatus?:number;
  paymentAmountInfo?:{approvedAmount?:number;paymentState?:string};
};
type Gateway={
  call(command:'register'|'getOrderStatusExtended',args:Record<string,string|number>):Promise<BankReply>;
};
type GatewayApi={
  createOrderGateway(config:Env,request:typeof fetch):Gateway;
  inspectStatus(reply:BankReply,expected:{orderNumber:string;orderId:string|undefined;amount:number}):
    {state:State|'reversed'|'refunded'|'partial';orderId?:string};
  liveForm(value:unknown,id:unknown):value is string;
};
type PublicItem=Pick<OrderLine,'name'|'brand'|'sku'|'pack'|'qty'|'unit'>;
export type Contents={status:400|403|404|429}|{status:200;number:string;items:PublicItem[];delivery:number;total:number};
export type Balance={amount:number;paid:number;total:number;expiresAt:number};
export type Summary=Balance&{number:string;state:State;formUrl?:string;ticket?:string};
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
  await db.query(`CREATE INDEX IF NOT EXISTS v2_bank_due ON v2.queue(due_at,order_id)
    WHERE target='bank' AND state IN ('held','processing')`);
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
const waiting=`q.state='held' AND q.reason='awaiting_reconciliation' AND q.attempts=0 AND ${consumers}`;
const processing="q.state='processing' AND q.attempts=1";
const readOrder=(db:Db,id:number,condition:string)=>single<Order>(db,`SELECT o.* ${source}
  WHERE o.id=$1 AND ${eligible} AND ${condition} FOR UPDATE OF q,o,u`,[id]);
// Moving a verified order from confirmation into assembly changes its
// status, not its composition. Status is gated separately on every read.
const fingerprint=({status,...o}:Order)=>hash(JSON.stringify(o));
const fields=(p:Payment,o:Order)=>p.order_hash===fingerprint(o)&&Number(p.total_cents)===Number(o.total_cents);
function proof(o:Order,d:PaymentProof|undefined):d is PaymentProof{
  const total=Number(o.total_cents),age=Date.now()-Number(d?.checkedAt);
  return o.number===number(o.id)&&o.details.version===2&&
    cents(total)&&total>0&&o.details.feeCents===Number(o.fee_cents)&&Number(o.goods_cents)+Number(o.fee_cents)===total&&
    o.items.every(i=>Number.isInteger(i.qty)&&i.qty>0&&i.qty<=999&&cents(i.unit)&&i.unit>0)&&
    o.items.reduce((sum,i)=>sum+i.unit*i.qty,0)===Number(o.goods_cents)&&
    d?.posted===true&&d.covered===true&&!d.closed&&!d.deleted&&!d.cancelled&&!d.ambiguous&&
    guid(d.ref)&&d.external===o.number&&live(d.number)&&live(d.version)&&d.currency==='643'&&d.total===total&&
    cents(d.paid)&&cents(d.due)&&d.paid+d.due===total&&
    guid(d.invoice?.ref)&&d.invoice.posted===true&&!d.invoice.annulled&&!d.invoice.deleted&&d.invoice.total===total&&
    d.checkedAt instanceof Date&&age>=-5000&&age<=60000;
}
const same=(p:Payment,d:PaymentProof)=>p.document_ref===d.ref.toLowerCase()&&p.invoice_ref===d.invoice.ref.toLowerCase()&&
  p.document_number===d.number&&p.document_version===d.version&&
  Number(p.amount_cents)===d.due&&Number(p.credit_cents)===d.paid;
const msk=3*3600000;
function expiry(){
  const local=new Date(Date.now()+msk);
  local.setUTCDate(local.getUTCDate()+7);
  local.setUTCHours(23,59,59,0);
  return new Date(+local-msk);
}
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

function create(env:Env={}, {transport,verify,onDenied}:Options={}){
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

  // Proof is supplied only by the trusted 1C adapter. Do not keep SQL
  // transactions open while communicating with 1C or the bank.
  async function reserve(db:Db,order:Order,doc:PaymentProof|undefined){
    return transaction(db,async()=>{
      const o=await readOrder(db,order.id,waiting);
      if(!o||fingerprint(order)!==fingerprint(o)||!proof(o,doc))return null;
      if(!doc.due){
        await queue(db,o.id,'done','settled_in_onec');
        return {settled:true as const};
      }
      const n='LL2-'+o.number+'-'+randomBytes(8).toString('hex');
      const p=await single<Payment>(db,`INSERT INTO v2.bank_payments(order_id,bank_number,state,order_hash,terminal_hash,
          document_ref,document_number,document_version,invoice_ref,total_cents,credit_cents,
          amount_cents,page_hash,callback_hash,expires_at,verified_at)
        VALUES($1,$2,'checking',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT DO NOTHING RETURNING *`,[o.id,n,fingerprint(o),terminal,doc.ref,doc.number,
          doc.version,doc.invoice.ref,doc.total,doc.paid,doc.due,hash(token('page',n)),
          hash(token('callback',n)),expiry(),doc.checkedAt]);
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
  async function save(db:Db,p:Payment,state:State,bankId=p.bank_id,form=p.form_url){
    return transaction(db,async()=>{
      const o=await readOrder(db,p.order_id,processing);
      if(!o||!fields(p,o)||p.terminal_hash!==terminal)return null;
      const done=states.has(state);
      const saved=await single<Payment>(db,`UPDATE v2.bank_payments SET state=$3,bank_id=$4,form_url=$5,
          checked_at=clock_timestamp(),revision=revision+1
        WHERE order_id=$1 AND revision=$2 AND state IN ('checking','pending') RETURNING *`,
        [p.order_id,p.revision,state,bankId,done?null:form]);
      if(!saved)return null;
      await queue(db,p.order_id,done?(state==='paid'?'done':'review'):'processing','bank_'+state,done?0:45);
      return saved;
    });
  }
  async function register(db:Db,p:Payment){
    try{
      const sent=await bank!.call('register',{
        orderNumber:p.bank_number,amount:Number(p.amount_cents),currency:'643',
        expirationDate:new Date(+new Date(p.expires_at)+msk).toISOString().slice(0,19),
        returnUrl:page(p.bank_number),
        dynamicCallbackUrl:site+'/v2/sber/'+token('callback',p.bank_number)
      });
      if((sent.amount===undefined||sent.amount===Number(p.amount_cents))&&
        (sent.currency===undefined||String(sent.currency)==='643')&&guid(sent.orderId)&&liveForm(sent.formUrl,sent.orderId))
        return save(db,p,'pending',sent.orderId,sent.formUrl);
    }catch(e){denied(e) /* A timeout may be an accepted registration. Reconcile by number. */}
    return save(db,p,'checking');
  }
  async function poll(db:Db,p:Payment){
    if(!p||p.terminal_hash!==terminal||states.has(p.state))return null;
    const orderNumber=p.bank_number,orderId=p.bank_id||undefined,amount=Number(p.amount_cents);
    let reply;
    try{
      reply=await bank!.call('getOrderStatusExtended',{...(orderId?{orderId}:{orderNumber}),language:'ru'});
    }catch(e){
      denied(e);
      const absent=failureReason(e)==='order_not_found'&&!orderId;
      return save(db,p,absent?'review':'checking');
    }
    const result=inspectStatus(reply,{orderNumber,orderId,amount});
    const id=orderId||result.orderId;
    if(!guid(id)||result.state!=='paid'&&result.state!=='pending'&&result.state!=='expired')return save(db,p,'review');
    if(result.state!=='pending')return save(db,p,result.state,id);
    // Status 1 is a hold, 5 is in process. Do not offer the form again.
    const payable=reply.orderStatus===0&&!reply.paymentAmountInfo?.approvedAmount&&
      [undefined,'CREATED','REGISTERED'].includes(reply.paymentAmountInfo?.paymentState);
    const form=p.form_url||reply.formUrl;
    if(!payable)return save(db,p,'checking',id);
    // Never fabricate a form URL from an ID recovered after a timeout.
    if(!liveForm(form,id))return save(db,p,'review',id);
    return save(db,p,'pending',id,form);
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
    const job=await acquire(db,pollOnly);
    if(!job)return {state:'idle'};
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
    try{d=await verify!(db,o)}catch{return {state:'held'}}
    const p=await reserve(db,o,d);
    if(p?.settled)return {state:'paid'};
    return {state:p?(await register(db,p))?.state||'checking':'held'};
  }

  async function find(db:Db,where:'o.id'|'b.page_hash'|'b.callback_hash',value:number|string,lock=false){
    const row=await single<Order&{payment:Payment;active:boolean}>(db,`SELECT o.*,to_jsonb(b) AS payment,(${consumers} AND q.state='processing') AS active ${source}
      JOIN v2.bank_payments b ON b.order_id=o.id
      WHERE ${eligible} AND ${where}=$1 AND q.attempts=1 AND q.state IN ('processing','review','done')
      ${lock?'FOR SHARE OF o,b,q,u':''}`,[value]);
    if(!row)return null;
    const {payment:p,active,...o}=row;
    if(p.terminal_hash!==terminal||!fields(p,o))return null;
    return {o,p,active};
  }
  function payable(found:Found|null):found is Found&{p:{form_url:string}}{
    if(!found?.active)return false;
    const p=found.p;
    return p.state==='pending'&&+new Date(p.expires_at)>Date.now()&&
      p.page_hash===hash(token('page',p.bank_number))&&liveForm(p.form_url,p.bank_id);
  }
  const breakdown=(p:Payment):Balance=>({amount:Number(p.amount_cents),paid:Number(p.credit_cents),total:Number(p.total_cents),
    expiresAt:+new Date(p.expires_at)});
  async function offer(db:Db,id:number):Promise<Offer|null>{
    if(!ready||!Number.isSafeInteger(id)||id<1||id>2147483647)return null;
    const found=await find(db,'o.id',id);
    return payable(found)?{url:page(found.p.bank_number),...breakdown(found.p)}:null;
  }
  const link=async(db:Db,id:number)=>(await offer(db,id))?.url||null;
  async function lookup(db:Db,key:string,lock=false){
    if(!ready||!tokenOK(key))return null;
    const found=await find(db,'b.page_hash',hash(key),lock);
    return found&&token('page',found.p.bank_number)===key?found:null;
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
  async function open(db:Db,key:string,ticket?:string):Promise<Summary|null>{
    const found=await lookup(db,key);
    if(!found)return null;
    const {o,p}=found;
    const info={number:o.number,...breakdown(p)};
    if(states.has(p.state))return {...info,state:p.state};
    if(!found.active)return {...info,state:'checking'};
    const latest=await poll(db,p);
    if(latest?.state!=='pending')return {...info,state:latest?.state||'checking'};
    if(+new Date(latest.expires_at)<=Date.now())return {...info,state:'expired'};
    let d;
    try{d=await verify!(db,o)}catch{return {...info,state:'checking'}}
    if(!proof(o,d)||!same(latest,d)){
      await save(db,latest,'review');
      return {...info,state:'review'};
    }
    const current=await find(db,'o.id',o.id);
    if(!payable(current)||current.p.revision!==latest.revision)return {...info,state:'checking'};
    // A public GET never returns the bank form. A separate confirmation
    // rechecks the same attempt with Sber and 1C before the redirect.
    const expected=token('confirm',p.bank_number+'/'+p.amount_cents+'/'+p.bank_id);
    return {...info,state:'pending',...(ticket===expected?{formUrl:current.p.form_url}:{ticket:expected})};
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
  async function checkImported(expected:{orderId:string;orderNumber:string;amount:number}){
    if(!ready||!guid(expected.orderId)||!live(expected.orderNumber)||!cents(expected.amount)||expected.amount<=0)return;
    try{
      const reply=await bank!.call('getOrderStatusExtended',{orderId:expected.orderId,language:'ru'});
      return inspectStatus(reply,expected).state;
    }catch(error){denied(error);return 'checking' as const}
  }
  async function staffState(db:Db,id:number){
    const row=ready&&await find(db,'o.id',id);
    if(!row)return;
    const {p}=row;
    return {state:p.state,checked:p.checked_at,reflected:p.reflected_at};
  }
  async function staffCheck(db:Db,id:number){
    if(!ready)return;
    const row=await find(db,'o.id',id);
    if(!row)return;
    const {o,p}=row;
    if(p.state==='paid'){
      // Registration and settlement are separate facts. Only a positive
      // full settlement for this document and invoice ends the waiting hint.
      if(!p.reflected_at){
        let d;
        try{d=await verify!(db,o)}catch{return 'paid' as const}
        if(proof(o,d)&&d.paid===Number(p.total_cents)&&d.due===0&&d.ref.toLowerCase()===p.document_ref&&
          d.invoice.ref.toLowerCase()===p.invoice_ref&&d.number===p.document_number)
          await db.query(`UPDATE v2.bank_payments SET reflected_at=$3 WHERE order_id=$1 AND revision=$2
            AND state='paid' AND reflected_at IS NULL`,[id,p.revision,d.checkedAt]);
      }
      return 'paid' as const;
    }
    if(!row.active||states.has(p.state))return p.state;
    return (await poll(db,p))?.state||'checking';
  }
  return {ready,tick,pollDue:(db:Db)=>tick(db,true),open,link,offer,contents,callback,staffCheck,staffState,checkImported};
}
const api={install,create};
export type Module=typeof api;
module.exports=api;
