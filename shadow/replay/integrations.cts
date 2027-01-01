'use strict';
import type {Input,Row} from './types.cts';
import type {Archive} from './archive.cts';
import type {Delivery,FieldReads,Inventory,Stamp} from './fieldReads.cts';
import type {Scenarios} from './scenarios.cts';

type Diff = {id: string; cancelled: boolean; site: number | null; total: number; bill: number | null; printed?: number | null};
type Request = Diff & Delivery & {review: boolean; method: string | undefined; expected: number | null};
type Reader = {
  delivery?: (sample: Delivery[])=>ReturnType<FieldReads['delivery']>;
  stock?: (sample: Inventory[])=>ReturnType<FieldReads['stock']>;
};
type Job = {type: 'stock'; args: Inventory[]; slot?: string} | {type: 'delivery'; args: Request[]; slot: string};
type Data = Awaited<ReturnType<FieldReads['delivery' | 'stock']>>;
type Cached = {key: string; at: number; data: Data};
type Card = {
  ids: string[]; alerts: string[]; checked: number; review: number; at?: number;
  [field: string]: number | string | null | undefined | string[] | Data;
};
type Cards = Record<keyof typeof labels,Card>;
type StockCard = Card & {catalogAt?: number; missing: number; fresh: number; changed: number};
type Snapshot = {products?: {id: number; sku?: string; pack?: string}[]};
type Availability = {stocks: ReadonlyMap<number,Record<string,number>>; at?: number | string; hasStock?: (id: number,store: string)=>boolean};
type Review = {
  cards: Cards; queue: Request[]; errors: number; stockSample: Map<number,Stamp & {order: string}>;
  accounts: Set<number>; bank: Map<string,{id: string; amount: number | null}>;
  partial: {partial: number; held: number}; diffs: Diff[];
};
export type IntegrationReport = Pick<Review,'cards' | 'errors' | 'diffs' | 'stockSample'> & {
  jobs?: Job[]; scenarios: Scenarios & {E03: Review['partial']};
};

