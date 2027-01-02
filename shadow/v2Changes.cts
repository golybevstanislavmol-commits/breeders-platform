'use strict';
import type {Intent} from './v2PaymentEdits.mts';
import type {
  AddressKey, ArchiveService, Buyer, CheckoutPack, Db, Env, Order, OrderDetails, OrderRecord,
  QueueState, Scope, Target, Viewer
} from './v2Types.cts';

type Audit=Pick<OrderRecord,'details'|'items'|'buyer'|'phone'|'total'>;
type Difference={label:string;from?:string;to?:string;personal?:boolean};
type Method=ReturnType<typeof alternatives>[number];
type Job={target:Target;job_key:string;state:QueueState;reason:string|null;attempts:number;posted:boolean;warehouse_clear:boolean|null;
  pending:boolean;stage:string|null;payable:boolean};
type Revision={version:number;after_hash:string;at:Date;actor:string;label:string};
type ReadOptions={includeNumber?:boolean;editable?:boolean};
export type Change={
  session:Scope;key:string;version:number;linked?:boolean;payment?:string;record?:OrderRecord;buyer?:Buyer;
  archiveService?:ArchiveService|undefined;packages?:CheckoutPack[];
};


const {createHash}:typeof import('node:crypto')=require('node:crypto');
const {ref}=require('../src/onec/identity');
const {rub}=require('../src/html');
const {diff}:{diff(a:ReturnType<typeof auditRecord>,b:ReturnType<typeof auditRecord>):Difference[]}=require('../src/orderAudit');
const {decide,alternatives}:typeof import('./orderActions.mts')=require('./orderActions.mts');
const {paymentNotes}=require('../src/onec/paymentNotes');
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const orders:import('./v2Orders.cts').Module=require('./v2Orders.cts');

const reconciliation='Для изменения заказа сначала нужна сверка оплаты с банком.';
const stale='Заказ уже изменён. Откройте карточку заново.';
const blocked='Заказ передан в обработку. Перед изменением нужна сверка склада и оплаты.';
function check(ok:unknown,message:string):asserts ok {if(!ok)throw Object.assign(Error(message),{public:true})}

// Project V2 checkout records into the shared audit helper. Do not copy
// phone numbers, courier instructions, apartments or door codes into logs.
function auditRecord(r:Audit){
  const d:Partial<OrderDetails>=r.details||{},address=d.addr||d;
  const items=(r.items||[]).map(l=>({
    product_id:l.id??l.product_id,sku:l.sku,name:l.name,qty:l.qty,price:l.unit==null?l.price:l.unit/100,
    seriesChoice:l.seriesChoice?.map(s=>({id:s.key||s.id,packs:s.packs,label:s.label||'Серия'}))
  }));
  return {items,total:items.reduce((s,i)=>s+i.qty*Math.round(i.price!*100),0)/100,
    address:JSON.stringify(['city','street','flat','entrance','floor','intercom'].map(k=>address[k as AddressKey]||'')),
    details:{...d,method:d.method==='delivery'?'courier':d.method,
      date:d.deskDate||d.date,slot:d.interval,delivery_price:d.feeCents==null?null:d.feeCents/100,
      delivery:{zoneId:d.zoneId,route:d.route},buyer:{name:d.buyerName??r.buyer,phone:d.buyer_phone??r.phone},
      for_other:d.recipientOther,name:d.recipientName,phone:d.recipientPhone}};
}
function changeLabel(before:Audit,after:Audit){
  const changes=diff(auditRecord(before),auditRecord(after));
  if(!before.details?.onec_manager_id&&after.details?.onec_manager_id)
    changes.push({label:'Менеджер 1С',from:'',to:after.details.managerName||'Назначен'});
  if((before.details?.kennel||'')!==(after.details?.kennel||''))changes.push({label:'Питомник',personal:true});
  if((before.details?.addr_label||'')!==(after.details?.addr_label||''))changes.push({label:'Название адреса',personal:true});
  if(before.total!==after.total&&before.total!=null&&after.total!=null&&
      !changes.some(c=>c.label==='Сумма товаров'&&c.from===rub(before.total)&&c.to===rub(after.total)))
    changes.push({label:'Итого',from:rub(before.total),to:rub(after.total)});
  return changes.map(c=>c.personal?c.label+' · изменено':c.label+' · '+(c.from||'—')+' → '+(c.to||'—')).join('\n');
}

