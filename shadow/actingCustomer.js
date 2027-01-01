'use strict';

// Owner-only preview of a customer in the read-only order mirror. Never pass
// its raw rows, CRM records, stored test profiles or trial orders to the shop.
const lookup=require('./deskLookup');
const {buyerOf,priorAddresses}=require('./v2Checkout');
const {shopper}=require('./roles.mts');
const {amounts}=require('./amount.mts');
const {orderStage}=require('./view').helpers;

const text=v=>typeof v==='string'?v.trim():'';
const identity=buyer=>buyer.id+'/'+buyer.phone;
const indexes=new WeakMap();

// The order mirror publishes whole generations. Retain only the IDs needed
// for a selection and the explicit shopping context(s) of those orders.
function index(store){
  const revision=store.orderRevision;
  const cached=indexes.get(store);
  if(cached&&cached.revision===revision)return cached.groups;
  const groups=new Map();
  for(const row of store.currentOrders()){
    const buyer=buyerOf(row);
    if(!buyer||!/^\d{1,15}$/.test(row.id)||String(row.order.id)!==String(row.id))continue;
    const key=identity(buyer);
    if(!groups.has(key))groups.set(key,{ids:[],kinds:new Set()});
    const group=groups.get(key);
    group.ids.push(row.id);
    // buyerOf defaults to breeder for ordering. That fallback does not
    // establish a customer's role in historical data.
    const kind=row.order.details?.kind;
    if(shopper(kind))group.kinds.add(kind);
  }
  if(revision!=null)indexes.set(store,{revision,groups});
  return groups;
}

function selection(store,subject){
  // Reuse the same duplicate guest, contact-stop and user_id restrictions
  // as the manager's mirror lookup. A phone or an order number is not an ID.
  const target=lookup.resolveBuyer(store,subject);
  if(!target)return null;
  const {buyer}=target;
  const group=index(store).get(identity(buyer));
  if(!group)return null;
  const role=group.kinds.size===1?[...group.kinds][0]:null;
  const card={subject,name:buyer.name,phone:buyer.phone,city:text(buyer.city),role,count:group.ids.length};
  return {card,buyer,ids:group.ids,kennel:text(target.row.related.buyer.kennel)};
}

function search(store,q){
  return lookup.clients(store,{q}).items.map(({subject})=>selection(store,subject)?.card).filter(Boolean);
}

const methods={pickup:'Самовывоз',delivery:'Доставка',courier:'Курьер'};
const payments={online:'Онлайн',qr_cash:'QR или наличные',qr:'QR',cash:'Наличные',invoice:'Счёт',card:'Карта'};
const integer=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const cents=n=>n==null||n===''?null:integer(Math.round(Number(n)*100));
function line(item,v2){
  const id=integer(Number(item.product_id??item.id));
  const qty=integer(Number(item.qty));
  const unit=(v2?integer(item.unit):null)??cents(item.price);
  const sum=(v2?integer(item.cash):cents(item.offerTotal))??
    (qty!=null&&unit!=null?integer(qty*unit):null);
  return {id,qty,unit,sum,sku:text(item.sku),pack:text(item.pack),brand:text(item.brand),
    name:text(item.name)||text(item.sku)||'Товар'};
}
// The order note and courier instructions are separate from internal 1C notes.
// Only use the address note for the buyer's own destination.
function customerNotes(order,staff=false){
  const d=order?.details||{};
  const clean=v=>text(v)==='[удалено]'?'':text(v);
  const orderNote=clean(d.orderNote)||clean(order?.comment);
  const own=!d.for_other&&!d.recipientOther&&(!d.recipientPhone||d.recipientPhone===d.buyer_phone);
  const delivery=d.method!=='pickup'&&(staff||own);
  const addr_note=delivery&&(clean(d.addr_note)||clean(d.addr?.note)||clean(d.comment));
  const wish=delivery&&clean(d.wish);
  return {...(orderNote&&{orderNote}),...(addr_note&&{addr_note}),...(wish&&{wish})};
}
function purchase(order){
  const d=order.details||{},a=amounts(order);
  const items=Array.isArray(order.items)?order.items.filter(i=>i&&typeof i==='object'):[];
  return {mirrored:true,number:order.id,date:order.created_at,status:order.status,statusLabel:orderStage(order),
    receiving:Object.hasOwn(methods,d.method)?methods[d.method]:'',payment:Object.hasOwn(payments,d.payment)?payments[d.payment]:'',
    total:a?.total??null,fee:a?.fee??null,provisional:!!a?.provisional,
    items:items.map(i=>line(i,Number(d.version)===2))};
}

function resolve(store,subject,selectedRole){
  const target=selection(store,subject);
  if(!target)return null;
  const {card,buyer,ids,kennel}=target,role=selectedRole??card.role;
  if(!shopper(role)||card.role&&role!==card.role)return null;
  const history=[];
  let address;
  for(const id of ids){
    const row=store.get(id),current=row&&buyerOf(row);
    if(!current||identity(current)!==identity(buyer)||String(row.order.id)!==String(id))return null;
    address??=priorAddresses(row,current)[0];
    // Reuse the customer projection even while the full index is unavailable.
    history.push(require('./history').customerOrder({origin:'site',ref:id,number:id,row,
      date:row.order.created_at,total:amounts(row.order)?.total??null}));
  }
  return {...card,role,
    personal:{name:role==='breeder'?kennel:'',city:address?.city||card.city,street:address?.street||'',
      entries:[],favorites:[]},
    shop:{kind:role,lines:new Map(),history,sequence:0}};
}

// Prices and totals always come from the order. A current catalog match
// may supply a public photo and product link, never a replacement price.
function historyView(history,kind,snapshot){
  return require('./customerHistory').view({readOnly:true,purchases:history},kind,snapshot);
}

module.exports={search,resolve,historyView,purchase,customerNotes};
