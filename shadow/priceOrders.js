'use strict';
// The encrypted order keeps its original checkout key until the last price
// is set. Only a real checkout accepted after activation may enter the ledger.
const {normalize}=require('./phoneRules.mts');
const {createHash}=require('node:crypto');
const warehouseLabel=require('../src/warehouseLabel');
const number=r=>r.id.slice(0,8).toUpperCase();
const pending=r=>!!r?.shopPricing&&r.items.some(l=>l.unit==null);
const status=r=>pending(r)?'Менеджер назначит цену':'Цена согласована';
function save(store,{customer,actor,key,record,live=false}){
  const subject='u'+customer.id;
  const details={...record.details,buyer_phone:customer.phone,buyerName:customer.name};
  if(!details.recipientOther)Object.assign(details,{recipientPhone:customer.phone,recipientName:customer.name});
  const order={...record,id:key,details,buyerSubject:subject,buyer:customer.name,phone:customer.phone,
    reviewRole:'manager',shopPricing:{actor:actor.id,...(live&&{live:true})}};
  // A previous checkout may have committed before the cart was cleared.
  // Never overwrite edits or return another buyer's result on a retry.
  const fingerprint=createHash('sha256').update(JSON.stringify(order)).digest('hex');
  order.shopPricing.request=fingerprint;
  const sameRequest=()=>{
    const prior=store.trial?.(key);
    return prior?.buyerSubject===subject&&prior.shopPricing?.actor===actor.id&&
      prior.shopPricing.request===fingerprint&&prior.details.kind===details.kind;
  };
  if(!pending(order)||!store.saveTrial(order)&&!sameRequest()){
    throw Object.assign(Error('Проверьте список заказов. Эта форма уже использована.'),{public:true});
  }
  return {path:store.trial?.(key)?.shopPricing?.issued?'/v2/orders/'+key:'/purchases?order=q'+key};
}
function issued(store,key){
  const previous=store.trial(key);
  if(!previous?.shopPricing?.live||previous.shopPricing.issued)return;
  if(!store.reviseTrial({...previous,shopPricing:{...previous.shopPricing,issued:true}},previous.version||1))
    throw Error('V2_PRICING_CONFLICT');
}
// Recover a COMMIT followed by a process crash before the local view caught up.
// Never send anything from recovery or promote a pre-cutover rehearsal.
async function reconcile(db,store){
  const list=store?.staffTrials?.('admin')?.filter(r=>r.shopPricing?.live&&!r.shopPricing.issued);
  if(!list?.length)return;
  const byKey=new Map(list.map(r=>[r.id,r]));
  const {rows}=await db.query(`SELECT checkout_key,user_id,kind,channel FROM v2.orders
    WHERE checkout_key=ANY($1::uuid[])`,[[...byKey.keys()]]);
  for(const row of rows){
    const r=byKey.get(row.checkout_key);
    if(!r||r.buyerSubject!=='u'+row.user_id||r.details.kind!==row.kind||row.channel!=='desk')
      throw Error('V2_PRICING_CONFLICT');
    issued(store,r.id);
  }
}
function purchases(store,user,role,snapshot){
  if(!user?.id||!normalize(user.phone)||!store?.customerTrials)return [];
  const subject='u'+user.id;
  return store.customerTrials(subject).filter(r=>r.shopPricing&&!r.shopPricing.issued&&r.buyerSubject===subject&&
    r.details.kind===role&&normalize(r.phone)===normalize(user.phone)).map(r=>{
    const d=r.details,addr=d.addr||d,pickup=d.method==='pickup',fee=d.feeCents;
    // Expose only the buyer projection. Do not forward internal comments,
    // staff IDs, series keys, or the original price source to a customer.
    const items=r.items.map(({id,qty,unit,sku,name,pack})=>({id,qty,unit,sku,name,pack,
      sum:unit==null?null:unit*qty,unpriced:unit==null}));
    const reorder=require('./catalog').ready(snapshot)?require('./deskRepeat').linesOf(snapshot,r.items):[];
    return {mirrored:true,origin:'pricing',ref:'q'+r.id,number:number(r),
      date:r.created,statusLabel:status(r),tone:pending(r)?'draft':'confirmed',pendingPrice:pending(r),
      provisional:fee==null,fee,total:Math.round(r.total*100),pay:'Не запрошена',payment:d.paymentLabel,
      orderNote:d.orderNote,addr_note:d.addr_note,method:pickup?'Самовывоз':'Курьером',warehouse:warehouseLabel(d.orderWarehouse),
      address:pickup?d.pickup_location?.address:[addr.city,addr.street,addr.flat&&'кв. '+addr.flat].filter(Boolean).join(', '),
      due:d.deskDate||d.date,items,reorder};
  });
}
module.exports={number,pending,status,save,purchases,issued,reconcile};