// Only rewrite generated payment instructions. Leave free text from the
// customer and staff intact, including their line breaks.
function changePayment<T extends {details:OrderDetails}>(record:T,option:Method){
  const prev=record.details,details={...prev,payment:option.key,paymentLabel:option.label,onecPaymentForm:option.form};
  delete details.sberLink;
  delete details.sberNumberLink;
  if(prev.onecNotes){
    details.onecNotes={...prev.onecNotes,order:paymentNotes(prev.onecNotes.order,prev,details,false)};
    if(typeof prev.onecNotes.delivery==='string')
      details.onecNotes.delivery=paymentNotes(prev.onecNotes.delivery,prev,details,true);
  }
  return {...record,details};
}

function asRecord(o:Order,version:number){
  const d=o.details;
  return {id:o.checkout_key,version,buyerSubject:d.buyerSubject||'u'+o.user_id,
    buyer:d.buyerName,phone:d.buyer_phone,total:Number(o.total_cents)/100,
    items:o.items.map(l=>({...l,...(l.supply?{shortage:l.supply}:{})})),
    details:{...d,deskDate:d.date}};
}

// Workers acquire the same queue and order rows before any external calls.
// A retained document or bank checkpoint blocks changes even after a queue reset.
async function reason(db:Db,o:Order,write:boolean){
  const desk=o.channel==='desk'&&['admin','lead','manager'].includes(o.actor_role)&&o.details.buyerSubject;
  const shop=o.channel==='shop'&&o.actor_role===o.kind&&(o.actor_id===o.user_id||o.acting);
  if(!['new','confirmed','warehouse','to_ship','prepared'].includes(o.status)||!desk&&!shop||
     o.details.version!==2||o.details.kind!==o.kind||
     ['preview','trial','test','draft','payment_review'].some(k=>Object.hasOwn(o.details,k))||
     !/^[a-f0-9]{64}$/.test(o.request_hash)||o.number!==ledger.number(o.id)||
     o.details.feeCents!==(o.fee_cents==null?null:Number(o.fee_cents))||
     !o.items.every(l=>Number.isSafeInteger(l.unit)&&l.unit>0&&Number.isInteger(l.qty)&&l.qty>0&&l.qty<=999)||
     o.items.reduce((sum,l)=>sum+l.unit*l.qty,0)!==Number(o.goods_cents))return blocked;
  const jobs=(await db.query<Job>(`SELECT q.target,q.job_key,q.state,q.reason,q.attempts,
      (to_jsonb(q)->>'warehouse_clear')::boolean AS warehouse_clear,
      to_jsonb(q)->>'revision_due_at' IS NOT NULL AS pending,
      to_jsonb(q)#>>'{edit_request,stage}' AS stage,
      ((q.attempts=0 AND q.state='held' AND q.reason='awaiting_reconciliation' AND b.order_id IS NULL) OR
       (q.attempts=1 AND to_jsonb(q)#>>'{payment_snapshot,source}'='bank'
        AND b.bank_id IS NOT NULL AND b.request_hash=$3
        AND (b.state IN ('pending','paid') AND b.decline_attempted_at IS NULL
             AND coalesce(to_jsonb(q)#>>'{bank_observation,state}',b.state)=b.state
          OR b.state='expired' AND (to_jsonb(q)#>>'{bank_observation,state}'='expired'
             OR b.decline_attempted_at IS NOT NULL OR q.reason='bank_repricing')))) AS payable,
      EXISTS(SELECT FROM v2.onec_documents d WHERE d.order_id=q.order_id AND d.stage='done'
        AND d.external=$2 AND d.request_hash=$3 AND d.ref IS NOT NULL AND d.invoice_ref IS NOT NULL) AS posted
    FROM v2.queue q LEFT JOIN v2.bank_payments b ON b.order_id=q.order_id AND q.target='bank'
    WHERE q.order_id=$1 ORDER BY q.target ${write?'FOR UPDATE OF q':''}`,[o.id,o.number,o.request_hash])).rows;
  const ut=jobs.find(j=>j.target==='onec'),bank=jobs.find(j=>j.target==='bank');
  if(ut?.job_key!=='onec/'+o.number||(o.details.payment==='online')!==!!bank||
     bank&&(bank.job_key!=='bank/'+o.number||bank.state==='cancelled'||bank.stage&&bank.stage!=='rejected'||
       bank.pending&&(bank.reason!=='bank_repricing'||bank.stage!==null)))return blocked;
  if(ut.state==='done'){
    // A later warehouse status can stay on the order after UT unposts all
    // picking documents. Only an explicit subsequent check can unlock it.
    if(!ut.posted||o.details.feeCents!==0||ut.pending||ut.stage&&ut.stage!=='rejected')return blocked;
    // Orders without acquiring stay on their original 1C job. A retained
    // bank operation must never be bypassed by changing the payment method.
    if(!bank&&(await db.query('SELECT FROM v2.bank_payments WHERE order_id=$1',[o.id])).rows.length)return blocked;
    // Never enqueue work the bank worker cannot claim or settle. A fresh
    // held job is editable before its first registration. An ordinary bank
    // refusal is distinct from expiration or our own confirmed link closure.
    if(bank&&!bank.payable)return reconciliation;
  }else if(o.status!=='new'||ut.attempts!==0||
    !(ut.state==='queued'&&ut.reason===null||ut.state==='held'&&
      (ut.reason==='delivery_review'||o.channel==='shop'&&ut.reason==='manager_confirmation'))||
    bank&&!(bank.state==='held'&&bank.reason==='awaiting_reconciliation'&&bank.attempts===0))return blocked;
  const {rows:[cutover]}=await db.query(`SELECT c.confirmed_at IS NOT NULL AND o.created_at>=c.confirmed_at
      AND o.id>c.imported_through AND o.id<=c.last_id AS eligible
    FROM v2.order_cutover c JOIN v2.orders o ON o.id=$1 WHERE c.singleton`,[o.id]);
  if(!cutover?.eligible||!(await ledger.status(db)).enabled)return 'Обработка заказов временно недоступна.';
  if(ut.state==='done')return {locked:ut.warehouse_clear!==true&&
    (ut.warehouse_clear===false||!['new','confirmed'].includes(o.status)||!!bank?.pending)};
  const {rows}=await db.query(`SELECT FROM v2.onec_documents WHERE order_id=$1
    UNION ALL SELECT FROM v2.bank_payments WHERE order_id=$1 LIMIT 1`,[o.id]);
  return rows.length?blocked:'';
}

