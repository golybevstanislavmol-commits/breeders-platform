'use strict';
import type {Manager,SourceReport} from './historySource.cts';
type ManagerScan = {
  offset:number; next:number; until?:string; checkedAt?:number; complete:boolean;
  refs:Map<string,string | null | undefined>; labels:Map<string,string>; denied:Map<string,number>;
  scanned:Set<string>; exact:Set<string>;
};
type Run = {stage:string; issue?:string; pause?:boolean};
type DirectOrder = ReturnType<typeof project>;
type ProductLabel = {name:string; sku:string};
type Fresh = {
  docs:Map<string,DirectOrder>; recent:Map<string,string | null>; at:number;
  products:Map<string,ProductLabel>; stores:Map<string,string>; currencies:Map<string,string>;
};

import type { Row, Profiles } from './serverTypes.cts';

// Between the daily archive imports only. No exchange gateway, queue or
// writable 1C connection. Every request is built here.
const onecRead=require('./onecRead.cts');
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const {ref}=require('../src/onec/identity');
const {phoneMatches}=require('../src/onec/retail');
const {patterns,labels}=require('../src/onec/commentStats');
const {commentKennels}=require('./kennelName.mts');
const {recipientOnly}: import('./historySource.cts').HistorySource=require('./historySource.cts');
const {parse}=require('./addressRules.mts');
const warehouseLabel=require('../src/warehouseLabel');

const orders='Document_ЗаказКлиента';
const head='Ref_Key,DataVersion,Date,Posted,DeletionMark,Партнер_Key,Контрагент_Key,НомерПоДаннымКлиента,Менеджер_Key';
const body=head+',Number,Статус,СуммаДокумента,Валюта_Key,Склад_Key,Комментарий,АдресДоставки,ДополнительнаяИнформацияПоДоставке,ДополнительнаяИнформация,Товары';
const entities=new Set([orders,'Catalog_Партнеры','Catalog_Контрагенты','Catalog_Номенклатура',
  'Catalog_Склады','Catalog_Валюты','Catalog_Пользователи']);
const interval=300000,day=86400000,msk=10800000;
// 6 document references keep the encoded query below 2 KB, including the
// retail and date predicates. Eight batches leave room for the dictionaries.
const batchSize=6,maxRequests=18;
const managerFields='Ref_Key,Менеджер_Key';
const local=(ms: number)=>new Date(ms+msk).toISOString().slice(0,19);
const check: (ok: unknown)=>asserts ok = ok=>{if(!ok)throw Error('direct')};
const text=(s: unknown,max=150)=>typeof s==='string'?s.trim().replace(/\s+/g,' ').slice(0,max):'';
const numeric=(n: unknown)=>/^\d{1,12}(?:\.\d{1,6})?$/.test(String(n))?Number(n):null;
const condition=(ids: string[])=>ids.map((id: string)=>"Ref_Key eq guid'"+id+"'").join(' or ');
function reader(env: NodeJS.ProcessEnv){
  const {SHADOW_ONEC_URL:url,SHADOW_ONEC_USER:user,SHADOW_ONEC_PASSWORD:password}=env;
  check(env.SHADOW_MODE==='mirror');
  const read=onecRead.reader({url,user,password},{source:'history',check,maxBytes:4000000,maxSearch:2000});
  const deadline=AbortSignal.timeout(25000);
  let requests=0,volume=0;
  const get=async(entity: string,fields: string,filter: string,top: number,order='',skip=0): Promise<Row[]>=>{
    check(entities.has(entity)&&++requests<=maxRequests&&!deadline.aborted&&top<=1000&&skip<=100000);
    return read({entity,fields,filter,top,order,skip,signal:AbortSignal.any([deadline,AbortSignal.timeout(10000)]),
      account:(n: number)=>{volume+=n;check(volume<=12000000)},
      onStatus:(status: number)=>{
        if([401,403,429].includes(status))throw Object.assign(
          Error(status===403?'forbidden':'pause'),{httpStatus:status});
      }});
  };
  get.remaining=()=>maxRequests-requests;
  return get;
}