const {amounts}: typeof import('../amount.mts')=require('../amount.mts');
const {currentBalance,invoiceReason}: import('./evidence.cts').Evidence=require('./evidence.cts');
const {pay,returnPayments,instruction}: import('./rules.cts').Rules=require('./rules.cts');
const {guid}: import('./fieldReads.cts').FieldReads=require('./fieldReads.cts');
const {stats}: import('./archiveReview.cts').ArchiveReview=require('./archiveReview.cts');
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const labels={
 C14:['Telegram и Mini App','Профили с привязкой, актуальность права на быстрый вход и следы уведомлений. Новая сессия Telegram не создаётся.'],
 E01:['Документы 1С','Сверяются привязка, проведение, итог заказа и действующие счета. Незавершённое чтение не подтверждает совпадение.'],
 E02:['Сбер','Проверяются сохранённые банковские операции, суммы и зачёты. Рабочие формы оплаты не открываются.'],
 E04:['Старые ссылки','Сверяются истечение срока, закрытие и позднее подтверждение. Проверяется блокировка повторного сбора.'],
 E05:['Изменение онлайн-заказа','Проверяются основания для остановки правки. Неоплаченный счёт без истории банка и сборки требует финальной сверки перед изменением.'],
 E06:['Указание курьеру','Проверяется служебная сумма в прочитанном документе 1С и предупреждения старого сайта. При расхождении требуется сверка.'],
 E07:['Поступления и возвраты','Отдельно учитываются банковское подтверждение, возврат денег и документ приёмки. Уменьшение количества товара не доказывает выплату.'],
 E08:['Точка доставки','Для выборки доставок проверяются проведённый документ, точка, её владелец, адрес, зона и склад. Заказ не пересылается.'],
 E12:['Автообновление остатков','Сверяются складские количества и время обновления заказанных фасовок. В выборке повторно читаются три регистра 1С. Данные витрины не меняются.']
};
const list=<T,>(x: T[] | undefined): T[]=>Array.isArray(x)?x:[];
const money=(x: unknown)=>x!==null&&x!==''&&x!==undefined&&Number.isSafeInteger(Number(x))&&Number(x)>=0?Number(x):null;
const flagged=(r: Card,id: string)=>{if(id&&r.alerts.length<6&&!r.alerts.includes(id))r.alerts.push(id)};
function mark(t: Card,id: string,problem=false){
 t.checked++;
 if(problem){t.review++;flagged(t,id)}
 if(t.ids.length<4)t.ids.push(id);
}
function begin(): Review{
 const cards=Object.fromEntries(Object.keys(labels).map(k=>[k,{checked:0,review:0,ids:[] as string[],alerts:[] as string[]}])) as Cards;
 return {cards,queue:[],errors:0,stockSample:new Map(),accounts:new Set(),bank:new Map(),partial:{partial:0,held:0},diffs:[]};
}
function add(t: Card,k: string,n=1){const value=t[k];t[k]=(typeof value==='number'?value:0)+n}
function observe(r: Review,row: Row,input: Input){
 const {C14,E01,E02,E04,E05,E06,E07}=r.cards;
 const {id,order:o,related:a,ut}=row;
 const data=input.fields,info=input.extra?.get(id),mini=data?.mini.get(id),d=o.details||{};
 if(mini||info?.contacts){
   const first=!r.accounts.has(o.user_id);
   r.accounts.add(o.user_id);
   if(first)add(C14,'profiles');
   if(first&&mini?.linked)add(C14,'linked');
   if(first&&mini?.eligible)add(C14,'eligible');
   if(first&&info?.contacts?.some(x=>x.telegram))add(C14,'chats');
   if(info?.messages?.some(x=>x.channel==='telegram'&&x.sent))add(C14,'sent');
   if(info?.staff?.length)add(C14,'staffRetry');
   if(mini?.linked||info?.contacts?.some(x=>x.telegram))mark(C14,id);
 }
 const total=amounts(o),cancelled=o.status==='cancelled';
 const linked=guid(a.ut?.ref);
 const posted=!!(ut&&linked&&!row.failed&&!row.pending&&guid(ut?.ref)===linked&&ut.posted&&!ut.deleted);
 const active=posted?list(ut.invoices).filter(b=>!b.deleted&&!b.annulled&&b.posted):[];
 const reason=posted?invoiceReason(row):null;
 const balance=posted&&currentBalance(row)&&!!a.ut_payment?.source_version&&!!a.ut&&a.ut.version===ut.version&&!a.ut.observed_version&&
    Number(a.ut_payment!.total)===ut.totalCents&&Number(a.ut_payment!.paid)+Number(a.ut_payment!.due)===ut.totalCents;
 const mismatch=posted&&total&&!total.provisional&&ut.totalCents!==total.total;
 if(linked){
   add(E01,'linked');
   if(row.failed||row.pending||!ut)add(E01,'unread');
   else{
     mark(E01,id,!!(!cancelled&&(reason||mismatch)||guid(ut.ref)!==linked));
     if(posted)add(E01,'posted');
     if(posted&&active.length===1&&!reason)add(E01,'billed');
     if(!cancelled&&reason)add(E01,'invoiceIssues');
     if(!cancelled&&mismatch)add(E01,'amountIssues');
     if(cancelled&&(reason||mismatch))add(E01,'cancelledIssues');
     if(mismatch||reason){
       const bill=active.length===1?active[0]!.totalCents:null;
       r.diffs.push({id,cancelled,site:total&&!total.provisional?total.total:null,total:ut.totalCents,bill});
       if(!cancelled&&mismatch&&total.fee>0&&total.goods===ut.totalCents)add(E01,'feeGap');
     }
   }
 }
 const attempts=list(a.payments),record=attempts.length?attempts:a.payment?[a.payment]:[];
 const bank=record.filter(p=>returnPayments.identifier(p.bank_id));
 const cash=balance&&Number(a.ut_payment!.paid)>0;
 if(cash&&Number(a.ut_payment!.due)>0){
   r.partial.partial++;
   if(record.length||o.delivery_status||o.warehouse_status||a.ut?.shipment?.stage||reason||mismatch||active.length!==1||
     o.status!=='confirmed'||d.payment_review)r.partial.held++;
 }
 const confirmed=bank.filter(p=>['paid','partial','refunded'].includes(p.bank_state||p.state)&&(money(p.amount_kopecks)??0)>0);
 const charged=confirmed.length>0;
 const returned=confirmed.filter(p=>['partial','refunded'].includes(p.bank_state||p.state));
 if(bank.length){
   let bad=false;
   for(const p of bank){
     add(E02,'attempts');
     const key=returnPayments.identifier(p.bank_id)!,amount=money(p.amount_kopecks);
     const before=r.bank.get(key);
     if(before&&(before.id!==id||before.amount!==amount)){bad=true;flagged(E02,before.id)}
     r.bank.set(key,{id,amount});
     const price=money(p.total_kopecks),credit=money(p.credit_kopecks);
     if(!amount||price!==null&&credit!==null&&price-credit!==amount)bad=true;
     if((p.bank_state||p.state)==='review')add(E02,'pendingReview');
     if(p.paid_at&&Date.parse(p.paid_at)>Date.parse(p.expires_at))add(E04,'late');
   }
   mark(E02,id,bad);
   if(charged)add(E02,'confirmed');
 }
 if(info?.methodChanged?.length&&!attempts.length)add(E04,'missingHistory');
 const old=attempts.filter(p=>p.closed_at||p.invalidated_at||p.method_changed||p.bank_state==='expired'||
    Date.parse(p.expires_at)<=(input.control?.at??NaN)||p.edit_revision!=null&&p.edit_revision!==o.edit_revision);
 if(old.length){
   const delayed=old.some(p=>p.paid_at&&(Date.parse(p.paid_at)>Date.parse(p.expires_at)||
     Date.parse(p.paid_at)>Date.parse(p.invalidated_at!)||p.method_changed));
   const pending=(info?.lateChecks?.length??0)>0;
   if(pending)add(E04,'unresolved');
   if(delayed)add(E04,'afterClosure');
   if(info?.methodChanged?.length)add(E04,'switched');
   // Independently reconstruct whether any old attempt still permits a redirect.
   const allowed=record.some(p=>{
     const paid=balance?money(a.ut_payment!.paid):null;
     const state=pay.poll({}, {bank:p.bank_state||p.state,matched:p.ut_ref===linked});
     const open=state.canPay&&p.managed&&Date.parse(p.expires_at)>(input.control?.at??NaN)&&
       !p.invalidated_at&&!p.failed_at&&!p.closed_at&&!p.refused&&!p.paid_at&&!p.method_changed;
     const terms=pay.eligibility({}, {total:total?.total||0,paid:paid??0,posted,invoice:active[0]?.totalCents,
       revision:o.edit_revision,invoiceRevision:p.edit_revision,goodsCovered:active.length===1&&!reason,
       cancelled:o.status==='cancelled',manual:d.payment!=='online'||!!d.payment_review||!!pending||!!delayed||paid===null});
     const redirect=pay.launch({}, {verifiedOwner:true,covered:!!open&&terms.due===money(p.amount_kopecks)&&
       paid===money(p.credit_kopecks),canPay:terms.canPay}).redirect;
     return redirect&&old.includes(p);
   });
   if(!allowed)add(E04,'blocked');
   mark(E04,id,allowed||pending||delayed);
 }
 if(d.payment==='online'){
   const started=attempts.length||a.payment||o.delivery_status||o.warehouse_status||a.ut?.shipment?.stage;
   const safe=!started&&posted&&!reason&&!mismatch&&total&&!total.provisional&&active.length===1&&balance&&
     !cash&&Number(a.ut_payment!.paid)===0&&o.status==='confirmed'&&a.ut?.closed!==true&&!d.payment_review;
   mark(E05,id,!cancelled&&!!(reason||mismatch));
   add(E05,safe?'candidate':'blocked');
   if(list(row.events).some(e=>list(e.changes).some(c=>c.item||c.label==='Сумма товаров')))add(E05,'edits');
 }
 if(['courier','delivery'].includes(d.method || '')){
   const warning=a.ut?.shipment?.warning?.kind==='mismatch';
   const review=!!(warning||a.ut?.shipment?.paymentConflict||!cancelled&&(reason||mismatch));
   if(warning)add(E06,'legacyAlert');
   if(posted||warning)mark(E06,id,review);
   if(posted&&ut.version)r.queue.push({id,version:ut.version,ref:linked!,review,cancelled,
     method:d.payment,expected:balance?Number(a.ut_payment!.due):null,total:ut.totalCents,
     site:total&&!total.provisional?total.total:null,bill:active.length===1?active[0]!.totalCents:null});
 }
 const units=list(info?.returns);
 if(charged||cash||units.length){
   const invalid=returned.some(p=>{
     const n=money(p.refunded_kopecks);
     return !n||n>Number(p.amount_kopecks)||((p.bank_state||p.state)==='refunded')!==(n===Number(p.amount_kopecks));
   });
   mark(E07,id,invalid||units.some(x=>x.disputed&&!x.resolved));
   if(charged)add(E07,'paid');
   if(cash)add(E07,'credited');
   if(returned.length&&!invalid)add(E07,'refunded');
   if(units.some(x=>x.accepted))add(E07,'received');
   if(units.some(x=>x.identified&&Number(x.paid)>0))add(E07,'payout');
 }
 for(const i of list(o.items)){
   const key=Number(i?.product_id),p=data?.products.get(key);
   if(p&&!r.stockSample.has(key))r.stockSample.set(key,{order:id,...p});
 }
}
function end(r: Review,input: Input): IntegrationReport{
 if(input.fields?.profiles){
   const {directory,bindings,subscriptions,permitted}=input.fields.profiles;
   Object.assign(r.cards.C14,{directory,bindings,subscriptions,permitted});
 }
 r.queue.sort((a,b)=>Number(b.review)-Number(a.review)||Number(b.id)-Number(a.id));
 const seen=new Set<string>();
 const deliveries=r.queue.filter(x=>!seen.has(x.ref)&&seen.add(x.ref)).slice(0,96);
 r.cards.E08.selected=deliveries.length;
 const inventory=input.fields?.inventory||[];
 const jobs: Job[]=[];
 for(let i=0;i<deliveries.length;i+=16)jobs.push({type:'delivery',slot:'delivery'+i,args:deliveries.slice(i,i+16)});
 if(inventory.length)jobs.push({type:'stock',args:inventory});
 return {cards:r.cards,errors:r.errors,jobs,diffs:r.diffs,stockSample:r.stockSample,scenarios:{...input.fields?.scenarios,E03:r.partial}};
}
function schedule(report: IntegrationReport,reader: Reader | undefined,cache: Map<string,Cached>,clock: ()=>number){
 const {jobs,cards}=report;
 function apply(job: Job,value: Data,at: number){
   const {E06,E08,E12}=cards;
   if(job.type==='stock'){
     E12.direct=value;E12.at=at;return;
   }
   E06.at=E08.at=Math.max(at,E06.at||0);
   if(!Array.isArray(value))throw Error("delivery_evidence");
   for(const [i,entry] of value.entries()){
     const ref=job.args[i]!;
     if(entry.stale){add(E08,'stale');continue}
     add(E06,'read');
     if(entry.invalid||entry.printed!==null){
       add(E06,'printed');
       const n=entry.printed;
       const expected=instruction.onReceipt(ref.method || '')?ref.expected:instruction.requiresPaymentReview(ref.method || '')?0:null;
       const issue=entry.invalid?'malformed':ref.cancelled?((n??0)>0?'cancelledInstruction':null):(n??0)>ref.total?'aboveTotal':expected===null?null:
         n===expected?null:!instruction.onReceipt(ref.method || '')?'nonCash':expected===0?'settled':'changedBalance';
       const bad=!!issue;
       if(issue){
         add(E06,issue);
         if(n!==null&&n===ref.site)add(E06,'matchesSite');
         if(n!==null&&n===ref.bill)add(E06,'matchesBill');
         const row=report.diffs.find(x=>x.id===ref.id);
         if(row)row.printed=n;
         else report.diffs.push({id:ref.id,cancelled:!!ref.cancelled,site:ref.site,total:ref.total,bill:ref.bill,printed:n});
       }
       if(bad){add(E06,'different');if(!ref.review){E06.review++;flagged(E06,ref.id)}}
       else if(expected===null)add(E06,'unverified');
     }
     if(entry.point)add(E08,'assigned');
     if(entry.bound)add(E08,'confirmed');
     if(!entry.point)add(E08,'missing');
     mark(E08,entry.id,!entry.bound);
   }
 }
 const pending=[];
 for(const job of jobs!){
   if(!reader?.[job.type])continue;
   const key=createHash('sha256').update(JSON.stringify(job.args)).digest('hex');
   const slot=job.slot||job.type;
   const last=cache.get(slot);
   if(last?.key===key&&clock()-last.at<900000){apply(job,last.data,last.at);continue}
   pending.push(async()=>{
     try{
       const data=await (job.type==='stock'?reader.stock!(job.args):reader.delivery!(job.args));
       const at=clock();cache.set(slot,{key,at,data});apply(job,data,at);
     }catch(err){
       report.errors++;
       cards[job.type==='delivery'?'E08':'E12'].readError=1;
       if(job.type==='delivery')cards.E06.readError=1;
       throw err;
     }
   });
 }
 delete report.jobs;
 return pending;
}
// Compare only observed amounts from the last storefront snapshot. Zero
// used for supply when a warehouse has no data is not an observed change.
function withAvailability(report: {integrations?: IntegrationReport},snapshot?: Snapshot,availability?: Availability,warehouses?: {id: string}[]){
 const result=report?.integrations;
 if(!result?.stockSample?.size)return report;
 const live=availability?.stocks,changes=[];
 const stock: StockCard={...result.cards.E12,alerts:[],ids:[],checked:0,review:0,sampled:result.stockSample.size,
   latest:availability?.at,fresh:0,partial:0,missing:0,invalidCopy:0,changed:0};
 const products=new Map(snapshot?.products?.map(p=>[p.id,p]));
 for(const [id,copy] of result.stockSample){
   if(copy.at!==undefined&&Number.isFinite(copy.at))stock.catalogAt=Math.max(stock.catalogAt||0,copy.at);
   if(!copy.valid)add(stock,'invalidCopy');
   const map=live?.get(id);
   const known=map&&Object.keys(map).filter(store=>!availability?.hasStock||availability.hasStock(id,store));
   if(!known?.length){stock.missing++;continue}
   const partial=warehouses?.some(w=>!known.includes(w.id));
   if(partial)add(stock,'partial');
   mark(stock,copy.order,partial);
   stock.fresh++;
   if(!copy.valid||!copy.at||!copy.stores)continue;
   const product=products.get(id);
   for(const warehouse of known){
     const before=copy.stores[warehouse]??0,after=map![warehouse];
     if(before===after)continue;
     stock.changed++;
     changes.push({id,sku:product?.sku,pack:product?.pack,warehouse,before,after});
   }
 }
 return {...report,integrations:{...result,changes,cards:{...result.cards,E12:stock}}};
}
function aggregate(report: IntegrationReport | undefined,archive: Archive | null | undefined){
 if(!report)return null;
 const totals: Record<string,Omit<Card,'alerts' | 'ids'>>={};
 for(const [key,{alerts,ids,...rest}] of Object.entries(report.cards))totals[key]=rest;
 const ledger=stats(archive);
 if(ledger&&'read' in ledger&&ledger.read){
   totals.E07!.movements=ledger.read;
   totals.E07!.returns=ledger.returns;
   totals.E07!.corrections=ledger.corrections;
 }
 return {errors:report.errors,cards:totals,scenarios:report.scenarios};
}
export type Integrations = {begin: typeof begin; observe: typeof observe; end: typeof end; schedule: typeof schedule; aggregate: typeof aggregate; withAvailability: typeof withAvailability};
module.exports={begin,observe,end,schedule,aggregate,labels,withAvailability};
