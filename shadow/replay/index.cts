'use strict';
import type {Input,Row,Suite} from './types.cts';
import type {Research,Findings} from './research.cts';
import type {Integrations,IntegrationReport} from './integrations.cts';

type Store = { pin(options: {includeRemoved: boolean}): ()=>Iterable<{row: Row; history: Row[]}> };
type Task = {runs: number; checks: number; observed: number; conflicts: number; errors: number};
type Report = {
  stamp: string; scanned: number; usable: number; read: number; invalid: number; errors: number;
  keys: number; recovered: boolean; matched: boolean; tasks: Record<string,Task>;
  examples: Record<string,{seen: string[]; issues: string[]}>; invalidRows: string[]; priorities: string[];
  issues: {distinct: number; both: number; blocked: number; rechecked: number; reasons: Record<string,number>};
  research?: Findings; integrations?: IntegrationReport; finished?: string;
};

const tasks: Record<string,[string,string]>=require('./tasks.cts');
const {invoiceReason}: import('./evidence.cts').Evidence=require('./evidence.cts');
const {pay}: import('./rules.cts').Rules=require('./rules.cts');
const {ledger,rehearse}: import('./recovery.cts').Recovery=require('./recovery.cts');
const {context,enrich}: import('./context.cts').ReplayContext=require('./context.cts');
const {setImmediate:yieldToServer}: typeof import('node:timers/promises')=require('node:timers/promises');
const suites: [RegExp,Suite][]=[
  [/^(SKU|MSG)-/,require('./contacts.cts')],
  [/^UT-/,require('./ut.cts')],
  [/^(PAY|RET)-/,require('./finance.cts')]
];
const research: Research=require('./research.cts');
const integrations: Integrations=require('./integrations.cts');
async function audit(store: Store,input: Input,stamp: string,rechecked=new Map<string,number>()){
  const {catalog,control,sms}=input;
  const report: Report={stamp,scanned:0,usable:0,read:0,invalid:0,errors:0,keys:0,recovered:false,matched:false,
    tasks:{},examples:{},invalidRows:[],priorities:[],
    issues:{distinct:0,both:0,blocked:0,rechecked:0,reasons:{}}};
  for(const id of Object.keys(tasks)){
    report.tasks[id]={runs:0,checks:0,observed:0,conflicts:0,errors:0};
    report.examples[id]={seen:[],issues:[]};
  }
  const snapshot=store.pin({includeRemoved:true}),journal=ledger();
  const findings=report.research=research.begin();
  const review=integrations.begin(),scope={...input,stamp};
  let open=0,gross=0,live=0,unassigned=0;
  for(const {row,history} of snapshot()){
    try{await research.observe(findings,row,history,input)}catch{findings.errors++}
    if(row.removed)continue;
    journal.capture(row);
    try{integrations.observe(review,row,scope)}catch{review.errors++}
    if(++report.scanned%8===0)await yieldToServer();
    gross+=Math.round(Number(row.order.total)*100);
    if(!['cancelled','delivered'].includes(row.order.status)){
      open++;
      if(row.order.onec_manager_id==null)unassigned++;
    }
    for(const p of row.related.payments||[]){
      if(!p.closed_at&&!p.invalidated_at&&!p.paid_at&&p.refused===false&&!p.failed_at&&
        Date.parse(p.expires_at)>(control?.at??NaN))live++;
    }
    if(row.ut&&!row.failed)report.read++;
    const ctx=context(row,history);
    if(sms?.has(row.id))row.related.sms=sms.get(row.id);
    if(!ctx){
      report.invalid++;
      if(report.invalidRows.length<20)report.invalidRows.push(row.id);
      continue;
    }
    report.usable++;
    enrich(row,catalog);
    const conflicts=new Set<string>();
    for(const [pattern,run] of suites){
      const group=Object.keys(tasks).filter(k=>pattern.test(k));
      try{
        const results=await run(row,ctx);
        for(const key of group){
          const item=results[key];
          if(!item||!Number.isSafeInteger(item.checks)||item.checks<0||item.conflict&&!item.observed)throw Error('INCOMPLETE');
        }
        for(const key of group){
          const {checks,observed,conflict}=results[key]!,item=report.tasks[key]!,ex=report.examples[key]!;
          if(checks){item.runs++;item.checks+=checks}
          if(observed){item.observed++;if(ex.seen.length<4)ex.seen.push(row.id)}
          if(conflict){conflicts.add(key);item.conflicts++;if(ex.issues.length<20)ex.issues.push(row.id)}
        }
      }catch{
        report.errors++;
        for(const key of group)report.tasks[key]!.errors++;
      }
    }
    if(conflicts.size)report.issues.distinct++;
    const reason=invoiceReason(row);
    if(reason&&row.order.status!=='cancelled'){
      const i=report.issues;
      if(conflicts.has('PAY-01')&&conflicts.has('UT-03'))i.both++;
      i.reasons[reason]=(i.reasons[reason]||0)+1;
      // The recovery queue cannot select an ambiguous invoice or request
      // a replacement payment. Exercise the fail-closed branch on this amount.
      const decision=pay.eligibility({}, {total:ctx.total,paid:0,posted:true,invoice:ctx.total,
        revision:ctx.revision,invoiceRevision:ctx.revision,manual:true,goodsCovered:true});
      if(!decision.canPay&&!pay.launch({},{verifiedOwner:true,covered:true,canPay:decision.canPay}).redirect)i.blocked++;
      else{report.errors++;report.tasks['PAY-01']!.errors++}
      if(rechecked.get(row.id)===row.revision)i.rechecked++;
      else if(report.priorities.length<5)report.priorities.push(row.id);
    }
  }
  const c=report.tasks['CUT-02']!,r=report.tasks['CUT-04']!;
  c.runs=c.observed=r.runs=r.observed=report.scanned;
  report.matched=control?.orders===report.scanned&&control.open===open&&control.gross===gross&&Number.isSafeInteger(gross)&&
    (control.live==null||control.live===live)&&(control.unassigned==null||control.unassigned===unassigned);
  if(report.matched&&control)c.checks=3+Number(control.live!=null)+Number(control.unassigned!=null);
  else{c.errors++;report.errors++}
  try{
    const result=await rehearse(journal.entries);
    report.keys=result.keys;report.recovered=result.recovered;
    r.checks=12;
  }catch{
    r.errors++;report.errors++;
  }
  await research.finish(findings,input.archive);
  report.integrations=integrations.end(review,input);
  report.finished=new Date().toISOString();
  return report;
}
function summary(report?: Report | null){
  if(!report)return null;
  const {stamp,scanned,usable,read,invalid,errors,keys,recovered,matched,tasks,finished}=report;
  return {stamp,scanned,usable,read,invalid,errors,keys,recovered,matched,tasks,finished,issues:report.issues,integrations:integrations.aggregate(report.integrations,report.research?.archive),research:research.aggregate(report.research)};
}
module.exports={audit,summary};
