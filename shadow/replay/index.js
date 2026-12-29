'use strict';
const tasks=require('./tasks');
const {ledger,rehearse}=require('./recovery');
const {context,enrich}=require('./context');
const {setImmediate:yieldToServer}=require('node:timers/promises');
const suites=[
  [/^(SKU|MSG)-/,require('./contacts')],
  [/^UT-/,require('./ut')],
  [/^(PAY|RET)-/,require('./finance')]
];
async function audit(store,{catalog,control},stamp){
  const report={stamp,scanned:0,usable:0,read:0,invalid:0,errors:0,keys:0,recovered:false,matched:false,
    tasks:{},examples:{},invalidRows:[]};
  for(const id of Object.keys(tasks)){
    report.tasks[id]={runs:0,checks:0,observed:0,conflicts:0,errors:0};
    report.examples[id]={seen:[],issues:[]};
  }
  const snapshot=store.pin(),journal=ledger();
  let open=0,gross=0,live=0,unassigned=0;
  for(const {row,history} of snapshot()){
    journal.capture(row);
    if(++report.scanned%8===0)await yieldToServer();
    gross+=Math.round(Number(row.order.total)*100);
    if(!['cancelled','delivered'].includes(row.order.status)){
      open++;
      if(row.order.onec_manager_id==null)unassigned++;
    }
    for(const p of row.related.payments||[]){
      if(!p.closed_at&&!p.invalidated_at&&!p.paid_at&&p.refused===false&&!p.failed_at&&
        Date.parse(p.expires_at)>control?.at)live++;
    }
    if(row.ut&&!row.failed)report.read++;
    const ctx=context(row,history);
    if(!ctx){
      report.invalid++;
      if(report.invalidRows.length<20)report.invalidRows.push(row.id);
      continue;
    }
    report.usable++;
    enrich(row,catalog);
    for(const [pattern,run] of suites){
      const group=Object.keys(tasks).filter(k=>pattern.test(k));
      try{
        const results=await run(row,ctx);
        for(const key of group){
          const item=results[key];
          if(!Number.isSafeInteger(item?.checks)||item.checks<0||item.conflict&&!item.observed)throw Error('INCOMPLETE');
        }
        for(const key of group){
          const {checks,observed,conflict}=results[key],item=report.tasks[key],ex=report.examples[key];
          if(checks){item.runs++;item.checks+=checks}
          if(observed){item.observed++;if(ex.seen.length<4)ex.seen.push(row.id)}
          if(conflict){item.conflicts++;if(ex.issues.length<20)ex.issues.push(row.id)}
        }
      }catch{
        report.errors++;
        for(const key of group)report.tasks[key].errors++;
      }
    }
  }
  const c=report.tasks['CUT-02'],r=report.tasks['CUT-04'];
  c.runs=c.observed=r.runs=r.observed=report.scanned;
  report.matched=control?.orders===report.scanned&&control.open===open&&control.gross===gross&&Number.isSafeInteger(gross)&&
    (control.live==null||control.live===live)&&(control.unassigned==null||control.unassigned===unassigned);
  if(report.matched)c.checks=3+Number(control.live!=null)+Number(control.unassigned!=null);
  else{c.errors++;report.errors++}
  try{
    const result=await rehearse(journal.entries);
    report.keys=result.keys;report.recovered=result.recovered;
    r.checks=12;
  }catch{
    r.errors++;report.errors++;
  }
  report.finished=new Date().toISOString();
  return report;
}
function summary(report){
  if(!report)return null;
  const {stamp,scanned,usable,read,invalid,errors,keys,recovered,matched,tasks,finished}=report;
  return {stamp,scanned,usable,read,invalid,errors,keys,recovered,matched,tasks,finished};
}
module.exports={audit,summary};
