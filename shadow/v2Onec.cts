'use strict';
import type { AddressKey, Db, Env, Order, OrderLine, PaymentProof, SeriesChoice } from './v2Types.cts';

type Options={fetch?:typeof fetch;onDenied?:()=>void};
type Config={cfg:Env;vat:Record<string,number>;wh:Record<string,string>;url:URL;authorization:string};
type Account={partner:string;party:string};
type Mapping=Account&{warehouse:string;retail:boolean};
type DispatchOrder=Order&{editor:number|null};
type Product=Pick<OrderLine,'id'|'sku'|'pack'|'name'|'brand'>&{
  onec_ref:string;onec_pack:string;onec_variant:string;onec_units:number;
};
type Details=Omit<Order['details'],'addr'>&{
  name:string;phone:string;for_other:boolean|undefined;buyer:{name:string;phone:string};
  delivery_price:number;slot:string|undefined;warehouseRef:string;
  addr?:Partial<Record<AddressKey,string|undefined>>;address?:string;
  delivery?:{matched:boolean;zoneId:string;route:string|undefined;warehouse:string|undefined};
};
type CatalogRow={
  Ref_Key:string;DeletionMark:boolean;Code?:string;Description?:string;Недействителен?:boolean;
  Подразделение_Key?:string;СтавкаНДС_Key?:string;
};
type Line=Record<string,unknown>&{
  Сумма:number;СтавкаНДС_Key:string;Склад_Key:string;Количество:number;ВариантОбеспечения:string;
  Отменено:boolean;Серия_Key?:string;СтатусУказанияСерий?:number;
};
type Document=Record<string,unknown>&{
  НомерПоДаннымКлиента:string;СуммаДокумента:number;Товары:Line[];Склад_Key:string;
  Валюта_Key:string;Posted:boolean;Ref_Key?:string;Комментарий?:string;
};
type Remote=Document&{Ref_Key:string;Number:string;DataVersion:string;DeletionMark:boolean};
type Bill={ДокументОснование:string;СуммаДокумента:number;Ref_Key?:string};
type DocumentId={ref:string;number:string;version:string};
type InvoiceId=DocumentId&{posted:boolean;annulled:boolean};
type ExchangeResult=DocumentId&{doc:Document;posted:boolean;closed:boolean;remote:string;invoice:InvoiceId};
type Job={
  action:'create';doc:Document;map:Mapping;dispatch:true;seriesStatus:14;names:string[];
  manualNotes?:boolean;editAttempted?:boolean;
};
type Checkpoint=Partial<DocumentId>&{
  doc?:Document;invoiceRef?:string;invoiceNumber?:string;invoiceVersion?:string;confirmed?:boolean;
};
type ExchangeStep={
  ref:string;number:string;orderCheckpoint?:{version:string};invoiceStep?:{kind:string;ref:string;version:string};
};
type Link=DocumentId&{
  doc:Document;request_hash:string;invoice_ref:string;invoice_number:string;invoice_version:string;
};
type Leased=Link&Pick<Order,'id'|'status'|'total_cents'>&{km:string};
type Balance={free:number;shipping:number;need?:number;seriesMatch?:boolean};
type Shipment={state:string;paymentCoverage?:string;orders:{deleted:boolean;posted:boolean}[]};
type Settlement=Pick<PaymentProof,'total'|'paid'|'due'|'credits'>&{closed:boolean};
type Transport=ReturnType<typeof transport>;
type Inspection=Transport['inspection'];
type Read=Inspection['read'];
type Fetch=(url:URL,options:RequestInit)=>Promise<Response>;


// No scheduler, connection or default exchange client. The caller supplies a
// dedicated V2 client. Only a fresh, explicitly activated KM may send POSTs.
const {isDeepStrictEqual}:typeof import('node:util')=require('node:util');
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {mode}:import('./v2Database.cts').Module=require('./v2Database.cts');
const {configuration}:{configuration(env:Env):Pick<Config,'url'|'authorization'>}=require('../src/onec/metadata');
const {condition}=require('../src/onec/audit');
const {guid,ref,variant,lineKey,stockKey}:{
  guid(value:unknown):value is string;ref(value:unknown):string|null;variant(value:unknown):string|null;
  lineKey(line:Line):string;stockKey(line:Line):string;
}=require('../src/onec/identity');
const {check,exchange,same}:{
  check(value:unknown,message:string,flags?:object):void;same(remote:Remote,doc:Document):boolean;
  exchange(job:Job,save:(data:ExchangeStep)=>Promise<void>,io:ReturnType<Transport['writer']>):Promise<ExchangeResult>;
}=require('../src/onec/exchange');
const invoice=require('../src/onec/orderInvoice');
const warehouse:{
  inspect(id:string,read:Read):Promise<unknown>;
  shipment(id:string,read:Read,items:Line[],payment:boolean):Promise<Shipment>;
}=require('../src/onec/warehouse');
const shipment:{
  paymentTerms(doc:Document,remote:Remote):boolean;stage(shipment:Shipment):string|null|undefined;
}=require('../src/onec/orderShipment');
const retail:{verify(read:Read,env:Env):Promise<Account>}=require('../src/onec/retailAccount');
const simulator=require('../src/onec/simulator');
const supply=require('../src/onec/orderSupply');
const series=require('../src/onec/orderSeries');
const {inventory}=require('../src/onec/seriesStock');
const {validChoice,forEditor}=require('../src/deskSeries');
const {validDay,moscowDay}=require('../src/delivery/runs');
const {validOnecForm,hasSavedCustomPayment}=require('../src/paymentMethods');
const {readPayments,validSettlement}:{
  readPayments(keys:string[],read:Read,options?:{breakdown:boolean;bankIds:string[]}):Promise<Map<string,unknown>>;
  validSettlement(data:unknown):data is Settlement;
}=require('../src/onec/paymentRead');
const {prepareOrder,orderFields}=require('../src/onec/orderFields');
const {composeAddress,detailsText}=require('../src/checkout');
const routing=require('../src/onec/orderRouting');
const orderEntity='Document_ЗаказКлиента';
const {single:first}:import('./v2Sql.cts').Module=require('./v2Sql.cts');
class Halt extends Error {}
function ensure(ok:unknown,code:string):asserts ok {if(!ok)throw new Halt('ONEC_'+code)}
function reason(error:unknown){return error instanceof Halt?error.message:'ONEC_REVIEW'}

