'use strict';

// A presentation of a visible history entry. Never use the shortened pair
// as an identifier for a route, ownership decision or exchange operation.
const {normalize,phoneSearch}=require('./phoneRules.mts');
const assignment=require('./staffAssignment');
const {orderStatus,ORDER_STATUS}=require('../src/orderStatus');
const {paymentLabel}=require('../src/paymentMethods');
const {currentBalance,invoiceReason}=require('./replay/evidence');
const {amounts}=require('./amount.mts');
const {validDay}=require('../src/delivery/runs');
const {toHouse}=require('../src/delivery/geo');
const warehouseLabel=require('../src/warehouseLabel');
const {stores}=require('../src/cities');
const {guid}=require('../src/onec/identity');
const from=(map,key)=>Object.hasOwn(map,key)?map[key]:undefined;
const trim=v=>typeof v==='string'?v.trim():'';
const norm=v=>String(v??'').toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ').trim();
const zeroes=s=>s.replace(/^0+(?=\d)/,'');
const siteNo=s=>zeroes(String(s??'').trim().replace(/^(?:KM|КМ)-(?=\d+$)/iu,''));
const docNo=s=>zeroes(String(s??'').trim().replace(/^(?:00)?УТ-(?=\d+$)/iu,''));
const site=e=>e.origin==='archive'?'':e.pricing?e.number:siteNo(e.number??e.row?.id);
const documentNo=e=>docNo(e.origin==='archive'?e.number||e.order?.num:e.row?.ut?.number||e.row?.related?.ut?.number);
const number=e=>[site(e),documentNo(e)].filter(Boolean).join(' — ');
const path=e=>e.origin==='v2'||e.origin==='draft'?e.path:e.origin==='archive'?'/history/'+e.ref:'/orders/'+e.ref;

