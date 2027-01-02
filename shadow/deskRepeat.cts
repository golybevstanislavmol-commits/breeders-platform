'use strict';
import type { Row, Session, Store, Snapshot } from './serverTypes.cts';
// A repeat is an editable *new* order. Source lines carry neither prices
// accepted by the server nor allocations, contacts, notes or payment links.
const {catalog,client,addresses}=require('./deskLookup.cts');
const {forCheckout}=require('./catalog.cts');
const {buyerOf,base}=require('./v2Checkout.cts');
const {ref,variant}=require('../src/onec/identity');
const {visible,staff}=require('./roles.mts');
const actions=require('./orderActions.mts');
const orderLabel=(e: Row)=>'№ '+require('./staffOrder.mts').number(e);
const repeatDay=(v: Row)=>require('./staffList.cts').dateKey(v).split('-').reverse().join('.');
const {ADDR_FIELDS}=require('../src/checkoutFields');
const site=/^[1-9]\d{0,14}$/;
const archive=/^(?:a[1-9]\d{0,9}|d[1-9]\d{0,15})$/;
const trial=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const subject=/^[uc][1-9]\d{0,9}$/;
const number=(s: unknown)=>typeof s==='string'&&site.test(s);
const ledger=(s: string)=>s.startsWith('v2-')&&!!ref(s.slice(3))&&trial.test(s.slice(3));
const validRef=(s: unknown)=>typeof s==='string'&&(number(s)||archive.test(s)||trial.test(s)||ledger(s));

// A short number is only a display value. Keep the checkout key that the
// scoped receipt already uses, including when a document has two numbers.
function repeatRef(e: Row){
  if(!e||e.duplicate||!actions.canRepeat(e.lines,e.origin==='archive'))return null;
  if(e.origin==='v2'){
    const key=e.path?.startsWith('/v2/orders/')&&ref(e.path.slice(11));
    return key?'v2-'+key:null;
  }
  if(e.origin==='draft'){
    const key=e.path?.startsWith(base+'/')&&ref(e.path.slice(base.length+1));
    return key||null;
  }
  return (e.origin==='archive'?archive.test(e.ref):e.origin==='site'&&number(e.ref))?e.ref:null;
}

function oldPath(path: string){
  const q=new URL(path,'http://localhost').searchParams;
  const next=new URLSearchParams();
  for(const name of ['repeat','subject']){
    if(!q.has(name))continue;
    const value=q.get(name)!;
    if(q.getAll(name).length!==1||!(name==='repeat'?validRef(value):subject.test(value)))return null;
    next.set(name,value);
  }
  return next.size?base+'/new?'+next:base;
}