async function install(db:Db){
  await db.query(`CREATE TABLE IF NOT EXISTS v2.onec_documents (
    order_id integer PRIMARY KEY REFERENCES v2.orders(id),
    external text NOT NULL UNIQUE, request_hash text NOT NULL,
    ref uuid UNIQUE, number text, version text,
    invoice_ref uuid UNIQUE, invoice_version text, invoice_number text,
    stage text NOT NULL, doc jsonb, updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`);
  await db.query(`CREATE INDEX IF NOT EXISTS v2_onec_poll_due ON v2.queue(due_at,order_id)
    WHERE target='onec' AND state='done'`);
  await db.query(`CREATE TABLE IF NOT EXISTS v2.onec_events (
    order_id integer NOT NULL REFERENCES v2.orders(id), ref uuid NOT NULL, version text NOT NULL,
    event text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(order_id,ref,version,event)
  )`);
}

// Only the explicitly configured V2 credentials reach this transport, even
// when the environment also contains working legacy read/write credentials.
function settings(env:Env,probe=false):Config|null{
  if(!probe&&(env.V2_ONEC_ENABLED!=='1'||mode(env)!=='v2'))return null;
  const cfg=Object.fromEntries(Object.entries(env).filter(([k])=>k.startsWith('V2_ONEC_')).map(([k,v])=>[k.slice(3),v]));
  const vat:unknown=JSON.parse(cfg.ONEC_VAT_RATES!),wh:unknown=JSON.parse(cfg.ONEC_PICKUP_WAREHOUSES!);
  const valid=<T,>(set:unknown,fn:(entry:[string,unknown])=>boolean):set is Record<string,T>=>!!set&&typeof set==='object'&&!Array.isArray(set)&&Object.keys(set).length>0&&Object.entries(set).every(fn);
  if(!valid<number>(vat,([k,n])=>guid(k)&&typeof n==='number'&&[0,5,7,10,20,22].includes(n))||
    !valid<string>(wh,([,id])=>guid(id)))return null;
  return {cfg,vat:Object.fromEntries(Object.entries(vat).map(([key,value])=>[ref(key)!,value])),wh,...configuration(cfg)};
}

function financialRows(remote:Remote|undefined,expected:Document){
  return remote?.ЦенаВключаетНДС===true&&remote.НалогообложениеНДС===expected.НалогообложениеНДС&&
    remote.Товары?.length===expected.Товары.length&&expected.Товары.every((t,i)=>
      ['ИдентификаторСтроки','Сумма','СуммаСНДС','СуммаНДС','СтавкаНДС_Key'].every(k=>remote.Товары[i]?.[k]===t[k]));
}
function transport(config:Config,send:Fetch,readOnly=false,onDenied?:()=>void){
  async function request(path:string,method='GET',body?:unknown){
    ensure(!readOnly||method==='GET','READ_ONLY');
    const target=new URL(path,config.url);
    ensure(target.origin===config.url.origin&&target.pathname.startsWith(new URL('.',config.url).pathname),'ENDPOINT');
    const response=await send(target,{method,redirect:'error',signal:AbortSignal.timeout(25000),
      headers:{Authorization:config.authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},
      body:body?JSON.stringify(body):undefined} as RequestInit);
    if([401,403,429].includes(response.status))onDenied?.();
    if(!response.ok||method!=='GET'){
      await response.body?.cancel();
      ensure(response.ok,'HTTP');
      return;
    }
    let size=0;
    const parts=[];
    for await(const chunk of response.body!){
      size+=chunk.length;
      ensure(size<=6000000,'RESPONSE');
      parts.push(chunk);
    }
    const data:{value?:unknown;'odata.nextLink'?:string;'@odata.nextLink'?:string;d?:{results?:unknown;__next?:string}}=
      JSON.parse(Buffer.concat(parts).toString().replace(/^\uFEFF/,''));
    const value=data.value??data.d?.results;
    ensure(Array.isArray(value)&&!data['odata.nextLink']&&!data['@odata.nextLink']&&!data.d?.__next,'INCOMPLETE');
    return {value};
  }
  async function read<T=CatalogRow>(entity:string,fields:string[],filter:string,top=500,order='',skip=0):Promise<T[]>{
    let path=entity+'?$format=json&$top='+top;
    if(fields.length)path+='&$select='+fields.join(',');
    if(filter)path+='&$filter='+encodeURIComponent(filter);
    if(order)path+='&$orderby='+encodeURIComponent(order);
    if(skip)path+='&$skip='+Number(skip);
    const {value}=(await request(path))!;
    ensure(value.length<=top,'INCOMPLETE');
    return value as T[];
  }
  async function lookup(external:string){
    ensure(/^KM-\d{6,10}$/.test(external),'NUMBER');
    const rows=await read<Remote>(orderEntity,[],"НомерПоДаннымКлиента eq '"+external+"'",2);
    ensure(rows.length<=1&&(!rows.length||rows[0]?.НомерПоДаннымКлиента===external),'DUPLICATE');
    return rows[0];
  }
  const gateway:{
    find(id:string):Promise<Bill[]|null>;findActive(id:string):Promise<Bill[]|null>;
    create(doc:Bill):Promise<void>;post(id:string):Promise<void>;
  }=invoice.gateway(request);
  const inspection={read,lookup,warehouse:(id:string)=>warehouse.inspect(id,read),
    stock:(doc:Document,id:string|null):Promise<Balance[]>=>require('../src/onec/orderStock').stock(doc,id,read),
    shipment:(id:string,_:unknown,items:Line[],payment:boolean)=>warehouse.shipment(id,read,items,payment),
    invoice:{find:gateway.find,findActive:gateway.findActive}};
  // No PATCH, deletes, old documents, payment postings or catalogue writes.
  function writer(order:DispatchOrder,save:ReturnType<typeof checkpoint>){
    let created=false,posted=false,billed=false,invoicePosted=false,latest:Remote|undefined,expected:Document;
    return {...inspection,
      async lookup(number:string){
        ensure(number===order.number,'NUMBER');
        latest=await lookup(number);
        if(created)ensure(financialRows(latest,expected),'ORDER_ROWS');
        return latest;
      },
      async create(doc:Document){
        ensure(!created&&!latest&&doc.НомерПоДаннымКлиента===order.number&&!doc.Ref_Key&&doc.Posted===false&&
          doc.СуммаДокумента===Number(order.total_cents)/100,'DOCUMENT');
        await save('order_create',{doc});
        expected=doc;
        created=true;
        await request(orderEntity+'?$format=json','POST',doc);
      },
      async post(id:string){
        ensure(created&&!posted&&guid(id)&&latest?.Ref_Key===id&&latest.Posted===false&&latest.DeletionMark===false,'DOCUMENT');
        await save('order_post',{ref:id,number:latest.Number,version:latest.DataVersion});
        posted=true;
        await request(orderEntity+"(guid'"+id+"')/Post()",'POST');
      },
      invoice:{...inspection.invoice,
        async create(doc:Bill){
          ensure(created&&!billed&&latest?.Posted&&guid(latest.Ref_Key)&&latest.Ref_Key===doc.ДокументОснование&&
            doc.СуммаДокумента===Number(order.total_cents)/100&&!doc.Ref_Key,'INVOICE');
          await save('invoice_create');
          billed=true;
          await gateway.create(doc);
        },
        async post(id:string){
          ensure(billed&&!invoicePosted&&guid(id),'INVOICE');
          await save('invoice_post',{invoiceRef:id});
          invoicePosted=true;
          await gateway.post(id);
        }
      }
    };
  }
  return {inspection,writer};
}

