import { createRequire } from 'node:module';
import type { Connect, HistoryService, Row } from './serverTypes.cts';
const require=createRequire(import.meta.url);
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {directory}: {directory(index:NonNullable<ReturnType<HistoryService['current']>>):Row[]}=require('./clients.cts');
const {prepareExisting}: {prepareExisting:import('./returningAccess.cts').PrepareExisting}=require('./returningAccess.cts');

// Replay the existing directory, not a phone join over all delivery recipients.
// Each assignment commits separately under the normal intake lock. Publish in
// batches so a long import doesn't recompile the order history for each buyer.
export async function reconcile(connect:Connect,history:HistoryService,stopped=()=>false){
  const index=history.current();
  if(!index)throw Error('history');
  const cards=directory(index).filter(card=>card.guest&&(card.deskCreated||card.orders.length));
  const counts={candidates:cards.length,breeder:0,owner:0,unresolved:0,visible:0};
  const assigned:number[]=[];
  await connect(async db=>{
    const pending:Row[]=[];
    function publish(){
      for(const row of pending)history.applicationApproved(row);
      pending.length=0;
    }
    try{
      for(const card of cards){
        if(stopped())break;
        const result=await transaction(db,()=>prepareExisting(db,history,card,true));
        if(!result?.decision){counts.unresolved++;continue}
        counts[result.kind]++;
        pending.push(result.decision);
        assigned.push(result.decision.user_id);
        if(pending.length>=100)publish();
      }
    }finally{publish()}
  });
  const current=history.current();
  counts.visible=assigned.filter(id=>current?.users.has(id)).length;
  return counts;
}

// Run once when the production order snapshot is ready. After an interrupted
// deployment, already converted buyers are absent from the next candidate set.
export function start(connect:Connect,history:HistoryService,status:()=>Row){
  let timer:NodeJS.Timeout|undefined,running:Promise<void>|undefined,stopped=false;
  function schedule(delay:number){
    if(!stopped)timer=setTimeout(()=>{running=run()},delay);
  }
  async function run(){
    try{
      const state=status();
      if(!state.readOnly||!state.matched||!history.current()){schedule(10000);return}
      const counts=await reconcile(connect,history,()=>stopped);
      if(!stopped)console.log('Desk cabinets '+JSON.stringify(counts));
    }catch(error){
      const code=(error as {code?:string}).code??'';
      console.warn('Desk cabinets retry '+(/^[0-9A-Z]{5}$/.test(code)?code:'snapshot'));
      schedule(30000);
    }
  }
  schedule(5000);
  return ()=>{stopped=true;clearTimeout(timer);return running};
}