async function read(db:Db,who:Viewer|null,key:string,write:boolean,{includeNumber=false,editable=true}:ReadOptions={}){
  if(!who?.staff||!ref(key))return null;
  const {ownerSQL,docJoin,documentsAvailable}=require('./v2Receipts.cts');
  // A repeat needs the same number pair as the receipt. A ledger restored
  // before the exchange workers were installed has no document table.
  const documents=includeNumber&&await documentsAvailable(db);
  const {rows:[o]}=await db.query<Order&{doc_number?:string}>(`SELECT o.*${documents?',doc.number AS doc_number':''}
    FROM v2.orders o ${documents?docJoin:''} WHERE ${ownerSQL(who)}
    AND o.checkout_key=$2 ${write?'FOR UPDATE OF o':'FOR SHARE OF o'}`,[who.employeeId??who.id,key]);
  if(!o)return null;
  const {rows:events}=await db.query<Revision>(`SELECT version,after_hash,created_at AS at,actor_name AS actor,label
    FROM v2.order_changes WHERE order_id=$1 ORDER BY version DESC`,[o.id]);
  const version=events[0]?.version||1,record=asRecord(o,version);
  // Old desk orders retain c… in the ledger. Resolve a current profile for
  // repeat/edit only with the same explicit ownership proof as the receipt.
  let buyerId=o.user_id;
  if(buyerId===null&&o.details.buyerSubject?.startsWith('c')){
    const phone=o.details.buyer_phone;
    const {rows:[account]}=await db.query<{id:number}>('SELECT id FROM v2.client_accounts WHERE phone=$1',[phone]);
    const access:import('./v2Types.cts').Access=require('./liveAccess.cts');
    const user=account&&await access.validateBuyer(db,account.id,o.kind);
    if(user?.decision&&user.phone===phone){
      const owner=ownerSQL({staff:false,role:o.kind,id:user.id,decision:user.decision});
      const result=await db.query(`SELECT FROM v2.orders o WHERE o.id=$6 AND ${owner}`,
        [user.id,o.kind,user.decision,phone,o.details.buyerSubject,o.id]);
      if(result.rows.length===1){
        buyerId=user.id;
        record.buyerSubject='u'+buyerId;
      }
    }
  }
  const history=events.map(({at,actor,label})=>({at,actor,label}));
  const gate=!editable||includeNumber&&!documents?'Обработка заказов временно недоступна.':
    events.length&&events[0]!.after_hash!==o.request_hash?stale:await reason(db,o,write);
  const linked=typeof gate!=='string',issue=linked?'':gate;
  let options:Method[]=[];
  if(!linked&&!issue&&o.fee_cents!=null){
    if(write)await db.query('SELECT pg_advisory_xact_lock_shared(915345, 1)');
    const {settings}=await require('./deskTerms.mts').read(db);
    // The independent 1C worker accepts custom methods only for desk orders.
    options=alternatives(settings,o.details.payment,key=>o.channel==='desk'||['qr_cash','online'].includes(key));
  }
  const total=Number(o.total_cents);
  const actions=decide({status:linked?'confirmed':o.status,lines:o.items,warehouse:linked&&gate.locked?'locked':issue?'unknown':'clear',bank:false,
    block:issue?'processing':null,reason:issue,options,paid:0,total,due:total,provisional:o.fee_cents==null});
  if(issue===reconciliation)Object.assign(actions,{block:'payment_reconciliation',reason:issue});
  // Editing a posted order is a request to change its contents only. Any
  // captured payments stay in the bank ledger for repricing on confirmation.
  const model={...actions,...(linked&&{paid:null,due:null}),record,version,linked,options,history,
    number:o.number,buyerId,orderId:o.id,
    ...(o.doc_number&&{row:{ut:{number:o.doc_number}}})};
  return {o,model};
}

