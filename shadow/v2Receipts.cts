'use strict';
import type { Session } from './sessions.mts';
import type { Entry, PaymentSnapshot } from './staffOrder.mts';
import type { Index } from './addressImport.mts';
import type { Balance, Bank, Offer } from './v2Bank.cts';
import type { Access, Db, Env, Order, OrderLine, QueueState, Scope, Snapshot, Viewer } from './v2Types.cts';
import type { Markup } from './uiAssets.mts';

export type ReceiptContext={paymentOnly?:boolean;paymentMessage?:string|undefined;confirmationMessage?:string|undefined;index?:Index;session?:Session;snapshot?:Snapshot};
type SummaryRow=Pick<Order,'id'|'number'|'channel'|'checkout_key'|'created_at'|'status'|'total_cents'|'fee_cents'>&{
  exchange_state:QueueState;exchange_reason:string|null;payment_reason:string|null;
  count?:number;doc_ref?:string;doc_number?:string;bank_observation?:import('./paymentDisplay.mts').Reading|null;payment_snapshot?:PaymentSnapshot|null;
};
type ReceiptRow=SummaryRow&Pick<Order,'request_hash'|'user_id'|'kind'|'goods_cents'|'items'|'details'>&{can_act:boolean;edit_request?:import('./v2PaymentEdits.mts').Intent;onec_snapshot?:PaymentSnapshot|null};
type HistoryRow=SummaryRow&Pick<Order,'user_id'|'kind'>&{
  details:Partial<Order['details']>;lines:Pick<OrderLine,'id'|'name'|'sku'|'qty'|'pack'|'unit'>[];
};
type PublicItem=Pick<OrderLine,'name'|'sku'|'qty'|'pack'|'unit'>;
type ChangeModel=Awaited<ReturnType<import('./v2Changes.cts').Module['inspect']>>;
type PaymentBank=(Pick<Bank,'offer'>&Partial<Pick<Bank,'staffState'|'resumePage'>>)|null|undefined;


const {frame,reactScreen,rub,time,statusNames,accountingFields}=require('./view.cts').helpers;
const roles:typeof import('./roles.mts')=require('./roles.mts');
const access:Access=require('./liveAccess.cts');
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {ref}=require('../src/onec/identity');
const card=require('./orderCard.cts');
const {products}=card;
const path=(key:string)=>'/v2/orders/'+key;

// A checkout UUID is a locator, not a capability. Revalidate both the
// authenticated principal and any delegated customer at read time, even if
// the original session and the caller's precomputed scope still exist.
async function viewer(db:Db,scope:Scope|null,env:Env,index?:Index):Promise<Viewer|null>{
  if(!scope?.identity||scope.identity.role!==scope.role)return null;
  const {role,admin,customer,identity}=scope;
  if(!roles.staff(role)&&!roles.shopper(role))return null;
  const actor=await access.validate(db,admin||identity,env);
  if(!actor)return null;
  if(roles.staff(role)){
    if(!access.orderScope(scope)||actor.is_admin!==!!(admin||role==='admin'))return null;
    if(scope.employee){
      const employee=await access.validateEmployee(db,scope);
      if(!employee)return null;
      return {staff:true,id:actor.id,role,employeeId:employee.id};
    }
    return {staff:true,id:actor.id,role};
  }
  const id=admin?Number(/^u([1-9]\d{0,9})$/.exec(customer?.subject??'')?.[1]):identity.customerId;
  if(id===undefined||!Number.isInteger(id)||id<1||id>2147483647||(!admin&&actor.id!==id))return null;
  const user=admin?await access.validateBuyer(db,id,role):actor;
  if(!user)return null;
  // Pre-IAM records can have no persisted kind in their old order history.
  // validateBuyer above still enforces the real, current purchasing role.
  const card={id,phone:user.phone,role,epoch:user.access_epoch};
  if(!access.orderScope(scope,card)&&!(admin&&access.orderScope(scope,{...card,role:null})))return null;
  const who:Viewer={staff:false,id,role};
  // liveAccess has already authenticated the current signup decision. If
  // a history snapshot exists, a disputed contact there must also fail closed.
  const account=user.decision?index?.contactAccount?.(user.phone):undefined;
  if(user.decision&&(!index||account?.id===id&&account.role===role&&account.epoch===user.access_epoch))
    Object.assign(who,{decision:user.decision,phone:user.phone,matchedContact:account?.matchedContact});
  return who;
}

