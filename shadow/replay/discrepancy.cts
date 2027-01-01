'use strict';
import type {Change,Document,Event,Inspection,Line,Row} from './types.cts';
type Pair<T> = [T | null,T | null];
type ItemChange = [number,number,number | null,number | null,string | null];
type SafeEvent = {
  at: string | null; by: 'site' | 'onec' | 'bank' | 'other'; status: string | null;
  items?: ItemChange[]; goods?: Pair<number>; delivery?: Pair<number>;
  warning?: boolean; warehouse?: boolean; bill?: Pair<string>; order?: Pair<string>;
};

const {amounts}: typeof import('../amount.mts')=require('../amount.mts');
const {invoiceReason,currentBalance}: import('./evidence.cts').Evidence=require('./evidence.cts');
const safeNo=(n: unknown)=>typeof n==='string'&&/^(?:[0-9]{0,3}[А-ЯA-Z]{1,5}-)?[0-9]{1,9}$/u.test(n)?n:null;
const date=(s: unknown)=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)?$/.test(s)?s:null;
const status=(s: string | undefined)=>s&&['new','confirmed','shipped','delivered','cancelled'].includes(s)?s:null;
const lines=<T,>(x: T[] | undefined): T[]=>Array.isArray(x)?x:[];
const cash=(x: unknown)=>x!=null&&x!==''&&Number.isSafeInteger(Number(x))?Number(x):null;
const price=(x: unknown)=>{
  if(typeof x!=='string'&&typeof x!=='number')return null;
  const m=/^(\d{1,10})(?:[,.](\d{1,2}))?(?:₽)?$/.exec(String(x).replace(/[\u00a0\u202f ]/g,''));
  return m?Number(m[1])*100+Number((m[2]||'').padEnd(2,'0')):null;
};
function itemChange(c: Change,items: Line[]): ItemChange | null{
  // Before structured quantities were introduced, both price and quantity
  // changes used formatted line values. Do not require equal quantities.
  let item=c.item;
  if(!item){
    const from=/^(\d+) шт\. (?:× |· по акции )/.exec(c.from);
    const to=/^(\d+) шт\. (?:× |· по акции )/.exec(c.to);
    if(!from&&!to||!from&&c.from||!to&&c.to)return null;
    const candidates=items.filter(x=>x&&[x.name,x.sku].filter(Boolean).join(' · ')===c.label);
    item={fromQty:from?Number(from[1]):0,toQty:to?Number(to[1]):0,
      sku:candidates.length===1?candidates[0]!.sku:null};
  }
  if(!Number.isSafeInteger(item.fromQty)||!Number.isSafeInteger(item.toQty))return null;
  const parse=(s: string,q: number)=>{
    if(!s&&!q)return 0;
    const match=/^(\d+) шт\. (× |· по акции )(.+)$/.exec(s);
    if(!match||Number(match[1])!==q)return null;
    const n=price(match[3]);
    return n!==null?n*(match[2]==='× '?q:1):null;
  };
  const {fromQty:a,toQty:b}=item;
  const sku=String(item.sku||'');
  return [a,b,parse(c.from,a),parse(c.to,b),/^[A-Za-zА-Яа-я0-9_.-]{1,16}$/u.test(sku)&&!/\d{10}/.test(sku)?sku:null];
}
// A closed, typed projection. No notes, names, delivery addresses, payment IDs,
// URLs or raw 1C refs can enter the operational evidence.
function event(e: Event,items: Line[]){
  const data: SafeEvent={at:date(e.created),by:e.source==='onec'&&e.actor&&e.note==='Изменения заказа подтверждены в 1С'?
    'site':e.source==='onec'?'onec':e.source==='sber'?'bank':e.actor?'site':'other',
    status:status(e.status)};
  for(const c of lines(e.changes)){
    if(!c||c.personal)continue;
    const line=itemChange(c,items);
    if(line)(data.items??=[]).push(line);
    if(c.label==='Сумма товаров')data.goods=[price(c.from),price(c.to)];
    if(c.label==='Доставка')data.delivery=[price(c.from),price(c.to)];
    if(c.label==='Сверка сумм')data.warning=true;
    if(c.label==='Расходный ордер')data.warehouse=true;
    if(c.label==='Счёт 1С')data.bill=[safeNo(c.from),safeNo(c.to)];
    if(c.label==='Заказ 1С')data.order=[safeNo(c.from),safeNo(c.to)];
  }
  return data;
}
function entry(row: Row){
  const o=row.order,d=row.ut;
  if(!d)return null;
  const bill=lines(d.invoices).filter(x=>x.posted&&!x.annulled&&!x.deleted);
  return {at:date(row.changedAt),site:amounts(o)?.total??null,order:d.totalCents,
    bill:bill.length===1?bill[0]!.totalCents:null,version:row.revision};
}
function discrepancy(row: Row,history?: Row[],detail?: Inspection | null){
  if(row.removed||row.pending||invoiceReason(row)!=='amount')return null;
  const d=row.ut!,b=d.invoices.find(i=>i.posted&&!i.deleted&&!i.annulled)!;
  const money=amounts(row.order),link=row.related.ut,p=row.related.ut_payment;
  const events=lines(row.events).map(e=>event(e,lines(row.order.items))).sort((a,b)=>String(a.at).localeCompare(String(b.at)));
  const valid=lines(history).filter((h): h is Row & {ut: Document}=>h.ut?.ref===d.ref&&!h.removed&&!h.failed&&
    h.ut.invoices?.some(i=>i.ref===b.ref&&i.posted&&!i.deleted&&!i.annulled));
  const before=valid.find(h=>h.ut.totalCents===b.totalCents&&h.ut.invoices.some(i=>i.ref===b.ref&&i.totalCents===b.totalCents));
  const delta=b.totalCents-d.totalCents;
  const changed=events.findLast(e=>e.goods&&e.goods[0]!==null&&e.goods[1]!==null&&
    e.goods[0]-e.goods[1]===delta&&e.goods[1]===money?.base);
  const adjustments=changed?.items||[];
  const traced=adjustments.length>0&&adjustments.every(x=>Number.isSafeInteger(x[2])&&Number.isSafeInteger(x[3]))&&
    adjustments.reduce((n,x)=>n+x[2]!-x[3]!,0)===delta&&changed?.goods?.[0]===b.totalCents&&changed.goods[1]===d.totalCents;
  const shipment=link?.shipment?.warning;
  const notice=shipment?.kind==='mismatch'?[price(shipment.order),price(shipment.invoice),price(shipment.collect)]:null;
  const active=lines(d.items).filter(x=>!x.cancelled).reduce((sum,x)=>sum+x.amountCents,0);
  const verified=detail?.state==='verified';
  const cancelled=lines(d.items).filter(x=>x.cancelled).map(x=>[x.line,x.packs,x.amountCents]);
  const reason=before&&before.ut.version!==d.version&&before.ut.invoices.find(i=>i.ref===b.ref)?.version===b.version?
    'changed':changed&&money?.total===d.totalCents&&changed.by==='onec'?'edit':
    verified&&detail.matches.includes('cancelled')?'cancelled':
    verified&&detail.matches.includes('partial')?'partial':'unresolved';
  return {id:row.id,revision:row.revision,reason,number:safeNo(d.number),invoice:safeNo(b.number),
    placed:date(row.order.created_at),orderDate:date(d.date),invoiceDate:date(b.date),
    order:d.totalCents,bill:b.totalCents,delta,active,cancelled,notice,traced,
    utStatus:['Закрыт','КОбеспечению','КВыполнению','НаСогласовании','Согласован','Отгружен'].includes(d.status)?d.status:null,
    site:money?.total??null,base:money?.base??null,fee:money?.fee??null,
    points:cash(row.order.points_used),status:status(row.order.status),
    paid:currentBalance(row)?cash(p!.paid):null,due:currentBalance(row)?cash(p!.due):null,
    previous:before?entry(before):null,changed:changed||null,
    events:events.filter(e=>e!==changed).filter(e=>e.goods||e.items||e.warning||e.delivery||e.warehouse||e.bill||e.order||e.status).slice(-32),
    detail:detail||null};
}
export type Discrepancy = {discrepancy: typeof discrepancy; itemChange: typeof itemChange};
module.exports={discrepancy,itemChange};