// Called by receipt within an existing transaction and after staff authentication.
async function inspect(db:Db,who:Viewer,key:string){
  return (await read(db,who,key,false))?.model||null;
}
async function load(db:Db,scope:Scope,key:string,env:Env=process.env,editable=true){
  return ledger.transaction(db,async()=>{
    const who:Viewer|null=await require('./v2Receipts.cts').viewer(db,scope,env);
    return (await read(db,who,key,false,{includeNumber:true,editable}))?.model||null;
  });
}

// Compare only the original checkout decisions. Desk projection normalizes
// optional fields, while the shopper checkout keeps separate customer notes.
function sameTerms(d:OrderDetails,raw:OrderDetails,next:OrderDetails){
  const text=(v?:string|null)=>(v??'').replace(/\r\n/g,'\n').trim();
  const terms=(p:OrderDetails)=>[p.method,p.payment,p.feeCents,p.orderWarehouse,p.point,
    p.pickup_location?.city,p.pickup_location?.address,!!p.recipientOther,
    ...(p.recipientOther?[p.recipientName,p.recipientPhone]:[]),
    ...[p.city,p.street,p.flat,p.entrance,p.floor,p.intercom,p.addr_label,p.date,p.interval,p.kennel].map(text)];
  const notes=(p:OrderDetails)=>[text(p.onecNotes?.order??p.orderNote),text(p.onecNotes?.delivery??p.addr_note)];
  return JSON.stringify(terms(d))===JSON.stringify(terms(next))&&
    JSON.stringify(notes(d))===JSON.stringify(notes(raw))&&
    (!raw.date||raw.date===d.date)&&(!raw.orderNote||raw.orderNote===d.orderNote)&&
    (!raw.addr_note||raw.addr_note===d.addr_note)&&(!raw.buyer_phone||raw.buyer_phone===d.buyer_phone)&&
    (!raw.buyerName||raw.buyerName===d.buyerName);
}