function linesOf(snapshot: Snapshot,items: Row[],stocks: Row,legacy=false){
  return matcher(snapshot)(items,stocks,legacy);
}
function editorProduct({id,sku,brand,name,pack,image,price,manualPrice}: Row,stocks: Row){
  return {id,sku,brand,name,pack,image,price,manualPrice,store_stock:stocks?.get(id),partial:true};
}
const matchers=new WeakMap();
function matcher(snapshot: Snapshot){
  const allowed=forCheckout(snapshot);
  if(matchers.has(snapshot))return matchers.get(snapshot);
  const shown=new Map(snapshot.products.map((p: Row)=>[p.id,p]));
  const current=new Map<number, Row>(catalog(snapshot).map((p: Row)=>[p.id,p]));
  const packs=new Map<number, Row>(allowed.map((p: Row)=>[p.id,p]));
  const byItem=new Map();
  for(const p of packs.values()){
    const id=ref(p.item);
    if(!byItem.has(id))byItem.set(id,[]);
    byItem.get(id).push(p);
  }

  // Resolve a single original line before repeat quantities are combined.
  // Photo lookup also covers cancelled lines and never supplies a price.
  function resolve(l: Row,legacy: boolean,qty: number){
    let pack;
    if(legacy){
      const hits=(byItem.get(ref(l.ref))||[]).filter((p: Row)=>ref(l.ref)&&ref(p.item)===ref(l.ref)&&
        variant(p.variant)===variant(l.variantRef)&&(!l.packRef||ref(p.unit)===ref(l.packRef))&&
        (l.pack>0?+p.factor*qty===+l.qty:+p.factor===1));
      if(hits.length===1)pack=hits[0];
    }else{
      pack=packs.get(Number(l.product_id??l.id));
      if(!pack&&l.product_id==null&&l.id==null&&l.sku){
        const hits=[...packs.values()].filter(p=>p.sku===l.sku&&(!l.pack||l.pack===p.pack));
        if(hits.length===1)pack=hits[0];
      }
      if(pack&&(l.packKey&&l.packKey!==[pack.item,pack.variant,pack.unit,pack.factor].join('/')||
          l.sku&&l.sku!==pack.sku||l.ref&&ref(l.ref)!==ref(pack.item)||
          l.packRef&&ref(l.packRef)!==ref(pack.unit)||l.variantRef&&variant(l.variantRef)!==variant(pack.variant)||
          typeof l.pack==='string'&&l.pack&&l.pack!==pack.pack))pack=null;
    }
    return pack;
  }
  // A repeat takes only quantities from the source. The current pack is
  // the sole price source. Only editRecord restores an agreed price.
  function match(items: Row[],stocks: Row,legacy=false){
    const lines=[],seen=new Map();
    for(const l of items){
      if(!l||l.cancelled)continue;
      const qty=actions.repeatQty(l,legacy);
      if(!qty)continue;
      const pack=resolve(l,legacy,qty);
      const p=Number.isSafeInteger(qty)&&qty>0&&pack&&current.get(pack.id);
      if(p&&seen.has(p.id)){
        seen.get(p.id).qty+=qty;
        continue;
      }
      const line: Row={name:l.name||l.sku||'Позиция исходного заказа',price:null,qty:Number.isSafeInteger(qty)?qty:0,p:null};
      if(p){
        line.p=editorProduct(p,stocks);
        seen.set(p.id,line);
      }
      lines.push(line);
    }
    return lines;
  }
  match.product=(l: Row,legacy=false,staff=false)=>{
    if(!l)return null;
    const pack=resolve(l,legacy,legacy&&l.pack>0?+l.pack:+l.qty);
    if(pack){
      const product=shown.get(pack.id);
      if(product)return product;
      if(staff&&current.has(pack.id))return {cover:pack.cover,original:true};
      return null;
    }
    // Products without a 1C binding are absent from the checkout index.
    // Keep the same ID, article and pack checks for their public photo.
    if(legacy||l.packKey||l.ref||l.packRef||l.variantRef||!l.sku)return null;
    const id=Number(l.product_id??l.id);
    const p=shown.get(id);
    return p&&p.sku===l.sku&&(!l.pack||l.pack===p.pack)?p:null;
  };
  matchers.set(snapshot,match);
  return match;
}

async function receiving(d: Row,card: Row,store: Store,desk: Row,trialRole: string | null){
  const method=d.method==='delivery'?'courier':d.method;
  const out={method,point:d.point,payment:d.payment,orderWarehouse:d.orderWarehouse} as Row;
  if(method==='pickup'&&d.pickup_location){
    const {city,address}=d.pickup_location;
    out.pickup_location={city,address};
  }
  if(method==='courier'&&!d.for_other&&!d.recipientOther&&!card.pending&&!card.stopped){
    const old=d.addr||d;
    const book=await addresses(store,card.subject,desk.buyers,trialRole);
    const {addressKey}=require('./deskBuyers.cts'),key=addressKey(old);
    const match=book.items.find((a: Row)=>addressKey(a)===key);
    if(match)out.addr=Object.fromEntries(ADDR_FIELDS.map(([k]: [string, ...unknown[]])=>[k,match[k]||'']));
  }
  return out;
}

