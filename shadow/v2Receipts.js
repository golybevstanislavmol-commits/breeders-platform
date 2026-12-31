'use strict';

const {html,frame,rub,time,statusNames}=require('./view').helpers;
const roles=require('./roles');
const access=require('./liveAccess');
const {transaction}=require('./v2Ledger');
const {ref}=require('../src/onec/identity');
const warehouseLabel=require('../src/warehouseLabel');
const path=key=>'/v2/orders/'+key;

// A checkout UUID is a locator, not a capability. Revalidate both the
// authenticated principal and any delegated customer at read time, even if
// the original session and the caller's precomputed scope still exist.
async function viewer(db,scope,env){
  if(!scope?.identity||scope.identity.role!==scope.role)return null;
  const {role,admin,customer,identity}=scope;
  if(!roles.staff(role)&&!roles.shopper(role))return null;
  const actor=await access.validate(db,admin||identity,env);
  if(!actor)return null;
  if(roles.staff(role)){
    if(!access.orderScope(scope)||actor.is_admin!==!!(admin||role==='admin'))return null;
    return {staff:true,id:actor.id,role};
  }
  const id=admin?Number(/^u([1-9]\d{0,9})$/.exec(customer?.subject)?.[1]):identity.customerId;
  if(!Number.isInteger(id)||id<1||id>2147483647||(!admin&&actor.id!==id))return null;
  const user=admin?await access.validateBuyer(db,id,role):actor;
  if(!user)return null;
  // Pre-IAM records can have no persisted kind in their old order history.
  // validateBuyer above still enforces the real, current purchasing role.
  const card={id,phone:user.phone,role,epoch:user.access_epoch};
  if(!access.orderScope(scope,card)&&!(admin&&access.orderScope(scope,{...card,role:null})))return null;
  return {staff:false,id,role};
}

// A shopper checkout has no desk author. Until it has its own 1C
// manager, use only an explicit current assignment of that account.
// A previous assignment, a shared phone or a contact name grants nothing.
function ownerSQL(who){
  if(!who.staff)return 'o.user_id=$1 AND o.kind=$2';
  const assigned=who.role==='admin'?'true':`(o.details->>'onec_manager_id' IS NULL AND
    $1=(SELECT CASE WHEN a.result IS DISTINCT FROM 'stop' THEN a.manager END
        FROM public.analytics_actions a WHERE a.subject='u'||o.user_id
        ORDER BY a.id DESC LIMIT 1))`;
  return `(o.actor_id=$1 OR o.details->>'onec_manager_id'=$1::integer::text OR
    (o.channel='shop' AND ${assigned}))`;
}
const params=who=>who.staff?[who.id]:[who.id,who.role];
const ordersWithExchange="FROM v2.orders o LEFT JOIN v2.queue q ON q.order_id=o.id AND q.target='onec'";
const orderFields=`o.id,o.number,o.checkout_key,o.created_at,o.status,o.total_cents,o.fee_cents,
  q.state AS exchange_state,
  (SELECT reason FROM v2.queue WHERE order_id=o.id AND target='bank') AS payment_reason`;
const projection=`${orderFields},
  (SELECT sum((l->>'qty')::integer)::integer FROM jsonb_array_elements(o.items) l) AS count`;
const docJoin=`LEFT JOIN v2.onec_documents doc ON doc.order_id=o.id AND doc.external=o.number
  AND doc.request_hash=o.request_hash AND doc.ref IS NOT NULL`;
function summary(o){
  return {id:o.id,number:o.number,path:path(o.checkout_key),status:o.status,
    label:o.status==='new'&&['held','review'].includes(o.exchange_state)?'На проверке у менеджера':
      o.status==='new'&&o.exchange_state==='done'?'Передан в 1С':
      Object.hasOwn(statusNames,o.status)?statusNames[o.status]:'В обработке',
    created_at:o.created_at,count:o.count,total_cents:Number(o.total_cents),fee_cents:o.fee_cents==null?null:Number(o.fee_cents)};
}

async function recent(db,scope,env=process.env){
  if(!scope)return [];
  return transaction(db,async()=>{
    const who=await viewer(db,scope,env);
    if(!who)return [];
    const {rows}=await db.query(`SELECT ${projection} ${ordersWithExchange}
      WHERE ${ownerSQL(who)} ORDER BY o.id DESC LIMIT 20`,params(who));
    return rows.map(summary);
  });
}

// Only the data required by the staff list and the client's purchase summary.
// In particular, no payment links, apartment details or technical comments.
const staffFields=['orderWarehouse','warehouseRef','managerName','managerRef','onec_manager_id',
  'kind','buyerName','buyer_phone','method','city','street','point','date','requestedDate','route',
  'interval','kennel','recipientName','recipientPhone','recipientOther','payment','paymentLabel']
  .map(k=>`'${k}',o.details->'${k}'`).join(',');