async function catalog(read:Read,entity:string,id:string|null|undefined,fields:string[]){
  ensure(guid(id),'REFERENCE');
  const rows=await read('Catalog_'+entity,['Ref_Key','DeletionMark',...fields],
    'DeletionMark eq false and '+condition([id],'Ref_Key'),2);
  ensure(rows.length===1&&ref(rows[0]!.Ref_Key)===ref(id)&&rows[0]!.DeletionMark===false,'REFERENCE');
  return rows[0]!;
}
async function rubles(read:Read,id:string){
  const currency=await catalog(read,'Валюты',id,['Code']);
  ensure(String(currency.Code).trim()==='643','CURRENCY');
}

// The original draft() loads legacy tables and global configuration. Build
// the same retail fields from the reviewed V2 snapshot and live catalogues.
function project(order:DispatchOrder,config:Config){
  const d=order.details;
  const staff=order.channel==='desk'?order.actor_id:order.editor;
  const desk=Number.isInteger(staff)&&staff!>0;
  ensure((order.channel!=='desk'||desk)&&(!d.deskEditor||desk&&order.editor===d.deskEditor),'MANAGER');
  ensure(order.status==='new'&&order.number===ledger.number(order.id)&&d.version===2&&
    d.kind===order.kind&&['pickup','delivery'].includes(d.method),'ORDER');
  ensure(d.feeCents===0&&order.fee_cents!=null&&Number(order.fee_cents)===0,'DELIVERY_FEE');
  ensure((['qr_cash','online'].includes(d.payment)||desk&&hasSavedCustomPayment(d))&&
    validOnecForm(d.onecPaymentForm??''),'PAYMENT');
  const warehouseRef=ref(routing.warehouseFor(d.orderWarehouse,config.cfg));
  ensure(warehouseRef&&warehouseRef===d.warehouseRef,'WAREHOUSE');
  ensure(!desk||guid(d.managerRef)&&Number.isInteger(d.onec_manager_id)&&d.onec_manager_id!>0,'MANAGER');
  const details:Details={...d,warehouseRef,name:d.recipientName,phone:d.recipientPhone,for_other:d.recipientOther,
    buyer:{name:d.buyerName,phone:d.buyer_phone},delivery_price:0,slot:d.interval};
  ensure(details.buyer.name&&details.buyer.phone&&(d.recipientOther||
    d.recipientName===d.buyerName&&d.recipientPhone===d.buyer_phone),'CONTACT');
  if(d.method==='delivery'){
    ensure(validDay(d.date)&&d.date!>=moscowDay(),'DELIVERY_DATE');
    details.method='courier';
    details.addr={city:d.city,street:d.street,flat:d.flat,entrance:d.entrance,floor:d.floor,intercom:d.intercom};
    details.address=composeAddress(details.addr);
    if(d.zoneId)details.delivery={matched:true,zoneId:d.zoneId,route:d.route,warehouse:d.orderWarehouse};
  }else ensure(d.point&&d.pickup_location?.point===d.point&&d.pickup_location.address?.trim(),'PICKUP');
  const products=new Map<number,Product>(),items=[];
  let total=0;
  for(const item of order.items){
    const {id,qty,unit,price,sku,pack,name,brand}=item;
    const [key,v,p,f,...rest]=item.packKey.split('/');
    const factor=Number(f);
    ensure(!products.has(id)&&!rest.length&&guid(key)&&variant(v)&&guid(p)&&Number.isSafeInteger(factor)&&
      factor>=1&&factor<=1000000&&Number.isSafeInteger(qty)&&qty>0&&qty<=999,'PRODUCT');
    ensure(Number.isSafeInteger(unit)&&unit>0&&price===unit/100&&
      (item.manual?desk&&item.manualPrice===true&&item.base_price===item.base/100:item.base===unit),'PRICE');
    total+=unit*qty;
    products.set(id,{id,sku,pack,name,brand,onec_ref:ref(key)!,onec_pack:ref(p)!,onec_variant:variant(v)!,onec_units:factor});
    items.push({product_id:id,price,qty,name});
  }
  ensure(products.size>0&&Number.isSafeInteger(total)&&total===Number(order.total_cents)&&total===Number(order.goods_cents),'AMOUNT');
  const o={id:order.id,user_id:order.user_id,created_by:desk?staff:null,status:'new',items,
    name:d.buyerName,phone:d.buyer_phone,verified:[],details,total:total/100,points_used:0};
  ensure(!require('../src/onec/intake').retailContactIssue(o),'CONTACT');
  return {o,products};
}