async function history(store: Store,desk: Row,key: string,archiveService: Row,ctx: Row){
  if(!subject.test(key))return [];
  const card=await client(store,key,desk.buyers);
  if(!card||card.stopped||card.pending)return [];
  if(archiveService){
    const baseIndex=archiveService.current();
    if(!baseIndex)return [];
    const target=card.profileSubject||card.subject;
    if(key!==target&&key!==card.subject)return [];
    const index=await require('./orderChanges.cts').staffHistory(baseIndex,ctx&&{...ctx,store});
    if(archiveService.current()!==baseIndex)return [];
    const u=target.startsWith('u')?index.cards.get(Number(target.slice(1))):
      require('./clients.cts').returning(index,target,card.phone);
    if(!u||!require('./clients.cts').available(u,card))return [];
    const result=[];
    for(const e of u.id?index.forUser(u.id):u.orders){
      const id=repeatRef(e);
      if(!id)continue;
      result.push({ref:id,label:orderLabel(e),day:repeatDay(e.date)});
    }
    return result;
  }
  const recent=[];
  for(const row of store.currentOrders()){
    const u=buyerOf(row);
    if(!u||'u'+u.id!==(card.profileSubject||key)||card.phone!==u.phone||!number(String(row.id)))continue;
    if(!actions.canRepeat(row.order.items))continue;
    recent.push({ref:String(row.id),label:orderLabel({row}),day:repeatDay(row.order.created_at)});
  }
  if(desk.buyers?.history)recent.push(...await desk.buyers.history(key));
  return recent;
}

// The source owner loads and authorizes the revision. Client-supplied fields
// never select a persistent record or authorize conversion into a new order.
async function edit({store,desk,snapshot,session,id}: { store: Store; desk: Row; snapshot: Snapshot; session: Session; id: string }){
  if(!trial.test(id))return null;
  const r=store.trial(id);
  if(!visible(r,session.role))return null;
  return editRecord({store,desk,snapshot,session,record:r});
}

// The browser can start the replacement GET before the final keepalive
// POST reaches the server. Only a reopened editor waits for that last
// snapshot. Never delay the initial form or require a browser-side copy.
function finishingDraft(session: Session,id: string,change?: Row){
  const previous=session.forms&&[...session.forms.values()].find(e=>e.repeat===id&&
    e.draftRevision&&!e.done&&e.change?.source===change?.source&&e.change?.version===change?.version);
  if(!previous||previous.flushed)return;
  return previous.draining??=new Promise<void>(resolve=>{
    const timeout=setTimeout(resolve,250);
    previous.finishDraft=()=>{clearTimeout(timeout);resolve()};
  });
}

