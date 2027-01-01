'use strict';
import type {Input,Row,Suite} from './types.cts';
import type {Archive,Sample} from './archive.cts';
type Example = {id: string; revision: number; code: string};
type ResearchTask = {
  facts:number; cues:number; conflicts:number; priorRuns:number; archiveRuns:number;
  examples: Example[]; candidates: Example[]; trial?: Omit<Sample,'id' | 'flags'> & {rank:number};
};
export type Findings = {
  versions:number; removed:number; events:number; attempts:number; priorInvalid:number; errors:number;
  tasks: Record<string,ResearchTask>; disputes: NonNullable<ReturnType<typeof discrepancy>>[];
  archive: Archive | null | undefined;
};

const assert: typeof import('node:assert/strict')=require('node:assert/strict');
const {setImmediate:yieldToServer}: typeof import('node:timers/promises')=require('node:timers/promises');
const {historyEvidence}: import('./history.cts').History=require('./history.cts');
const {context}: import('./context.cts').ReplayContext=require('./context.cts');
const {stats,receipts}: import('./archiveReview.cts').ArchiveReview=require('./archiveReview.cts');
const {discrepancy}: import('./discrepancy.cts').Discrepancy=require('./discrepancy.cts');
const {sku,pay,msg,ret,returnPayments}: import('./rules.cts').Rules=require('./rules.cts');
const contacts: Suite=require('./contacts.cts'),finance: Suite=require('./finance.cts');
const keys=['SKU-01','PAY-04','PAY-05','PAY-06','MSG-01','MSG-02','MSG-04','RET-03','RET-05','RET-07','RET-08'];
const template=(): Record<string,ResearchTask>=>Object.fromEntries(keys.map(k=>[k,{facts:0,cues:0,conflicts:0,priorRuns:0,archiveRuns:0,examples:[],candidates:[]}]));
function begin(): Findings{
  return {versions:0,removed:0,events:0,attempts:0,priorInvalid:0,errors:0,
    tasks:template(),disputes:[],archive:null};
}
async function observe(report: Findings,row: Row,history: Row[],{extra,sms,inspection}: Input){
  const saved=extra?.get(row.id)||{};
  const records=historyEvidence(row,history,{...saved,sms:sms?.get(row.id)});
  report.versions+=history.length;
  report.events+=row.events.length;
  report.attempts+=row.related.payments?.length||0;
  if(row.removed)report.removed++;
  const mismatch=discrepancy(row,history,inspection?.(row));
  if(mismatch)report.disputes.push(mismatch);
  for(const id of keys){
    const t=report.tasks[id]!,fact=records.facts[id],hint=records.cues[id];
    if(fact){
      t.facts++;
      if(fact.conflict)t.conflicts++;
      if(t.examples.length<3)t.examples.push({id:row.id,revision:fact.revision,code:fact.fact});
    }else if(hint){
      t.cues++;
      if(t.candidates.length<3)t.candidates.push({id:row.id,revision:hint.revision,code:hint.cue});
    }
  }
  // Each version was captured in its own read-only snapshot. Don't enrich
  // prior prices, movements or roles from today's data.
  let i=0;
  for(const prior of history){
    if(++i%8===0)await yieldToServer();
    if(prior.removed)continue;
    const ctx=context(prior);
    if(!ctx){report.priorInvalid++;continue}
    try{
      const results={...await finance(prior,ctx),...await contacts(prior,ctx)};
      for(const id of keys)if((results[id]?.checks??0)>0)report.tasks[id]!.priorRuns++;
    }catch{report.errors++}
  }
}
// No party names, destinations or references are required. Artificial boundary
// conditions are deliberately kept out of the archive observation counters.
async function exerciseSample(x: Sample){
  const out=new Set<string>(),total=x.totalCents;
  if(total===null||!Number.isSafeInteger(total)||total<1||total>Number.MAX_SAFE_INTEGER/2)return out;
  if(x.priceCents!==null&&x.priceCents>0&&x.priceCents<1e14){
    for(const group of ['owner','breeder']){
      const given: Record<string,number>={[group+'Price']:x.priceCents};
      assert.equal((await sku.price({},{group,...given})).cents,x.priceCents);
      assert.equal((await sku.price({},{group:group==='owner'?'breeder':'owner',...given})).purchasable,false);
    }
    out.add('SKU-01');
  }
  const paid=x.paidCents??0;
  const balance=pay.balance({},{total,paid});
  assert.equal(balance.due,Math.max(total-paid,0));
  assert.equal(balance.over,Math.max(paid-total,0));
  assert.equal(pay.number('local',1),'local/1');
  assert.equal(pay.balance({},{total:total+1,paid:total}).due,1);
  assert.equal(pay.balance({},{total:total-1,paid:total}).over,1);
  out.add('PAY-04');
  const renewal={expired:true,verifiedUnpaid:true,used:false,cancelled:false};
  const first=pay.renew({},renewal);
  assert.equal(first.renewals,1);
  assert.equal(pay.renew({},{...renewal,used:first.renewals===1}).renewals,0);
  assert.equal(pay.poll({},{bank:'paid',matched:true}).canPay,false);
  for(const patch of [{used:true},{cancelled:true},{verifiedUnpaid:false}])assert.equal(pay.renew({},{...renewal,...patch}).renewals,0);
  out.add('PAY-05');
  const item={bankId:'A',amount:total};
  assert.equal(pay.combine([],[item,item,{...item,bankId:'B'}]).paid,2*total);
  assert.equal(pay.anomaly({},{cancelled:true,bankIds:['A','A','B']}).cases,2);
  out.add('PAY-06');
  const trial={email:'audit@example.invalid',email_verified_at:true,orders_email:true};
  assert.ok(msg.destinations(trial,'accepted').email);
  assert.ok(!msg.destinations({...trial,email_verified_at:null},'accepted').email);
  assert.ok(!msg.destinations({...trial,orders_email:false},'accepted').email);
  out.add('MSG-01');
  assert.deepEqual(msg.outbox({},{tg:'failed',mail:'sent',retry:true}),{newTelegram:1,newEmail:0});
  assert.deepEqual(msg.outbox({},{tg:'unknown',mail:'unknown',retry:true}),{newTelegram:0,newEmail:0});
  out.add('MSG-02');
  for(const event of ['payment','ready'])assert.equal(msg.recipient({},{different:true,phoneOnly:true,event}).recipientSms,Number(event==='ready'));
  await assert.rejects(msg.manual(null,{body:{recipient:'recipient'}}),{iamStatus:403});
  out.add('MSG-04');
  if(x.qty!==null&&Number.isSafeInteger(x.qty)&&x.qty>0&&x.amountCents!==null&&x.amountCents>0&&x.amountCents<=total){
    const n=x.qty,unit=Math.floor(x.amountCents/n);
    assert.ok((await ret.request({},{ordered:n,claimed:0,extra:n})).accepted);
    assert.ok(!(await ret.request({},{ordered:n,claimed:n,extra:1})).accepted);
    assert.ok((await ret.receipt({},{kind:'physical',approved:true,verified:true})).needsReceipt);
    assert.ok(!(await ret.receipt({},{kind:'shortage',approved:true,verified:true})).needsReceipt);
    out.add('RET-03');
    if(unit>0){
      assert.equal((await ret.match({},{manual:n,onec:n,unit})).undisputed,n*unit);
      const short=await ret.match({},{manual:n,onec:n-1,unit});
      assert.equal(short.undisputed,(n-1)*unit);
      assert.equal((await ret.tranche({},{approved:x.amountCents,received:short.undisputed,paid:short.undisputed})).dueForControl,0);
      out.add('RET-05');
    }
    const part={ref:'doc-a',bankId:'bank-a',method:'card',paid:x.amountCents};
    const ledger=returnPayments.charges([part],x.amountCents);
    assert.ok(ledger);
    assert.equal(ledger.find('doc-a'),ledger.find('bank-a'));
    assert.equal(returnPayments.charges([part,{...part,ref:'doc-b'}],2*x.amountCents),null);
    assert.equal((await ret.evidence({},{operations:['op-a','op-a','op-b',null]})).distinct,2);
    out.add('RET-07');
    assert.equal((await ret.complete({},{paid:true,dispute:true})).closed,false);
    assert.equal((await ret.complete({},{paid:false,dispute:false})).closed,false);
    assert.equal((await ret.complete({},{paid:true,dispute:false})).closed,true);
    out.add('RET-08');
  }
  return out;
}
async function finish(report: Findings,archive: Archive | null | undefined){
  report.archive=archive;
  for(const entry of archive?.sample||[]){
    try{
      const exercised=await exerciseSample(entry);
      for(const id of exercised){
        const task=report.tasks[id]!;
        task.archiveRuns++;
        if(!entry.number)continue;
        // A reproducible trial input even if no corresponding incident
        // exists. Never copy an archive ref or infer a past customer action.
        const {number,totalCents,priceCents,qty,amountCents,paidCents,dueCents}=entry;
        const flags=entry.flags||[];
        const rank=flags.includes(id)?4:id.startsWith('RET-')&&flags.includes('RET-03')?3:
          id==='PAY-05'&&paidCents===0?2:id==='PAY-04'&&(dueCents??0)>0&&(paidCents??0)>0?3:
          id==='PAY-06'&&(dueCents??0)<0?3:0;
        if(!task.trial||task.trial.rank<rank)task.trial={number,totalCents,priceCents,qty,amountCents,paidCents,dueCents,rank};
      }
    }catch{report.errors++}
  }
}
function aggregate(r?: Findings | null){
  if(!r)return null;
  const {versions,removed,events,attempts,priorInvalid,errors,archive}=r;
  const counts=keys.map(id=>{
    const {facts,cues,conflicts,priorRuns,archiveRuns}=r.tasks[id]!;
    return [id,facts,cues,conflicts,priorRuns,archive?.matched?.[id]||0,archive?.hints?.[id]?.count||0,archiveRuns];
  });
  return {versions,removed,events,attempts,priorInvalid,errors,counts,
    archive:archive&&{review:stats(archive),available:archive.available,failed:!!archive.failed,scanned:archive.scanned,
      posted:archive.posted,settlements:archive.settlements,sampled:archive.sample?.length||0,at:archive.at}};
}
function evidence(r: Findings){
  const a=r.archive;
  return {disputes:r.disputes.slice(0,3),extra:{receipts:receipts(a),trials:keys.map(k=>{
    const t=r.tasks[k]!.trial;
    return t?[k,t.number,t.totalCents,t.qty,t.amountCents]:[k];
  })},examples:keys.map(id=>[id,
    r.tasks[id]!.examples.map(x=>[x.id,x.revision,x.code]),r.tasks[id]!.candidates.map(x=>[x.id,x.revision,x.code]),
    a?.numbers?.[id]||[],a?.hints?.[id]?.numbers||[]])};
}
export type Research = {begin: typeof begin; observe: typeof observe; finish: typeof finish; aggregate: typeof aggregate; evidence: typeof evidence};
module.exports={begin,observe,finish,aggregate,evidence,keys,exerciseSample};