async function receiving(o:ReturnType<typeof project>['o'],map:Mapping,read:Read):Promise<Record<string,unknown>>{
  const d=o.details;
  if(d.method==='pickup'){
    const p=d.pickup_location!;
    return {СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,АдресДоставки:[p.city,p.address].filter(Boolean).join(', ')};
  }
  // A V2 order has no historical point binding. Resolve only an unambiguous
  // existing point. Never pass a point writer or a connection to V1.
  ensure(require('../src/onec/deliveryPoints').eligible(d,o.created_by),'DELIVERY');
  const noBinding={async query(sql:string){
    ensure(sql==='SELECT point FROM ut_delivery_points WHERE partner=$1 AND address_hash=$2','DELIVERY');
    return {rows:[]};
  }};
  try{
    return await require('../src/onec/retailDelivery').resolve(noBinding,d,map,read,null,{createdBy:o.created_by});
  }catch{throw new Halt('ONEC_DELIVERY_POINT')}
}

async function draft(order:DispatchOrder,config:Config,account:Account,io:Inspection){
  const {read}=io,{o,products}=project(order,config),d=o.details;
  const map={partner:account.partner,party:account.party,warehouse:d.warehouseRef,retail:true};
  const live=await simulator.lookup([...products.values()],order.number,read,map);
  ensure(live.duplicate===false,live.duplicate?'DUPLICATE':'LOOKUP');
  ensure(!live.limited&&live.template,'CATALOG');
  const s=simulator.build(o,products,live),a=live.template;
  const fields:{СкидкиРассчитаны:boolean;Товары:Line[]}=orderFields({...s,retail:true});
  ensure(fields.СкидкиРассчитаны&&s.goods===o.total&&new Set(fields.Товары.map(lineKey)).size===s.lines.length,'PRODUCT');
  await rubles(read,a.Валюта_Key);
  const accounts=await require('../src/onec/retailBanks').resolve(read,a);
  ensure(accounts,'ACCOUNTS');
  const manager:{Менеджер_Key?:string}={};
  if(d.managerRef){
    const person=await catalog(read,'Пользователи',d.managerRef,['Description','Недействителен']);
    ensure(person.Недействителен===false&&person.Description?.trim(),'MANAGER');
    manager.Менеджер_Key=d.managerRef;
  }
  const wh=await catalog(read,'Склады',map.warehouse,['Подразделение_Key']);
  let division=wh.Подразделение_Key;
  if(routing.moscowPickup(d)){
    const rows=await read('Catalog_СтруктураПредприятия',['Ref_Key','Description'],
      "DeletionMark eq false and Description eq 'Москва'",2);
    ensure(rows.length===1&&rows[0]!.Description?.trim()==='Москва','DIVISION');
    division=rows[0]!.Ref_Key;
  }
  await catalog(read,'СтруктураПредприятия',division,['Description']);
  const delivery=await receiving(o,map,read);
  ensure(delivery,'DELIVERY');
  const now=new Date(Date.now()+10800000).toISOString().slice(0,19);
  const ship=d.method==='courier'?d.date+'T00:00:00':now;
  const lines=fields.Товары.map(t=>{
    const rate=config.vat[ref(t.СтавкаНДС_Key)!];
    ensure(guid(t.СтавкаНДС_Key)&&typeof rate==='number'&&Number.isInteger(rate),'VAT');
    return {...t,Склад_Key:map.warehouse,ДатаОтгрузки:ship,СуммаНДС:Math.round(t.Сумма*100*rate/(100+rate))/100};
  });
  const doc:Document=prepareOrder({...fields,Date:now,ДатаОтгрузки:ship,Партнер_Key:map.partner,Контрагент_Key:map.party,
    Склад_Key:map.warehouse,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,
    ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',
    Подразделение_Key:division,...manager,...accounts,...delivery,...(d.onecPaymentForm?{ФормаОплаты:d.onecPaymentForm}:{}),
    Комментарий:detailsText(o,{forOnec:true})+'\nЗаказ сайта № '+order.number,Товары:lines,
    ЭтапыГрафикаОплаты:[{LineNumber:1,ВариантОплаты:'КредитПослеОтгрузки',ВариантОтсчета:'ОтДатыЗаказа',
      ДатаОтгрузки:ship,ДатаПлатежа:ship,СуммаПлатежа:o.total,ПроцентПлатежа:100}]},fields);
  const job:Job={action:'create',doc,map,dispatch:true,seriesStatus:14,names:order.items.map(l=>l.name)};
  if(o.created_by&&(d.onecNotes?.order?.trim()||d.onecNotes?.delivery?.trim())){
    if(d.onecNotes.order?.trim())doc.Комментарий=d.onecNotes.order;
    if(doc.ТребуетсяДоставка&&d.onecNotes.delivery?.trim())doc.ДополнительнаяИнформацияПоДоставке=d.onecNotes.delivery;
    job.manualNotes=true;
  }
  if(order.items.some(l=>l.seriesChoice!=null)){
    try{await manualLots(job,order.items,io)}catch{throw new Halt('ONEC_SERIES')}
  }
  return job;
}

// Reserve explicit quantities first, including packs sharing a stock unit.
// A manager's acknowledged remainder stays on demand even if stock grows.
async function manualLots(job:Job,items:OrderLine[],io:Inspection){
  const {doc}=job,rows=doc.Товары;
  const balances=await io.stock(doc,null);
  const split=(lines:Line[],limits:Balance[]):Line[]=>supply.allocate({...doc,Товары:lines},limits,null,null,check,true).doc.Товары;
  const manual:Line[]=[],auto:Line[]=[],limits:Balance[]=[],used=new Map<string,number>();
  const chosen:Record<string,(SeriesChoice|{id:string;packs:number;key?:never})[]>={};
  for(const [i,t] of rows.entries()){
    const item=items[i]!,b=balances[i]!;
    ensure(Number.isFinite(b.free)&&b.shipping===0,'STOCK');
    if(item.seriesChoice==null){auto.push(t);limits.push(b);continue}
    ensure(validChoice(item.seriesChoice),'SERIES');
    const packs=item.seriesChoice.reduce((n,c)=>n+c.packs,0);
    ensure(packs<=item.qty&&item.supply===item.qty-packs,'SERIES');
    const key=stockKey(t),units=packs*t.Количество/item.qty;
    used.set(key,(used.get(key)||0)+units);
    ensure(used.get(key)!<=b.free,'SERIES');
    manual.push(...split([t],[{free:units,shipping:0}]));
    chosen[lineKey(t)]=item.seriesChoice;
  }
  const assigned=split(auto,limits.map((b,i)=>({...b,free:b.free-(used.get(stockKey(auto[i]!))||0)})));
  const all=manual.concat(assigned);
  const ship={...doc,Товары:all.filter(t=>t.ВариантОбеспечения==='Отгрузить')};
  const available:Map<string,{lots:{id:string}[]}>=await inventory(ship,null,check,io.read);
  for(const t of ship.Товары){
    const key=lineKey(t);
    if(!chosen[key])continue;
    const lots=available.get(stockKey(t))?.lots;
    chosen[key]=chosen[key].map(({key,packs})=>{
      const found=lots?.filter(lot=>forEditor([lot])[0].key===key);
      ensure(found?.length===1,'SERIES');
      return {id:found[0]!.id,packs};
    });
  }
  const lines:Line[]=series.allocate(ship,null,available,check,14,undefined,chosen).doc.Товары;
  lines.push(...all.filter(t=>t.ВариантОбеспечения==='КОбеспечению'));
  const rank=new Map(rows.map((t,i)=>[lineKey(t),i]));
  lines.sort((a,b)=>rank.get(lineKey(a))!-rank.get(lineKey(b))!);
  doc.Товары=lines.map((t,i)=>({...t,LineNumber:i+1,КлючСвязи:String(i+1)}));
  ensure(lines.reduce((sum,t)=>sum+Math.round(t.Сумма*100),0)===Math.round(doc.СуммаДокумента*100),'AMOUNT');
  job.names=lines.map(t=>items[rank.get(lineKey(t))!]!.name);
  // The exchange library uses this flag for a fixed allocation. It performs
  // fresh quantity and lot rechecks instead of re-running FEFO over it.
  // action remains 'create' and the transport exposes no editor or PATCH.
  job.editAttempted=true;
}

