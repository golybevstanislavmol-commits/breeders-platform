'use strict';
export type Header={ref:string;version:string;date:string;number:string;posted:boolean;deleted:boolean;totalCents:number};
type Line={line:number;cancelled:boolean;packs:number;amountCents:number;product:string};
type Source=import('./onecRead.cts').ODataRow&{
  Товары?:Record<string,unknown>[];
  ЭтапыГрафикаОплаты?:Record<string,unknown>[];
};
type Get=import('./onecRead.cts').Get;
type Amount=number|null;
export type Report={
  state:'incomplete'|'changed'|'different-terms'|'verified'|'unavailable';
  deltaCents:number;activeCents:Amount;cancelledCents:Amount;cancelled:Omit<Line,'product'|'cancelled'>[];
  discountCents:Amount;vatCents:Amount;orderScheduleCents:Amount;invoiceScheduleCents:Amount;
  orderStages:Amount;invoiceStages:Amount;partial:boolean|null;taxIncluded:boolean|null;matches:string[];
  sales?:import('./sales.cts').SalesReport;
};


// Only for a conflict already found by the ordinary reader. In this UT schema
// the order owns Товары and the invoice has a typed link and payment stages,
// not a second list of merchandise (see src/onec/orderInvoice.js).
const ORDER='Document_ЗаказКлиента';
const BILL='Document_СчетНаОплатуКлиенту';
const TERMS=['Организация_Key','Валюта_Key','Партнер_Key','Контрагент_Key','БанковскийСчет_Key'];
const HEADER=['Ref_Key','DataVersion','Number','Date','Posted','DeletionMark','СуммаДокумента',
  'ЭтапыГрафикаОплаты',...TERMS].join(',');
const ZERO='00000000-0000-0000-0000-000000000000';
const guid=(x:unknown)=>typeof x==='string'&&x.length===36&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(x)&&
  x!==ZERO?x.toLowerCase():null;
