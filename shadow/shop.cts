'use strict';
import type { Row, Fields, Session, Product, Snapshot, Handler } from './serverTypes.cts';
import type { Markup } from './uiAssets.mts';
import type { Line } from './savedCart.mts';
type Cart = ReturnType<typeof import('./shopCart.mts').priceCart>;
type Products = ReturnType<typeof import('./shopCart.mts').productIndex>;
type RememberAddress = (version: string, fields: Row, id: string) => void;
type CartViewOptions = {
  cart: Cart; kind: string; token: string; undo: Row | undefined; nav: Row;
  warehouse: string | undefined; notice: Markup | false | undefined; error: Markup | string | undefined;
};
const {randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {isDeepStrictEqual}: typeof import('node:util')=require('node:util');
const {html,frame,rub,reactScreen}=require('./view.cts').helpers;
const {text,addressKeys,customerSettings,pointsOf,prepare}=require('./shopCheckout.mts');
const mail=require('./notificationEmail.mts');
const warehouseLabel=require('../src/warehouseLabel');
const {pickerProps}=require('./shopCity.mts');
const {productUrl,thumbProps,countText,catalogReturn}=require('./catalogView.mts');
const {limit,ready,productIndex,rowOf,samePack,awaitingPrice,priceCart,stockRows,reviewOf,pruneUndo,
  removeLine,repeatPlan}=require('./shopCart.mts');
const history=require('./customerHistory.cts');

const kinds={owner:'Владелец',breeder:'Заводчик'};
const screen=(props: Row)=>reactScreen('shopScreen',props);
const {validQty}=require('./purchaseRules.mts');
const {canBuy,orderable}=require('./catalogPrice.mts');
const idOf=(s: unknown)=>typeof s==='string'&&/^[1-9]\d{0,9}$/.test(s)&&Number(s)<=2147483647?Number(s):0;
function size(session: Session,kind=session?.role){
  if(!Object.hasOwn(kinds,kind)||kind!==session?.role||kind!==session.shop?.kind)return 0;
  const rows=session.shop.lines;
  return rows?[...rows.values()].reduce((sum,p)=>sum+p.qty,0):0;
}
function last(session: Session){
  if(!Object.hasOwn(kinds,session?.role)||session.shop&&session.role!==session.shop.kind)return null;
  const purchase=history.purchases(session,{drafts:true})[0];
  if(!purchase)return null;
  const {number,date,total,receiving,payment,repeatKey,items}=purchase;
  return {number,date,total,receiving,payment,repeatKey,
    ...(purchase.mirrored&&{mirrored:true,origin:purchase.origin,ref:purchase.ref,statusLabel:purchase.statusLabel,
      canRepeat:history.repeatable(session,purchase)}),
    items:items.map(({id,qty,unit,sku,name,brand,pack}: Line)=>({id,qty,unit,sku,name,brand,pack}))};
}
function stockText(row: Row,point: string,details=false){
  const rows=stockRows(row,point,details);
  return rows.length?screen({screen:'stock',rows}):'';
}
function summary({rows,pending,total}: Cart,kind: string,details: boolean){
  const qty=rows.reduce((n,p)=>n+p.qty,0);
  const shortage=rows.reduce((n,p)=>{
    if(p.orderWarehouse)return n+(p.stock?.count==null?0:Math.max(0,p.qty-p.stock.count));
    return n+(p.stock?.state==='no'?p.qty:0);
  },0);
  const stockNote=shortage?'Под обеспечение · '+countText(shortage)+' из '+qty+'. Срок уточнит менеджер.':
    rows.some(p=>p.stock?.counts?.some(n=>n!=null&&n<p.qty))?
      'Количество зависит от склада. Недостающие упаковки пойдут под обеспечение.':'';
  const items=rows.map(p=>({
    id:p.id,name:p.name,brand:p.brand,pack:p.pack,sku:p.sku,qty:p.qty,
    href:productUrl(kind,p.id),thumbnail:thumbProps(p),stock:stockRows(p,null,details),
    byStore:p.stock?.state==='yes'&&!!p.stock.counts,
    price:p.current?rub(p.current):null,subtotal:p.current?rub(p.current*p.qty):null,
    unpriced:p.unpriced,review:p.needsReview,
    ...(p.beforeDiscount&&{before:rub(p.beforeDiscount),discount:p.discountPercent}),
    ...(p.unit!=null&&p.current!==p.unit&&p.unit!==p.beforeDiscount&&{was:rub(p.unit)})
  }));
  return {kind,items,count:countText(qty),pending,stockNote,total:total?rub(total):details?'Без цены':'Цена уточняется'};
}
const undoClock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
function cartView({cart,kind,token,undo,nav,warehouse,notice,error}: CartViewOptions){
  const view=summary(cart,kind,true);
  if(undo){
    const rows=new Map(view.items.map(row=>[row.id,row]));
    view.items=undo.order.map((id: number)=>{
      if(rows.has(id))return rows.get(id);
      const {line,key,until}=undo.removed.get(id);
      return {id,removed:true,name:line.name,pack:line.pack,sku:line.sku,
        count:countText(line.qty),undoKey:key,until:undoClock.format(until)};
    });
  }
  const showTotal=!cart.missing&&Number.isSafeInteger(cart.total)&&cart.total<1e14&&(!cart.error||cart.changed);
  return screen({screen:'cart',...view,token,nav,warehouse:warehouse||'',empty:!cart.rows.length,
    notice:html`${notice}`,error:html`${error}`,message:cart.error,
    bar:showTotal?{label:cart.pending&&cart.total?'Сумма позиций с ценой':view.count,
      review:cart.changed?reviewOf(cart):undefined}:null});
}
function checkoutView({cart,kind,token,quote,values={},addresses=[],addressCity,email,working=false,nonce}: { cart: Cart; kind: string; token: string; quote: Row; values?: Row; addresses?: Row[]; addressCity: string; email: string; working?: boolean; nonce: string }){
  const {settings,points,configured}=quote;
  const delivery=settings.delivery?.enabled||!configured?'':require('../src/checkoutFields').deliveryPrice(settings,'courier',0);
  const sections={settings:{...settings,addresses,addressVersion:quote.addressVersion,addressCity},
    points,values,rules:require('./checkoutTerms.mts')};
  const view=screen({screen:'checkout',...summary(cart,kind,false),token,delivery,free:settings.free_from??'',
    sections,goods:cart.total/100,orderKey:quote.key,email:mail.fieldProps(email),comment:values.comment||'',working});
  const assets=require('./uiAssets.mts');
  return html`${view}${nonce&&assets.entry('/deskPhone.js?v=2',nonce)}${nonce&&assets.addressScripts(nonce)}`;
}
function allowed(b: Fields,fields: string[]){
  return Object.keys(b).every(k=>k==='token'||k==='kind'||fields.includes(k));
}
function previewRepeat(session: Session,order: Row,snapshot: Snapshot){
  if(!require('./catalog.cts').ready(snapshot))return null;
  const kind=session.role;
  const state=session.shop?.kind===kind?session.shop:{lines:new Map()};
  const products=productIndex(snapshot,state.lines,null,order);
  const {lines,rows,skipped}=repeatPlan(state,order,snapshot,products,kind);
  const cart=priceCart(lines,snapshot,kind,products);
  return {count:rows.length-skipped.length,total:rows.length,skipped,
    pending:cart.rows.filter((r: Row)=>r.unpriced),priced:cart.rows.length-cart.pending,
    amount:cart.error||!cart.total?null:rub(cart.total),hasCart:state.lines.size>0};
}
function repeatPurchase(state: Row,order: Row,snapshot: Snapshot,products: Products,kind: string){
  const {lines,rows,skipped,changed}=repeatPlan(state,order,snapshot,products,kind);
  if(rows.length===skipped.length)return false;
  state.lines=lines;
  delete state.undo;
  if(!order.mirrored)order.repeatKey=randomUUID();
  delete state.quote;
  state.notice=screen({screen:'repeat',number:order.displayNumber||order.number,count:rows.length-skipped.length,
    total:rows.length,mirrored:!!order.mirrored,changed,skipped:skipped.map((row: Row)=>row.sku||row.name||'Товар').join(', '),
    replacement:order.mirrored&&skipped.length?history.replacement(kind,new Set(snapshot.products.map((p: Product)=>p.brand)),skipped):null});
  return true;
}
async function handle({session,orderAccess,orders,role,kind,path,post,b,snapshot,availability,checkout,desk,sid,send,redirect,current,cityNonce,storage,cartUpdate,catalogAction,rememberAddress,notification,purchaseRef,purchaseOffer,partial}: Handler & { orderAccess: Row; orders: Row; role: string; kind: string; path: string; snapshot: Snapshot; availability: Row; checkout: Row; desk: Row; sid: string; current: () => boolean; cityNonce: string; storage: Row; cartUpdate: boolean; catalogAction: boolean; rememberAddress?: RememberAddress; notification: Row; purchaseRef: string | null; purchaseOffer?: import('./v2Bank.cts').Offer; partial: boolean }){
  const working=!!(orderAccess&&orders);
  const active=()=>current()&&Object.hasOwn(kinds,kind)&&role===kind&&session.role===kind&&
    (!session.shop||session.shop.kind===kind);
  if(!active()||post&&(session.readOnly||!b||!session.token||b.token!==session.token||b.kind!==kind))return send(403);
  const state=session.shop??={kind,lines:new Map(),history:[],sequence:0};
  if(path==='/cart')pruneUndo(state);
  let currentCart: Cart | undefined;
  const page=(title: string,content: Row,status=200,error='')=>active()?send(status,
    frame(title,screen({screen:'page',title,content,error}),session.token,false,role,
      navigation(session,snapshot,title==='Корзина'?'/cart':'/checkout',cityNonce,currentCart))):send(403);
  if(!post&&path==='/purchases'){
    let body;
    if(purchaseRef!=null){
      const order=history.find(session,purchaseRef);
      if(!order)return send(404,'Заказ не найден.','text/plain');
      if(order.origin==='v2')return redirect(order.path);
      body=history.card(session,order,kind,snapshot,purchaseOffer);
    }else body=history.view(session,kind,snapshot,partial);
    return send(200,frame('Мои заказы',body,session.token,false,role,
      navigation(session,snapshot,purchaseRef?'/purchases?order='+purchaseRef:'/purchases',cityNonce)));
  }
  const repeatDocument=post&&path==='/cart'&&b.action==='repeatPurchase';
  const repeating=repeatDocument||post&&path==='/cart'&&b.action==='repeat';
  if(repeating&&!allowed(b,repeatDocument?['action','ref']:['action','id','key']))return send(400);
  const orderToRepeat=repeatDocument?history.forRepeat(session,b.ref):
    repeating&&state.history.find((row: Row)=>!row.mirrored&&row.number===idOf(b.id));
  if(repeatDocument&&!orderToRepeat)return send(403);
  const restoring=post&&path==='/cart'&&b.action==='undo';
  const products=productIndex(snapshot,state.lines,(path==='/cart/add'||restoring)&&idOf(b?.id),orderToRepeat);
  const {orderWarehouse}=session;
  const priced=(): Cart=>priceCart(state.lines,snapshot,kind,products,availability?.stocks,session.orderWarehouse);
  const cart=currentCart=priced();
  const showCart=(error?: Markup | string,status=409)=>{
    currentCart=cartUpdate||orderWarehouse!==session.orderWarehouse?priced():cart;
    const nav=counts(session,snapshot,currentCart);
    const view=cartView({cart:currentCart,kind,token:session.token,undo:state.undo,nav,warehouse:session.orderWarehouse,
      notice:!post&&path==='/cart'&&state.lines.size>0&&state.notice,error});
    if(cartUpdate)return active()?send(error?status:200,view.content):send(403);
    return page('Корзина',html`${view}
      ${cityNonce&&require('./uiAssets.mts').entry('/cartClient.js',cityNonce)}`,error?status:200);
  };
  if(!post&&path==='/cart'){
    const result=showCart();
    delete state.notice;
    return result;
  }
  if(state.busy||storage?.busy())return showCart('Заказ уже оформляется. Дождитесь результата.');
  if(repeating){
    if(!orderToRepeat||!repeatDocument&&(!b.key||b.key!==orderToRepeat.repeatKey))return showCart('Откройте «Мои заказы» и выберите заказ заново.');
    if(!ready(snapshot))return showCart('Не удалось обновить каталог. Попробуйте позже.',503);
    if(state.lines.size&&cart.error)return showCart('Перед повтором заказа проверьте корзину.');
    if(!repeatPurchase(state,orderToRepeat,snapshot,products,kind))
      return showCart(html`Не удалось перенести товары. Проверьте фасовки и цены в каталоге или освободите место в корзине.
        ${repeatDocument&&history.replacement(kind)}`);
    storage?.save();
    return redirect('/cart');
  }
  if(post&&(path==='/cart/add'||path==='/cart')){
    const add=path==='/cart/add';
    if(!allowed(b,add?['id','results','box','seenPrice']:restoring?['action','id','key']:b.action==='accept'?['action','review']:['action','qty','id','results','expected','box','seenPrice']))return send(400);
    // A displayed price is a warning signal only. Never copy it into
    // the cart, discount calculation, or the order.
    if(b.seenPrice!==undefined&&(!add&&!(['less','more'] as (string | undefined)[]).includes(b.action)||
      typeof b.seenPrice!=='string'||!/^(?:[1-9]\d{0,13})?$/.test(b.seenPrice)))return send(400);
    const results=b.results===undefined?null:catalogReturn(b.results,kind);
    if(b.results!==undefined&&(!results||!add&&!(['less','more'] as (string | undefined)[]).includes(b.action)))return send(400);
    const id=idOf(b.id),line=state.lines.get(id);
    // The browser can request a whole group, but only the current server
    // catalogue defines its size. Quantities everywhere else stay in pieces.
    let step=1;
    if(b.box!==undefined){
      if(!add&&!(['more','less'] as (string | undefined)[]).includes(b.action))return send(400);
      const p=products.get(id);
      if(!p?.boxSize||b.box!==String(p.boxSize)||!orderable(snapshot,p,kind)||
        line&&(!samePack(p,line)||line.unit!==p[kind]))
        return showCart('Фасовка изменилась. Обновите страницу товара.');
      step=p.boxSize;
    }
    if(!add&&!restoring&&b.action!=='accept'&&(cartUpdate||b.expected!==undefined)&&(!line||String(line.qty)!==b.expected))
      return showCart('Корзина уже изменилась. Проверьте количество.');
    if(add){
      const p=products.get(id);
      if(!p||!orderable(snapshot,p,kind))return showCart('Фасовка недоступна. Обновите каталог.');
      if(line&&(!samePack(p,line)||line.unit!==p[kind]))return showCart('Проверьте состав корзины.');
      const qty=(line?.qty||0)+step;
      if(!validQty(qty)||!line&&state.lines.size>=limit)return showCart('Слишком много товаров в корзине.',422);
      state.lines.set(id,rowOf(p,kind,qty));
      delete state.undo;
    }else if(restoring){
      const removed=state.undo?.removed.get(id),p=products.get(id);
      if(!removed||removed.key!==b.key||line||state.lines.size>=limit)
        return showCart('Корзина уже изменилась. Проверьте состав.');
      if(!awaitingPrice(snapshot,kind,p,removed.line)&&(!samePack(p,removed.line)||!canBuy(snapshot,p,kind)))
        return showCart('Не удалось вернуть эту фасовку. Проверьте её в каталоге.');
      // Keep the reviewed unit price. A feed change requires the normal
      // price confirmation before the restored cart may be checked out.
      state.lines.set(id,removed.line);
      state.undo.removed.delete(id);
      state.lines=new Map(state.undo.order.filter((i: number)=>state.lines.has(i)).map((i: number)=>[i,state.lines.get(i)]));
      if(!state.undo.removed.size)delete state.undo;
    }else if(b.action==='accept'){
      if(!cart.changed||cart.missing||b.review!==reviewOf(cart))return showCart('Цены или состав изменились. Проверьте корзину ещё раз.');
      for(const row of cart.rows)if(!row.unpriced){
        const saved=state.lines.get(row.id);
        saved.unit=row.current;
        delete saved.manualPrice;
        delete saved.needsReview;
      }
    }else if(line&&(b.action==='remove'||b.action==='save'&&b.qty==='0'))removeLine(state,line,true);
    else if(line&&(['save','more','less'] as (string | undefined)[]).includes(b.action)){
      if(!/^[1-9]\d{0,2}$/.test(b.qty!))return showCart('Укажите от 1 до 999 упаковок.',422);
      const qty=Number(b.qty);
      if(b.action!=='save'&&line.qty!==qty)return showCart('Количество изменилось. Проверьте корзину.');
      const next=qty+(b.action==='more'?step:b.action==='less'?-step:0);
      if(next===0&&b.action==='less')removeLine(state,line,!catalogAction&&!results);
      else if(validQty(next))line.qty=next;
      else return showCart('Укажите от 1 до 999 упаковок.',422);
    }else return send(400);
    const updated=state.lines.get(id);
    if(updated?.unit!=null&&(add&&line?.needsReview||b.seenPrice!==undefined&&Number(b.seenPrice)<updated.unit))
      updated.needsReview=true;
    delete state.quote;
    delete state.notice;
    storage?.save();
    if(cartUpdate)return showCart();
    return redirect(results?results+'#product-'+id:'/cart');
  }
  if(path!=='/checkout')return send(404);
  if(cart.pending&&working&&!require('./orderChanges.cts').prepared(orders)&&!orders?.health?.().enabled)
    return showCart('Оформление без цены временно недоступно. Корзина сохранена.');
  if(!checkout?.place)return showCart('Оформление временно недоступно.',503);
  if(cart.error)return showCart('Перед оформлением проверьте корзину.');
  const addresses=session.personal?.addresses||[];
  const addressCity=warehouseLabel(orderWarehouse)||session.personal?.city||'Москва';
  const initial=addresses.find((a: Row)=>a.city&&a.street);
  const email=post&&b.email!==undefined?b.email:notification?.get()||'';
  const defaults={addr:initial?.id||'new',city:session.personal?.city||addressCity,street:session.personal?.street||''};
  const showCheckout=(quote: Row,error?: string,status=422,values=post?b:defaults)=>page('Оформление заказа',
    checkoutView({cart,kind,token:session.token,quote,working,nonce:cityNonce,addresses,addressCity,email,values}),error?status:200,error);
  const reviewed=(quote: Row)=>state.quote===quote&&quote.orderWarehouse===session.orderWarehouse&&(!storage||storage.current());
  const expired=()=>showCart('Форма устарела. Проверьте корзину и откройте оформление заново.');
  if(!post){
    // An unchanged review shared by two tabs must use a single submission key.
    // Never store form input in the session. The submitting tab supplies it.
    const currentReview=state.quote??={orderWarehouse};
    const quote={orderWarehouse,pending:!!cart.pending,addressVersion:session.personal?.addressVersion,working,
      contactRevision:notification?.revision(),cart:reviewOf(cart)} as Row;
    const unchanged=()=>!state.busy&&!storage?.busy()&&orderWarehouse===session.orderWarehouse&&
      (!storage||storage.current());
    try{
      const receiving=await desk?.options?.({form:true,customer:true});
      const points=pointsOf(receiving?.pickup,orderWarehouse);
      const raw=receiving?.settings??await desk?.terms?.settings();
      if(desk?.terms&&!raw)throw Error('missing_checkout_settings');
      Object.assign(quote,{points,settings:customerSettings(raw),configured:!!raw,revision:raw?.revision});
    }
    catch{
      if(unchanged()&&state.quote===currentReview)delete state.quote;
      return showCart('Не удалось загрузить способы получения. Попробуйте ещё раз.',503);
    }
    if(!active())return send(403);
    if(!unchanged()||!state.quote)return redirect('/cart');
    const {key,...previous}=state.quote;
    if(key&&isDeepStrictEqual(quote,previous))return showCheckout(state.quote);
    // A later tab may already have fetched different terms. Do not roll them back.
    if(state.quote!==currentReview)return redirect('/cart');
    if(!quote.settings.courier&&!quote.points.length){
      delete state.quote;
      return showCart('В выбранном городе нет доступных способов получения. Выберите другой город.');
    }
    state.quote={...quote,key:randomUUID()};
    return showCheckout(state.quote);
  }
  if(!allowed(b,['key','payment','method','point','expected_delivery','date','slot','who','r_name','r_phone','email','comment',
    'addr','addr_edit','addr_label','addr_note','addressVersion',...addressKeys]))return send(400);
  const quote=state.quote;
  if(!quote?.points||!quote.settings||quote.key!==b.key||quote.cart!==reviewOf(cart)||!reviewed(quote))return expired();
  const contact=mail.parse(b.email);
  if(contact===null)return showCheckout(quote,mail.error);
  const orderNote=text(b.comment).replace(/\r\n?/g,'\n');
  if(orderNote.length>500)return showCheckout(quote,'Сократите комментарий к заказу до 500 символов.');
  if(/[\0\ud800-\udfff]/u.test(orderNote))return showCheckout(quote,'Проверьте символы в комментарии к заказу.');
  state.busy=true;
  storage?.begin();
  try{
    const prepared=await prepare(b,quote,cart,desk,session.personal);
    if(!active())return send(403);
    if(!reviewed(quote))return expired();
    if(prepared.refresh)return showCart(prepared.error);
    if(prepared.stale){
      quote.addressVersion=session.personal?.addressVersion;
      const values={...b};
      for(const k of [...addressKeys,'addr_label','addr_note','addr_edit'])delete values[k];
      return showCheckout(quote,prepared.error,409,{...values,...defaults});
    }
    if(prepared.error)return showCheckout(quote,prepared.error);
    const owner=kind==='owner';
    const buyer={id:require('./checkoutQuote.mts').shopperId(kind),kind,name:'Проверка',phone:owner?'+70000000002':'+70000000003',
      city:warehouseLabel(quote.orderWarehouse)||'Москва'};
    // The payment worker accepts only fully priced orders. Keep missing
    // amounts null until the same desk editor has validated all prices.
    const {order,problem}=cart.pending?{order:{details:{version:2,kind,recipientOther:prepared.fields.recipient==='other',
      recipientPhone:prepared.fields.recipientPhone},total:cart.total/100,
      items:cart.rows.map(({id,sku,name,pack,brand,qty,identity,unit,unpriced})=>
        ({id,sku,name,pack,brand,qty,unit,packKey:identity,...(unpriced?{unpriced:true}:{price:unit!/100})}))}}:
      await checkout.place({snapshot,buyer,sessionID:sid,fields:prepared.fields,
      expectedCents:cart.total,pickup:prepared.pickup,token:session.token,customer:true});
    if(!active())return send(403);
    if(!reviewed(quote))return expired();
    if(!order)return showCheckout(quote,problem||'Проверьте сумму и способ получения.',409);
    const {fields,feeCents,date,slot,total,paymentLabel}=prepared;
    const recipientOther=fields.recipient==='other';
    if(recipientOther&&(!order.details?.recipientOther||order.details.recipientPhone!==fields.recipientPhone))
      return showCheckout(quote,'Проверьте телефон получателя и код страны.');
    const checked=new Map<number,Row>(order.items?.map((p: Row)=>[p.id,p]));
    if(order.points_used||order.details?.discount||order.items?.length!==cart.rows.length||
        Math.round(Number(order.total)*100)!==cart.total||
        cart.rows.some(p=>{
          const item=checked.get(p.id);
          return !item||item.qty!==p.qty||item.unit!==p.unit||item.sku!==p.sku||
            item.pack!==p.pack||item.manual||item.manualPrice||item.gift||item.redeemed||item.discount;
        }))return showCart('Изменился состав заказа. Проверьте корзину.');
    const remember=()=>{
      // An already accepted order must never be submitted twice if the
      // separate local profile store is temporarily unavailable.
      if(!active())return;
      if(contact){
        try{notification?.set(contact,quote.contactRevision)}
        catch{console.warn('shop_contact_save_failed')}
      }
      if(prepared.destination?.save&&!recipientOther){
        const {address,id}=prepared.destination;
        try{rememberAddress?.(quote.addressVersion,address,id)}
        catch{console.warn('shop_address_save_failed')}
      }
    };
    const notes={...(orderNote&&{orderNote}),
      ...(prepared.destination?.address.note&&{addr_note:prepared.destination.address.note})};
    let destination='/purchases';
    if(working){
      // Rebind the price simulation to the authenticated customer. Never
      // persist its placeholder phone, warehouse or synthetic shipping point.
      const id=orderAccess.identity.customerId??Number(orderAccess.customer?.subject.slice(1));
      const details={version:order.details?.version,kind:order.details?.kind,method:b.method,
        payment:b.payment,orderWarehouse:quote.orderWarehouse,feeCents,recipientOther,...notes};
      if(recipientOther)Object.assign(details,{recipientName:fields.recipientName,recipientPhone:fields.recipientPhone});
      if(prepared.pickup)Object.assign(details,{point:prepared.point,pickup_location:{...prepared.pickup,point:prepared.point}});
      else{
        Object.assign(details,{date,interval:slot});
        for(const name of addressKeys)details[name]=fields[name];
      }
      const record={items:order.items,total:total/100,details};
      if(cart.pending){
        Object.assign(details,{gross:cart.total,paymentLabel});
        // Keep the agreed price on priced lines when a manager later
        // completes the unpriced part of this same order.
        for(const line of record.items)if(!line.unpriced)
          require('./discountPrice.mts').record(line,products.get(line.id)?.discount);
      }
      const created=await orders.submit({channel:'shop',session:orderAccess,key:storage?.orderKey??b.key,
        buyer:{id,kind},record,snapshot,current:()=>active()&&reviewed(quote)});
      destination=created.path;
    }else{
      state.history.unshift({number:++state.sequence,date:new Date().toISOString(),total,feeCents,paymentLabel,recipientOther,...notes,
        ...(cart.pending&&{pendingPrice:true}),
        items:cart.rows,orderWarehouse:quote.orderWarehouse,repeatKey:randomUUID(),point:prepared.point,receiving:[prepared.receiving,date,slot].filter(Boolean).join(' · '),payment:b.payment});
    }
    // Order submission has committed. Profile cleanup cannot turn success
    // into an instruction to submit the purchase again.
    remember();
    state.lines.clear();
    delete state.undo;
    delete state.quote;
    try{storage?.save({purchased:true})}
    catch{console.warn('shop_cart_cleanup_failed')}
    return active()?redirect(destination):send(403);
  }catch(cause){const e=cause as Error & Row;
    if(e.public)return showCheckout(quote,e.message,409);
    return showCart('Оформление временно недоступно. Корзина сохранена.',503);
  }finally{delete state.busy;storage?.end()}
}
function counts(session: Session,snapshot: Snapshot,priced: Cart | undefined){
  const cart=size(session);
  let total='';
  if(cart&&ready(snapshot)){
    const {lines}=session.shop!;
    const quote=priced||priceCart(lines,snapshot,session.role,productIndex(snapshot,lines));
    if(!quote.error)total=quote.pending?(quote.total?'от '+rub(quote.total):'Без цены'):rub(quote.total);
  }
  return {cart,total,favorites:session?.favorites?.length||0};
}
// The same counts, city picker and catalogue search on each buyer page.
function navigation(profile: Session,snapshot: Snapshot,returnTo: string,nonce: string,priced?: Cart){
  const badges=counts(profile,snapshot,priced);
  if(!Object.hasOwn(kinds,profile.role))return badges;
  const tools=require('./storefront.mts').searchTools({kind:profile.role,warehouseId:profile.orderWarehouse,
    city:pickerProps(profile,returnTo)});
  const scripts=require('./shopCity.mts').client(nonce);
  return {...badges,tools,scripts};
}
module.exports={handle,size,last,counts,navigation,stockText,previewRepeat};