const source=`FROM v2.orders o
  JOIN v2.queue q ON q.order_id=o.id AND q.target='onec' AND q.job_key='onec/'||o.number
  JOIN v2.order_cutover c ON c.singleton AND o.created_at>=c.confirmed_at
    AND o.id>c.imported_through AND o.id<=c.last_id`;
const eligible=`o.request_hash ~ '^[a-f0-9]{64}$' AND o.details->>'version'='2'
  AND o.details->>'kind'=o.kind AND NOT (o.details ?| ARRAY['preview','trial','test','draft','payment_review'])
  AND (o.channel='desk' AND o.actor_role IN ('admin','lead','manager')
    OR o.channel='shop' AND o.actor_role=o.kind AND (o.actor_id=o.user_id OR o.acting))`;
// A customer's original channel and author never change. Accept desk
// conditions only when the current revision and editor have a ledger entry.
const orderProjection=`o.*,CASE WHEN o.channel='shop' AND o.details ? 'deskEditor'
  AND EXISTS (SELECT FROM v2.order_changes latest WHERE latest.order_id=o.id AND latest.after_hash=o.request_hash)
  THEN (SELECT h.actor_id FROM v2.order_changes h WHERE h.order_id=o.id
    AND h.actor_id::text=o.details->>'deskEditor' ORDER BY h.version DESC LIMIT 1) END AS editor`;
const owned=`JOIN v2.onec_documents d ON d.order_id=o.id AND d.external=o.number AND d.request_hash=o.request_hash`;