const amount=(n:Amount):n is number=>Number.isSafeInteger(n)&&n!>=0;
const live=<T extends Header>(x:T|undefined):x is T=>x?.posted===true&&x.deleted===false;
function cents(raw:unknown){
  if(!['number','string'].includes(typeof raw))return null;
  const m=/^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(String(raw));
  if(!m||/[1-9]/.test(m[2]?.slice(2)||''))return null;
  return +m[1]!*100+Number((m[2]||'').slice(0,2).padEnd(2,'0'));
}
function sum<T>(rows:T[],read:(row:T)=>Amount):Amount{
  let total=0;
  for(const row of rows){
    const n=read(row);
    if(!amount(n)||!Number.isSafeInteger(total+=n))return null;
  }
  return total;
}
function complete<K extends keyof Source & string>(doc:Source,key:K,limit:number):doc is Source&Required<Pick<Source,K>>{
  const values=doc[key];
  const count=doc[key+'@odata.count'];
  return Array.isArray(values)&&values.length<=limit&&!doc[key+'@odata.nextLink']&&
    !doc[key+'@odata.nextLinkUrl']&&!doc[key+'@odata.nextLinkUri']&&
    (count==null||String(count)===String(values.length));
}
function sameHeader(row:Source|undefined,known:Header):row is Source{
  return row?.Posted===true&&row.DeletionMark===false&&guid(row.Ref_Key)===guid(known.ref)&&
    typeof row.DataVersion==='string'&&!!row.DataVersion&&row.DataVersion===known.version&&
    row.Number===known.number&&row.Date===known.date&&cents(row.СуммаДокумента)===known.totalCents;
}
function schedule(report:Report,key:'order'|'invoice',doc:Source){
  if(!complete(doc,'ЭтапыГрафикаОплаты',128))return;
  const stages=doc.ЭтапыГрафикаОплаты;
  if(!stages.length)return;
  const lines=new Set();
  for(const t of stages){
    if(!t||stages.length>1&&(!/^[1-9]\d*$/.test(String(t.LineNumber))||lines.has(Number(t.LineNumber))))return;
    lines.add(Number(t.LineNumber));
  }
  report[`${key}Stages`]=stages.length;
  report[`${key}ScheduleCents`]=sum(stages,t=>cents(t.СуммаПлатежа));
}
function sameLines(order:Source,lines:Line[]):order is Source&Required<Pick<Source,'Товары'>>{
  if(!complete(order,'Товары',2000)||order.Товары.length!==lines.length)return false;
  const expected=new Map(lines.map(line=>[line.line,line]));
  for(const line of order.Товары){
    const found=expected.get(Number(line?.LineNumber));
    if(!found||line.Отменено!==found.cancelled||cents(line.Сумма)!==found.amountCents||
       !guid(line.Номенклатура_Key)||guid(line.Номенклатура_Key)!==guid(found.product)||
       Number(line.КоличествоУпаковок)!==found.packs)return false;
    expected.delete(found.line);
  }
  return !expected.size;
}
function evidence(order:Header,invoice:Header,report:Report){
  const {deltaCents:delta,activeCents:total,cancelledCents:cancelled,
    discountCents:discount,vatCents:vat,orderScheduleCents,invoiceScheduleCents}=report;
  const matches=[];
  if(report.partial&&delta<0)matches.push('partial');
  if(orderScheduleCents===invoice.totalCents)matches.push('order-schedule');
  if(invoiceScheduleCents===order.totalCents)matches.push('invoice-schedule');
  if(total===order.totalCents&&cancelled!>0&&cancelled===delta)matches.push('cancelled');
  if(total===order.totalCents&&discount!>0&&discount===delta)matches.push('discount');
  if(vat!>0&&Math.abs(delta)===vat&&(total===order.totalCents||total===invoice.totalCents))matches.push('vat');
  // Arithmetic observations can coincide. They do not prove the sequence of changes.
  return matches;
}
async function inspectInvoice(get:Get,order:Header&{items:Line[]},invoices:(Header&{annulled:boolean})[],{sales=false}={}):Promise<Report|null>{
  if(!live(order)||!guid(order.ref)||!amount(order.totalCents)||!Array.isArray(invoices)||
     !invoices.every(b=>b&&typeof b.deleted==='boolean'&&typeof b.annulled==='boolean'))return null;
  const active=invoices.filter(b=>!b.deleted&&!b.annulled),bill=active[0];
  if(active.length!==1||!live(bill)||!guid(bill.ref)||!amount(bill.totalCents)||
     order.totalCents===bill.totalCents)return null;
  const lines=order.items;
  if(!Array.isArray(lines)||!lines.length||lines.length>2000||
      !lines.every(t=>t&&typeof t.cancelled==='boolean'&&Number.isSafeInteger(t.line)&&t.line>0&&
        Number.isFinite(t.packs)&&t.packs>=0&&amount(t.amountCents))||
      new Set(lines.map(t=>t.line)).size!==lines.length)return null;
  const cancelled=lines.filter(t=>t.cancelled);
  const report:Report={state:'incomplete',deltaCents:bill.totalCents-order.totalCents,
    activeCents:sum(lines.filter(t=>!t.cancelled),t=>t.amountCents),
    cancelledCents:sum(cancelled,t=>t.amountCents),
    cancelled:cancelled.map(({line,packs,amountCents})=>({line,packs,amountCents})),
    discountCents:null,vatCents:null,orderScheduleCents:null,invoiceScheduleCents:null,
    orderStages:null,invoiceStages:null,partial:null,taxIncluded:null,matches:[]};
  const id=guid(order.ref),ref=guid(bill.ref);
  const changed=():Report=>({...report,state:'changed'});
  try{
    const docs:Source[]=await get(ORDER,HEADER+',Товары,ЦенаВключаетНДС',"Ref_Key eq guid'"+id+"'",1);
    if(!Array.isArray(docs)||docs.length!==1||!sameHeader(docs[0],order))return changed();
    const doc=docs[0];
    if(!sameLines(doc,lines))return changed();
    schedule(report,'order',doc);
    report.taxIncluded=typeof doc.ЦенаВключаетНДС==='boolean'?doc.ЦенаВключаетНДС:null;
    const goods=doc.Товары.filter(t=>!t.Отменено);
    report.discountCents=sum(goods,t=>sum([t.СуммаРучнойСкидки,t.СуммаАвтоматическойСкидки],cents));
    report.vatCents=sum(goods,t=>cents(t.СуммаНДС));
    const bills:Source[]=await get(BILL,HEADER+',ДокументОснование,ДокументОснование_Type,Аннулирован,ЧастичнаяОплата',
      "Ref_Key eq guid'"+ref+"' and ДокументОснование eq cast(guid'"+id+"', '"+ORDER+"')",1);
    const current=bills?.[0];
    if(!Array.isArray(bills)||bills.length!==1||!sameHeader(current,bill)||current.Аннулирован!==false||
       guid(current.ДокументОснование)!==id||current.ДокументОснование_Type!=='StandardODATA.'+ORDER)return changed();
    // Never copy identifiers, raw stages, texts or any customer fields into the report.
    if(!TERMS.every(k=>guid(doc[k])&&guid(current[k])))return report;
    if(!TERMS.every(k=>guid(doc[k])===guid(current[k])))return {...report,state:'different-terms'};
    schedule(report,'invoice',current);
    report.partial=typeof current.ЧастичнаяОплата==='boolean'?current.ЧастичнаяОплата:null;
    if([report.activeCents,report.cancelledCents,report.orderScheduleCents,report.invoiceScheduleCents]
      .every(amount)&&report.partial!==null){
      report.state='verified';
      report.matches=evidence(order,bill,report);
      if(sales)report.sales=await (require('./sales.cts') as import('./sales.cts').Module).inspectSales(get,{...order,currency:doc.Валюта_Key,taxIncluded:report.taxIncluded});
    }
    return report;
  }catch(err){
    // Keep the global 1C backoff. No fallback to unfiltered reads.
    if((err as {message?:unknown}|null)?.message==='onec_pause')throw Error('onec_pause');
    return {...report,state:'unavailable'};
  }
}
const api={inspectInvoice};
export type Module=typeof api;
module.exports=api;