// The checkout still belongs to the original contact in the ledger. Recheck
// its exact approved link at read time, including for direct receipt URLs.
const contactOwner=`(o.user_id IS NULL AND o.channel='desk'
  AND o.details->>'buyer_phone'=$4 AND coalesce(o.details->>'kind',o.kind)=o.kind
  AND EXISTS(SELECT FROM v2.client_applications a
    JOIN public.archive_contacts c ON 'c'||c.id=a.match_subject AND c.phone=a.phone
    WHERE a.id=$3 AND a.user_id=$1 AND a.kind=$2 AND a.phone=$4
      AND a.status='approved' AND ${require('./roles.mts').accountConfirmedSQL} AND a.subject='u'||a.user_id
      AND a.match_subject=o.details->>'buyerSubject' AND ($5::text IS NULL OR a.match_subject=$5)
      AND NOT c.suspect AND c.disposition IN ('pending','customer')
      AND NOT EXISTS(SELECT FROM v2.desk_clients d WHERE d.phone=a.phone)
      AND (SELECT result FROM public.analytics_actions WHERE subject=a.match_subject ORDER BY id DESC LIMIT 1)
        IS DISTINCT FROM 'stop'))`;

// A shopper checkout has no desk author. Until it has its own 1C
// manager, use only an explicit current assignment of that account.
// A previous assignment, a shared phone or a contact name grants nothing.
function ownerSQL(who:Viewer){
  if(!who.staff)return who.decision?`o.kind=$2 AND (o.user_id=$1 OR ${contactOwner})`:'o.user_id=$1 AND o.kind=$2';
  const assigned=who.role==='admin'?'true':`(o.details->>'onec_manager_id' IS NULL AND
    EXISTS(SELECT 1 FROM (SELECT 'u'||o.user_id AS subject) buyer
      LEFT JOIN LATERAL (SELECT manager,result FROM public.analytics_actions
        WHERE subject=buyer.subject ORDER BY id DESC LIMIT 1) old ON true
      LEFT JOIN v2.client_assignments a ON a.subject=buyer.subject
      LEFT JOIN v2.staff_absences x ON x.manager=coalesce(a.manager,old.manager)
        AND ${require('./staffTasks.cts').activeCoverage('x')}
      WHERE old.result IS DISTINCT FROM 'stop' AND $1 IN (coalesce(a.manager,old.manager),x.substitute)))`;
  return `(o.actor_id=$1 OR o.details->>'onec_manager_id'=$1::integer::text OR
    (o.channel='desk' AND o.acting AND o.details->>'deskEmployee'=$1::integer::text) OR
    (o.channel='shop' AND ${assigned}))`;
}
const params=(who:Viewer)=>who.staff?[who.employeeId??who.id]:who.decision?
  [who.id,who.role,who.decision,who.phone,who.matchedContact??null]:[who.id,who.role];
// Department visibility is independent of the order owner's permissions.
// Editing and repeating keep the narrower ownerSQL policy.
const readable=(who:Viewer)=>who.staff?'true':ownerSQL(who);
const ordersWithExchange=`FROM v2.orders o LEFT JOIN v2.queue q ON q.order_id=o.id AND q.target='onec'
  LEFT JOIN v2.queue bq ON bq.order_id=o.id AND bq.target='bank'`;
const orderFields=`o.id,o.number,o.channel,o.checkout_key,o.created_at,o.status,o.total_cents,o.fee_cents,
  q.state AS exchange_state,CASE WHEN to_jsonb(bq)->>'revision_due_at' IS NOT NULL THEN 'bank_repricing'
    ELSE bq.reason END AS payment_reason,to_jsonb(bq)->'payment_snapshot' AS payment_snapshot,
  to_jsonb(bq)->'bank_observation' AS bank_observation`;
const projection=`${orderFields},
  (SELECT sum((l->>'qty')::integer)::integer FROM jsonb_array_elements(o.items) l) AS count`;
const docJoin=`LEFT JOIN v2.onec_documents doc ON doc.order_id=o.id AND doc.external=o.number
  AND doc.request_hash=o.request_hash AND doc.ref IS NOT NULL`;