async function acquire(db:Db){
  return ledger.transaction(db,async()=>{
    // A lost process may have sent a POST. Never convert an expired lease
    // back to queued; retain the checkpoint for manual lookup by KM.
    await db.query(`UPDATE v2.queue SET state='review',reason='ONEC_INTERRUPTED'
      WHERE target='onec' AND order_id IN (
        SELECT o.id ${source} ${owned} WHERE q.attempts>0
          AND (q.state='queued' OR q.state='processing' AND q.due_at<=clock_timestamp())
          FOR UPDATE OF q SKIP LOCKED)`);
    const order=await first<DispatchOrder>(db,`SELECT ${orderProjection} ${source} WHERE ${eligible}
      AND o.status='new' AND q.state='queued' AND q.attempts=0 AND q.due_at<=clock_timestamp()
      AND NOT EXISTS(SELECT FROM v2.onec_documents d WHERE d.order_id=o.id)
      AND (SELECT count(*)=2 FROM v2.order_consumers WHERE ready
        AND checked_at BETWEEN clock_timestamp()-interval '90 seconds' AND clock_timestamp())
      ORDER BY q.due_at,o.id LIMIT 1 FOR UPDATE OF q,o SKIP LOCKED`);
    if(!order)return null;
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,stage) VALUES($1,$2,$3,'checking')`,
      [order.id,order.number,order.request_hash]);
    await db.query(`UPDATE v2.queue SET state='processing',attempts=1,due_at=clock_timestamp()+interval '10 minutes'
      WHERE order_id=$1 AND target='onec'`,[order.id]);
    return order;
  });
}
// A warehouse document proves shipment only, never receipt by the customer.
// No inferred delivery, cancellation or payment. Keep the original sales row.
const stages=['new','confirmed','warehouse','to_ship','prepared','shipped'];
async function event(db:Db,id:number,reference:string,version:string,name:string){
  await db.query(`INSERT INTO v2.onec_events(order_id,ref,version,event) VALUES($1,$2,$3,$4)
    ON CONFLICT DO NOTHING`,[id,reference,version,name]);
}
async function advance(db:Db,order:Pick<Order,'id'|'status'|'request_hash'>,link:Pick<Link,'ref'|'version'>,next:string){
  if(stages.indexOf(next)<=stages.indexOf(order.status))return;
  const updated=await first(db,`UPDATE v2.orders o SET status=$2
    WHERE id=$1 AND request_hash=$3 AND status=$4 AND EXISTS(
      SELECT FROM v2.onec_documents d WHERE d.order_id=o.id AND d.stage='done'
        AND d.ref=$5 AND d.version=$6 AND d.external=o.number AND d.request_hash=o.request_hash)
    RETURNING id`,[order.id,next,order.request_hash,order.status,link.ref,link.version]);
  ensure(updated,'CHANGED');
  await event(db,order.id,link.ref,link.version,next);
}
function checkpoint(db:Db,order:DispatchOrder){
  return async(stage:string,p:Checkpoint={})=>ledger.transaction(db,async()=>{
    const current=await first(db,`SELECT ${orderProjection} ${source} ${owned}
      WHERE ${eligible} AND o.id=$1 AND q.state='processing' AND q.attempts=1 AND q.due_at>clock_timestamp()
      FOR UPDATE OF q,o,d`,[order.id]);
    ensure(isDeepStrictEqual(current,order),'CHANGED');
    await db.query(`UPDATE v2.onec_documents SET stage=$2,updated_at=clock_timestamp(),doc=coalesce($3::jsonb,doc),
      ref=coalesce($4,ref),number=coalesce($5,number),version=coalesce($6,version),
      invoice_ref=coalesce($7,invoice_ref),invoice_version=coalesce($8,invoice_version),
      invoice_number=coalesce($9,invoice_number) WHERE order_id=$1`,
      [order.id,stage,p.doc?JSON.stringify(p.doc):null,p.ref,p.number,p.version,p.invoiceRef,p.invoiceVersion,p.invoiceNumber]);
    if(stage==='done'&&p.confirmed)await advance(db,order,{ref:p.ref!,version:p.version!},'confirmed');
    await db.query(`UPDATE v2.queue SET state=$2,reason=NULL,due_at=clock_timestamp()+interval '10 minutes'
      WHERE order_id=$1 AND target='onec'`,[order.id,stage==='done'?'done':'processing']);
  });
}

async function dispatch(db:Db,order:DispatchOrder,config:Config,account:Account,api:Transport){
  const save=checkpoint(db,order);
  const job=await draft(order,config,account,api.inspection);
  const io=api.writer(order,save);
  const result=await exchange(job,async data=>{
    if(data.orderCheckpoint)await save('order_confirmed',{ref:data.ref,number:data.number,version:data.orderCheckpoint.version});
    if(data.invoiceStep?.kind==='post')await save('invoice_found',{invoiceRef:data.invoiceStep.ref,invoiceVersion:data.invoiceStep.version});
  },io);
  const b=result.invoice;
  ensure(guid(result.ref)&&result.version&&result.number&&result.posted&&!result.closed&&
    guid(b?.ref)&&b.version&&b.number&&b.posted&&!b.annulled,'CONFIRMATION');
  await save('done',{ref:result.ref,number:result.number,version:result.version,doc:result.doc,
    invoiceRef:b.ref,invoiceVersion:b.version,invoiceNumber:b.number,confirmed:result.remote==='КОбеспечению'});
}

function checkedDocument(link:Link,order:Pick<Order,'total_cents'>,remote:Remote|undefined):asserts remote is Remote {
  const {doc}=link;
  ensure(remote&&ref(remote.Ref_Key)===link.ref&&remote.Number===link.number&&
    typeof remote.DataVersion==='string'&&remote.DataVersion.trim()&&
    remote.СуммаДокумента===Number(order.total_cents)/100&&shipment.paymentTerms(doc,remote)&&
    Array.isArray(remote.Товары)&&same(remote,doc)&&financialRows(remote,doc)&&
    remote.Товары.every(t=>t.Отменено===false&&t.Склад_Key===remote.Склад_Key),'DOCUMENT');
}

// One outstanding poll per idle worker cycle. A lease never reopens a
// completed dispatch. No network request occurs inside a SQL transaction.
async function pollShipment(db:Db,io:Inspection){
  const link=await first<Leased>(db,`UPDATE v2.queue lease SET due_at=clock_timestamp()+interval '5 minutes'
    FROM (SELECT d.*,o.id,o.status,o.total_cents,o.number AS km ${source} ${owned}
      WHERE ${eligible} AND q.state='done' AND d.stage='done' AND q.due_at<=clock_timestamp()
        AND (SELECT count(*)=2 FROM v2.order_consumers WHERE ready
          AND checked_at BETWEEN clock_timestamp()-interval '90 seconds' AND clock_timestamp())
        AND o.status IN ('new','confirmed','warehouse','to_ship','prepared')
      ORDER BY q.due_at,o.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED) picked
    WHERE lease.order_id=picked.id AND lease.target='onec' RETURNING picked.*`);
  if(!link)return;
  try{
    ensure(link.km===ledger.number(link.id),'BINDING');
    const remote=await io.lookup(link.km);
    checkedDocument(link,link,remote);
    ensure(remote.DataVersion===link.version&&series.matches(remote,link.doc)&&
      remote.Товары.every((t,i)=>['Отгрузить','СоСклада'].includes(t.ВариантОбеспечения)&&
        t.ВариантОбеспечения===link.doc.Товары[i]!.ВариантОбеспечения),'DOCUMENT');
    const wh=await io.shipment(link.ref,undefined,remote.Товары,true);
    const next=shipment.stage(wh);
    if(next===null&&wh.state==='clear'&&['new','confirmed'].includes(link.status))return;
    ensure(wh.state==='locked'&&wh.paymentCoverage==='full'&&next!=null&&stages.includes(next)&&
      wh.orders.every(t=>t.deleted||t.posted),'COVERAGE');
    const latest=await io.lookup(link.km);
    ensure(isDeepStrictEqual(remote,latest),'CHANGED');
    ensure(stages.indexOf(next)>=stages.indexOf(link.status),'REGRESSION');
    await ledger.transaction(db,async()=>{
      // A pending registration must remain pollable until its final result.
      const current=await first(db,`SELECT o.status ${source} ${owned}
        WHERE o.id=$1 AND o.status=$2 AND d.version=$3 AND q.state='done'
        FOR UPDATE OF o,q,d`,[link.id,link.status,link.version]);
      if(!current)return;
      if(next==='shipped')ensure(!await first(db,`SELECT FROM v2.queue WHERE order_id=$1
        AND target='bank' AND state='processing'`,[link.id]),'BANK_PENDING');
      await advance(db,link,link,next);
    });
  }catch(e){
    await event(db,link.id,link.ref,link.version,reason(e));
  }
}

// This read-only 1C path is used before bank registration and again before
// redirecting the buyer. A warehouse issue or posted invoice is not payment.
async function payment(db:Db,order:Order,io:Inspection,bankIds?:string[]):Promise<PaymentProof>{
  const link=await first<Link>(db,`SELECT d.* ${source} ${owned} WHERE ${eligible} AND o.id=$1 AND q.state='done'
    AND d.stage='done' AND o.status IN ('new','confirmed','warehouse','to_ship','prepared') AND o.details->>'payment'='online'
    AND o.request_hash=$2 AND o.total_cents=$3 AND o.user_id IS NOT DISTINCT FROM $4 AND o.number=$5 AND o.fee_cents=0
    AND o.items=$6::jsonb AND o.details=$7::jsonb`,
    [order.id,order.request_hash,order.total_cents,order.user_id,order.number,JSON.stringify(order.items),JSON.stringify(order.details)]);
  ensure(link?.ref&&link.invoice_ref&&order.number===ledger.number(order.id),'BINDING');
  const {doc}=link,remote=await io.lookup(order.number);
  checkedDocument(link,order,remote);
  const changed=remote.DataVersion!==link.version;
  // Only a confirmed transition from demand to full supply permits a
  // rebind. Do not reinterpret another new version as a stock receipt.
  const received=(t:Line,i:number)=>doc.Товары[i]!.ВариантОбеспечения==='КОбеспечению'&&
    t.ВариантОбеспечения==='Отгрузить';
  ensure((!changed||remote.Товары.some(received))&&remote.Товары.every((t,i)=>
    ['Отгрузить','СоСклада'].includes(t.ВариантОбеспечения)&&
    (t.ВариантОбеспечения===doc.Товары[i]!.ВариантОбеспечения||changed&&received(t,i))),'DOCUMENT');
  const expected=changed?{...doc,Товары:doc.Товары.map((t,i)=>{
    const actual=remote.Товары[i]!;
    if(!received(actual,i))return t;
    ensure(!guid(t.Серия_Key)&&(!actual.Серия_Key||variant(actual.Серия_Key)),'SERIES');
    return {...t,ВариантОбеспечения:'Отгрузить',Серия_Key:actual.Серия_Key,
      СтатусУказанияСерий:actual.СтатусУказанияСерий};
  })}:doc;
  ensure(series.matches(remote,expected),'SERIES');
  await rubles(io.read,remote.Валюта_Key);
  const previous={ref:link.invoice_ref,version:link.invoice_version,number:link.invoice_number,posted:true,annulled:false};
  const wh=await warehouse.shipment(link.ref,io.read,remote.Товары,true);
  const stage=shipment.stage(wh);
  ensure(wh.state==='locked'&&stage!=null&&['warehouse','to_ship','prepared'].includes(stage)&&wh.paymentCoverage==='full','COVERAGE');
  if(changed){
    ensure((remote.ФормаОплаты??'')===(doc.ФормаОплаты??'')&&
      ['БанковскийСчет_Key','БанковскийСчетКонтрагента_Key','ТребуетсяДоставка','ХозяйственнаяОперация']
        .every(k=>doc[k]===remote[k]),'DOCUMENT');
    const balances=await io.stock(remote,link.ref);
    ensure(supply.matches(remote,balances)&&balances.every(b=>b.need===0&&b.seriesMatch!==false),'MOVEMENTS');
  }
  const verifyInvoice=()=>invoice.verify(io.invoice,remote,previous,check).catch(()=>{throw new Halt('ONEC_INVOICE')});
  await verifyInvoice();
  const checkedAt=new Date();
  const data=(await readPayments([link.ref],io.read,bankIds?.length?{breakdown:true,bankIds}:undefined)).get(link.ref);
  // A negative balance is a verified overpayment. Expose it to the ledger
  // so it can block further collection and show the amount to the buyer.
  ensure(validSettlement(data)&&!data.closed&&data.total===Number(order.total_cents),'PAYMENT');
  const latest=await io.lookup(order.number);
  ensure(isDeepStrictEqual(remote,latest),'CHANGED');
  if(changed){
    await verifyInvoice();
    ensure(isDeepStrictEqual(wh,await io.shipment(link.ref,undefined,remote.Товары,true)),'COVERAGE');
    await ledger.transaction(db,async()=>{
      const current=await first(db,`SELECT d.order_id ${source} ${owned}
        WHERE o.id=$1 AND o.request_hash=$2 AND d.ref=$3 AND d.version=$4 AND d.stage='done'
          AND d.invoice_ref=$5 AND d.invoice_version=$6 AND q.state='done'
          AND o.status IN ('new','confirmed','warehouse','to_ship','prepared')
        FOR UPDATE OF o,q,d`,[order.id,order.request_hash,link.ref,link.version,link.invoice_ref,link.invoice_version]);
      ensure(current&&await first(db,`SELECT order_id FROM v2.queue WHERE order_id=$1 AND target='bank'
        AND attempts=0 AND state='held' AND reason='awaiting_reconciliation'
        AND NOT EXISTS (SELECT FROM v2.bank_payments WHERE order_id=$1) FOR UPDATE`,[order.id]),'CHANGED');
      await db.query(`UPDATE v2.onec_documents SET version=$2,doc=$3::jsonb,updated_at=clock_timestamp()
        WHERE order_id=$1`,[order.id,remote.DataVersion,JSON.stringify(expected)]);
      await event(db,order.id,link.ref,remote.DataVersion,'supply_verified');
    });
  }
  return {ref:link.ref,number:link.number,external:order.number,version:remote.DataVersion,posted:true,covered:true,
    total:data.total,paid:data.paid,due:data.due,currency:'643',invoice:{...previous,total:data.total},checkedAt,
    ...(data.credits&&{credits:data.credits})};
}

const running=new WeakSet<Db>();
function create(env:Env={},options:Options={}){
  let config:Config|null|undefined,account:Account|undefined,verifiedAt=0;
  try{config=settings(env)}catch{/* Incomplete/legacy environment: fail closed. */}
  const api=config&&transport(config,options.fetch||globalThis.fetch,false,options.onDenied);
  const ready=!!api;
  async function heartbeat(db:Db){
    if(!ready)return false;
    try{
      const active=await retail.verify(api.inspection.read,config!.cfg);
      ensure(!account||active.partner===account.partner&&active.party===account.party,'RETAIL');
      account=active;
      verifiedAt=Date.now();
    }catch{
      verifiedAt=0;
      await ledger.heartbeat(db,'onec',false);
      return false;
    }
    await ledger.heartbeat(db,'onec',true);
    return true;
  }
  async function runOnce(db:Db){
    if(!ready)return {state:'disabled'};
    if(running.has(db))return {state:'idle'};
    running.add(db);
    try{
      // The normal runtime already performed the read-only heartbeat at
      // the start of this cycle. Avoid fetching the same history twice.
      const age=Date.now()-verifiedAt;
      if((age<0||age>10000)&&!await heartbeat(db))return {state:'unavailable'};
      const order=await acquire(db);
      if(!order){await pollShipment(db,api.inspection);return {state:'idle'}}
      try{
        await dispatch(db,order,config!,account!,api);
        return {state:'done',orderId:order.id};
      }catch(error){
        const code=reason(error);
        await db.query(`UPDATE v2.queue SET state='review',reason=$2
          WHERE order_id=$1 AND target='onec' AND state='processing'`,[order.id,code]);
        return {state:'review',orderId:order.id,reason:code};
      }
    }finally{running.delete(db)}
  }
  async function verify(db:Db,order:Order,bankIds?:string[]){
    ensure(ready,'DISABLED');
    let proof,code;
    try{proof=await payment(db,order,api.inspection,bankIds)}catch(error){code=reason(error)}
    // Keep the bank queue eligible for a future check. Never persist an
    // exception body, customer data or a raw provider response.
    if(code!=='ONEC_BINDING')await db.query(`UPDATE v2.queue q SET reason=$3 FROM v2.orders o
      WHERE o.id=$1 AND o.request_hash=$2 AND q.order_id=o.id AND q.target='onec' AND q.state='done'
        AND q.reason IS DISTINCT FROM $3`,[order.id,order.request_hash,code||null]);
    if(code)throw Error(code);
    return proof;
  }
  return {ready,heartbeat,runOnce,verify};
}
// Standalone connection check. It accepts a disabled environment, does not
// open a database connection and cannot dispatch a POST, even by mistake.
async function inspect(env:Env={},{fetch:send=globalThis.fetch}:Options={}){
  const result={configured:false,retail:false,vat:0,warehouses:0};
  let config;
  try{config=settings(env,true)}catch{return result}
  if(!config)return result;
  result.configured=true;
  const get:Fetch=async(url,options)=>{
    ensure(options.method==='GET'&&!options.body,'READ_ONLY');
    return send(url,options);
  };
  const {read}=transport(config,get,true).inspection;
  try{
    await retail.verify(read,config.cfg);
    result.retail=true;
  }catch{/* Counters below are independent of retail access. */}
  for(const key of new Set(Object.values(config.wh).map(ref))){
    try{
      await catalog(read,'Склады',key,['Description']);
      result.warehouses++;
    }catch{/* Count confirmed mappings only. */}
  }
  for(const key of Object.keys(config.vat)){
    try{
      const rows=await read('Catalog_Номенклатура',['СтавкаНДС_Key'],
        "DeletionMark eq false and IsFolder eq false and ТипНоменклатуры eq 'Товар' and "+condition([key],'СтавкаНДС_Key'),1);
      if(rows.length===1&&ref(rows[0]!.СтавкаНДС_Key)===key)result.vat++;
    }catch{/* A missing rate is never interpreted as zero. */}
  }
  return result;
}
// A confirmation by site KM, never by the internal 1C document number.
// Abort on truncated responses, ambiguous identities or a different document.
async function inspectNumbers(env:Env, last:number, linked:string|null, {fetch:send=globalThis.fetch}:Options={}){
  const config=settings(env,true);
  ensure(config&&Number.isSafeInteger(last)&&last>0&&last<2147483647,'CONFIG');
  const {read}=transport(config!,send,true).inspection;
  const field='НомерПоДаннымКлиента';
  const prefix="НомерПоДаннымКлиента ge 'KM-000000' and НомерПоДаннымКлиента le 'KM-9999999999'";
  const rows=await read<{НомерПоДаннымКлиента:string;Ref_Key:string;DeletionMark:boolean}>(
    orderEntity,[field,'Ref_Key','DeletionMark'],prefix,1001);
  ensure(rows.length<1001,'INCOMPLETE');
  const numbers=new Set<number>();
  let duplicates=0,matched=false,highest=0;
  for(const row of rows){
    const value=row.НомерПоДаннымКлиента;
    if(!/^KM-\d{6,10}$/.test(value))continue;
    const id=Number(value.slice(3));
    if(numbers.has(id))duplicates++;
    numbers.add(id);
    highest=Math.max(highest,id);
    if(id===last&&guid(linked)&&ref(linked)===ref(row.Ref_Key)&&row.DeletionMark===false)matched=true;
  }
  return {highest:highest?ledger.number(highest):null,duplicates,matched,nextFree:!numbers.has(last+1),
    confirmed:matched&&highest===last&&duplicates===0};
}
// One-off private archive backfill. GET only, never requested by the storefront.
type ArchivedRow={Ref_Key:string;Number:string;Date:string;СуммаДокумента:number;ФормаОплаты?:string;
  СпособДоставки?:string;СпособДоставки25?:string;ТребуетсяДоставка?:boolean;ДатаОтгрузки?:string;АдресДоставки?:string};
function archiveReader(env:Env,{fetch:send=globalThis.fetch}:Options={}){
  const config=settings(env,true);
  ensure(config,'CONFIG');
  const {read}=transport(config!,send,true).inspection;
  const columns=['Ref_Key','Number','Date','СуммаДокумента','ФормаОплаты','СпособДоставки',
    'ТребуетсяДоставка','СпособДоставки25','ДатаОтгрузки'];
  return {
    sample(ids:string[]){
      ensure(ids.length>0&&ids.length<=6&&ids.every(id=>guid(id)),'REFERENCE');
      return read<ArchivedRow>(orderEntity,columns,'DeletionMark eq false and ('+condition(ids,'Ref_Key')+')',ids.length);
    },
    async pages(until:string){
      ensure(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(until),'DATE');
      const {partner,party}=await retail.verify(read,config!.cfg);
      const filter="DeletionMark eq false and (Партнер_Key eq guid'"+partner+"' or Контрагент_Key eq guid'"+party+"') and Date le datetime'"+until+"'";
      const rows=new Map<string,ArchivedRow>();
      for(let offset=0;offset<10000;offset+=500){
        const page=await read<ArchivedRow>(orderEntity,columns,filter,500,'Date,Ref_Key',offset);
        for(const r of page){
          const id=ref(r.Ref_Key);
          ensure(id&&!rows.has(id),'DUPLICATE');
          rows.set(id!,r);
        }
        if(page.length<500)return rows;
      }
      throw Error('INCOMPLETE');
    }
  };
}
const api={install,create,inspect,inspectNumbers,archiveReader};
export type Module=typeof api;
module.exports=api;
