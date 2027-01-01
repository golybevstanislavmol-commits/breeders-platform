'use strict';
import type {Context, Document, Line, PostedLine, Results, Row, Settlement, Shipment} from './types.cts';


const assert: typeof import('node:assert/strict')=require('node:assert/strict');
const {isDeepStrictEqual:same}: typeof import('node:util')=require('node:util');
const {ut}: import('./rules.cts').Rules=require('./rules.cts');
const {currentBalance}: import('./evidence.cts').Evidence=require('./evidence.cts');
const service='00000000-0000-4000-a000-000000000888'; // Local delivery fixture, never a live mapping.
const lower=(x: unknown)=>String(x||'').toLowerCase();
const suffix=(x: unknown)=>String(x||'').match(/(?:^|-)0*(\d+)$/)?.[1];
const sum=<K extends string>(lines: Record<K,number>[],key: K)=>lines.reduce((s,x)=>s+x[key],0);
const active=(d: {posted:boolean; deleted:boolean; annulled?:boolean})=>d.posted===true&&!d.deleted&&!d.annulled;

// Multiple 1C rows can describe a single package split between lots. Exclude
// cancelled rows, retain the variant and compare packages (not base units).
function composition(items: Line[],lines: PostedLine[],fee: number){
  if(!Array.isArray(items)||!items.length||!items.every(i=>Number.isSafeInteger(i?.qty)&&i.qty>0))return null;
  const byCount=fee?null:sum(items,'qty')===sum(lines,'packs');
  if(!items.every(i=>i.ref&&i.packRef))return byCount;
  const key=(product: unknown,pack: unknown,variant: unknown)=>[product,pack,variant==='00000000-0000-0000-0000-000000000000'?null:variant].map(lower).join('/');
  const wanted=new Map<string,number>(),found=new Map<string,number>();
  const add=(m: Map<string,number>,k: string,n: number)=>m.set(k,(m.get(k)||0)+n);
  for(const i of items)add(wanted,key(i.ref,i.packRef,i.variantRef),i.qty);
  let extra=0;
  for(const i of lines){
    const k=key(i.product,i.pack,i.variant);
    if(fee&&!wanted.has(k))extra+=i.amountCents;
    else add(found,k,i.packs);
  }
  // A fee alone cannot establish the identity of the service. Only verify
  // that the merchandise is covered and that any other rows sum to the fee.
  if(same(wanted,found)&&(!fee||extra===fee))return true;
  // Today's product mapping may differ from the one at sale.
  return items.some(i=>i.catalogMapping)?byCount:false;
}

function snapshot(doc: Document){
  return {total:doc.totalCents,items:doc.items.filter(x=>!x.cancelled).map(x=>({
    lineId:[x.product,x.pack,x.variant].join('/'),sku:x.product,qty:x.packs,cash:x.amountCents
  }))};
}

function shipmentConflict(s: Shipment){
  if(!['prepared','shipped'].includes(s.stage))return false;
  const target=s.stage==='prepared'?'Подготовлен':'Отгружен';
  const docs=s.orders.filter(d=>!d.deleted);
  return !docs.length||docs.some(d=>!d.posted||d.status!==target);
}

function settlementConflict(p: Settlement,doc: Document | null){
  const total=Number(p.total),paid=Number(p.paid),due=Number(p.due);
  if(![total,paid,due].every(Number.isSafeInteger)||total<=0||paid<0||total-paid!==due)return true;
  if(doc&&total!==doc.totalCents)return true;
  return p.state!==(paid===0?'unpaid':due===0?'paid':due>0?'partial':'extra');
}

