'use strict';
// A repeat is an editable *new* order. Source lines carry neither prices
// accepted by the server nor allocations, contacts, notes or payment links.
const {catalog,client,addresses}=require('./deskLookup');
const {forCheckout}=require('./catalog');
const {buyerOf,base}=require('./v2Checkout');
const {ref,variant}=require('../src/onec/identity');
const {visible,staff}=require('./roles');
const {ADDR_FIELDS}=require('../src/checkoutFields');
const site=/^[1-9]\d{0,14}$/;
const archive=/^(?:a[1-9]\d{0,9}|d[1-9]\d{0,15})$/;
const trial=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const subject=/^[uc][1-9]\d{0,9}$/;
const number=s=>typeof s==='string'&&site.test(s);
const validRef=s=>number(s)||archive.test(s)||trial.test(s);

function oldPath(path){
  const q=new URL(path,'http://localhost').searchParams;
  const next=new URLSearchParams();
  for(const name of ['repeat','subject']){
    if(!q.has(name))continue;
    const value=q.get(name);
    if(q.getAll(name).length!==1||!(name==='repeat'?validRef(value):subject.test(value)))return null;
    next.set(name,value);
  }
  return next.size?base+'/new?'+next:base;
}

function linesOf(snapshot,items,stocks,legacy=false,draft=false){
  return matcher(snapshot)(items,stocks,legacy,draft);
}
function editorProduct({id,sku,brand,name,pack,image,price,manualPrice},stocks){
  return {id,sku,brand,name,pack,image,price,manualPrice,store_stock:stocks?.get(id),partial:true};
}
function matcher(snapshot){
  const current=new Map(catalog(snapshot).map(p=>[p.id,p]));
  const packs=new Map(forCheckout(snapshot).map(p=>[p.id,p]));
  const byItem=new Map();
  for(const p of packs.values()){
    const id=ref(p.item);
    if(!byItem.has(id))byItem.set(id,[]);
    byItem.get(id).push(p);
  }
  return function match(items,stocks,legacy=false,draft=false){
  const lines=[],seen=new Map();
  for(const l of items){
    if(!l||l.cancelled)continue;
    let qty=Number(legacy&&l.pack>0?l.pack:l.qty);
    // Additional gifts are never paid lines when rebuilding a basket.
    if(!legacy){
      qty-=Number(l.offerGiftQty??l.autoGift??(l.offerGift?l.qty:0));
      if(qty===0)continue;
    }
    let pack;
    if(legacy){
      const hits=(byItem.get(ref(l.ref))||[]).filter(p=>ref(l.ref)&&ref(p.item)===ref(l.ref)&&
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
    const p=Number.isSafeInteger(qty)&&qty>0&&pack&&current.get(pack.id);
    const price=legacy||draft||l.price==null||!Number.isFinite(+l.price)?null:+l.price;
    if(p&&seen.has(p.id)){
      const previous=seen.get(p.id);
      previous.qty+=qty;
      if(price!==previous.price)previous.price=null;
      continue;
    }
    const line={name:l.name||l.sku||'Позиция исходного заказа',price,qty:Number.isSafeInteger(qty)?qty:0,p:null};
    if(p){
      line.p=editorProduct(p,stocks);
      seen.set(p.id,line);
    }
    lines.push(line);
  }
  return lines;
  };
}

async function receiving(d,card,store,desk,trialRole){
  const method=d.method==='delivery'?'courier':d.method;
  const out={method,point:d.point,payment:d.payment,orderWarehouse:d.orderWarehouse};
  if(method==='pickup'&&d.pickup_location){
    const {city,address}=d.pickup_location;
    out.pickup_location={city,address};
  }
  if(method==='courier'&&!d.for_other&&!d.recipientOther&&!card.pending&&!card.stopped){
    const old=d.addr||d;
    const book=await addresses(store,card.subject,desk.buyers,trialRole);
    const {addressKey}=require('./deskBuyers'),key=addressKey(old);
    const match=book.items.find(a=>addressKey(a)===key);
    if(match)out.addr=Object.fromEntries(ADDR_FIELDS.map(([k])=>[k,match[k]||'']));
  }
  return out;
}

async function history(store,desk,key,archiveService){
  if(!subject.test(key))return [];
  const card=await client(store,key,desk.buyers);
  if(!card||card.stopped||card.pending)return [];
  if(archiveService){
    const index=archiveService.current();
    const u=index?.cards.get(Number((card.profileSubject||key).slice(1)));
    if(!u||'u'+u.id!==(card.profileSubject||key)||card.phone!==u.phone)return [];
    return index.forUser(u.id).slice(0,40).map(e=>({ref:e.ref,
      label:'№ '+e.number,day:String(e.date).slice(0,10)}));
  }
  const recent=[];
  for(const row of store.currentOrders()){
    const u=buyerOf(row);
    if(!u||'u'+u.id!==(card.profileSubject||key)||card.phone!==u.phone||!number(String(row.id)))continue;
    recent.push({ref:String(row.id),label:'№ '+row.id,day:String(row.order.created_at||'').slice(0,10)});
    if(recent.length>=20)break;
  }
  if(desk.buyers?.history)recent.push(...await desk.buyers.history(key));
  return recent;
}

// The source owner loads and authorizes the revision. Client-supplied fields
// never select a persistent record or authorize conversion into a new order.
async function edit({store,desk,snapshot,session,id}){
  if(!trial.test(id))return null;
  const r=store.trial(id);
  if(!visible(r,session.role))return null;
  return editRecord({store,desk,snapshot,session,record:r});
}

// The browser can start the replacement GET before the final keepalive
// POST reaches the server. Only a reopened editor waits for that last
// snapshot. Never delay the initial form or require a browser-side copy.
function finishingDraft(session,id,change){
  const previous=session.forms&&[...session.forms.values()].find(e=>e.repeat===id&&
    e.draftRevision&&!e.done&&e.change?.source===change?.source&&e.change?.version===change?.version);
  if(!previous||previous.flushed)return;
  return previous.draining??=new Promise(resolve=>{
    const timeout=setTimeout(resolve,250);
    previous.finishDraft=()=>{clearTimeout(timeout);resolve()};
  });
}

async function editRecord({record:r,store,desk,snapshot,session,change}){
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
  for(const [i,line] of lines.entries()){
    const was=r.items[i];
    if(line.qty!==Number(was.qty))return null;
    if(!line.p)continue;
    const unit=was.unit??Math.round(Number(was.price)*100);
    if(!Number.isSafeInteger(unit)||unit<=0)return null;
    if(was.manual||was.manualPrice||unit!==Math.round(line.p.price*100)){
      line.customPrice=String(unit/100).replace('.',',');
      line.price=null;
    }
    if(was.seriesChoice?.length){
      const {forEditor,validChoice}=require('../src/deskSeries');
      const choices=was.seriesChoice.every(s=>ref(s.id))?forEditor(was.seriesChoice):was.seriesChoice;
      if(!validChoice(choices))return null;
      line.seriesChoice=choices.map(({key,packs})=>({key,packs}));
    }
  }
  const href=change?.source==='ledger'?'/v2/orders/'+id:change?.source==='site'?'/orders/'+id:base+'/'+id;
  const d=r.details,method=d.method==='delivery'?'courier':d.method;
  const details={kind:d.kind,method,point:d.point,pickup_location:d.pickup_location,orderWarehouse:d.orderWarehouse,
    payment:d.payment,paymentLabel:d.paymentLabel,onecPaymentForm:d.onecPaymentForm,
    onec_manager_id:d.onec_manager_id,managerName:d.managerName,addr:d.addr||d,date:d.deskDate??d.date,slot:d.interval??d.slot,
    for_other:d.recipientOther??d.for_other,name:d.recipientName??d.name,phone:d.recipientPhone??d.phone,
    notes:d.onecNotes??{order:d.orderNote,delivery:d.addr_note??d.comment},kennel:d.kennel};
  // Restore only the decisions made in the editor. Always use the current
  // product, stock and price, including for items added since the last save.
  function restoreLines(saved){
    const current=new Map(catalog(snapshot).map(p=>[p.id,p]));
    return saved.map(({id,sku,qty,name,price,customPrice,seriesChoice,previousPrice})=>{
      const p=current.get(id);
      if(!p||(p.sku||'')!==sku)return {p:null,qty,name:name||sku||'Товар № '+id,price};
      return {p:editorProduct(p,stocks),qty,seriesChoice,customPrice,
        previousPrice:previousPrice??(price!==p.price?price:undefined)};
    });
  }
  return {client:card,repeat:{id,href,editVersion:change?.version??r.version??1,change,profileSubject,lines,details,total:r.total,restoreLines}};
}

async function load({store,desk,snapshot,session,id,key,archiveService,orderAccess,orders}){
  if(!validRef(id)||key!=null&&!subject.test(key))return null;
  let card,items,details={},label,href,draft=false;
  if(number(id)){
    const changes=require('./orderChanges'),source=store.get(id);
    const row=changes.access({session,orderAccess,orders})?
      changes.display(source,changes.site(store,source)):source;
    const u=buyerOf(row);
    if(!u)return null;
    card=await client(store,'u'+u.id,desk.buyers);
    items=row.order.items;
    details=row.order.details||{};
    href='/orders/'+id;
    label='№ '+id;
  }else if(archive.test(id)){
    if(!key)return null;
    if(archiveService){
      card=await client(store,key,desk.buyers);
      const index=archiveService.current(),e=index?.byId.get(id);
      if(!e||!card||e.origin!=='archive'||e.duplicate)return null;
      if(e.uid){
        const u=index.cards.get(e.uid);
        if(!u||'u'+e.uid!==(card.profileSubject||card.subject)||card.phone!==u.phone)return null;
      }
      // An explicit one-off repeat by staff copies product lines only.
      // It must never bind an unconfirmed identity or copy a recipient.
      items=e.lines;
      label='№ '+e.number;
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
      const matches=await require('./deskLookup').clients(store,{phone:r.phone},desk.buyers);
      const eligible=matches.items.filter(c=>!c.pending&&!c.stopped&&c.phone===r.phone&&
        (!r.buyerSubject||[c.subject,c.profileSubject].includes(r.buyerSubject)));
      if(eligible.length!==1)return {error:'Для этой заявки пока нет подтверждённого профиля. Проверьте одобрение и основной телефон клиента.'};
      card=eligible[0];
    }else if(r.buyerSubject)card=await client(store,r.buyerSubject,desk.buyers);
    else return {error:'Черновик не связан с профилем клиента. Выберите покупателя заново.'};
    items=r.items;details=r.details||{};
    href=base+'/'+id;
    label=draft?'из заявки':'из черновика';
  }
  if(!card||card.stopped||card.pending||key&&key!==card.subject&&key!==card.profileSubject||!Array.isArray(items))return null;
  const lines=linesOf(snapshot,items,await desk.stocks(snapshot),archive.test(id),draft);
  if(!lines.length)return {error:'В заказе нет позиций для повтора.'};
  return {client:card,repeat:{id,href,label,lines,details:await receiving(details,card,store,desk,trial.test(id)?session.role:null)}};
}
module.exports={matcher,edit,editRecord,load,history,linesOf,oldPath,validRef};
