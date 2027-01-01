'use strict';
import type { Get, ODataRow as Row } from './onecRead.cts';
import type { Header } from './invoice.cts';
type Sale={number:string;date:string;amountCents:number;lines:number;mixed:boolean};
export type SalesReport={
  state:'none'|'verified'|'incomplete'|'different-terms'|'unavailable';totalCents:number|null;documents:Sale[];
};

// Only the sales whose header points at this order are visible to this query.
// A sale may cover several orders. Neither the document total nor the absence
// of a result proves how much was shipped, paid or refunded for this order.
const SALES='Document_РеализацияТоваровУслуг';
const ORDER='Document_ЗаказКлиента';
const FIELDS=['Ref_Key','Number','Date','Posted','DeletionMark','ЗаказКлиента','ЗаказКлиента_Type',
  'Валюта_Key','ЦенаВключаетНДС','СуммаДокумента','Товары'].join(',');
const LIMIT=12;
const guid=(x:unknown)=>typeof x==='string'&&x.length===36&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(x)&&
  x!=='00000000-0000-0000-0000-000000000000'?x.toLowerCase():null;
const orderType='StandardODATA.'+ORDER;

function cents(x: unknown){
  if(typeof x!=='number'&&typeof x!=='string')return null;
  const m=/^(\d{1,12})(?:\.(\d{1,2})0{0,4})?$/.exec(String(x));
  return m?Number(m[1])*100+Number((m[2]||'').padEnd(2,'0')):null;
}

function validDate(x:unknown):x is string{
  if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(x)||
     !Number.isFinite(Date.parse(x)))return false;
  const day=x.slice(0,10);
  return new Date(day).toISOString().slice(0,10)===day;
}

function gross(line:Row,included:unknown){
  const price=cents(line.Сумма),vat=cents(line.СуммаНДС);
  if(price===null||vat===null&&(!included||Object.hasOwn(line,'СуммаНДС')))return null;
  const value=included?price:price+vat!;
  if(vat!==null&&vat>value||Object.hasOwn(line,'СуммаСНДС')&&cents(line.СуммаСНДС)!==value)return null;
  return value;
}

function summarize(doc: Row,id: string){
  const items=doc.Товары,count=doc['Товары@odata.count'];
  if(!Array.isArray(items)||!items.length||items.length>2000||doc['Товары@odata.nextLink']||
     doc['Товары@odata.nextLinkUrl']||doc['Товары@odata.nextLinkUri']||
     count!=null&&String(count)!==String(items.length))return null;
  let amountCents=0,lines=0,full=0;
  const seen=new Set();
  for(const line of items as Row[]){
    const owner=guid(line?.ЗаказКлиента);
    if(!owner||Object.hasOwn(line,'ЗаказКлиента_Type')&&line.ЗаказКлиента_Type!==orderType||
       !['number','string'].includes(typeof line.LineNumber)||!/^\d{1,4}$/.test(String(line.LineNumber)))return null;
    const n=Number(line.LineNumber),value=gross(line,doc.ЦенаВключаетНДС);
    if(n<1||n>items.length||seen.has(n)||value===null||!Number.isSafeInteger(full+=value))return null;
    seen.add(n);
    if(owner===id){
      amountCents+=value;
      lines++;
    }
  }
  // Use the full amount only for the internal completeness check.
  if(!lines||full!==cents(doc.СуммаДокумента))return null;
  return {number:doc.Number as string,date:doc.Date as string,amountCents,lines,mixed:lines!==items.length};
}

async function inspectSales(get:Get,order:Header&{currency:unknown;taxIncluded:boolean|null}):Promise<SalesReport>{
  const report:SalesReport={state:'incomplete',totalCents:null,documents:[]};
  const id=guid(order?.ref),currency=guid(order?.currency);
  if(!id||order.posted!==true||order.deleted!==false||!currency||typeof order.taxIncluded!=='boolean')return report;
  const filter="Posted eq true and DeletionMark eq false and (ЗаказКлиента eq cast(guid'"+id+"', '"+ORDER+"'))";
  let rows;
  try{
    rows=await get(SALES,FIELDS,filter,LIMIT);
  }catch(err){
    if((err as Error|null)?.message==='onec_pause')throw Error('onec_pause');
    return {...report,state:'unavailable'};
  }
  // onec.cts requests LIMIT+1 and rejects any continuation before returning.
  if(!Array.isArray(rows)||rows.length>LIMIT)return report;
  if(!rows.length)return {...report,state:'none'};
  const refs=rows.map(row=>guid(row?.Ref_Key));
  if(refs.includes(null)||new Set(refs).size!==refs.length)return report;
  let total=0;
  for(const doc of rows){
    if(doc.Posted!==true||doc.DeletionMark!==false||doc.ЗаказКлиента_Type!==orderType||
       guid(doc.ЗаказКлиента)!==id||!guid(doc.Валюта_Key)||typeof doc.ЦенаВключаетНДС!=='boolean'||
       !validDate(doc.Date)||typeof doc.Number!=='string'||!/^[-_A-Za-zА-Яа-яЁё0-9/]{0,31}\d$/.test(doc.Number))continue;
    if(guid(doc.Валюта_Key)!==currency||doc.ЦенаВключаетНДС!==order.taxIncluded){
      report.state='different-terms';
      continue;
    }
    const item=summarize(doc,id);
    if(!item)continue;
    report.documents.push(item);
    total+=item.amountCents;
  }
  if(report.documents.length===rows.length&&Number.isSafeInteger(total)){
    report.state='verified';
    report.totalCents=total;
  }
  return report;
}
const api={inspectSales};
export type Module=typeof api;
module.exports=api;