async function staffHistory(db,scope,index,env=process.env){
  if(!index||!roles.staff(scope?.role))return index;
  const rows=await transaction(db,async()=>{
    const who=await viewer(db,scope,env);
    if(!who?.staff)return [];
    return (await db.query(`SELECT ${orderFields},o.user_id,o.kind,q.reason AS exchange_reason,
        doc.ref AS doc_ref,doc.number AS doc_number,
        jsonb_build_object('version',2,'feeCents',o.fee_cents,${staffFields},
          'pickup_location',jsonb_build_object('city',o.details#>'{pickup_location,city}',
            'address',o.details#>'{pickup_location,address}')) AS details,
        (SELECT jsonb_agg(jsonb_build_object('name',l->'name','sku',l->'sku',
            'qty',l->'qty','pack',l->'pack','unit',l->'unit') ORDER BY pos)
          FROM jsonb_array_elements(o.items) WITH ORDINALITY x(l,pos)) AS lines
      ${ordersWithExchange} ${docJoin}
      WHERE ${ownerSQL(who)}`,params(who))).rows;
  });
  return require('./staffHistory').merge(index,rows,summary);
}

function recentBlock(list){
  if(!list.length)return html``;
  return html`<section class="panel" aria-label="Мои последние заказы"><h2>Последние заказы</h2>
    <ul class="products">${list.map(o=>html`<li>
      <span><a href="${o.path}">${o.number}</a><small>${time(o.created_at)} · ${o.count} шт.</small></span>
      <span>${o.label}</span><strong>${rub(o.total_cents)}${o.fee_cents==null&&html`<small>Без доставки</small>`}</strong>
    </li>`)}</ul></section>`;
}

