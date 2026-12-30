'use strict';
// A repeat is an editable *new* order. Source lines carry neither prices
// accepted by the server nor allocations, contacts, notes or payment links.
const {catalog,client,addresses}=require('./deskLookup');
const {forCheckout}=require('./catalog');
const {buyerOf,base}=require('./v2Checkout');
const {ref,variant}=require('../src/onec/identity');
const {visible}=require('./roles');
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
      const {id,sku,brand,name,pack,image,price,manualPrice}=p;
      line.p={id,sku,brand,name,pack,image,price,manualPrice,store_stock:stocks?.get(id),partial:true};
      seen.set(id,line);
    }
    lines.push(line);
  }
  return lines;
  };
}

async function receiving(d,card,store,desk){
  const method=d.method==='delivery'?'courier':d.method;
  const out={method,point:d.point,payment:d.payment,orderWarehouse:d.orderWarehouse};
  if(method==='pickup'&&d.pickup_location){
    const {city,address}=d.pickup_location;
    out.pickup_location={city,address};
  }
  if(method==='courier'&&!d.for_other&&!d.recipientOther&&!card.pending&&!card.stopped){
    const old=d.addr||d;
    const book=await addresses(store,card.subject,desk.buyers);
    const match=book.items.find(a=>['city','street','flat','entrance','floor'].every(k=>
      (a[k]||'').trim().toLowerCase()===String(old[k]||'').trim().toLowerCase()));
    if(match)out.addr=Object.fromEntries(ADDR_FIELDS.filter(([k])=>k!=='intercom').map(([k])=>[k,match[k]]));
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
      label:(e.origin==='site'?'':'Архив 1С · ')+'№ '+e.number,day:String(e.date).slice(0,10)}));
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

// Editing is restricted to an existing local receipt. The session, never
// the URL or a field submitted by the browser, chooses the version to update.
async function edit({store,desk,snapshot,session,id}){
  if(!trial.test(id))return null;
  const r=store.trial(id);
  if(!visible(r,session.role)||r.draft||!subject.test(r.buyerSubject))return null;
  const card=await client(store,r.buyerSubject,desk.buyers);
  if(!card||card.stopped||card.pending||card.subject!==r.buyerSubject)return null;
  const lines=linesOf(snapshot,r.items,await desk.stocks(snapshot));
  const saved=new Map(r.items.map(l=>[l.id,l]));
  for(const line of lines){
    const was=line.p&&saved.get(line.p.id);
    if(!was)continue;
    if(was.manual&&was.unit>0){
      line.customPrice=String(was.unit/100).replace('.',',');
      line.price=null;
    }
    if(was.seriesChoice?.length)line.seriesChoice=was.seriesChoice.map(({key,packs})=>({key,packs}));
  }
  const d=r.details,method=d.method==='delivery'?'courier':d.method;
  const details={method,point:d.point,pickup_location:d.pickup_location,orderWarehouse:d.orderWarehouse,
    payment:d.payment,onec_manager_id:d.onec_manager_id,addr:d.addr||d,date:d.deskDate,slot:d.interval,
    for_other:d.recipientOther,name:d.recipientName,phone:d.recipientPhone,notes:d.onecNotes,kennel:d.kennel};
  return {client:card,repeat:{id,href:base+'/'+id,editVersion:r.version??1,lines,details}};
}

async function load({store,desk,snapshot,session,id,key,archiveService}){
  if(!validRef(id)||key!=null&&!subject.test(key))return null;
  let card,items,details={},label,href,draft=false;
  if(number(id)){
    const row=store.get(id),u=buyerOf(row);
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
      label='из архива 1С № '+e.number;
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
    else return {error:'У старой пробы нет привязки к профилю. Выберите покупателя заново.'};
    items=r.items;details=r.details||{};
    href=base+'/'+id;
    label=draft?'из заявки':'из теневой версии';
  }
  if(!card||card.stopped||card.pending||key&&key!==card.subject&&key!==card.profileSubject||!Array.isArray(items))return null;
  const lines=linesOf(snapshot,items,await desk.stocks(snapshot),archive.test(id),draft);
  if(!lines.length)return {error:'В заказе нет позиций для повтора.'};
  return {client:card,repeat:{id,href,label,lines,details:await receiving(details,card,store,desk)}};
}
module.exports={matcher,edit,load,history,linesOf,oldPath,validRef};