async function save(db:Db,ctx:Change,env:Env=process.env){
  const {session,key,version}=ctx;
  return ledger.transaction(db,async()=>{
    const who:Viewer|null=await require('./v2Receipts.cts').viewer(db,session,env);
    check(who?.staff,'Недостаточно прав для изменения заказа.');
    await ledger.lock(db);
    const current=await read(db,who,key,true);
    check(current&&current.model.version===version,stale);
    const {o,model}=current,d=o.details;
    check(ctx.linked===undefined||ctx.linked===model.linked,stale);
    const payment=Object.hasOwn(ctx,'payment');
    check(payment?model.canPay:model.canEdit,who.role==='admin'&&model.reason||'Изменение недоступно.');
    const record=payment?model.record:ctx.record;
    const buyer=payment?{id:model.buyerId,kind:o.kind,name:d.buyerName,phone:d.buyer_phone,
      ...(model.buyerId===null&&{contactId:Number(d.buyerSubject!.slice(1))})}:ctx.buyer;
    check(record?.id===key&&buyer?.id===model.buyerId&&buyer.kind===o.kind&&record.buyerSubject===model.record.buyerSubject&&
      (o.user_id!==null||buyer.phone===d.buyer_phone)&&
      record.details?.payment===d.payment&&(!d.onec_manager_id&&o.channel==='shop'||
        record.details.onec_manager_id===d.onec_manager_id),
      'Изменение покупателя, менеджера или способа оплаты в составе заказа недоступно.');
    const {actor,employee,customer}=await orders.authorize(db,{session,channel:'desk',record,buyer,archiveService:ctx.archiveService},env);
    let data;
    if(payment){
      const option=model.options.find(p=>p.key===ctx.payment);
      check(!ctx.record&&!ctx.buyer&&option,
        'Проверьте остаток и выберите доступный способ оплаты.');
      const {details}=changePayment({details:d},option);
      data={details,items:o.items,goods:Number(o.goods_cents),fee:d.feeCents,total:Number(o.total_cents)};
      if(d.payment==='online')await db.query("DELETE FROM v2.queue WHERE order_id=$1 AND target='bank'",[o.id]);
      if(details.payment==='online')await orders.holdBank(db,o.id,o.number);
    }else{
      data=orders.project({record,channel:'desk'});
      if(o.user_id===null&&d.buyerSubject)data.details.buyerSubject=d.buyerSubject;
      if(o.channel==='desk'&&o.acting&&d.deskEmployee)data.details.deskEmployee=d.deskEmployee;
      // Like desk.compose, keep the agreed terms on edits. Only a new or
      // repeated order is quoted against the currently running campaigns.
      await orders.catalog(db,data.items,ctx.packages,{previous:o.items});
      if(model.linked){
        const {goods,total}=data,items=data.items as Order['items'];
        check(customer.phone===d.buyer_phone&&customer.name===d.buyerName&&sameTerms(d,record.details,data.details),
          'В проведённом заказе можно изменить только товары, количество и цены.');
        check(items.some(l=>!o.items.some(old=>old.id===l.id&&old.qty===l.qty&&old.unit===l.unit))||
          items.length!==o.items.length,'В заказе нет изменений.');
        const request:Intent={stage:'queued',before:o.request_hash,items,goods,total,
          author:{id:actor.id,name:actor.name,role:who.role,acting:!!session.admin}};
        const saved=await db.query(`UPDATE v2.queue SET edit_request=$2::jsonb,revision_due_at=clock_timestamp()
          WHERE order_id=$1 AND target=$3 AND (revision_due_at IS NULL OR reason='bank_repricing')
            AND (edit_request IS NULL OR edit_request->>'stage'='rejected') RETURNING order_id`,
          [o.id,JSON.stringify(request),d.payment==='online'?'bank':'onec']);
        check(saved.rows.length===1,stale);
        return {id:o.id,number:o.number};
      }
      const review=await orders.receiving(db,data,employee??actor,env,'desk');
      check(d.managerRef?data.details.managerRef===d.managerRef:o.channel==='shop'&&!d.onec_manager_id,
        'Привязка менеджера изменилась. Проверьте заказ.');
      if(o.channel==='shop'){
        // The original shopper remains the author. Only server-validated
        // staff changes can add manual prices, instructions and series.
        data.details.deskEditor=actor.id;
        if(d.orderNote)data.details.orderNote=d.orderNote;
        if(data.details.method==='delivery'&&d.addr_note)data.details.addr_note=d.addr_note;
      }
      orders.applyBuyer(data.details,customer);
      // Payment is a separate command. A later rename of a method cannot
      // change the label or 1C form on a composition edit.
      data.details.paymentLabel=d.paymentLabel;
      data.details.onecPaymentForm=d.onecPaymentForm;
      // Fixing the contents or delivery never confirms the customer order.
      // Preserve the original hold, including when the last issue is resolved.
      await db.query(`UPDATE v2.queue SET state=$2,reason=$3,due_at=clock_timestamp()
        WHERE order_id=$1 AND target='onec' AND reason IS DISTINCT FROM 'manager_confirmation'`,
        [o.id,review?'held':'queued',review?'delivery_review':null]);
    }
    const {items,details,goods,fee,total}=data;
    const label=changeLabel(model.record,{items,details,total:total/100});
    check(label,'В заказе нет изменений.');
    const hash=createHash('sha256').update(JSON.stringify([o.request_hash,version+1,actor.id,data])).digest('hex');
    await db.query(`UPDATE v2.orders SET items=$2,details=$3,goods_cents=$4,fee_cents=$5,total_cents=$6,request_hash=$7
      WHERE id=$1`,[o.id,JSON.stringify(items),details,goods,fee,total,hash]);
    await db.query(`INSERT INTO v2.order_changes(order_id,version,before_hash,after_hash,before_cents,after_cents,
      actor_id,actor_name,actor_role,acting,label) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [o.id,version+1,o.request_hash,hash,o.total_cents,total,actor.id,actor.name,who.role,!!session.admin,label]);
    return {id:o.id,number:o.number};
  });
}
const api={load,save,inspect,reason,changeLabel,changePayment};
export type Module=typeof api;
module.exports=api;