function numberQuery(q){
  const key=norm(q).replace(/^(?:заказ\s*)?[№#]?\s*/u,'');
  if(!key)return {};
  const pair=/^((?:км-|km-)?\d+)\s*[-–—]\s*(?:№\s*)?((?:(?:00)?ут-)?\d+)$/u.exec(key);
  if(pair)return {site:siteNo(pair[1]),doc:docNo(pair[2]),pair:true};
  // Explicit prefixes constrain matching to one namespace. A plain number
  // searches both, which can legitimately return two different buyers.
  if(/^(?:км|km)-\d+$/.test(key))return {site:siteNo(key)};
  return {site:/^\d+$/.test(key)?siteNo(key):undefined,doc:docNo(key),pricing:/^[0-9a-f]{8}$/.test(key)?key:undefined};
}
function byNumber(e,q){
  const parsed=typeof q==='string'?numberQuery(q):q;
  if(e.pricing)return !!parsed?.pricing&&norm(site(e))===parsed.pricing;
  const left=!!parsed?.site&&norm(site(e))===parsed.site;
  const right=!!parsed?.doc&&norm(documentNo(e))===parsed.doc;
  return parsed?.pair?left&&right:left||right;
}

// Resolve standalone contact subjects only through the staff directory. It
// excludes reassigned numbers, duplicate profiles and ambiguous archive data.
const contactIndex=new WeakMap();
function contactFor(index,e){
  if(!index?.contacts?.size||e?.origin!=='archive'||!e.order?.primary||e.uid||e.duplicate||e.needsReview||e.decided)return;
  if(!contactIndex.has(index)){
    const contacts=new Map();
    for(const u of require('./clients').directory(index)){
      if(u.subject.startsWith('c'))for(const order of u.orders)contacts.set(order.ref,u);
    }
    contactIndex.set(index,contacts);
  }
  return contactIndex.get(index).get(e.ref);
}

function person(e,index){
  const r=e.row,legacy=e.order,b=r?.related?.buyer;
  if(b?.stopped||b?.unavailable||r?.removed)return {name:'Контакт недоступен',hidden:true};
  const u=index?.cards?.get(e.uid)||(e.origin==='archive'&&contactFor(index,e))||((e.origin==='draft'||e.origin==='v2')&&e.contact);
  const subject=u?(u.subject||'u'+e.uid):'';
  const buyer=r?.order&&require('./view').helpers.buyerOf(r);
  return {subject,name:u?.name||legacy?.name||buyer?.name||r?.order?.details?.buyerName||'',
    kennel:u?.kennel||legacy?.kennel||b?.kennel||r?.order?.details?.kennel||'',
    phone:u?.phone||legacy?.primary||buyer?.phone||'',
    phones:[...u?.verified||[],...legacy?.phones||[],b?.phone,buyer?.phone],
    names:[u?.city,legacy?.name,legacy?.kennel,b?.name,b?.kennel,b?.city,buyer?.name]};
}

// Only show the recorded destination. A profile address or a shipping date
// is not evidence of where or when the customer was to receive this order.
function receiving(e,hidden){
  const o=e.row?.order||e.order||{},d=o.details||{},ut=e.row?.ut;
  const pickup=d.method==='pickup',point=d.pickup_location||{};
  const method=pickup?'Самовывоз':['courier','delivery'].includes(d.method)?'Курьер':'';
  const raw=[d.orderWarehouse,d.warehouse,d.delivery?.warehouse,point.warehouse,e.order?.warehouse,
    pickup&&stores.includes(d.point)&&d.point].map(trim).find(v=>v&&!guid(v));
  const warehouse=warehouseLabel(raw||'');
  const due=[d.date,o.deliveryDate,ut?.deliveryDate].find(validDay)||'';
  const requested=!!due&&d.requestedDate===true;
  const addr=d.addr||d;
  const join=(city,line)=>[toHouse(city),toHouse(line)].filter(Boolean).join(', ');
  let address='';
  if(pickup){
    const place=toHouse(point.label||point.point||d.point);
    const where=join(point.city,point.address);
    address=[place&&!norm(where).includes(norm(place))?place:'',where].filter(Boolean).join(' · ');
  }else if(!hidden){
    address=e.origin==='archive'?join(o.city,o.street):
      (addr.street&&join(addr.city,addr.street))||toHouse(o.address)||toHouse(d.address)||toHouse(ut?.deliveryAddress);
  }
  return {method,warehouse,due,requested,address};
}

const paidStates={paid:'Оплачен',unpaid:'Не оплачен',partial:'Частично оплачен',extra:'Переплата',review:'На проверке'};
const bankStates={bank_paid:'Оплачен',settled_in_onec:'Оплачен',bank_pending:'Ожидается',
  bank_expired:'Срок оплаты истёк',bank_review:'На проверке',bank_checking:'Проверяем платёж',
  bank_check:'Проверяем платёж',awaiting_reconciliation:'До согласования'};
const methods={online:'По ссылке',qr_cash:'QR или наличные',card:'Картой',cash:'Наличными',qr:'QR',invoice:'По счёту'};
function settlement(e,provisional){
  if(e.origin==='draft')return 'Не запрошена';
  if(e.origin==='archive')return from(paidStates,e.order?.payment?.state);
  if(e.origin==='v2')return from(bankStates,e.paymentReason);
  const r=e.row,related=r?.related||{},o=r?.order||{},p=related.ut_payment,bank=related.payment;
  if(o.details?.payment_review)return paidStates.review;
  // A link, a posted invoice and a delivered order alone never prove payment.
  if(p){
    const total=Number(p.total),paid=Number(p.paid),due=Number(p.due);
    const state=paid===0?'unpaid':due===0?'paid':due<0?'extra':'partial';
    if(provisional||!currentBalance(r)||total!==e.total||total<=0||paid<0||total-paid!==due||p.state!==state||
       due>0&&(bank?.state==='paid'||related.payments?.some(a=>a.bank_state==='paid')))return paidStates.review;
    return paidStates[state];
  }
  if(!bank)return;
  if(provisional||o.details?.payment!=='online'||bank.edit_revision==null||bank.edit_revision!==o.edit_revision||
    bank.amount_kopecks==null||Number(bank.amount_kopecks)!==e.total)return paidStates.review;
  return from({paid:'Оплачен',pending:'Ожидается',expired:'Срок оплаты истёк',reversed:'Платёж отменён',
    refunded:'Оплата возвращена',partial:'Частичный возврат'},bank.state)||paidStates.review;
}
function stage(e){
  if(e.pricing)return {status:e.statusLabel,tone:e.pendingPrice?'new':'confirmed',active:true};
  if(e.origin==='draft')return {status:e.statusLabel,tone:'draft',active:false};
  const archive=e.origin==='archive',o=e.row?.order||e.order||{};
  const key=archive?o.status:orderStatus(o);
  const label=e.statusLabel||from(ORDER_STATUS,key)||'Нет данных';
  const tone=archive?label==='Отменён'?'cancelled':
    from({Закрыт:'delivered',КВыполнению:'confirmed',НаСогласовании:'new',КОбеспечению:'confirmed',
      КОтгрузке:'confirmed',Отгружен:'shipped',Доставлен:'delivered'},key)||'unknown':
    from({warehouse:'confirmed',to_ship:'confirmed',prepared:'confirmed',partial:'shipped'},key)||
      (Object.hasOwn(ORDER_STATUS,key)?key:'unknown');
  return {status:label,tone,active:['new','confirmed','shipped'].includes(tone)};
}
function attention(e,p,admin){
  if(e.origin==='draft')return '';
  const order=e.row?.order,ut=e.row?.related?.ut;
  if(order?.cancel_request_id)return 'Проверить отмену';
  if(admin&&(p.pay===paidStates.review||p.pay==='Переплата'))return 'Сверить оплату';
  if(admin&&(e.row?.failed||e.exchangeState==='review'||ut?.state==='error'))return 'Проверить обмен с 1С';
  if(admin&&(e.row?.different||ut?.shipment?.warning||e.row&&invoiceReason(e.row)==='amount'))return 'Сверить сумму';
  if(!p.active)return '';
  if(admin&&ut?.shipment?.uncertain)return 'Сверить отгрузку';
  if(order?.series_alert&&['new','confirmed'].includes(order.status)&&(!ut?.state||ut.state==='synced'))return 'Проверить серию';
  if(order?.delivery_status==='failed')return 'Проверить доставку';
  if(p.method==='Курьер'&&!p.due)return 'Назначить дату';
  if(p.requested)return 'Согласовать дату';
  if(p.provisional)return 'Уточнить доставку';
  if(e.exchangeState==='held')return 'Проверить заказ';
  if(e.origin!=='archive'&&!e.managerPending&&!p.manager&&!p.managerRef&&!p.managerId)return 'Назначить менеджера';
  return '';
}

const searchInfo=new WeakMap();
function project(e,index){
  const who=person(e,index),o=e.row?.order,d=o?.details||{},assignee=assignment.order(index,e);
  const provisional=e.pricing?d.feeCents==null:e.origin==='v2'?d.feeCents===null:!!o&&!!amounts(o)?.provisional;
  const payLabel=trim(d.paymentLabel)||trim(paymentLabel(d))||'Не указан';
  const p={entry:e,number:number(e),path:path(e),subject:who.subject||'',name:who.name,
    phone:who.phone||'',kennel:who.kennel||'',...stage(e),...receiving(e,who.hidden),
    owner:assignee?.key,ownerOnly:!!assignee?.ownerOnly,manager:e.manager||assignee?.name||'',managerRef:e.managerRef||'',
    managerId:o?.onec_manager_id||d.onec_manager_id||e.order?.managerId||null,
    payMethod:from(methods,d.payment)||payLabel,payLabel,pay:settlement(e,provisional)||'Нет данных',
    date:e.date,total:e.total??null,...(e.pendingPrice&&{pendingPrice:true}),provisional};
  p.action=attention(e,p,true);
  p.operational=attention(e,p,false);
  // The same entry can also be projected for a customer without its staff directory.
  searchInfo.set(p,who);
  return p;
}

function operationalView(p){
  if(p.action===p.operational)return p;
  const result={...p,action:p.operational};
  // Keep alternate search terms in the private map, never in the response.
  searchInfo.set(result,searchInfo.get(p));
  return result;
}
function matches(p,q){
  const query=norm(q);
  if(!query)return true;
  const who=searchInfo.get(p),phone=normalize(query);
  const phones=[p.phone,...who?.phones||[]].filter(Boolean);
  if(phone)return phones.some(n=>normalize(n)===phone);
  if(phones.some(phoneSearch(query).matches))return true;
  const haystack=norm([p.name,p.kennel,p.address,p.status,...who?.names||[],...phones].join(' '));
  return query.split(' ').every(word=>haystack.includes(word));
}
module.exports={project,number,path,numberQuery,byNumber,matches,contactFor,operationalView};