async function editRecord({record:r,store,desk,snapshot,session,change}: { record: Row; store: Store; desk: Row; snapshot: Snapshot; session: Session; change?: Row }){
  if(!staff(session.role)||!r||r.draft||!subject.test(r.buyerSubject)||!r.details||!r.items?.length)return null;
  const id=String(change?.id??r.id);
  if(change){
    if(!['site','ledger','trial'].includes(change.source)||!Number.isSafeInteger(change.version)||change.version<1||
      !(change.source==='site'?number(id):trial.test(id)))return null;
  }else if(!trial.test(id)||!visible(r,session.role))return null;
  const card=await client(store,r.buyerSubject,desk.buyers);
  if(!card||card.stopped||card.pending)return null;
  // The CRM can return a canonical contact for an imported guest account.
  // A phone or a name alone never identifies the owner of a saved order.
  const profileSubject=change?.source==='site'&&card.guest&&card.subject?.startsWith('c')&&
    card.profileSubject===r.buyerSubject&&r.buyerSubject.startsWith('u')?r.buyerSubject:null;
  if(card.subject!==r.buyerSubject&&!profileSubject)return null;
  const [stocks]=await Promise.all([desk.stocks(snapshot),finishingDraft(session,id,change)]);
  const lines=linesOf(snapshot,r.items,stocks);
  // A repeat can aggregate repeated products and omit promotional gifts.
  // An edit must never silently drop lines or replace an agreed price.
  if(lines.length!==r.items.length)return null;
  const agreed=new Map();
  for(const [i,line] of lines.entries()){
    const was=r.items[i];
    if(line.qty!==Number(was.qty))return null;
    if(!line.p)continue;
    if(r.shopPricing&&was.unpriced&&was.unit==null)continue;
    const unit=was.unit??Math.round(Number(was.price)*100);
    if(!Number.isSafeInteger(unit)||unit<=0)return null;
    const rate=require('./discountPrice.mts').agreed({...was,unit});
    if(rate&&!line.p.manualPrice){
      agreed.set(line.p.id,{...rate,sku:line.p.sku,pack:line.p.pack,packKey:was.packKey});
      if(rate.percent||unit!==Math.round(line.p.price*100)){
        line.agreedPrice=unit;
        line.before=rate.before;
        line.discountPercent=rate.percent;
      }
    }else if(was.manual||was.manualPrice||unit!==Math.round(line.p.price*100)){
      line.customPrice=String(unit/100).replace('.',',');
    }
    if(was.seriesChoice?.length){
      const {forEditor,validChoice}=require('../src/deskSeries');
      const choices=was.seriesChoice.every((s: Row)=>ref(s.id))?forEditor(was.seriesChoice):was.seriesChoice;
      if(!validChoice(choices))return null;
      line.seriesChoice=choices.map(({key,packs}: { key: string; packs: Row[] })=>({key,packs}));
    }
  }
  const href=change?.source==='ledger'?'/v2/orders/'+id:change?.source==='site'?'/orders/'+id:base+'/'+id;
  const d=r.details,method=d.method==='delivery'?'courier':d.method;
  const details={kind:d.kind,method,point:d.point,pickup_location:d.pickup_location,orderWarehouse:d.orderWarehouse,
    payment:d.payment,paymentLabel:d.paymentLabel,onecPaymentForm:d.onecPaymentForm,
    onec_manager_id:d.onec_manager_id,managerName:d.managerName,addr:d.addr||d,feeCents:d.feeCents,date:d.deskDate??d.date,slot:d.interval??d.slot,
    for_other:d.recipientOther??d.for_other,name:d.recipientName??d.name,phone:d.recipientPhone??d.phone,
    notes:d.onecNotes??{order:d.orderNote,delivery:d.addr_note??d.comment},kennel:d.kennel};
  // Restore only the decisions made in the editor. Always use the current
  // product, stock and price, including for items added since the last save.
  function restoreLines(saved: Row[]){
    const current=new Map<number, Row>(catalog(snapshot).map((p: Row)=>[p.id,p]));
    return saved.map(({id,sku,qty,name,price,customPrice,seriesChoice,previousPrice}: Row)=>{
      const p=current.get(id);
      if(!p||(p.sku||'')!==sku)return {p:null,qty,name:name||sku||'Товар № '+id,price};
      return {p:editorProduct(p,stocks),qty,seriesChoice,customPrice,
        previousPrice:previousPrice??(price!==p.price?price:undefined)};
    });
  }
  return {client:card,repeat:{id,href,editVersion:change?.version??r.version??1,pricing:!!r.shopPricing,priceEdit:require('./priceOrders.cts').pending(r),change,profileSubject,lines,agreed,details,total:r.total,restoreLines}};
}

