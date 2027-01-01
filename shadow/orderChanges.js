'use strict';
// One staff command surface. Imported copies and private trials stay in the
// encrypted local store. Only a verified V2 order can reach the V2 writer.
const {createHash}=require('node:crypto');
const {decide,alternatives}=require('./orderActions.mts');
const {configure}=require('../src/paymentSettings');
const {amounts}=require('./amount.mts');
const {ref}=require('../src/onec/identity');
const {base,buyerOf}=require('./v2Checkout');
const roles=require('./roles.mts');
const {eligibility}=require('./siteEligibility');
const refs=/^(?:site-([1-9]\d{0,14})|(v2-)?([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}))$/;
const identifier=({source,id})=>({site:'site-',ledger:'v2-',trial:''})[source]+id;
const path=({source,id})=>({site:'/orders/',ledger:'/v2/orders/',trial:base+'/'})[source]+id;
const conflict='Заказ или условия оплаты изменились. Откройте карточку заново.';
const signature=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

function imported(row){
  const o=row.order,d=o.details||{},a=amounts(o),buyer=buyerOf(row);
  if(!a||!buyer)return null;
  const details={...d,kind:buyer.kind,method:d.method==='courier'?'delivery':d.method,
    orderWarehouse:require('../src/onec/orderRouting').warehouse(d)||
      require('../src/cities').stores.find(k=>k===d.warehouse),
    onec_manager_id:o.onec_manager_id||null,deskDate:d.date,interval:d.interval||d.slot,
    recipientOther:!!(d.recipientOther||d.for_other),recipientPhone:d.recipientPhone||d.phone,
    recipientName:d.recipientName||d.name,feeCents:a.provisional?null:a.fee,
    kennel:d.kennel||row.related.buyer.kennel||'',
    onecNotes:d.onecNotes||{order:o.comment,delivery:d.addr_note}};
  return {id:row.id,buyerSubject:'u'+buyer.id,buyer:buyer.name,phone:buyer.phone,
    items:(o.items||[]).map(l=>({...l,id:l.product_id??l.id,unit:l.unit??Math.round(Number(l.price)*100)})),
    total:a.total/100,details};
}

function site(store,row){
  if(!row||!store.changes)return null;
  const local=store.changes.get(row.id);
  const policy=eligibility(row,local);
  policy.canRepeat=policy.canRepeat&&!!buyerOf(row);
  if(!local&&!policy.canPay&&!policy.canEdit)return {...policy,source:'site',id:row.id};
  const original=imported(row);
  if(!original)return null;
  if(local&&local.origin!==policy.version)
    return {source:'site',id:row.id,canRepeat:policy.canRepeat,canPay:false,canEdit:false,
      reason:'Исходный заказ изменился. Показана актуальная версия без локальных правок.'};
  const record=local?.record||original;
  return {...policy,source:'site',id:row.id,version:local?.version||1,origin:policy.version,record,
    history:local?.history||[],local:!!local,sourceRevision:row.revision,modifiedContent:!!local?.modifiedContent};
}
function trial(store,id,role){
  const record=store.trial(id);
  if(!roles.visible(record,role)||record.draft||!record.buyerSubject||!record.details)return null;
  const total=Math.round(record.total*100);
  if(require('./priceOrders').pending(record)){
    const editable=!(record.warehouse_status||record.delivery_status||record.payment_choice||record.status);
    return {source:'trial',id,version:record.version||1,record,linked:false,history:record.history||[],
      canPay:false,canEdit:editable,canRepeat:false,paid:0,due:null};
  }
  const policy=decide({status:record.status??'new',lines:record.items,total,paid:0,due:total,
    warehouse:record.warehouse_status||record.delivery_status?'locked':'clear',bank:!!record.payment_choice,
    provisional:record.details.feeCents==null,block:record.details.payment_review?'check':null});
  return {...policy,source:'trial',id,version:record.version||1,record,linked:false,history:record.history||[]};
}
function prepared(orders){
  const state=orders?.health?.();
  return state?.confirmed===false&&state.enabled===false&&state.prepared!==false&&state.consistent!==false;
}
const access=ctx=>!!(ctx.orderAccess&&roles.staff(ctx.session.role)&&prepared(ctx.orders));
async function load(ctx,key){
  const match=typeof key==='string'&&refs.exec(key);
  if(!match||!roles.staff(ctx.session.role))return null;
  const {store,desk,orderAccess,orders,session}=ctx;
  const [,number,ledger,uuid]=match;
  if(ledger){
    if(!orderAccess||!orders?.loadChange)return null;
    const item=await orders.loadChange(orderAccess,uuid);
    return item&&{...item,source:'ledger',id:uuid};
  }
  const state=number?access(ctx)&&site(store,store.get(number)):trial(store,uuid,session.role);
  if(!state)return null;
  if(state.record?.shopPricing?.live&&(!orderAccess||!orders?.health?.().enabled))
    return {...state,canEdit:false,canPay:false};
  if(!state.canPay)return state;
  const settings=await desk.terms?.settings()||configure({});
  const options=alternatives(settings,state.record.details.payment);
  return {...state,options,canPay:!!options.length};
}
function descriptor({source,id,version,origin,linked}){
  return {source,id,version,origin,linked:!!linked};
}
function proof(s){
  return signature([descriptor(s),s.record.details.payment,s.options,s.due,s.paid]);
}
function sameBuyer(a,b){
  return a.buyerSubject===b.buyerSubject&&a.details.kind===b.details.kind;
}
function actor(session){
  const user=session.admin||session.identity;
  return roles.title(user.role)+' · '+user.id;
}
// Re-read the policy and compare-and-swap without yielding after the last
// account/terms check. A source refresh can never rebase an open editor.
function persist(ctx,s,record){
  const {store,session}=ctx;
  if(!ctx.valid()||!sameBuyer(s.record,record)||s.source==='site'&&!access(ctx))return false;
  if(s.source==='site'&&eligibility(store.get(s.id)).version!==s.origin)return false;
  const label=require('./priceOrders').pending(s.record)?
    'Назначены цены · '+s.record.items.filter(l=>l.unit==null).map(l=>l.sku).join(', ')+
      ' · Итог согласован · '+require('./view').helpers.rub(Math.round(record.total*100)):
    require('./v2Changes').changeLabel(s.record,record);
  if(!label)return true;
  const event={at:new Date().toISOString(),actor:actor(session),label};
  const history=[event,...s.history];
  if(s.source==='site'){
    const modifiedContent=s.modifiedContent||record.details.payment===s.record.details.payment;
    return store.changes.save(s.id,s.version,s.sourceRevision,{origin:s.origin,record,history,modifiedContent});
  }
  return store.reviseTrial({...record,history},s.version);
}