function summary(o:SummaryRow){
  const awaiting=o.channel==='shop'&&o.status==='new'&&o.exchange_state==='held'&&o.exchange_reason==='manager_confirmation';
  return {id:o.id,number:o.number,path:path(o.checkout_key),status:o.status,
    ...(awaiting&&{awaitingConfirmation:true}),
    label:awaiting?'Ожидает подтверждения':
      o.status==='new'&&['held','review'].includes(o.exchange_state)?'На проверке у менеджера':
      o.status==='new'&&(o.exchange_state==='done'||o.channel==='shop'&&['queued','processing'].includes(o.exchange_state))?'В обработке':
      Object.hasOwn(statusNames,o.status)?statusNames[o.status]:'В обработке',
    created_at:o.created_at,count:o.count,total_cents:Number(o.total_cents),fee_cents:o.fee_cents==null?null:Number(o.fee_cents)};
}

function receiptEntry(row:ReceiptRow|Order,index?:Index):Entry{
  const o='exchange_state' in row?summary(row):row;
  return require('./staffHistory.cts').entry(index||{cards:new Map()},{
    ...row,details:{...row.details,version:2,feeCents:o.fee_cents},lines:row.items
  },o);
}

// One availability rule for the receipt and for the two payment POST reads.
// SMS also revalidates its chosen destination immediately before sending.
function unavailable(entry:Entry,index?:Index){
  return !!(index&&!entry.uid&&!entry.contact);
}

// Resolve the actor inside the caller's transaction. In a delegated staff
// session viewer() returns the real administrator's ID for the SMS audit.
async function paymentOrder(db:Db,scope:Scope,key:string,index:Index,env:Env){
  if(!index||!ref(key)||!roles.staff(scope?.role))return;
  const who=await viewer(db,scope,env,index);
  if(!who?.staff)return;
  const {rows:[order]}=await db.query<Order>(`SELECT o.* FROM v2.orders o
    WHERE ${readable(who)} AND o.checkout_key=$1 AND o.details->>'payment'='online'
      AND NOT EXISTS (SELECT FROM v2.queue q WHERE q.order_id=o.id AND q.target='onec'
        AND q.state='held' AND q.reason='manager_confirmation')`,[key]);
  if(!order||unavailable(receiptEntry(order,index),index))return;
  return {actor:who.id,order};
}

async function documentsAvailable(db:Db){
  return (await db.query<{ok:boolean}>("SELECT to_regclass('v2.onec_documents') IS NOT NULL AS ok")).rows[0]!.ok;
}

// Only the data required by the staff list and the client's purchase summary.
// In particular, no payment links, apartment details or technical comments.
const staffFields=['orderWarehouse','warehouseRef','managerName','managerRef','onec_manager_id',
  'kind','buyerSubject','buyerName','buyer_phone','method','city','street','point','date','requestedDate','route',
  'interval','kennel','recipientName','recipientPhone','recipientOther','payment','paymentLabel']
  .map(k=>`'${k}',o.details->'${k}'`).join(',');
const staffHistory=(db:Db,scope:Scope,index:Index,env:Env)=>history(db,scope,index,true,env);
const buyerHistory=(db:Db,scope:Scope,index:Index,env:Env)=>history(db,scope,index,false,env);
async function history(db:Db,scope:Scope,index:Index,staff:boolean,env:Env=process.env):Promise<Index>{
  if(!index||!(staff?roles.staff:roles.shopper)(scope?.role))return index;
  const rows=await transaction(db,async()=>{
    const who=await viewer(db,scope,env,index);
    if(!who||who.staff!==staff)return [];
    // Keep the original pack for exact product links. Gift quantities are only needed for a repeat.
    const documents=await documentsAvailable(db);
    const gifts=staff?'':", 'packKey',l->'packKey','offerGiftQty',l->'offerGiftQty','autoGift',l->'autoGift'";
    return (await db.query<HistoryRow>(`SELECT ${orderFields},o.user_id,o.kind,q.reason AS exchange_reason,
        ${documents?'doc.ref AS doc_ref,doc.number AS doc_number,':''}
        jsonb_build_object('version',2,'feeCents',o.fee_cents,${staffFields},
          'pickup_location',jsonb_build_object('city',o.details#>'{pickup_location,city}',
            'address',o.details#>'{pickup_location,address}')) AS details,
        (SELECT jsonb_agg(jsonb_build_object('name',l->'name','sku',l->'sku',
            'id',l->'id','qty',l->'qty','pack',l->'pack','unit',l->'unit'${gifts}) ORDER BY pos)
          FROM jsonb_array_elements(o.items) WITH ORDINALITY x(l,pos)) AS lines
      ${ordersWithExchange} ${documents?docJoin:''}
      WHERE ${readable(who)}`,who.staff?[]:params(who))).rows;
  });
  return require('./staffHistory.cts').merge(index,rows,summary);
}

