'use strict';
type AddressChecks = {checked: number; matched: number; complete: number; withCode: number; customer?: unknown};

import type { Row, Store, Snapshot, Fields } from './serverTypes.cts';
// Fixed private acceptance case. Never expose an identity, raw message or
// HTML. The private quote is side-effect free. A local sink replaces the trial writer.
const {randomUUID,randomBytes}: typeof import('node:crypto')=require('node:crypto');
const lookup=require('./deskLookup.cts');
const repeats=require('./deskRepeat.cts');
const deskForm=require('./desk.cts');
const {buyerOf,receipt}=require('./v2Checkout.cts');
const {normalize}=require('./access.mts');
const {invoiceReason}=require('./replay/evidence.cts');
const addressKeys: string[]=require('../src/checkoutFields').ADDR_FIELDS.map(([key]:[string,string,number])=>key);

// Read a small sample of real, structured deliveries through the manager
// lookup, including the guest aliases. No address or identifier leaves here.
async function savedAddresses(store: Store,desk: Row){
  const candidates=[];
  for(const row of store.currentOrders()){
    const buyer=buyerOf(row),d=row.order?.details;
    if(!buyer||!d||d.for_other||d.recipientOther||!['delivered','confirmed','shipped','new'].includes(row.order.status))continue;
    const a=d.method==='courier'?d.addr:d.method==='delivery'?d:null;
    if(!a?.city||!a.street)continue;
    const keys=addressKeys.filter((k: string)=>String(a[k]??'').trim());
    if(keys.length>2)candidates.push({id:buyer.id,a,keys});
  }
  const result: AddressChecks={checked:0,matched:0,complete:0,withCode:0};
  const seen=new Set();
  for(const {id,a,keys} of candidates.sort((a,b)=>b.keys.length-a.keys.length)){
    if(seen.has(id))continue;
    seen.add(id);
    const {items}=await lookup.addresses(store,'u'+id,desk.buyers);
    result.checked++;
    if(items.some((addr: Row)=>addressKeys.every((k: string)=>String(addr[k]??'').trim()===String(a[k]??'').trim()))){
      result.matched++;
      if(keys.length===addressKeys.length)result.complete++;
      if(keys.includes('intercom'))result.withCode++;
    }
    if(result.checked===3)break;
  }
  if(desk.buyers?.checkPersonal)result.customer=await desk.buyers.checkPersonal();
  return result;
}

