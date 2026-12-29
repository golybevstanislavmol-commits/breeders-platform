'use strict';
const {currentBalance}=require('./evidence');
const pick=(v,values)=>values.includes(v)?v:null;
const amount=x=>x!=null&&x!==''&&Number.isFinite(+x)&&+x>=0&&+x<=1e9?Number(x):null;
const date=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)?x:null;
const product=x=>typeof x==='string'&&x.length<=180&&!/[\r\n<>@]|https?:|(?:\d\D{0,3}){10}/i.test(x)?x:null;
const doc=x=>typeof x==='string'&&/^[0-9]{0,2}УТ-\d{1,9}$/u.test(x)?x:null;
const open=o=>['new','confirmed'].includes(o.status);
// Select whole orders from the same snapshot, never mix users in a customer
// preview. Account and employee numbers are local to this one response.
function preview(store,r){
  const users=new Map(),staff=new Map(),all=[];
  for(const {row} of store.pin()()){
    const o=row.order;
    if(!o.user_id||row.removed||!Array.isArray(o.items)||!o.items.length||
       o.items.length>24||Number(o.details?.version)===2||!date(o.created_at)||amount(o.total)==null)continue;
    if(!o.items.every(i=>i&&amount(i.price)!=null&&Number.isInteger(i.qty)&&i.qty>0&&product(i.name)))continue;
    const line=o.items.reduce((n,i)=>n+(i.offerTotal!=null?Math.round(i.offerTotal*100):Math.round(i.price*100)*i.qty),0);
    if(line!==Math.round(o.total*100))continue;
    if(!users.has(o.user_id))users.set(o.user_id,[]);
    users.get(o.user_id).push(row);
    all.push(row);
  }
  const newest=(a,b)=>b.order.created_at.localeCompare(a.order.created_at);
  const recent=all.sort(newest);
  const primary=[...users.values()].filter(list=>list.some(x=>open(x.order)))
    .sort((a,b)=>b.length-a.length||newest(a[0],b[0]))[0]||[];
  const focus=primary.sort(newest).filter(x=>open(x.order));
  const dispute=recent.filter(x=>r.research.disputes.some(d=>d.id===x.id));
  const active=recent.filter(x=>open(x.order));
  const selected=[...new Set([...focus.slice(0,2),...primary.slice(0,3),...dispute.slice(0,1),
    ...active.filter(x=>!x.order.onec_manager_id).slice(0,1),...active,...recent])].slice(0,7);
  const clients=new Map();
  function alias(map,key){
    if(!key)return null;
    if(!map.has(key))map.set(key,map.size+1);
    return map.get(key);
  }
  const orders=selected.map(row=>{
    const o=row.order,d=o.details||{},u=row.ut,p=row.related.ut_payment;
    const bills=!row.pending&&!row.failed&&u?.posted&&!u.deleted?u.invoices?.filter(x=>x.posted&&!x.annulled&&!x.deleted):null;
    return {id:Number(row.id),account:alias(clients,o.user_id),assigned:alias(staff,o.onec_manager_id),
      created_at:date(o.created_at),updated_at:date(o.updated_at),status:pick(o.status,['new','confirmed','shipped','delivered','cancelled']),
      warehouse_status:pick(o.warehouse_status,['warehouse','to_ship','prepared','partial','shipped']),
      delivery_status:pick(o.delivery_status,['delivered','shipped','cancelled','in_transit','out_for_delivery']),
      total:amount(o.total),points_used:amount(o.points_used)||0,
      details:{method:pick(d.method,['courier','pickup','delivery']),payment:pick(d.payment,['cash','qr','invoice','online','qr_cash','card']),
        date:/^\d{4}-\d\d-\d\d$/.test(d.date)?d.date:null,delivery_price:amount(d.delivery_price)},
      items:o.items.map(i=>({name:product(i.name),sku:product(i.sku),qty:i.qty,price:amount(i.price),
        ...(i.offerTotal!=null?{offerTotal:amount(i.offerTotal)}:{})})),
      ...(bills?{ut:{number:doc(u.number),totalCents:u.totalCents,
        paidCents:currentBalance(row)?Number(p.paid):null,dueCents:currentBalance(row)?Number(p.due):null,
        invoice:bills.length===1?doc(bills[0].number):null,invoiceCents:bills.length===1?bills[0].totalCents:null}}:{})};
  });
  return {stamp:r.stamp,count:r.scanned,orders};
}
module.exports={preview};