const holdReasons:Record<string,string>={
  ONEC_BINDING:'Проверьте привязку заказа и счёта.',
  ONEC_DOCUMENT:'Проверьте версию заказа, состав, обеспечение и сумму.',
  ONEC_COVERAGE:'Нет подтверждения полного покрытия расходными ордерами.',
  ONEC_INVOICE:'Проверьте проведение, версию и сумму счёта.',
  ONEC_SERIES:'Проверьте серии в заказе и на складе.',
  ONEC_MOVEMENTS:'Движения склада не подтверждают полное обеспечение.',
  ONEC_PAYMENT:'Остаток долга не подтверждён.',
  ONEC_CHANGED:'Документы изменились во время проверки.'
};
function deliveryReview(row:ReceiptRow,fee:number|null){
  if(row.status!=='new'||!['held','review'].includes(row.exchange_state))return '';
  const d=row.details,reason=row.exchange_reason;
  const delivery=reason==='delivery_review'||reason==='manager_confirmation',issues=[];
  if(delivery&&!d.warehouseRef||reason==='ONEC_WAREHOUSE')
    issues.push(d.orderWarehouse?'Проверьте привязку склада заказа.':'Склад заказа не указан.');
  if(d.method==='delivery'){
    if(delivery&&(!d.date||d.requestedDate)||reason==='ONEC_DELIVERY_DATE')
      issues.push(d.date?'Желаемая дата доставки не подтверждена.':'Дата доставки не согласована.');
    if(delivery||reason==='ONEC_DELIVERY_FEE'){
      if(fee===null)issues.push('Тариф доставки не подтверждён.');
      else if(fee>0||reason==='ONEC_DELIVERY_FEE')issues.push('Оплата доставки требует сверки.');
    }
  }
  return issues.join(' ');
}
const {paymentLink}:typeof import('./publicHost.mts')=require('./publicHost.mts');
async function payment(db:Db,row:ReceiptRow,bank:PaymentBank,env:Env){
  if(!bank?.offer||row.details.payment!=='online'||row.fee_cents==null||
     !['new','confirmed','warehouse','to_ship','prepared'].includes(row.status))return null;
  // A request may straddle a balance change. Never pair a previously read
  // receipt with a later link for a different amount or a settled order.
  const snapshot=row.payment_snapshot;
  if(row.bank_observation&&row.bank_observation.state!=='pending')return null;
  if(snapshot?.source!=='bank'||!['bank_pending','bank_check'].includes(row.payment_reason??''))return null;
  const current=(require('./staffOrder.mts') as typeof import('./staffOrder.mts')).v2Balance(Number(row.total_cents),snapshot);
  if(!current||current.paymentSummary.due<=0)return null;
  // The bank adapter verifies freshness against its polling interval.
  const offer=await bank.offer(db,row.id);
  if(!offer||current.paymentSummary.due!==offer.amount||typeof offer.url!=='string'||!paymentLink(offer.url,env)||
    !Number.isSafeInteger(offer.paid)||offer.paid<0||!Number.isSafeInteger(offer.amount)||offer.amount<=0||
    offer.total!==Number(row.total_cents)||offer.total!==offer.amount+offer.paid||
    !Number.isSafeInteger(offer.expiresAt)||offer.expiresAt<=Date.now())return null;
  return offer;
}
function balance({paid,amount,expiresAt}:Balance){
  return {...(paid>0&&{paid:rub(paid)}),due:rub(amount),expires:time(new Date(expiresAt))};
}
function paymentPanel(offer:Offer|false|null,staff:boolean,nonce?:string,controls?:object,resume?:string):Markup{
  return reactScreen('paymentPanel',{...(offer&&{balance:balance(offer),url:offer.url,expiresAt:offer.expiresAt}),...(resume&&{url:resume,resume:true}),staff,nonce,controls});
}
function render(row:ReceiptRow,who:Viewer,entry:Entry,hidden:boolean,
  token:string|undefined,offer:Offer|false|null,nonce:string|undefined,
  changes:ChangeModel|false,{index,session,snapshot,paymentOnly,confirmationMessage}:ReceiptContext={},controls?:object,resume?:string):string{
  const o=summary(row),d=row.details,pickup=d.method==='pickup',point=d.pickup_location;
  const p=require('./staffOrder.mts').project(entry,index);
  const title='Заказ № '+p.number;
  const address=pickup?[point?.city,point?.address].filter(Boolean).join(', ')||d.point:
    [d.city,d.street,d.flat&&'кв. '+d.flat,d.entrance&&'подъезд '+d.entrance,
      d.floor&&'этаж '+d.floor,d.intercom&&'домофон '+d.intercom].filter(Boolean).join(', ');
  const stage={queued:'В очереди',held:'Ожидает согласования',processing:'Передаём заказ',
    review:'Нужна сверка',done:'Обмен завершён',cancelled:'Обмен отменён'};
  let items:PublicItem[]=row.items,actions:Markup|undefined;
  if(!hidden&&who.staff){
    const repeat=row.can_act&&((changes===false?undefined:changes?.canRepeat)??require('./orderActions.mts').canRepeat(row.items));
    const issue=entry.awaitingConfirmation&&
      (require('./v2Orders.cts') as import('./v2Orders.cts').Module).needsDeliveryReview(d,o.fee_cents)&&
      (deliveryReview(row,o.fee_cents)||'Уточните склад, дату и стоимость доставки.');
    const confirmation=entry.awaitingConfirmation&&!issue&&token?
      {path:o.path+'/confirm',token,version:row.request_hash}:undefined;
    actions=reactScreen('staffReceiptActions',{subject:p.subject,href:repeat?card.repeatUrl('v2-'+row.checkout_key):null,
      confirmation,notice:issue?'Перед подтверждением проверьте условия получения. '+issue:confirmationMessage});
  }else if(!paymentOnly&&!hidden&&session&&entry.uid===who.id){
    const buyer=require('./customerHistory.cts');
    const order=require('./history.cts').customerOrder(entry,require('./catalog.cts').ready(snapshot)&&
      require('./deskRepeat.cts').matcher(snapshot),p);
    actions=buyer.actions(session,order,snapshot);
    items=buyer.items(order,snapshot).map((item:PublicItem,i:number)=>({...item,supply:row.items[i]!.supply}));
  }
  const accounting=who.role==='admin'&&!entry.awaitingConfirmation&&d.payment==='online'?accountingFields(row.onec_snapshot??
    (row.payment_snapshot?.source!=='bank'?row.payment_snapshot:undefined)):[];
  const instructions=who.staff&&!hidden&&d.onecNotes&&(row.can_act?d.onecNotes:
    require('./legacyInstructions.cts').instructions(d.onecNotes,d.recipientOther&&d.recipientName));
  // A polling response can only replace the exact same buyer's order revision.
  // A changed total, order or session must never be paired with the old receipt.
  const buyerPayment=!who.staff&&!hidden&&!entry.awaitingConfirmation&&d.payment==='online'&&token?{
    revision:require('node:crypto').createHash('sha256').update(JSON.stringify(
      [token,who.id,row.checkout_key,row.request_hash,row.total_cents])).digest('base64url'),
    waiting:!offer&&!resume&&['new','confirmed','warehouse','to_ship','prepared'].includes(row.status)&&
      ['awaiting_reconciliation','bank_pending','bank_check','bank_checking','bank_repricing'].includes(row.payment_reason??''),
    nonce:paymentOnly?undefined:nonce
  }:undefined;
  // The active panel already shows these amounts beside its expiry.
  const body=card.render({...p,address:address||p.address,paymentSummary:offer?undefined:p.paymentSummary},{
    buyerPayment,paymentOnly,staff:who.staff,admin:who.role==='admin',kind:who.staff?row.kind:who.role,snapshot,title,items,actions,edit:!hidden&&row.can_act&&changes,token,unavailable:hidden,
    delivery:[['Часы работы',pickup&&point?.hours],['Время',!pickup&&d.interval],
      ['Получатель',d.recipientName],['Телефон получателя',d.recipientPhone],
      ['Покупатель',!who.staff&&d.recipientOther&&d.buyerName],['Телефон покупателя',!who.staff&&d.recipientOther&&d.buyer_phone]],
    notices:who.staff&&require('./v2PaymentEdits.mts').editStatus(row.edit_request,row.details.payment==='online'),
    deliveryNote:pickup&&point?.note,
    processing:[['Причина проверки',who.role==='admin'&&!entry.awaitingConfirmation&&deliveryReview(row,o.fee_cents)],
      ['Обмен с 1С',who.role==='admin'&&stage[row.exchange_state]],
      ['Сверка оплаты',who.role==='admin'&&row.exchange_state==='done'&&row.exchange_reason&&
        (holdReasons[row.exchange_reason]||'Нужна повторная проверка документов 1С.')],
      ['Маршрут',!pickup&&d.route],...accounting],instructions,
    goods:Number(row.goods_cents),fee:o.fee_cents,
    settlement:({settled_in_onec:d.payment!=='online'&&who.role==='admin'&&'Зачтена в 1С',
      bank_repricing:'До подтверждения нового состава и суммы переход в банк приостановлен.'} as Record<string,string|false>)[row.payment_reason??''],
    payment:!hidden&&(offer||controls||resume)&&paymentPanel(offer,who.staff,nonce,controls,resume)
  });
  if(paymentOnly)return buyerPayment?body.content:'';
  return frame(title,body,token,false,who.role,session?require('./shop.cts').navigation(session,snapshot,o.path,nonce):0,who.staff?'orders':'purchases');
}

