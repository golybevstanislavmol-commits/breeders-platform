// The caller has already claimed one approved revision durably. This adapter
// owns no queue, credentials or database connection. Never retry an uncertain
// write: inspection of the original document and invoice is the only recovery.
import { createRequire } from 'node:module';
import { isDeepStrictEqual as equal } from 'node:util';
import type { Document, Inspection, Link, Remote } from './v2Onec.cts';
import type { Order } from './v2Types.cts';

const require=createRequire(import.meta.url);
const {exchange,check,same}=require('../src/onec/exchange');
const invoice=require('../src/onec/orderInvoice');
const warehouse=require('../src/onec/warehouse');
const supply=require('../src/onec/orderSupply');
const {paymentTerms}=require('../src/onec/orderShipment');
const series=require('../src/onec/orderSeries');
const {inventory}=require('../src/onec/seriesStock');
const {forEditor,validChoice}=require('../src/deskSeries');
const {guid,lineKey,stockKey,variant:normalizeVariant}=require('../src/onec/identity');

type Input={
  order:Order; next:Order; link:Link; inspection:Inspection;
  request:(path:string,method:'PATCH'|'POST',body:unknown,etag:string)=>Promise<unknown>;
  prepare:()=>Promise<{doc:Document}>;
  guard:()=>Promise<void>;
};
type Fields=Record<string,unknown>;
type Bill=Fields&{Ref_Key:string;DataVersion:string;Number:string;Posted:boolean};
type Versioned=Fields&{DataVersion:string};
type Lot={id:string};
type Step='orderPatch'|'orderPost'|'invoicePatch'|'invoicePost';
type Problem='PICKING'|'WAREHOUSE'|'VERSION'|'INVALID'|'GUARD'|'REVIEW';
class EditError extends Error {}
function ensure(ok:unknown,problem:Problem='INVALID'):asserts ok {
  if(!ok)throw new EditError('ONEC_EDIT_'+problem);
}
function tag(row:Versioned){
  // Use the actual entity tag supplied by OData. Never invent a tag from
  // DataVersion, accept a wildcard or send an unguarded fallback PATCH.
  const etag=row['odata.etag']??row['@odata.etag'];
  ensure(typeof etag==='string'&&/^(?:W\/)?"[!#-~]{1,256}"$/.test(etag)&&
    (row['@odata.etag']==null||row['@odata.etag']===etag),'VERSION');
  return etag;
}
function scheduled(doc:Document):Fields{
  const rows=doc.ЭтапыГрафикаОплаты;
  ensure(Array.isArray(rows)&&rows.length===1&&rows[0]?.ПроцентПлатежа===100&&
    rows[0].СуммаПлатежа===doc.СуммаДокумента&&!rows[0].ЭтоЗалогЗаТару,'VERSION');
  return rows[0];
}
function bound(row:Remote|undefined,link:Link,expected:Document,posted:boolean):asserts row is Remote{
  ensure(row&&row.Ref_Key===link.ref&&row.Number===link.number&&row.DataVersion&&
    row.DeletionMark===false&&(!posted||paymentTerms(expected,row))&&row.Статус==='КОбеспечению'&&
    row.ЦенаВключаетНДС===true&&row.СкидкиРассчитаны===true&&
    (row.ФормаОплаты??'')===(expected.ФормаОплаты??'')&&
    scheduled(row).ДатаПлатежа===scheduled(expected).ДатаПлатежа&&
    Array.isArray(row.Товары)&&same(row,expected)&&series.matches(row,expected)&&
    expected.Товары.every((t,i)=>['СтавкаНДС_Key','Сумма','ВариантОбеспечения'].every(k=>row.Товары[i]?.[k]===t[k])),
    'VERSION');
}
function unchangedFields(order:Order){
  const {items,goods_cents,total_cents,request_hash,...rest}=order;
  return rest;
}
function composition(prior:Document,draft:Document,next:Order):Document{
  ensure(draft.СуммаДокумента===Number(next.total_cents)/100&&draft.СкидкиРассчитаны===true&&
    ['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Организация_Key','Соглашение_Key','Склад_Key',
      'Валюта_Key','ЦенаВключаетНДС','НалогообложениеНДС','ХозяйственнаяОперация'].every(k=>draft[k]===prior[k]));
  ensure(draft.Товары.length===next.items.length&&next.items.length>0&&
    draft.Товары.every((line,i)=>{
      const item=next.items[i]!, [product,variant,pack,factor]=item.packKey.split('/');
      return guid(line.ИдентификаторСтроки)&&lineKey(line)===[product,pack,normalizeVariant(variant)].join('/').toLowerCase()&&
        line.Склад_Key===prior.Склад_Key&&line.Отменено===false&&line.КоличествоУпаковок===item.qty&&
        line.Количество===item.qty*Number(factor)&&line.Цена===item.unit/100&&line.Сумма===item.unit*item.qty/100;
    }));
  // New drafts may contain different defaults for dates, names, addresses
  // and payment details. Carry over only the reviewed rows and their total.
  return {...prior,СуммаДокумента:draft.СуммаДокумента,СкидкиРассчитаны:true,
    Товары:draft.Товары.map(t=>({...t,ДатаОтгрузки:prior.ДатаОтгрузки})),
    ЭтапыГрафикаОплаты:[{...scheduled(prior),СуммаПлатежа:draft.СуммаДокумента}]};
}
async function selected(doc:Document,next:Order,io:Inspection,id:string){
  if(!next.items.some(i=>i.seriesChoice!=null))return;
  const ship={...doc,Товары:doc.Товары.map(t=>({...t,ВариантОбеспечения:'Отгрузить'}))};
  const available:Map<string,{lots?:Lot[]}>=await inventory(ship,id,check,io.read);
  const choices:Record<string,{id:string;packs:number}[]>={};
  for(const [i,item] of next.items.entries()){
    if(item.seriesChoice==null)continue;
    const t=doc.Товары[i]!,lots=available.get(stockKey(t))?.lots;
    ensure(validChoice(item.seriesChoice)&&item.seriesChoice.reduce((sum,c)=>sum+c.packs,0)===item.qty);
    choices[lineKey(t)]=item.seriesChoice.map(({key,packs})=>{
      const matches=lots?.filter(lot=>forEditor([lot])[0].key===key);
      ensure(matches?.length===1);
      return {id:matches[0]!.id,packs};
    });
  }
  return choices;
}