async function load({store,desk,snapshot,session,id,key,archiveService,orderAccess,orders}: { store: Store; desk: Row; snapshot: Snapshot; session: Session; id: string; key: string; archiveService: Row; orderAccess: Row; orders: Row }){
  if(!staff(session?.role)||!validRef(id)||key!=null&&!subject.test(key))return null;
  let card,items,details={},label,href,draft=false,application,contact;
  if(ledger(id)){
    // Re-authorize the staff member against this checkout and the original
    // customer. Repeating is independent of the right to modify the order.
    const state=await require('./orderChanges.cts').load({session,orderAccess,orders},id);
    if(!state?.canRepeat||state.record?.id!==state.id)return null;
    const record=state.record;
    if(!subject.test(record.buyerSubject))return null;
    card=await client(store,record.buyerSubject,desk.buyers);
    if(!card||card.subject!==record.buyerSubject||card.phone!==record.phone)return null;
    if(state.buyerId===null){
      if(card.profileSubject||!require('./clients.cts').returning(archiveService?.current(),card.subject,card.phone))return null;
    }else if((card.profileSubject||card.subject)!=='u'+state.buyerId)return null;
    items=record.items;
    details=record.details;
    href='/v2/orders/'+state.id;
    label=orderLabel(state);
  }else if(number(id)){
    const changes=require('./orderChanges.cts'),source=store.get(id);
    const row=changes.access({session,orderAccess,orders})?
      changes.display(source,changes.site(store,source)):source;
    const u=buyerOf(row);
    if(!u)return null;
    card=await client(store,'u'+u.id,desk.buyers);
    if(!card||(card.profileSubject||card.subject)!=='u'+u.id||card.phone!==u.phone)return null;
    items=row.order.items;
    details=row.order.details||{};
    href='/orders/'+id;
    label=orderLabel({row});
  }else if(archive.test(id)){
    if(!key)return null;
    if(archiveService){
      card=await client(store,key,desk.buyers);
      const index=archiveService.current(),e=index?.byId.get(id);
      if(!card||!actions.archive(e).canRepeat)return null;
      if(e.uid){
        const u=index.cards.get(e.uid);
        if(!u||'u'+e.uid!==(card.profileSubject||card.subject)||card.phone!==u.phone)return null;
      }else{
        // Only the matching staff contact on the receipt can prefill the
        // form. A URL parameter alone is never proof of that match.
        contact=require('./staffOrder.mts').contactFor(index,e);
        if(contact){
          if(key!==contact.subject||!require('./clients.cts').available(contact,card))return null;
        }else if(!key.startsWith('u'))return null;
      }
      // An explicit one-off repeat by staff copies product lines only.
      // It must never bind an unconfirmed identity or copy a recipient.
      items=e.lines;
      label=orderLabel(e);
      href='/history/'+id;
    }else{
      const r=await desk.buyers?.archive?.(id,key);
      if(!r)return null;
      ({client:card,items,label}=r);
      href='/';
    }
  }else{
    const r=store.trial(id);
    if(!visible(r,session.role))return null;
    draft=!!r.draft;
    if(draft){
      const matches=await require('./deskLookup.cts').clients(store,{phone:r.phone},desk.buyers);
      const eligible=matches.items.filter((c: Row)=>!c.pending&&!c.stopped&&c.phone===r.phone&&
        (!r.buyerSubject||[c.subject,c.profileSubject].includes(r.buyerSubject)));
      if(eligible.length!==1)return {error:'Для этой заявки пока нет подтверждённого профиля. Проверьте одобрение и основной телефон клиента.'};
      card=eligible[0];
      application={phone:r.phone,profile:card.profileSubject||card.subject,orderKey:r.orderKey};
      if(converted(store,id,application,card.subject))return {error:alreadyOrdered};
    }else if(r.buyerSubject)card=await client(store,r.buyerSubject,desk.buyers);
    else return {error:'Черновик не связан с профилем клиента. Выберите покупателя заново.'};
    items=r.items;details=r.details||{};
    href=base+'/'+id;
    label=draft?'из заявки':'из черновика';
  }
  if(!card||card.stopped||(card.pending&&!contact)||!Array.isArray(items))return null;
  if(key&&key!==card.subject&&key!==card.profileSubject)return null;
  if(!actions.canRepeat(items,archive.test(id)))return {error:'В заказе нет позиций для повтора.'};
  const lines=linesOf(snapshot,items,await desk.stocks(snapshot),archive.test(id));
  return {client:card,repeat:{id,href,label,lines,...(application&&{application}),
    details:await receiving(details,card,store,desk,trial.test(id)?session.role:null)}};
}
const alreadyOrdered='По этой заявке уже создан заказ. Проверьте список заказов.';
function converted(store: Store,id: string,application: Row,subject: string){
  // Older applications have no reserved order ID. Check the entire local
  // customer history rather than the 15 most recent receipts.
  return application.orderKey?!!store.trial(application.orderKey):
    store.customerTrials(subject).some((r: Row)=>r.repeatedFrom===id);
}
module.exports={matcher,edit,editRecord,load,history,linesOf,oldPath,validRef,repeatRef,converted,alreadyOrdered};