async function receipt(db:Db,scope:Scope|null,key:string,env:Env=process.env,token?:string,bank?:PaymentBank,
  nonce?:string,editable=false,ctx?:ReceiptContext){
  if(!scope||!ref(key))return null;
  return transaction(db,async()=>{
    const who=await viewer(db,scope,env,ctx?.index);
    if(!who||ctx?.paymentOnly&&who.staff)return null;
    const state=editable&&who.staff&&await (require('./v2Changes.cts') as import('./v2Changes.cts').Module).inspect(db,who,key);
    const changes=state&&{...state,source:'ledger',id:key};
    const bind=[...params(who),key];
    // The ledger may predate installation of the independent 1C worker.
    const documents=await documentsAvailable(db);
    const {rows:[row]}=await db.query<ReceiptRow>(`SELECT ${projection},o.request_hash,o.user_id,o.kind,o.goods_cents,o.items,o.details,q.reason AS exchange_reason,
      ${who.staff?ownerSQL(who):'true'} AS can_act
      ${who.staff?",CASE WHEN o.details->>'payment'='online' THEN to_jsonb(bq)->'edit_request' ELSE to_jsonb(q)->'edit_request' END AS edit_request":''}
      ${who.role==='admin'?",to_jsonb(bq)->'onec_snapshot' AS onec_snapshot":''}
      ${documents?',doc.ref AS doc_ref,doc.number AS doc_number':''}
      ${ordersWithExchange} ${documents?docJoin:''}
      WHERE ${readable(who)} AND o.checkout_key=$${bind.length}`,bind);
    if(!row)return null;
    const entry=receiptEntry(row,ctx?.index);
    const hidden=unavailable(entry,ctx?.index);
    if(ctx?.paymentOnly&&entry.awaitingConfirmation)return null;
    const canPay=!hidden&&!entry.awaitingConfirmation&&row.details.payment==='online';
    const offer=canPay&&await payment(db,row,bank,env);
    const expired=canPay&&row.payment_reason==='bank_expired'&&
      (!row.bank_observation||row.bank_observation.state==='expired')&&row.payment_snapshot?.source==='bank'&&
      row.payment_snapshot.total===Number(row.total_cents)&&row.payment_snapshot.due>0;
    const page=expired&&await bank?.resumePage?.(db,row.id);
    const resume=page&&paymentLink(page,env)?page:undefined;
    const canCheck=who.staff&&canPay&&token&&bank?.staffState;
    const paymentStatus=canCheck?await canCheck(db,row.id):undefined;
    const sms:import('./staffPaymentSms.cts').Module=require('./staffPaymentSms.cts');
    const canSend=!!(canCheck&&offer&&await sms.eligibleBuyer(db,row.user_id,row.details));
    const canSendRecipient=canSend&&await sms.eligibleRecipient(db,row.details);
    const controls=canCheck&&require('./staffPayments.cts').controls(env,key,token,row.details,offer,paymentStatus,ctx?.paymentMessage,canSend,canSendRecipient);
    // Only the rendered document may contain delivery details and a live
    // payment link. The navigation summary has no contact data or bank token.
    return {order:summary(row),rendered:render(row,who,entry,hidden,token,offer,nonce,changes,ctx,controls,resume)};
  });
}
const api={receipt,paymentPanel,paymentOrder,staffHistory,buyerHistory,products,balance,ownerSQL,viewer,docJoin,documentsAvailable};
export type Module=typeof api;
module.exports=api;