async function revise(ctx,{change,record,buyer}){
  const s=await load(ctx,identifier(change));
  if(!s?.canEdit||s.version!==change.version||s.origin!==change.origin||!ctx.valid()||
     !record||record.draft||String(record.id)!==s.id||!sameBuyer(s.record,record))return {error:conflict};
  const before=s.record.details,d=record.details;
  const total=Math.round(record.total*100);
  if(!Number.isSafeInteger(total)||total<=0||s.paid>0||d.payment!==before.payment||
    s.source!=='trial'&&before.onec_manager_id&&Number(d.onec_manager_id)!==Number(before.onec_manager_id)||
    s.linked&&(d.method!==before.method||before.orderWarehouse&&d.orderWarehouse!==before.orderWarehouse))
    return {error:conflict};
  if(s.record.shopPricing){
    const live=s.record.shopPricing.live===true;
    if(!ctx.orderAccess||!(live?ctx.orders?.health?.().enabled:access(ctx))||buyer.id!==Number(s.record.buyerSubject.slice(1))||
       buyer.phone!==s.record.phone||!record.items.length||
       record.items.some(l=>!Number.isSafeInteger(l.unit)||l.unit<=0))return {error:conflict};
    // A concurrent edit must not silently omit a line waiting for a price.
    if(require('./priceOrders').pending(s.record)&&s.record.items.some(old=>old.unit==null&&
        !record.items.some(l=>l.id===old.id&&l.sku===old.sku&&l.pack===old.pack&&l.packKey===old.packKey)))
      return {error:'Назначьте цену всем позициям исходного заказа.'};
    if(record.items.some(l=>l.stockUnknown)){
      const original=s.record.items;
      const unchanged=original.length===record.items.length&&original.every(old=>record.items.some(l=>
        l.id===old.id&&l.qty===old.qty&&l.sku===old.sku&&l.pack===old.pack&&l.packKey===old.packKey&&!l.seriesChoice));
      if(!require('./priceOrders').pending(s.record)||!unchanged||d.orderWarehouse!==before.orderWarehouse)
        return {error:'Пока остатки не проверены, можно назначить цены без изменения склада, состава и серий.'};
    }
    record.shopPricing=s.record.shopPricing;
    record.phone=buyer.phone;
    record.buyer=buyer.name;
    Object.assign(d,{buyer_phone:buyer.phone,buyerName:buyer.name,addr_note:before.addr_note,orderNote:before.orderNote});
    if(live){
      if(!require('./priceOrders').pending(s.record)||!ctx.valid())return {error:conflict};
      const result=await ctx.orders.submit({channel:'desk',session:ctx.orderAccess,key:s.id,
        buyer,record,snapshot:ctx.snapshot,pricing:s.record});
      require('./priceOrders').issued(ctx.store,s.id);
      return {url:result.path};
    }
  }
  if(s.source==='ledger'){
    await ctx.orders.saveChange({session:ctx.orderAccess,key:s.id,version:s.version,record,buyer,snapshot:ctx.snapshot});
  }else{
    if(s.source==='site'&&(buyer.id!==Number(s.record.buyerSubject.slice(1))||buyer.phone!==s.record.phone))
      return {error:conflict};
    if(s.source==='site'){
      record.phone=buyer.phone;
      // The checkout sandbox assigns a synthetic warehouse UUID and default
      // contact preference. Only the verified desk routing belongs here.
      delete d.warehouse;
      Object.assign(d,{buyerName:buyer.name,buyer_phone:buyer.phone,contact:before.contact,
        orderNote:before.orderNote,point:d.pickup_location?.point});
      if(d.method==='delivery')Object.assign(d,{wish:before.wish,comment:before.comment,
        addr_note:before.addr_note||before.addr?.note});
    }
    if(!persist(ctx,s,record))return {error:conflict};
  }
  return {url:path(s)};
}
async function payment(ctx,b,send,redirect){
  if(Object.keys(b).some(k=>!['token','order','proof','payment'].includes(k)))return send(400);
  const s=await load(ctx,b.order);
  if(!s)return send(404);
  const option=s.options?.find(p=>p.key===b.payment);
  if(!s.canPay||!option||proof(s)!==b.proof||!ctx.valid())return failed(s,ctx,send);
  if(s.source==='ledger'){
    try{
      await ctx.orders.saveChange({session:ctx.orderAccess,key:s.id,version:s.version,payment:b.payment});
    }catch(e){return failed(s,ctx,send,e.public?e.message:conflict)}
  }else{
    const record=require('./v2Changes').changePayment(s.record,option);
    if(!persist(ctx,s,record))return failed(s,ctx,send);
  }
  return redirect(path(s));
}
function failed(s,ctx,send,message=conflict){
  const {frame,reactScreen}=require('./view').helpers;
  return send(409,frame('Проверьте заказ',reactScreen('staffNotice',{screen:'order',message,href:path(s)}),
    ctx.session.token,false,ctx.session.role));
}