// A warehouse order is a separate document. The customer's order ETag
// cannot detect a warehouse posting. Read all linked headers (including
// unposted drafts), retain their exact identities and versions for this edit.
type WarehouseLink=Pick<Link,'ref'|'doc'>;
async function clearance(io:Inspection,link:WarehouseLink){
  ensure(guid(link.ref)&&typeof io.read==='function','WAREHOUSE');
  const versions:string[]=[];
  const read=async(...args:Parameters<Inspection['read']>)=>{
    const rows=await io.read<Fields>(...args);
    if(args[0]==='Document_РасходныйОрдерНаТовары')for(const row of rows){
      ensure(guid(row.Ref_Key)&&typeof row.DataVersion==='string'&&row.DataVersion.trim(),'WAREHOUSE');
      versions.push(JSON.stringify([row.Ref_Key,row.DataVersion,row.Posted,row.DeletionMark,row.Статус]));
    }
    return rows;
  };
  const wh:{state:string;orders:{status:string;posted:boolean}[]}=await warehouse.shipment(link.ref,read,link.doc.Товары,false);
  ensure((wh.state==='clear'||wh.state==='locked')&&wh.orders.length===versions.length,'WAREHOUSE');
  for(const w of wh.orders)if(w.posted){
    ensure(!['ВОтборе','НаСборке','ВРаботе','КПроверке','КОтгрузке','Подготовлен','Отгружен'].includes(w.status),'PICKING');
    throw new EditError('ONEC_EDIT_WAREHOUSE');
  }
  return versions.sort();
}
async function idleStock(io:Inspection,link:WarehouseLink,posting=false){
  const balances=await io.stock(link.doc,link.ref).catch(()=>undefined);
  ensure(balances&&balances.length===link.doc.Товары.length,'WAREHOUSE');
  for(const row of balances){
    const {picking}=row as {picking?:boolean};
    ensure(picking!==true,'PICKING');
    ensure(picking===false,'WAREHOUSE');
  }
  // A PATCH may retain the old stock movements until /Post() succeeds.
  if(!posting)ensure(supply.matches(link.doc,balances)&&balances.every(b=>b.seriesMatch!==false),'WAREHOUSE');
}
type PreviousShipment={state:string;orders:{posted:boolean;deleted:boolean}[]};
export async function checkEditWarehouse(io:Inspection,link:WarehouseLink,previous?:PreviousShipment):Promise<void>{
  if(previous)ensure(['clear','locked'].includes(previous.state)&&previous.orders.every(o=>o.posted===false),'WAREHOUSE');
  const snapshot=previous?undefined:await clearance(io,link);
  await idleStock(io,link);
  const current=await clearance(io,link);
  ensure(previous?previous.orders.length===current.length:equal(snapshot,current),'WAREHOUSE');
}