// Observations are derived only from copied source fields and the last
// successful direct read. Counterfactuals exercise V2 but never supply evidence.
module.exports=async function replay(row: Row,{order,goods,fee,total,revision,history=[]}: Context){
  const out: Results={};
  function task(id: number,observed: unknown,conflict: unknown=false){
    const item=out['UT-0'+id]={checks:0,observed:!!observed,conflict:!!observed&&!!conflict};
    return (ok: unknown)=>{assert.equal(ok,true,'UT-0'+id);item.checks++};
  }
  const link=row.related?.ut,p=row.related?.ut_payment;
  const remote=!row.failed&&row.ut&&link?.ref&&lower(row.ut.ref)===lower(link.ref)?row.ut:null;
  const doc=remote&&active(remote)&&row.order.status!=='cancelled'?remote:null;
  const lines=doc?.items?.filter(x=>!x.cancelled);

  const gate=task(1,link?.state,row.order.status==='new'&&link?.state==='queued');
  gate((await ut.gate({},{status:row.order.status,edit_revision:revision})).jobs===0);
  for(const channel of [{retail:true,auto:true},{retail:false,auto:true},{auto:false}]){
    const o={...channel,edit_revision:revision,approval:revision};
    gate((await ut.gate({},{...o,status:'confirmed'})).jobs===1);
    gate((await ut.gate({},{...o,status:'new'})).jobs===0);
    gate((await ut.gate({},{...o,status:'confirmed',edit_revision:revision+1})).jobs===0);
    gate((await ut.gate({},{...o,status:'cancelled'})).jobs===0);
  }

  // Some historical orders had a separate delivery charge outside 1C.
  const details=row.order.details||{},legacy=Number(details.version)!==2;
  const unknown=legacy?details.method==='courier'&&details.delivery_price==null:details.feeCents===null;
  const separate=!!fee&&legacy&&doc?.totalCents===goods;
  const delivery=task(2,doc&&lines&&!unknown,doc&&(doc.totalCents!==total&&!separate||
    lines&&sum(lines,'amountCents')!==doc.totalCents));
  const config={company:'shadow',verified:true,service};
  const probeFee=fee||45000;
  const withFee={...order,total:(goods+probeFee)/100,details:{...order.details,feeCents:probeFee}};
  delivery(!ut.deliveryItem({},{goods,delivery:probeFee,serviceMapped:false}).send);
  delivery(!ut.payload(withFee,{...config,verified:false}).send);
  const paidDelivery=ut.payload(withFee,config);
  assert.ok("items" in paidDelivery, "UT-02");
  delivery(paidDelivery.send&&paidDelivery.total===goods+probeFee);
  delivery(paidDelivery.items.at(-1)!.service===service&&paidDelivery.items.at(-1)!.cash===probeFee);
  delivery(paidDelivery.items.length===order.items.length+1&&sum(paidDelivery.items.slice(0,-1),'cash')===goods);
  const original=ut.payload(order,config);
  assert.ok("items" in original, "UT-02");
  delivery(original.send&&original.total===total);

  const bills=doc?.invoices?.filter(b=>!b.deleted&&!b.annulled);
  const expected=link?.invoice_posted&&!link.invoice_annulled&&link.invoice_ref;
  const lookup=task(3,bills&&(bills.length||expected),bills&&(bills.length!==1||!active(bills[0]!)||
    bills[0]!.totalCents!==doc!.totalCents||expected&&lower(expected)!==lower(bills[0]!.ref)));
  const simulated={...original,ref:'copy',number:'00УТ-'+row.id,posted:true};
  const bill={ref:'invoice',orderRef:'copy',posted:true,revision,total,company:config.company};
  const recover=(docs: (typeof simulated)[],invoices: (typeof bill)[])=>ut.recover(original,docs,invoices).ok;
  lookup(ut.send({},{remote:'unknown',retries:2}).additionalCreates===0);
  lookup(recover([simulated],[bill]));
  for(const matches of [[],[simulated,simulated],[{...simulated,company:'other'}],[{...simulated,revision:revision+1}]])
    lookup(!recover(matches,[bill]));
  for(const matches of [[],[bill,bill],[{...bill,total:total+1}],[{...bill,orderRef:'other'}]])
    lookup(!recover([simulated],matches));

  const number=doc?.number;
  const events=row.events?.filter(e=>e.kind==='accepted'||/^v2-[0-9]+$/.test(String(e.id))&&e.note==='accepted')||[];
  const accepted=task(4,remote||events.length,events.length>1||doc&&(!suffix(number)||link!.number&&link!.number!==number)||
    remote&&!active(remote)&&link!.posted&&row.order.status!=='cancelled'&&link!.version===remote.version);
  const label=(posted: boolean,number: string)=>ut.accepted({},{site:row.id,posted,number}).label;
  accepted(label(false,simulated.number)==='Заказ № '+row.id);
  accepted(label(true,simulated.number)==='Заказ № '+row.id+' — '+row.id);
  if(number&&suffix(number))accepted(label(true,number)==='Заказ № '+row.id+' — '+suffix(number));

  const match=lines&&(!unknown||doc!.totalCents===goods)?composition(row.order.items,lines,separate?0:fee):null;
  const initial=history.findLast(h=>h.ut&&active(h.ut)&&Array.isArray(h.ut.items)&&lower(h.ut.ref)===lower(link?.ref));
  const changes=task(5,match!==null||doc&&initial,match===false);
  const adjusted={...original,total:total+1};
  changes(ut.changes({},{initial:original,changes:[adjusted,adjusted]}).showDiff);
  changes(!ut.changes({},{initial:original,changes:[adjusted,original]}).showDiff);
  if(lines&&initial){
    const from=snapshot(initial.ut!),to=snapshot(doc!);
    const diff=ut.changes({},{initial:from,changes:[to,to]});
    changes(("delta" in diff && diff.delta)===to.total-from.total);
    changes(diff.showDiff===(!!("lines" in diff && diff.lines?.length)||from.total!==to.total));
    changes(!ut.changes({},{initial:from,changes:[to,from]}).showDiff);
  }

  const s=link?.shipment;
  const known=s?.stage&&!s.uncertain&&Array.isArray(s.orders)&&s.orders.length;
  const warehouse=task(6,known,known&&shipmentConflict(s));
  const packs=order.items.map(({id,qty},i)=>({id,qty,revision,stage:'ready',series:'lot'+i,
    warehouse:order.details.warehouse,posted:true}));
  const first=packs[0]!;
  warehouse(ut.stock(order,packs).ready===true);
  warehouse(ut.stock(order,packs.map(x=>({...x,stage:'shipped'}))).shipped===true);
  warehouse(!ut.stock(order,[...packs,first]).covered);
  for(const patch of [{posted:false},{qty:first.qty-1},{warehouse:first.warehouse+'-elsewhere'},{revision:revision+1}])
    warehouse(!ut.stock(order,[{...first,...patch},...packs.slice(1)]).covered);
  const required=sum(packs,'qty');
  warehouse(!ut.coverage({},{required,posted:required-1,paid:true}).publishReady);

  // The payment poller keys the snapshot by the status, edit revision
  // and both remote versions. Never apply an older balance to new terms.
  const knownBalance=currentBalance(row);
  const settle=task(7,knownBalance,knownBalance&&settlementConflict(p!,doc));
  const terms={ref:'copy',bill:'invoice',number:simulated.number,code:'local'};
  const movement={ref:'receipt',posted:true,orderRef:'copy',method:'transfer',code:'local',
    bill:'invoice',purpose:'Оплата УТ-'+row.id,paid:total||1};
  for(const patch of [{code:''},{orderRef:'other'},{purpose:'Только сумма'},{bill:'other'}]){
    const rejected=ut.money(terms,[{...movement,...patch}]);
    settle(rejected.manual&&rejected.paid===0);
  }
  for(const entry of [movement,{...movement,method:'cash'},{...movement,method:'card',bankId:'bank'}]){
    const paid=ut.money(terms,[entry,entry]);
    settle(!paid.manual&&paid.paid===entry.paid&&paid.records.length===1&&paid.records[0]!.method===entry.method);
  }
  return out;
};