// Render a staff-only projection. Keep original payment evidence in the
// untouched source row and never change shopper history or import identity.
function display(row,s){
  if(!s?.local)return row;
  const {details:d,items,total}=s.record;
  const details={...d,date:d.deskDate??d.date};
  const pickup=d.method==='pickup';
  const address=pickup?[d.pickup_location?.city,d.pickup_location?.address].filter(Boolean).join(', '):
    [d.city,d.street,d.flat&&'кв. '+d.flat,d.entrance&&'подъезд '+d.entrance,d.floor&&'этаж '+d.floor].filter(Boolean).join(', ');
  // A payment-only change must not reprice the items, alter points, or
  // rewrite addresses in the original V1 representation.
  const order=s.modifiedContent?{...row.order,total,items,address,details,onec_manager_id:d.onec_manager_id}:
    {...row.order,details:{...row.order.details,payment:d.payment,paymentLabel:d.paymentLabel,onecPaymentForm:d.onecPaymentForm,onecNotes:d.onecNotes}};
  return {...row,order,localChange:true};
}
function projectEntry(entry,edit){
  if(!edit?.local||entry?.origin!=='site'||entry.ref!==String(edit.id))return entry;
  const row=display(entry.row,edit),order=row.order,d=order.details;
  const reassigned=order.onec_manager_id!==entry.row.order.onec_manager_id;
  const manager=edit.modifiedContent&&d.managerName||(!reassigned&&entry.manager)||'';
  const managerRef=reassigned?ref(d.managerRef):entry.managerRef;
  return {...entry,row,lines:order.items,total:amounts(order)?.total??null,manager,managerRef};
}
function project(index,store){
  if(!index||!store.changes)return index;
  const local=new Map();
  for(const id of store.changes.ids()){
    const e=index.byId.get(id);
    if(e?.origin!=='site')continue;
    const state=site(store,e.row);
    if(!state?.local)continue;
    local.set(id,projectEntry(e,state));
  }
  if(!local.size)return index;
  const replace=e=>local.get(e.ref)||e;
  return {...index,byId:new Map([...index.byId,...local]),visible:index.visible.map(replace),
    forUser:uid=>index.forUser(uid).map(replace)};
}
// All staff screens use the same per-viewer index. Its local edits and
// authorised ledger rows must not leak into the shared customer snapshot.
async function staffHistory(index,ctx){
  if(!index||!ctx?.orderAccess||!roles.staff(ctx.session?.role)||!ctx.orders?.staffHistory)return index;
  const result=await ctx.orders.staffHistory(ctx.orderAccess,access(ctx)?project(index,ctx.store):index);
  if(!ctx.includePricing)return result;
  const role=ctx.session.role;
  const records=ctx.staffTrials?ctx.staffTrials():ctx.store?.staffTrials?.(role);
  return require('./staffHistory').withPricing(result,records,role);
}
module.exports={identifier,descriptor,proof,load,site,access,prepared,revise,payment,display,projectEntry,project,staffHistory};
