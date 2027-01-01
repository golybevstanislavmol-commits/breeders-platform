'use strict';
// Only display the projection prepared for this customer. A reference posted
// by the browser must never be used to look up an order in a shared store.
const {customerHistory}=require('./view').helpers;
const {eligible}=require('./orderActions.mts');
const {paymentLabel}=require('../src/paymentMethods');
const warehouseLabel=require('../src/warehouseLabel');
const title=order=>(order.mirrored?'Заказ № ':'Черновик заказа № ')+(order.displayNumber||order.number);
const status=order=>order.mirrored?order.statusLabel:'Не отправлен';
const stamp=r=>Date.parse(r.date)||0;
function purchases(session,{drafts=false}={}){
  const rows=session.purchases===undefined?session.shop?.history:session.purchases;
  const visible=(rows||[]).filter(r=>r.mirrored);
  if(drafts&&!session.readOnly)visible.push(...(session.shop?.history||[]).filter(r=>!r.mirrored));
  return visible.sort((a,b)=>stamp(b)-stamp(a));
}
function valid(order){
  return order?.mirrored===true&&typeof order.ref==='string'&&
    (order.origin==='archive'?/^[ad][1-9]\d{0,15}$/.test(order.ref):
      order.origin==='pricing'?/^q[0-9a-f-]{36}$/.test(order.ref):order.origin==='v2'?/^v[1-9]\d{0,18}$/.test(order.ref):order.origin==='site'&&/^[1-9]\d{0,14}$/.test(order.ref));
}
const reference=r=>r.mirrored?r.ref??String(r.number):'t'+r.number;
const refFromPath=path=>/^\/purchases\?order=([advt]?[1-9]\d{0,18}|q[0-9a-f-]{36})$/.exec(path)?.[1];
const path=r=>r.origin==='v2'?r.path:'/purchases?order='+reference(r);
function find(session,ref){
  if(typeof ref!=='string')return null;
  const matches=purchases(session,{drafts:true}).filter(r=>reference(r)===ref);
  return matches.length===1?matches[0]:null;
}
function forRepeat(session,ref){
  if(session.readOnly||typeof ref!=='string'||!Array.isArray(session.purchases))return null;
  const matches=session.purchases.filter(order=>order.ref===ref);
  const order=matches.length===1&&matches[0];
  return valid(order)&&Array.isArray(order.reorder)&&order.reorder.length?order:null;
}
function repeatable(session,order){
  return !session.readOnly&&valid(order)&&order.reorder?.some(eligible);
}
function repeatIdentity(order){
  return order.mirrored?{ref:order.ref}:{id:order.number,key:order.repeatKey};
}
function repeatFields(order){
  return customerHistory({screen:'fields',identity:repeatIdentity(order)});
}
function replacementPath(kind,brands,rows=[]){
  // Never place historical labels in search URLs. Reuse only a known
  // storefront brand, and leave every substitution to the customer.
  const filters=new URLSearchParams({kind});
  const brand=rows[0]?.p?.brand;
  if(brand&&brands?.has(brand)&&rows.every(l=>l.p?.brand===brand))filters.set('brand',brand);
  return '/catalog?'+filters.toString();
}
function replacement(kind,brands,rows){
  return customerHistory({screen:'replacement',href:replacementPath(kind,brands,rows)});
}
// Archive lines do not carry site IDs. Only associate a photo with a
// uniquely matched, public, current pack from the server's reorder list.
function productFor(order,item,catalog){
  if(Object.hasOwn(item,'photoId'))return catalog.get(item.photoId)||null;
  if(!item.sku)return null;
  if(item.id){
    const p=catalog.get(item.id);
    return p&&item.sku===p.sku&&(!item.pack||item.pack===p.pack)?p:null;
  }
  if(item.cancelled)return null;
  const matches=order.reorder?.filter(l=>l.p&&l.p.sku===item.sku&&l.name===item.name);
  if(matches?.length!==1)return null;
  const target=matches[0].p,p=catalog.get(target.id);
  return p&&target.sku===p.sku&&target.pack===p.pack?p:null;
}
function repeatItem(row){
  // Historical item names may already include the full package label.
  const name=String(row.name||row.sku||'Товар').trim(),{pack,sku}=row.p||row;
  const showPack=pack&&!name.endsWith('('+pack+')')&&!name.endsWith(' · '+pack);
  return name+(showPack?' · '+pack:'')+(sku&&sku!==name?' · Арт. '+sku:'');
}
// Dashboard and history link to the same preview, without pricing every order.
function repeatLink(session,order,snapshot){
  if(!order||session.readOnly||!snapshot?.readOnly||snapshot.stale||
    order.mirrored&&!repeatable(session,order))return null;
  return {href:path(order)+'#repeat',number:order.displayNumber||order.number};
}
function actions(session,order,snapshot,mode='card'){
  if(mode!=='card'){
    const link=repeatLink(session,order,snapshot);
    return link?customerHistory({screen:'link',link}):'';
  }
  if(!order||session.readOnly||order.mirrored&&!valid(order))return '';
  if(!snapshot?.readOnly||snapshot.stale)return customerHistory({screen:'updating'});
  const plan=!order.mirrored||order.reorder?.length?
    require('./shop').previewRepeat(session,order,snapshot):null;
  const skipped=plan?.skipped.map(repeatItem)||[];
  if(order.mirrored&&!repeatable(session,order)||plan?.count===0){
    const brands=new Set(snapshot.products?.map(p=>p.brand));
    return customerHistory({screen:'missing',skipped,href:replacementPath(session.role,brands,order.reorder)});
  }
  return customerHistory({screen:'repeat',token:session.token,kind:session.role,identity:repeatIdentity(order),
    plan:plan&&{count:plan.count,total:plan.total,pending:plan.pending.map(repeatItem),skipped,
      amount:plan.amount,priced:plan.priced,hasCart:plan.hasCart}});
}
function items(order,snapshot){
  const catalog=new Map(snapshot?.products?.map(p=>[p.id,p]));
  return order.items.map(item=>{
    const product=productFor(order,item,catalog);
    // No package keys, series identifiers or technical fields from a draft.
    const {name,sku,qty,unit,cancelled}=item;
    return {name,sku,qty,unit,cancelled,unpriced:item.unpriced,pack:item.pack||product?.pack,
      sum:unit==null&&item.unpriced?null:order.mirrored?item.sum:qty*unit,
      stockText:!order.mirrored&&require('./shop').stockText(item,order.point),
      product};
  });
}
function display(order){
  const base={...order,path:path(order),title:title(order),status:status(order),statusLabel:status(order)};
  if(order.mirrored)return {...base,method:order.method||order.receiving,
    payMethod:order.payMethod||order.payment};
  const method=order.paymentLabel||paymentLabel(order);
  return {...base,tone:'draft',ref:reference(order),method:order.receiving,
    warehouse:warehouseLabel(order.orderWarehouse),payMethod:method,payLabel:method,
    fee:order.feeCents,provisional:order.feeCents===null};
}
function card(session,order,kind,snapshot){
  return require('./orderCard').purchase({...display(order),items:items(order,snapshot)},
    {kind,title:title(order),actions:actions(session,order,snapshot)});
}
function view(session,kind,snapshot,partial){
  const rows=purchases(session,{drafts:true});
  const {orderProps}=require('./staffView');
  return customerHistory({screen:'list',partial,kind,drafts:rows.some(r=>!r.mirrored),
    rows:rows.map(r=>orderProps(display(r),{shopper:true,repeat:repeatLink(session,r,snapshot)}))});
}
module.exports={title,status,purchases,find,path,refFromPath,forRepeat,eligible,repeatable,repeatLink,repeatFields,productFor,replacement,items,actions,view,card};