// Same two exact directory names and cross-check as retailAccount, then the
// same OR used by archive.fetchOrders. No scan of unrelated counterparties.
async function retail(get: ReturnType<typeof reader>){
  const filter="DeletionMark eq false and (Description eq 'Розничный клиент' or Description eq 'Розничный покупатель')";
  async function one(entity: string,extra=''){
    const rows=await get(entity,'Ref_Key,Description,DeletionMark'+extra,filter,2);
    check(rows.length===1&&rows[0]!.DeletionMark===false&&ref(rows[0]!.Ref_Key)&&
      /^розничный (клиент|покупатель)$/i.test(text(rows[0]!.Description)));
    return rows[0]!;
  }
  const p=await one('Catalog_Партнеры'),c=await one('Catalog_Контрагенты',',Партнер_Key');
  const partner=ref(p.Ref_Key),party=ref(c.Ref_Key);
  check(ref(c.Партнер_Key)===partner);
  const where="DeletionMark eq false and Posted eq true and (Партнер_Key eq guid'"+partner+"' or Контрагент_Key eq guid'"+party+"')";
  return {where,accept:(r: Row)=>r.DeletionMark===false&&r.Posted===true&&
    (ref(r.Партнер_Key)===partner||ref(r.Контрагент_Key)===party)&&
    (r.НомерПоДаннымКлиента===null||typeof r.НомерПоДаннымКлиента==='string')&&!/^KM-\d+$/i.test(text(r.НомерПоДаннымКлиента))};
}
function date(raw: string){
  check(typeof raw==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(raw));
  const ms=Date.parse(/[Z+-][\d:]*$/.test(raw.slice(19))?raw:raw+'+03:00');
  return local(ms)+'+03:00';
}
function clean(s: string | undefined){
  if(!s||s.length>200||/[\p{Cc}<>@=:]|(?:\d[ ().-]*){9}|телефон|курьер|получатель|домофон|парол|доступ|код\b|код\s|подъезд|token|secret|password|www\./iu.test(s)||
    !phoneMatches(s).next().done)return '';
  return text(s,200);
}
function streetToHouse(street: string){
  // The shared parser removes structured unit fields, but an unrecognised
  // delivery note may remain after the house. Keep no free-form suffix.
  const parts=street?.split(/\s*,\s*/)||[];
  const house=parts.findIndex((p: string)=>/^(?:д(?:ом)?\.?\s*|№\s*)?\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?)\.?\s*\d+[а-яёa-z]?)*$/iu.test(p));
  return house>0?clean(parts.slice(0,house+1).join(', ')):'';
}
function project(r: Row){
  const fields=[r.Комментарий,r.АдресДоставки,r.ДополнительнаяИнформацияПоДоставке,r.ДополнительнаяИнформация]
    .map(v=>typeof v==='string'?v.trim():'');
  const all=new Set<string>(),service=new Set<string>();
  for(const s of fields)for(const m of phoneMatches(s)){
    const phone='+7'+m[0].replace(/\D/g,'').slice(-10);
    all.add(phone);
    if(labels.service.test(s.slice(Math.max(0,m.index-55),m.index)))service.add(phone);
  }
  const [note,address]=fields as [string,string,...string[]];
  const parsed=all.size===1&&address.length<=500&&parse(address);
  const lines=r.Товары?.results??r.Товары;
  check(numeric(r.СуммаДокумента)!=null&&text(r.Number)&&Array.isArray(lines)&&lines.length<=2000&&
    !r['Товары@odata.nextLink']&&!r['Товары@odata.nextLinkUrl']&&!r.Товары?.__next);
  const key=ref(r.Ref_Key);
  // Negative, stable temporary ID. Durable decisions use the original UUID.
  const id=-1-parseInt(createHash('sha256').update(key).digest('hex').slice(0,13),16);
  return {version:r.DataVersion,all:[...all],service,deliveryOnly:all.size===1&&recipientOnly(fields,[...all][0]!),
    store:ref(r.Склад_Key),currency:ref(r.Валюта_Key),
    order:{id,ref:key,num:text(r.Number),posted:true,date:date(r.Date),status:text(r.Статус),total:numeric(r.СуммаДокумента),
      shared:all.size>1,payment:null,name:text(note.match(patterns.patronymic)?.[0]||note.match(patterns.probableName)?.[0]),
      kennelLabels:commentKennels(note),
      kennel:clean(note.match(/(?:питомник[ау]?|kennel|cattery)\s*[:=-]?\s*[«"“„]([^»"”\n]{2,70})[»"”]/iu)?.[1]),
      city:clean(parsed?.city),street:streetToHouse(parsed?.street),
      lines:lines.map((l: Row)=>({ref:ref(l.Номенклатура_Key),packRef:ref(l.Упаковка_Key),variantRef:ref(l.Характеристика_Key),
        qty:numeric(l.Количество),pack:numeric(l.КоличествоУпаковок),price:numeric(l.Цена),amount:numeric(l.Сумма),
        vatTotal:numeric(l.СуммаСНДС),manual:numeric(l.СуммаРучнойСкидки),
        auto:numeric(l.СуммаАвтоматическойСкидки),cancelled:l.Отменено===true}))}};
}
function dictionary(get: ReturnType<typeof reader>,entity: 'Catalog_Номенклатура',keys: string[],limit: number): Promise<Map<string,ProductLabel>>;
function dictionary(get: ReturnType<typeof reader>,entity: 'Catalog_Склады'|'Catalog_Валюты'|'Catalog_Пользователи',keys: string[],limit: number): Promise<Map<string,string>>;
async function dictionary(get: ReturnType<typeof reader>,entity: string,keys: string[],limit: number){
  const ids=[...new Set(keys.filter(Boolean))].slice(0,limit);
  const products=entity==='Catalog_Номенклатура',out=new Map<string,ProductLabel | string>();
  for(let i=0;i<ids.length;i+=12){
    const batch=ids.slice(i,i+12);
    const rows=await get(entity,'Ref_Key,Description'+(products?',Артикул':''),'DeletionMark eq false and ('+condition(batch)+')',batch.length);
    for(const row of rows){
      const key=ref(row.Ref_Key);
      check(batch.includes(key)&&!out.has(key));
      out.set(key,products?{name:text(row.Description,320),sku:text(row.Артикул)}:text(row.Description));
    }
  }
  return out;
}
function permitted(doc: DirectOrder,report: SourceReport,known: Set<string> | null){
  // V1 removes the entire order or strips identifying fields. Never request
  // its HMAC key. Unknown numbers must await the filtered daily import.
  return !report.excludedCount||doc.all.length>0&&doc.all.every(n=>known!.has(n));
}
function directory(managers: Manager[]){
  const mapped=new Map<string | null | undefined,Manager | null>();
  for(const m of managers){
    const id=ref(m.ref);
    if(id)mapped.set(id,mapped.has(id)?null:m);
  }
  return mapped;
}
// Only the SQL archive or explicit site order links can supply these keys. No document details,
// inserts or status changes, even for a deleted or non-retail 1C document.
async function missingManagers(get: ReturnType<typeof reader>,missing: string[],history: ManagerScan,run: Run){
  const limit=Math.min(36,Math.max(0,get.remaining()-1)*12);
  if(missing.length>limit)run.issue||='historyManagers';
  for(let i=0;i<Math.min(missing.length,limit);i+=12){
    const batch=missing.slice(i,i+12);
    const rows=await get(orders,managerFields,condition(batch),batch.length);
    const verified=new Map<string,string | null>();
    for(const row of rows){
      const key=ref(row.Ref_Key);
      check(batch.includes(key)&&!verified.has(key)&&Object.hasOwn(row,'Менеджер_Key'));
      verified.set(key,ref(row.Менеджер_Key));
    }
    for(const key of batch){
      if(!verified.has(key))run.issue||='historyManagers';
      else history.exact.add(key);
      // Undefined means unread, null is a verified empty manager.
      history.refs.set(key,verified.get(key));
    }
  }
}
async function load(env: NodeJS.ProcessEnv,now: number,report: SourceReport,previous: Fresh | null | undefined,history: ManagerScan,run: Run): Promise<Fresh>{
  const get=reader(env);
  run.stage='retail';
  const scope=await retail(get);
  run.stage='headers';
  const known=new Set(report.contacts.map((c: Row)=>c.phone)),archived=new Set(report.orders.map((o: Row)=>ref(o.ref)).filter(Boolean));
  const siteRefs=new Set([...(report.siteRefs||[])].filter(key=>ref(key)&&report.blockedRefs.has(key)));
  const tracked=(key: string)=>siteRefs.has(key)||archived.has(key)&&!report.blockedRefs.has(key);
  const base=local(now-2*day),oldest=local(now-7*day),end=local(now);
  let start=base;
  // If the daily import is late, extend the *live* header query for up to a
  // week. Never keep a document solely because it was in a previous snapshot.
  for(const [key,doc] of previous?.docs||[]){
    const when=doc.order.date.slice(0,19);
    if(when>=oldest&&when<start&&!archived.has(key)&&!report.blockedRefs.has(key))start=when;
  }
  const where=scope.where+" and Date ge datetime'"+start+"' and Date le datetime'"+end+"'";
  const headers=await get(orders,head,where,501,'Date desc,Ref_Key');
  const recent=new Map<string,string | null>(),docs=new Map<string,DirectOrder>(),pending=new Map<string,string>();
  if(headers.length===501)run.issue='headers';
  for(const r of headers){
    const key=ref(r.Ref_Key);
    // Site documents must not enter docs/pending, even when 1C assigns
    // them a different customer number. Retain only the exact manager key.
    if(key&&siteRefs.has(key)){
      if(r.Posted===true&&r.DeletionMark===false&&Object.hasOwn(r,'Менеджер_Key'))
        recent.set(key,ref(r.Менеджер_Key));
      continue;
    }
    if(!key||!scope.accept(r)||report.blockedRefs.has(key))continue;
    const when=date(r.Date).slice(0,19);
    check(when>=start&&when<=end&&!recent.has(key));
    recent.set(key,ref(r.Менеджер_Key));
    if(archived.has(key))continue;
    const prior=previous?.docs.get(key);
    if(when<base&&!prior)continue;
    if(prior&&r.DataVersion&&r.DataVersion===prior.version&&prior.order.date.slice(0,19)===when){
      if(permitted(prior,report,known))docs.set(key,prior);
    }else pending.set(key,r.DataVersion);
  }
  // No per-order fan-out. A failed batch is never replaced with stale data.
  run.stage='orders';
  const ids=[...pending.keys()].slice(0,8*batchSize);
  if(pending.size>ids.length)run.issue||='orders';
  for(let i=0;i<ids.length;i+=batchSize){
    const batch=ids.slice(i,i+batchSize);
    const rows=await get(orders,body,where+' and ('+condition(batch)+')',batch.length);
    if(rows.length!==batch.length)run.issue||='orders';
    for(const r of rows){
      const key=ref(r.Ref_Key);
      check(batch.includes(key)&&!docs.has(key));
      if(!scope.accept(r)||pending.get(key)!==r.DataVersion||recent.get(key)!==ref(r.Менеджер_Key)){
        run.issue||='orders';continue;
      }
      try{
        const doc=project(r);
        if(doc.order.date.slice(0,19)>=start&&doc.order.date.slice(0,19)<=end&&permitted(doc,report,known))docs.set(key,doc);
      }catch{run.issue||='orders'}
    }
  }
  // Do not drop a checked order just because an optional directory is
  // unavailable. An endpoint-specific 403 suppresses that endpoint for an hour.
  // A 401/429 stops *all* requests. No URL, response text or exception escapes.
  async function optional<T>(stage: string,read: ()=>Promise<T>){
    if(run.pause||now<history.denied.get(stage)!){
      run.issue||=stage;return new Map<never,never>();
    }
    try{return await read()}
    catch(e){
      run.issue||=stage;
      if((e as Error).message==='forbidden')history.denied.set(stage,now+3600000);
      if((e as Error).message==='pause')run.pause=true;
      return new Map<never,never>();
    }
  }
  const values=[...docs.values()],items=new Set(values.flatMap(d=>d.order.lines.map((l: Row)=>l.ref)).filter(Boolean));
  const products=new Map<string,ProductLabel>();
  if(items.size)for(const o of report.orders){
    for(const l of o.lines)if(items.has(l.ref)&&l.name){
      products.set(l.ref,{name:l.name,sku:l.sku});items.delete(l.ref);
    }
    if(!items.size)break;
  }
  for(const [id,p] of previous?.products||[])if(items.delete(id))products.set(id,p);
  for(const [id,p] of await optional('products',()=>dictionary(get,'Catalog_Номенклатура',[...items],36)))products.set(id,p);
  if(items.size>36)run.issue||='products';
  const stores=await optional('warehouses',()=>dictionary(get,'Catalog_Склады',values.map(d=>d.store),12));
  const currencies=await optional('currencies',()=>dictionary(get,'Catalog_Валюты',values.map(d=>d.currency),12));

  // Use spare request slots for manager IDs, without text, lines or
  // customer data. Keep the same daily scan and hard cycle budget.
  // The same scan covers filtered archive records and linked site orders.
  if((archived.size||siteRefs.size)&&now>=history.next){
    if(!history.offset){
      history.until=end;
      history.scanned.clear();
      history.complete=false;
    }
    await optional('historyManagers',async()=>{
      const pageLimit=values.length||ids.length?1:Math.min(7,Math.ceil((archived.size+siteRefs.size)/1000)+1);
      for(let page=0;page<pageLimit;page++){
        const rows=await get(orders,managerFields,scope.where+" and Date le datetime'"+history.until+"'",1000,'Date desc,Ref_Key',history.offset);
        for(const r of rows){
          const key=ref(r.Ref_Key);
          if(!tracked(key)||!Object.hasOwn(r,'Менеджер_Key'))continue;
          history.scanned.add(key);
          history.refs.set(key,ref(r.Менеджер_Key));
          history.exact.delete(key);
        }
        check(rows.length<1000||history.offset<100000);
        history.offset=rows.length===1000?history.offset+1000:0;
        history.next=history.offset?now+interval:now+day;
        if(!history.offset){
          // Recheck every exception daily. A previously set manager may
          // have changed or been cleared since the preceding scan.
          for(const key of history.refs.keys())if(!history.scanned.has(key))history.refs.delete(key);
          history.exact.clear();
          history.scanned.clear();
          history.complete=true;
          history.checkedAt=now;
          break;
        }
      }
    });
  }
  for(const key of history.refs.keys())if(!tracked(key)){
    history.refs.delete(key);
    history.exact.delete(key);
  }
  if(history.complete){
    const missing=[...archived,...siteRefs].filter(k=>tracked(k)&&!history.refs.has(k)&&!recent.has(k));
    if(missing.length)await optional('historyManagers',()=>missingManagers(get,missing,history,run));
    for(const [key,id] of recent)if(tracked(key)){
      history.refs.set(key,id);
      history.exact.delete(key);
    }
  }
  const mapped=directory(report.managers);
  const unknown=[...new Set([...recent.values(),...history.refs.values()])].filter((k): k is string=>!!k&&!mapped.get(k)?.name&&!history.labels.has(k));
  if(unknown.length){
    const limit=Math.min(36,12*get.remaining());
    if(unknown.length>limit)run.issue||='managers';
    const names=await optional('managers',()=>dictionary(get,'Catalog_Пользователи',unknown,limit));
    for(const [id,name] of names)if(/^[\p{L} .'-]+$/u.test(name))history.labels.set(id,name);
  }
  return {docs,recent,products,stores,currencies,at:now};
}

// A restart during a temporary read outage must not erase yesterday's
// verified assignments. Keep only exact reference pairs in the encrypted V2
// store. No names, order bodies, permissions or extra 1C requests.
function assignments(env: NodeJS.ProcessEnv,cache?: Profiles | null){
  const slot='history/managers-v1';
  const scope=createHash('sha256').update(JSON.stringify([env.SHADOW_ONEC_URL,env.SHADOW_ONEC_USER])).digest('hex');
  let prior: Map<string,string> | null | undefined,signature: string | undefined,scannedAt: number | undefined;
  function fallback(now: number,history: ManagerScan){
    if(!cache||history.complete)return;
    if(!prior){
      prior=new Map<string,string>();
      const saved=cache.get(slot);
      if(saved?.scope!==scope||!Number.isSafeInteger(saved.at)||saved.at>now||!Array.isArray(saved.refs))return;
      scannedAt=saved.at;
      for(const [key,id] of saved.refs)if(ref(key)&&ref(id))prior.set(key,id);
    }
    return now-scannedAt!<=2*day?prior:undefined;
  }
  function save(history: ManagerScan){
    if(!cache||!history.complete)return;
    const at=history.checkedAt;
    const rows=[...history.refs].filter(([key,id])=>ref(key)&&ref(id));
    const fingerprint=createHash('sha256').update(JSON.stringify([at,rows])).digest('hex');
    if(signature===fingerprint)return;
    cache.set(slot,{scope,at,refs:rows});
    signature=fingerprint;
    prior=null;
  }
  return {fallback,save};
}

function merge(report: SourceReport,fresh: Fresh | null | undefined,history: ManagerScan,stage: string | undefined,prior?: Map<string,string>){
  const mapped=directory(report.managers),known=report.excludedCount?new Set(report.contacts.map((c: Row)=>c.phone)):null;
  const exactManagers=new Set<string>();
  let managerCount=0,cached=0;
  function manager(key: string,site=false){
    key=ref(key);
    const recent=fresh?.recent.has(key);
    const blocked=!site&&report.blockedRefs.has(key);
    let id=blocked?null:recent?fresh!.recent.get(key):history.refs.get(key);
    if(!blocked&&!recent&&!history.refs.has(key)&&mapped.get(prior?.get(key))){
      id=prior!.get(key);cached++;
    }
    if(!site&&id&&!recent&&history.exact.has(key))exactManagers.add(key);
    const user=mapped.get(id),name=user?.name||history.labels.get(id!)||'';
    if(!site&&name)managerCount++;
    return {managerRef:id??null,managerId:user?.id??null,manager:name};
  }
  const siteManagers=new Map<string,ReturnType<typeof manager>>();
  for(const key of report.siteRefs||[]){
    if(report.blockedRefs.has(key)&&(fresh?.recent.has(key)||history.refs.get(key)!==undefined||
        !history.refs.has(key)&&mapped.get(prior?.get(key))))
      siteManagers.set(key,manager(key,true));
  }
  const archived=new Set(report.orders.map((o: Row)=>o.ref));
  const result: Row[]=report.orders.map((o: Row)=>({...o,...manager(o.ref)}));
  const seen=new Set<number>();
  for(const [key,doc] of fresh?.docs||[]){
    if(archived.has(key)||report.blockedRefs.has(key)||!permitted(doc,report,known))continue;
    const phones=doc.all.filter((n: string)=>!doc.service.has(n)&&!report.blockedPhones.has(n)).sort();
    if(doc.all.length&&!phones.length)continue;
    const order=doc.order;
    check(!seen.has(order.id));seen.add(order.id);
    const hidden=doc.all.some((n: string)=>report.blockedPhones.has(n));
    result.push({...order,...hidden?{name:'',kennel:'',kennelLabels:[],city:'',street:''}:{},...manager(key),phones,
      primary:!order.shared&&!doc.deliveryOnly&&phones.length===1?phones[0]:null,
      warehouse:warehouseLabel(fresh!.stores.get(doc.store)||''),currency:fresh!.currencies.get(doc.currency)||'',
      lines:order.lines.map((l: Row)=>({...l,...(fresh!.products.get(l.ref)||{name:'',sku:''})}))});
  }
  if(seen.size)result.sort((a: Row,b: Row)=>b.date.localeCompare(a.date)||b.id-a.id);
  return {...report,orders:result,siteManagers,exactManagers,direct:{state:fresh?'ok':'unavailable',count:seen.size,managerCount,partial:!!(fresh&&stage),...(stage&&{stage}),
    ...(cached&&{cached}),syncedAt:fresh?new Date(fresh.at).toISOString():null}};
}

function create(env: NodeJS.ProcessEnv,{clock=Date.now,cache}: { clock?: () => number; cache?: Profiles | null }={}){
  const saved=assignments(env,cache);
  let next=0,pending: Promise<void> | null | undefined,fresh: Fresh | null | undefined,stage: string | undefined;
  const history: ManagerScan={offset:0,next:0,refs:new Map(),labels:new Map(),denied:new Map(),
    scanned:new Set(),exact:new Set(),complete:false};
  async function refresh(report: SourceReport){
    const unavailable=(state: string)=>({...report,direct:{state,count:0,managerCount:0,syncedAt:null,partial:false,
      ...(state==='unavailable'&&{stage:'config'})}});
    if(env.SHADOW_MODE!=='mirror'||!env.SHADOW_ONEC_URL)return unavailable('disabled');
    try{
      check(report.blockedRefs instanceof Set&&report.blockedPhones instanceof Set&&
        Number.isSafeInteger(report.excludedCount)&&report.excludedCount>=0);
      const now=clock();
      if(!pending&&now>=next){
        next=now+interval;
        const run: Run={stage:'config'};
        pending=load(env,now,report,fresh,history,run).then(data=>{
          fresh=data;stage=run.issue;
          try{saved.save(history)}catch{stage||='managerCache'}
          if(run.pause)next=now+3600000;
        }).catch(e=>{
          fresh=null;stage=run.stage;
          if(e.message==='pause'||e.message==='forbidden')next=now+3600000;
        }).finally(()=>{pending=null});
      }
      if(pending)await pending;
      if(fresh&&now-fresh.at>=interval)fresh=null;
      let prior;
      try{prior=saved.fallback(now,history)}catch{stage||='managerCache'}
      return merge(report,fresh,history,stage,prior);
    }catch{return unavailable('unavailable')}
  }
  return {refresh};
}
// Reuse the same bounded GET reader for the admin's employee lookup. The
// browser never controls the entity, fields, ordering or OData filter.
function readStaff(env: NodeJS.ProcessEnv,id?: string){
  const get=reader(env);
  const query=(entity: string,fields: string[],...args: [string, number, string?, number?])=>{
    check(entity==='Catalog_Пользователи');
    return get(entity,fields.join(','),...args);
  };
  const links=require('../src/onec/managerLinks');
  return id===undefined?links.directory(query):links.byId(id,query);
}
module.exports={create,readStaff};