async function check({store,snapshot,desk,checkout,editOnly=false}: { store: Store; snapshot: Snapshot; desk: Row; checkout: Row; editOnly?: boolean }){
  const row=store.get('100'),other=store.get('22');
  const u=row?.related?.buyer, result: Record<string,boolean | number | number[] | Record<string,number> | AddressChecks>={found:!!row,guest:!!u?.desk_guest,linked:!!u&&u.id===row!.order.user_id,
    stopped:!!u?.stopped,unavailable:!!u?.unavailable,validPhone:!!normalize(u?.phone),eligible:!!buyerOf(row),
    invoiceMismatch:!!other&&!other.pending&&!other.failed&&invoiceReason(other)==='amount'};
  let step='search';
  try{
    if(!row||!desk.buyers)return result;
    const card=await lookup.client(store,'u'+row.order.user_id,desk.buyers);
    if(!card)return {...result,missing:'profile'};
    if(!editOnly){
      result.archive=card.subject.startsWith('c');
      for(const [key,q] of Object.entries({site:'№ 100',number:'100',ut:'00УТ-019766',name:card.name,part:card.name?.split(' ')[0]?.slice(0,6),phone:card.phone})){
        const {items}=await lookup.clients(store,{q},desk.buyers);
        result[key]=items.some((c: Row)=>c.subject===card.subject);
      }
      // Only boolean results leave this process. Exercise the same masked
      // input and duplicate lookup as the new-customer form.
      const phone=require('./phoneRules.mts');
      const masked=phone.parse('8'+card.phone.slice(2));
      const duplicate=await lookup.clients(store,{phone:masked.display},desk.buyers);
      result.phoneMask=masked.number===card.phone&&duplicate.conflict&&
        duplicate.items.some((c: Row)=>c.subject===card.subject);
      result.phoneLength=!phone.normalize(masked.display.slice(0,-1))&&
        !phone.normalize(masked.display+'1')&&!phone.normalize(masked.display+'1',true);
      const controls=['13','14','34'].map(id=>store.get(id)).filter((r): r is Row=>r?.ut&&!r.failed&&!r.pending&&r.ut.totalCents===0);
      result.zeroDocuments={total:controls.length,unposted:controls.filter(r=>!r.ut.posted).length,
        deleted:controls.filter(r=>r.ut.deleted).length,empty:controls.filter(r=>!r.ut.items?.length).length,
        cancelled:controls.filter(r=>r.ut.items?.length&&r.ut.items.every((i: Row)=>i.cancelled)).length,
        zeroActive:controls.filter(r=>r.ut.items?.some((i: Row)=>!i.cancelled)&&r.ut.items.every((i: Row)=>i.cancelled||i.amountCents===0)).length};
      result.deletedDocument=!!store.get('49')?.ut?.deleted;
      step='identity';
      const selected=await lookup.resolveBuyer(store,card.subject,desk.buyers,card.name);
      result.identity=!selected?.pending&&selected?.buyer.id===row.order.user_id;
      step='address-book';
      result.addressBook=await savedAddresses(store,desk);
      step='history';
      result.history=(await repeats.history(store,desk,card.subject)).some((r: Row)=>r.ref==='100');
    }
    step='repeat';
    const session: {role:string;identity:Fields;token:string;forms?: Map<string,unknown>}={role:'manager',identity:{id:'shadow.manager',role:'manager'},token:randomUUID()};
    const request={store,desk,snapshot,session,id:'100'};
    const preset=await repeats.load(request);
    if(!preset?.repeat)return {...result,missing:'repeat'};
    const {client,repeat}=preset;
    result.sameClient=client.subject===card.subject;
    result.mapped=repeat.lines.filter((l: Row)=>l.p).length;
    result.composition=repeat.lines.length===3&&[['34100009',3],['34100013',6],['34100028',1]]
      .every(([sku,n])=>repeat.lines.some((l: Row)=>l.p?.sku===sku&&l.qty===n));
    if(!result.composition)return result;
    step='options';
    const opts=await deskForm.optionsFor(desk);
    const markup=deskForm.page(opts,session,client,repeat);
    result.phoneFields=['src="/deskPhone.js"','name="phone"','name="r_phone"','section-buyer tel','section-recipient tel']
      .every(part=>markup.includes(part));
    result.form=markup.includes('name="repeat_id" value="100"')&&!/deskOffers|deskPoints|df-points|df-offer/.test(markup);
    const orderWarehouse='Варшавка';
    const lines=repeat.lines.map(({p,qty}: { p: Row; qty: number })=>({id:p.id,sku:p.sku,price:p.price,qty,
      ...(p.sku==='34100028'&&p.manualPrice?{customPrice:'8017'}:{})}));
    step='inventory';
    const stock=await desk.inventory({ids:lines.map((l: Row)=>l.id),store:orderWarehouse});
    const bag=lines.find((l: Row)=>l.sku==='34100028');
    const state=stock.items.find((i: Row)=>i.id===bag.id);
    const lot=state?.series?.find((l: Row)=>l.packs>0);
    result.lotAvailable=!!(lot&&state.tracked&&!state.unknown&&!state.stale&&!state.stockOnly&&!state.stockUnknown);
    if(result.lotAvailable)
      bag.seriesChoice=[{key:lot.key,packs:1}];
    const zero=stock.items.filter((i: Row)=>!i.stockUnknown&&i.availableUnits===0);
    result.zero=zero.length;
    const point=opts.pickup.findIndex((p: Row)=>/москв/i.test(p.city+' '+p.point));
    const b={key:[...session.forms!.keys()][0],repeat_id:'100',subject:client.subject,order_manager:opts.managers[0].value,
      method:'pickup',orderWarehouse,point:String(Math.max(0,point)),payment:opts.settings.payments[0],
      expected_delivery:'0',who:'me',lines:JSON.stringify(lines)};
    let saved: Row | undefined,count=0;
    const ctx={b,session,sid:randomUUID(),desk,snapshot,checkout,valid:()=>true,store:{saveTrial:(r: Row)=>{count++;saved=r;return true}}};
    step='submit';
    const response=await deskForm.submit(ctx);
    if(!saved){
      const codes=[['цена в прайсе','rate'],['фасов','package'],['свеж','stock'],['сери','series'],
        ['оплат','payment'],['достав','delivery'],['клиент','buyer'],['покупател','buyer'],['состав','items'],['менеджер','manager']];
      return {...result,missing:codes.find(([s])=>response.error?.toLowerCase().includes(s))?.[1]||'submit'};
    }
    result.submitted=saved.repeatedFrom==='100'&&saved.buyerSubject===card.subject;
    result.idempotent=(await deskForm.submit(ctx)).url===response.url&&count===1;
    result.total=saved.total;
    result.routing=!!saved.details.divisionName;
    result.routingNotice=!!saved.details.routingNotice;
    result.supplyByLine=['34100009','34100013','34100028'].map(sku=>saved!.items.find((l: Row)=>l.sku===sku)?.shortage||0);
    result.shortage=saved.items.reduce((n: number,l: Row)=>n+(l.shortage||0),0);
    result.covered=zero.every((i: Row)=>saved!.items.some((l: Row)=>l.id===i.id&&l.qty===l.shortage));
    const line=saved.items.find((l: Row)=>l.id===bag.id);
    result.manual=!!line?.manual&&line.unit===801700;
    result.lot=!!lot&&line?.seriesChoice?.[0]?.key===lot.key;
    result.receipt=receipt(saved,'manager').includes('Повторить заказ');
    // Exercise the encrypted trial writer, with a separate, disposable
    // in-memory database. No operation below receives the real store.
    step='edit';
    const temporary=require('./store.cts').openStore(':memory:',randomBytes(32).toString('base64url'));
    try{
      temporary.saveTrial(saved);
      const changes=require('./orderChanges.cts'),local={...ctx,store:temporary};
      const state=await changes.load(local,saved.id);
      const data=await repeats.editRecord({...local,record:state.record,change:changes.descriptor(state)});
      const form=deskForm.page(opts,session,data.client,data.repeat);
      const edit={...b,key:[...session.forms!.keys()].at(-1),repeat_id:saved.id,
        lines:JSON.stringify([{...bag,qty:2,seriesChoice:null,customPrice:'8017'}])};
      const change=await deskForm.submit({...local,b:edit,revise:(input: Row)=>changes.revise(local,input)});
      const after=temporary.trial(saved.id);
      result.edited=form.includes('Сохранить изменения')&&change.url===response.url&&
        after.version===2&&after.previousTotal===saved.total&&after.total===16034&&
        after.repeatedFrom==='100'&&temporary.trials().length===1;
      step='method';
      const updated=await changes.load(local,saved.id);
      if(updated?.canPay){
        const payment=updated.options[0].key;
        const request={order:saved.id,proof:changes.proof(updated),payment};
        const dest=await changes.payment(local,request,(code: string)=>code,(url: string)=>url);
        const changed=temporary.trial(saved.id);
        result.methodChanged=dest===response.url&&changed.version===3&&changed.total===after.total&&
          changed.details.payment===payment&&changed.history?.length===2&&temporary.trials().length===1;
      }
      if(!editOnly&&opts.settings.courier&&desk.terms.quote){
        step='courier';
        const address={city:'Москва',street:'ул. Тверская, д. 13'};
        const {quote}=await desk.terms.quote({...address,goods:String(saved.total)});
        result.dynamic=!!opts.settings.delivery?.enabled;
        result.courierRate=quote.price;
        deskForm.page(opts,session,client,repeat);
        const destination: Fields={...address,flat:'16А',entrance:'2',floor:'5',intercom:'001К'};
        const ship={...b,...destination,key:[...session.forms!.keys()].at(-1),method:'courier',
          expected_delivery:String(quote.price??''),date:quote.dates?.[0]||require('../src/delivery/runs').moscowDay(),
          slot:result.dynamic?'':opts.settings.slots[0]||''};
        const delivered=await deskForm.submit({...ctx,b:ship,store:temporary});
        const order=temporary.trial(ship.key);
        result.courier=!!delivered.url&&order?.details.method==='delivery'&&
          order.total===Math.round((saved.total+(quote.price||0))*100)/100;
        result.courierDivision=!!order?.details.divisionName;
        const book=await lookup.addresses(temporary,card.subject,desk.buyers,session.role);
        const same=(a: Fields | undefined)=>addressKeys.every((k: string)=>a?.[k]===destination[k]);
        result.addressRestored=!!order&&same(order.details)&&same(book.items[0]);
        const replay=await repeats.load({store:temporary,desk,snapshot,session,id:ship.key});
        result.addressRepeat=same(replay?.repeat.details.addr);
        result.addressIsolated=!(await lookup.addresses(temporary,card.subject,desk.buyers)).items.some((a: Row)=>a.label==='Из черновика заказа');
      }
    }finally{temporary.close()}
    result.unchanged=store.get('100')?.revision===row.revision;
    return result;
  }catch{return {...result,failed:step}}
}
module.exports={check};