export async function editOnec({order,next,link,inspection:io,request,prepare,guard}:Input):Promise<void>{
  const sent=new Set<Step>();
  try{
    const compositionOf=(o:Order)=>o.items.map(i=>[i.packKey,i.qty,i.unit]);
    ensure(!equal(compositionOf(order),compositionOf(next))&&next.details.payment===order.details.payment&&order.details.version===2&&order.fee_cents!=null&&Number(order.fee_cents)===0&&
      ['new','confirmed','warehouse','to_ship','prepared'].includes(order.status)&&
      equal(unchangedFields(order),unchangedFields(next))&&link.request_hash===order.request_hash&&
      link.doc.НомерПоДаннымКлиента===order.number&&link.doc.СуммаДокумента===Number(order.total_cents)/100&&
      guid(link.ref)&&guid(link.invoice_ref)&&link.ref!==link.invoice_ref&&link.version&&link.invoice_version&&
      link.number&&link.invoice_number&&Number(next.goods_cents)===Number(next.total_cents)&&
      next.items.reduce((sum,i)=>sum+i.qty*i.unit,0)===Number(next.total_cents));
    const warehouseVersion=await clearance(io,link);
    const unlocked=async()=>{
      ensure(equal(warehouseVersion,await clearance(io,link)),'WAREHOUSE');
      return 'clear';
    };
    const original=await io.lookup(order.number);
    bound(original,link,link.doc,true);
    ensure(original.DataVersion===link.version,'VERSION');
    await idleStock(io,link);
    const previous={ref:link.invoice_ref,number:link.invoice_number,version:link.invoice_version,posted:true,annulled:false};
    const checked=(ok:unknown)=>ensure(ok,'VERSION');
    const bill=async():Promise<Bill>=>{
      const b:Bill=await invoice.find(io.invoice,original,previous,checked);
      ensure(b?.Ref_Key===link.invoice_ref&&b.Number===link.invoice_number&&!b.Аннулирован,'VERSION');
      return b;
    };
    await invoice.verify(io.invoice,original,previous,checked);
    let before=original,priorBill=await bill();
    ensure(priorBill.Posted&&priorBill.DataVersion===previous.version,'VERSION');
    tag(before);
    const resized=Number(next.total_cents)!==Number(order.total_cents);
    if(resized)tag(priorBill);
    const doc=composition(link.doc,(await prepare()).doc,next);
    const seriesChoices=await selected(doc,next,io,link.ref);
    let allocated:Document|undefined;
    const job={action:'edit',ref:link.ref,version:link.version,doc,prior:link.doc,revision:{items:next.items},
      names:next.items.map(i=>i.name),map:{retail:true},dispatch:true,seriesStatus:14,seriesChoices,invoice:previous};

    // Reuse V1's stock movements, FEFO allocation, posting and invoice
    // checks. Expose only the original two documents and four possible writes.
    const sequence:Step[]=['orderPatch','orderPost',...(resized?['invoicePatch','invoicePost'] as const:[])];
    const write=async(step:Step,id:string,body?:Fields)=>{
      const onOrder=step==='orderPatch'||step==='orderPost';
      const patch=step==='orderPatch'||step==='invoicePatch';
      ensure(allocated&&step===sequence[sent.size]&&id===(onOrder?link.ref:link.invoice_ref));
      if(step==='orderPatch'){
        const {Товары,СуммаДокумента,ЭтапыГрафикаОплаты}=allocated;
        ensure(equal(body,{Товары,СуммаДокумента,ЭтапыГрафикаОплаты,СкидкиРассчитаны:true}));
      }
      if(step==='invoicePatch')ensure(equal(body,invoice.amounts(before,checked)));
      const current=await io.lookup(order.number),currentBill=await bill();
      ensure(current&&equal(current,before)&&equal(currentBill,priorBill),'VERSION');
      const etag=tag(onOrder?current:currentBill);
      await idleStock(io,{ref:link.ref,doc:before},step==='orderPost');
      try{await guard()}catch{throw new EditError('ONEC_EDIT_GUARD')}
      await unlocked();
      const entity=onOrder?'Document_ЗаказКлиента':'Document_СчетНаОплатуКлиенту';
      const path=entity+"(guid'"+id+"')"+(patch?'?$format=json':'/Post()');
      sent.add(step);
      await request(path,patch?'PATCH':'POST',body,etag);
      if(onOrder){
        const updated=await io.lookup(order.number);
        bound(updated,link,allocated,!patch);
        ensure(updated.DataVersion!==before.DataVersion,'VERSION');
        before=updated;
      }else{
        const updated=await bill();
        ensure(updated.DataVersion!==priorBill.DataVersion&&updated.СуммаДокумента===before.СуммаДокумента&&
          (patch||updated.Posted),'VERSION');
        priorBill=updated;
      }
    };
    const writer={...io,warehouse:unlocked,
      patch:(id:string,data:Fields)=>write('orderPatch',id,data),post:(id:string)=>write('orderPost',id),
      invoice:{...io.invoice,patch:(id:string,data:Fields)=>write('invoicePatch',id,data),
        post:(id:string)=>write('invoicePost',id)}};
    const result=await exchange(job,async (p:{doc?:Document})=>{
      if(p.doc)allocated=p.doc;
    },writer,undefined,original,undefined,async (amount:number)=>{
      ensure(amount===(sent.size?doc:link.doc).СуммаДокумента);
    });
    ensure(sent.size===sequence.length&&result.posted&&!result.closed&&result.ref===link.ref&&
      result.version===before.DataVersion&&result.invoice?.ref===previous.ref&&result.invoice.posted&&
      result.invoice.version===priorBill.DataVersion&&result.invoice.number===previous.number);
    ensure(equal(before,await io.lookup(order.number))&&equal(priorBill,await bill()),'VERSION');
    await invoice.verify(io.invoice,before,result.invoice,checked);
    await unlocked();
  }catch(error){
    if(sent.size)throw new EditError('ONEC_EDIT_REVIEW');
    if(error instanceof EditError)throw error;
    if((error as {warehouse?:unknown})?.warehouse)throw new EditError('ONEC_EDIT_WAREHOUSE');
    throw new EditError('ONEC_EDIT_INVALID');
  }
}