function pairs(entries){
  return html`<dl>${entries.filter(([,v])=>v!=null&&v!==''&&v!==false)
    .map(([k,v])=>html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`;
}
function day(iso){
  return /^\d{4}-\d\d-\d\d$/.test(iso)?iso.split('-').reverse().join('.'):'По согласованию';
}
function deliveryReview(row,fee){
  if(row.status!=='new'||!['held','review'].includes(row.exchange_state))return '';
  const d=row.details,reason=row.exchange_reason;
  const delivery=reason==='delivery_review',issues=[];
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
const authorizedLink=/^https:\/\/ll-shadow-production\.up\.railway\.app\/v2\/pay\/[A-Za-z0-9_-]{43}$/;
async function payment(db,row,bank){
  if(!bank?.offer||row.details.payment!=='online'||row.fee_cents==null||
     !['new','confirmed','warehouse','to_ship','prepared'].includes(row.status))return null;
  const offer=await bank.offer(db,row.id);
  if(!offer||typeof offer.url!=='string'||!authorizedLink.test(offer.url)||
    !Number.isSafeInteger(offer.paid)||offer.paid<0||!Number.isSafeInteger(offer.amount)||offer.amount<=0||
    offer.total!==Number(row.total_cents)||offer.total!==offer.amount+offer.paid||
    !Number.isSafeInteger(offer.expiresAt)||offer.expiresAt<=Date.now())return null;
  return offer;
}
function products(items,staff=false){
  return html`<ul class="products">${items.map(l=>html`<li><span><strong>${[l.brand,l.name].filter(Boolean).join(' · ')}</strong>
    <small>${[l.sku&&'Арт. '+l.sku,l.pack].filter(Boolean).join(' · ')}</small>
    ${l.supply>0&&html`<small>Под обеспечение · ${l.supply} шт.</small>`}
    ${staff&&l.seriesChoice?.length>0&&html`<small>Выбрано по сериям · ${l.seriesChoice.reduce((s,p)=>s+p.packs,0)} шт.</small>`}
    ${staff&&l.manual&&html`<small>Цена назначена менеджером</small>`}</span>
    <span>${l.qty} × ${rub(l.unit)}</span><strong>${rub(l.unit*l.qty)}</strong></li>`)}</ul>`;
}
function balance({paid,amount,expiresAt}){
  return html`${paid>0&&pairs([['Уже оплачено',rub(paid)]])}
    <div class="heading entry"><strong>К оплате</strong><strong>${rub(amount)}</strong></div>
    <small>Ссылка действует до ${time(new Date(expiresAt))} МСК</small>`;
}
function paymentPanel(offer,staff,nonce){
  // The shared clipboard helper also hides an expired URL on an open tab.
  return html`${balance(offer)}
    <div class="entry" data-tbank-link data-expires-at="${offer.expiresAt}">
      <a data-tbank-open class="primary" href="${offer.url}" rel="noreferrer" referrerpolicy="no-referrer">${staff?'Открыть оплату':'Перейти к оплате'}</a>
      ${staff&&html`<label>Ссылка для покупателя<input data-tbank-url readonly value="${offer.url}"></label>
        <div><button type="button" class="quiet" data-tbank-copy>Копировать ссылку</button></div>`}
    </div>
    ${staff&&html`<small role="status" data-tbank-feedback></small>
      ${nonce&&html`<script nonce="${nonce}" src="/paymentClient.js?v=1" defer></script>`}`}`;
}
function render(row,who,token,offer,nonce,changes){
  const o=summary(row),d=row.details;
  const title='Заказ '+(who.staff?'№ '+require('./staffOrder').number({
    origin:'v2',number:o.number,row:{ut:{number:row.doc_number}}}):o.number);
  const pickup=d.method==='pickup',point=d.pickup_location;
  const address=pickup?[point?.city,point?.address].filter(Boolean).join(', ')||d.point:
    [d.city,d.street,d.flat&&'кв. '+d.flat,d.entrance&&'подъезд '+d.entrance,
      d.floor&&'этаж '+d.floor,d.intercom&&'домофон '+d.intercom].filter(Boolean).join(', ');
  const method=d.paymentLabel||({online:'По ссылке',qr_cash:'QR или наличные при получении'})[d.payment]||'По согласованию';
  const fee=o.fee_cents===null?'Уточнит менеджер':o.fee_cents?rub(o.fee_cents):'Бесплатно';
  const stage={queued:'В очереди',held:'Ожидает согласования',processing:'Передаём заказ',
    review:'Нужна сверка',done:'Обмен завершён',cancelled:'Обмен отменён'};
  const body=html`<a class="back" href="${who.staff?'/':'/purchases'}">← Мои заказы</a>
    <div class="heading"><div><h1 title="${o.number}">${title}</h1><p>Создан · ${time(o.created_at)}</p></div>
      <span class="tag ${o.status==='cancelled'?'warn':'syncing'}">${o.label}</span></div>
    ${changes&&require('./orderChangeView').actions(changes,token)}
    <div class="columns"><div>
      <section class="panel"><div class="heading"><h2>Товары</h2><strong>${o.count} шт.</strong></div>
        ${products(row.items,who.staff)}
      </section>
      <section class="panel"><h2>${pickup?'Самовывоз':'Доставка курьером'}</h2>${pairs([
        [pickup?'Пункт выдачи':'Адрес',address],[pickup?'Часы работы':d.requestedDate?'Желаемая дата · на согласовании':'Дата',pickup?point?.hours:day(d.date)],
        ['Время',!pickup&&d.interval],['Маршрут',who.staff&&!pickup&&d.route],
        ['Получатель',d.recipientName],['Телефон',d.recipientPhone],
        ['Покупатель',d.recipientOther&&d.buyerName],['Телефон покупателя',d.recipientOther&&d.buyer_phone]
      ])}${pickup&&point?.note&&html`<p>${point.note}</p>`}</section>
      ${who.staff&&html`<section class="panel"><h2>Обработка заказа</h2>${pairs([
        ['Причина проверки',deliveryReview(row,o.fee_cents)],['Обмен с 1С',stage[row.exchange_state]],
        ['Склад',warehouseLabel(d.orderWarehouse)],['Менеджер 1С',d.managerName],
        ['Питомник',d.kennel],['Комментарий к заказу',d.onecNotes?.order],['Для доставки',d.onecNotes?.delivery]
      ])}</section>`}
    </div><aside><section class="panel"><h2>Сумма заказа</h2>
      ${pairs([['Товары',rub(row.goods_cents)],[pickup?'Самовывоз':'Доставка',fee],
        ['Способ оплаты',method],['Оплата',({bank_paid:'Подтверждена банком',settled_in_onec:'Зачтена в 1С',
          bank_pending:'Ожидается',bank_expired:'Срок оплаты истёк',bank_review:'На сверке',
          bank_checking:'Проверяем платёж',bank_check:'Проверяем платёж',
          awaiting_reconciliation:'Ссылка появится после согласования'})[row.payment_reason]]])}
      <div class="entry heading"><strong>${o.fee_cents==null?'Итого без доставки':'Итого'}</strong>
        <strong>${rub(o.total_cents)}</strong></div>
      ${offer&&paymentPanel(offer,who.staff,nonce)}
    </section></aside></div>`;
  return frame(title,body,token,false,who.role,0,who.staff?'orders':'purchases');
}

async function receipt(db,scope,key,env=process.env,token,bank,nonce,editable=false){
  if(!scope||!ref(key))return null;
  return transaction(db,async()=>{
    const who=await viewer(db,scope,env);
    if(!who)return null;
    const state=editable&&who.staff&&await require('./v2Changes').inspect(db,who,key);
    const changes=state&&{...state,source:'ledger',id:key};
    const bind=[...params(who),key];
    // The ledger may predate installation of the independent 1C worker.
    const documents=who.staff&&(await db.query("SELECT to_regclass('v2.onec_documents') IS NOT NULL AS ok")).rows[0].ok;
    const {rows:[row]}=await db.query(`SELECT ${projection},o.goods_cents,o.items,o.details,q.reason AS exchange_reason
      ${documents?',doc.number AS doc_number':''}
      ${ordersWithExchange} ${documents?docJoin:''}
      WHERE ${ownerSQL(who)} AND o.checkout_key=$${bind.length}`,bind);
    if(!row)return null;
    const offer=await payment(db,row,bank);
    // Only the rendered document may contain delivery details and a live
    // payment link. The navigation summary has no contact data or bank token.
    return {order:summary(row),rendered:render(row,who,token,offer,nonce,changes)};
  });
}
module.exports={receipt,recent,staffHistory,recentBlock,products,balance,ownerSQL,viewer};
