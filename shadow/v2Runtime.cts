'use strict';
const {production,railwayHost}:typeof import('./publicHost.mts')=require('./publicHost.mts');
import type { Index } from './addressImport.mts';
import type { TrialStore } from './priceOrders.cts';
import type { Summary } from './statePostgres.cts';
import type { PaymentRequest } from './v2PaymentPage.cts';
import type { ReceiptContext } from './v2Receipts.cts';
import type { Change } from './v2Changes.cts';
import type { ArchiveService, CheckoutPack, Connect, Db, Env, Scope, Snapshot, Submission, Target } from './v2Types.cts';

type Options={
  addressSync?:ReturnType<typeof import('./deskAddressBook.mts').create>;
  archiveService?:ArchiveService;store?:TrialStore&{summary?:Summary};smsRequest?:typeof fetch;
  connect?:Connect;onecApi?:import('./v2Onec.cts').Module;bankApi?:import('./v2Bank.cts').Module;
  timers?:Pick<typeof globalThis,'setTimeout'|'clearTimeout'>;
};
type Counts={
  orders:number;jobs:number;review:number;awaiting:number;polling:number;repeated:number;
  oldest_seconds:number;payments:number;documents:number;
  onec_done:number;onec_pending:number;onec_delivery:number;onec_review:number;manager_confirmation:number;
};
type Health=Partial<Counts>&{
  enabled:boolean;settings?:string|undefined;prepared?:boolean;confirmed?:boolean;configured?:boolean;
  consistent?:boolean;importedNumber?:string|null;lastNumber?:string|null;paused?:string[];
};
type Inspection={pending:true}|{failed:true}|{configured:boolean;retail:boolean;vat:number;warehouses:number};
type Checkout=Omit<Submission,'packages'|'activeDiscounts'|'archiveService'>&{snapshot:Snapshot;current():boolean};


const database:import('./v2Database.cts').Module=require('./v2Database.cts');
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const registrationSms=require('./registrationSms.cts');
const orderWriter:import('./v2Orders.cts').Module=require('./v2Orders.cts');
const receipts:import('./v2Receipts.cts').Module=require('./v2Receipts.cts');
const {forCheckout}:{forCheckout(snapshot:Snapshot):CheckoutPack[]}=require('./catalog.cts');
const {paymentPage}:import('./v2PaymentPage.cts').Module=require('./v2PaymentPage.cts');
const batchLimit=4,cycleBudget=18000,denialBackoff=300000;

// Use only the independent settings. Never infer permission to send from
// the existence of a working URL, an imported account, or a previous job.
function onecSettings(env:Env){
  return {...env,V2_ONEC_ODATA_URL:env.V2_ONEC_ODATA_URL||env.SHADOW_ONEC_URL,
    V2_ONEC_USER:env.V2_ONEC_USER||env.SHADOW_ONEC_USER,
    V2_ONEC_PASSWORD:env.V2_ONEC_PASSWORD||env.SHADOW_ONEC_PASSWORD,
    V2_ONEC_PICKUP_WAREHOUSES:env.V2_ONEC_PICKUP_WAREHOUSES||env.SHADOW_PICKUP_WAREHOUSES,
    V2_ONEC_VAT_RATES:env.V2_ONEC_VAT_RATES||env.SHADOW_VAT_RATES};
}

async function create(env:Env,{archiveService,store,addressSync,smsRequest,connect=work=>database.connect(env,work),
  onecApi=require('./v2Onec.cts'),bankApi=require('./v2Bank.cts'),timers=globalThis}:Options={}){
  if(database.mode(env)!=='v2')throw Error('V2_CONFIG');
  // The V2-only service can run indefinitely on its own DB before cutover.
  // Neither copied credentials nor a restart are an instruction to send.
  const dispatch=env.V2_ORDER_MODE==='live'&&env.V2_PREVIOUS_EXCHANGE==='stopped'&&
    /^KM-\d{6,10}$/.test(env.V2_FINAL_KM||'')&&env.RAILWAY_PUBLIC_DOMAIN===railwayHost&&
    (!env.V2_PUBLIC_HOST||production(env));
  // Observe denials without wrapping the bank's transport. Its certificate
  // verification depends on the original fetch identity.
  let last:Health={enabled:false},stopped=false,task:Promise<void>|undefined,timer:NodeJS.Timeout|undefined;
  const pause={onec:0,bank:0};
  const denied=(target:Target)=>()=>{pause[target]=Date.now()+denialBackoff;last.enabled=false};
  const onec=dispatch&&onecApi.create(env.V2_ONEC_CREDENTIALS==='local'?onecSettings(env):env,
    {onDenied:denied('onec')});
  const bank=dispatch&&onec&&bankApi.create(env,{transport:fetch,onDenied:denied('bank'),verify:(db,o)=>onec.verify(db,o),changes:onec});
  const configured=!!(onec&&onec.ready&&bank&&bank.ready);
  let inspection:Inspection|undefined;
  async function report(db:Db){
    const status=await ledger.status(db);
    const {rows:[counts]}=await db.query<Counts>(`SELECT (SELECT count(*)::int FROM v2.orders) AS orders,
      count(*)::int AS jobs,
      count(*) FILTER(WHERE state='review')::int AS review,
      count(*) FILTER(WHERE state='held' AND reason='awaiting_reconciliation')::int AS awaiting,
      count(*) FILTER(WHERE state='processing' AND target='bank' AND attempts=1)::int AS polling,
      count(*) FILTER(WHERE attempts>1)::int AS repeated,
      count(*) FILTER(WHERE target='onec' AND state='done')::int AS onec_done,
      count(*) FILTER(WHERE target='onec' AND state IN ('queued','processing'))::int AS onec_pending,
      count(*) FILTER(WHERE target='onec' AND state='held' AND reason='delivery_review')::int AS onec_delivery,
      count(*) FILTER(WHERE target='onec' AND (state='review' OR
        state='held' AND reason IS DISTINCT FROM 'delivery_review'
          AND reason IS DISTINCT FROM 'manager_confirmation'))::int AS onec_review,
      count(*) FILTER(WHERE target='onec' AND state='held' AND reason='manager_confirmation')::int AS manager_confirmation,
      greatest(0,extract(epoch FROM now()-min(created_at) FILTER(WHERE state IN ('held','queued','processing'))))::int AS oldest_seconds,
      (SELECT count(*)::int FROM v2.bank_payments) AS payments,
      (SELECT count(*)::int FROM v2.onec_documents) AS documents FROM v2.queue`);
    last={settings:env.V2_SETTINGS,prepared:env.V2_ORDER_MODE==='prepared',enabled:configured&&status.enabled&&env.V2_FINAL_KM===status.importedNumber,
      confirmed:status.activated,configured,consistent:status.consistent,importedNumber:status.importedNumber,
      lastNumber:status.lastNumber,...counts,
      paused:(Object.keys(pause) as Target[]).filter(name=>pause[name]>Date.now())};
    if(last.paused?.length)last.enabled=false;
  }
  await connect(async db=>{
    await ledger.transaction(db,async()=>{
      await onecApi.install(db);
      await bankApi.install(db);
      await require('./staffPaymentSms.cts').install(db);
      await ledger.installChanges(db);
      await require('./staffRecords.cts').install(db);
      await registrationSms.prune(db);
    });
    await report(db);
    if(last.confirmed){
      await require('./priceOrders.cts').reconcile(db,store);
      if(store?.summary)await require('./savedCart.mts').reconcile(db,store);
    }
  });
  async function cycle(){
    if(!configured||!onec||!bank||stopped)return;
    await connect(async db=>{
      const before=await ledger.status(db);
      if(!before.consistent||before.importedNumber!==env.V2_FINAL_KM){
        last.enabled=false;return;
      }
      // One lease at a time, never preclaim a batch. Reserve the first bank
      // slot for a due reconciliation, including when 1C is unavailable.
      // A slow call may finish after the deadline but cannot start another.
      const until=Date.now()+cycleBudget;
      const can=(target:Target)=>!stopped&&Date.now()<until&&Date.now()>=pause[target];
      let payments=0,moreBank=true;
      if(before.activated&&can('bank')){
        const {state}=await bank.pollDue(db);
        if(state!=='idle')payments++;
        moreBank=['idle','paid','pending'].includes(state);
      }
      if(stopped)return;
      let send=false;
      if(can('onec')&&can('bank')&&await onec.heartbeat(db)){
        await ledger.heartbeat(db,'bank',bank.ready);
        const state=await ledger.status(db);
        if(state.ready&&state.consistent&&state.importedNumber===env.V2_FINAL_KM&&!stopped){
          if(!state.activated)await ledger.activate(db,{confirmedStopped:true,finalNumber:env.V2_FINAL_KM});
          send=true;
        }
      }
      if(!send)last.enabled=false;
      let moreOrders=send;
      for(let round=0;round<batchLimit&&!stopped;round++){
        if(moreOrders&&can('onec')&&can('bank')){
          const result=await onec.runOnce(db);
          moreOrders=result.state==='done';
          if(result.state==='unavailable')send=false;
        }else moreOrders=false;
        if(moreBank&&payments<batchLimit&&can('bank')&&(send||before.activated)){
          const result=send&&can('onec')?await bank.tick(db):await bank.pollDue(db);
          payments++;
          moreBank=['paid','pending'].includes(result.state);
        }else moreBank=false;
        if(!moreOrders&&!moreBank)break;
      }
      for(const target of ['onec','bank'] as const)if(pause[target]>Date.now())await ledger.heartbeat(db,target,false);
      await report(db);
      if(!send)last.enabled=false;
    });
  }
  function start(){
    if(!dispatch&&env.V2_ORDER_MODE==='prepared'){
      inspection={pending:true};
      task=onecApi.inspect({...onecSettings(env),V2_ONEC_ENABLED:'0'})
        .then(result=>{inspection=result}).catch(()=>{inspection={failed:true}});
      return ()=>task;
    }
    let previous='';
    function reportExchange(){
      if(!dispatch)return;
      // Log only aggregate state, after the same heartbeat that controls submit().
      const {enabled,confirmed,consistent,configured,onec_done,onec_pending,onec_delivery,onec_review}=last;
      const state=JSON.stringify({enabled,confirmed,consistent,configured,onec_done,onec_pending,onec_delivery,onec_review,
        manager_confirmation:last.manager_confirmation});
      if(state!==previous)console.log('V2 exchange status '+state);
      previous=state;
    }
    if(!configured){reportExchange();return ()=>{}}
    function loop(){
      task=cycle().catch(()=>{
        last={...last,enabled:false};
        console.error('V2 exchange requires review');
      }).finally(()=>{reportExchange();if(!stopped)timer=timers.setTimeout(loop,20000)});
    }
    if(!task&&!stopped)loop();
    return ()=>{stopped=true;timers.clearTimeout(timer);return task};
  }
  async function submit({snapshot,...ctx}:Checkout){
    // An incomplete quote belongs to the authenticated buyer's order history.
    // It cannot enter the KM counter, bank or dispatch queue before cutover.
    if(ctx.channel==='shop'&&ctx.record?.items?.some(l=>l.unpriced&&l.unit==null)){
      const auth=await connect(db=>ledger.transaction(db,()=>orderWriter.authorize(db,ctx,env)));
      if(!ctx.current()||!last.enabled&&!require('./orderChanges.cts').prepared({health:()=>last}))
        throw Object.assign(Error('Проверьте условия оформления заказа.'),{public:true});
      return require('./priceOrders.cts').save(store,{...auth,key:ctx.key,record:ctx.record,live:last.enabled});
    }
    if(!last.enabled)throw Object.assign(Error('Приём заказов ещё не открыт. Состав и выбранные товары сохранены в форме.'),{public:true});
    const saved=await connect(db=>orderWriter.submit(db,{...ctx,archiveService,packages:forCheckout(snapshot),
      activeDiscounts:()=>require('./discountPrice.mts').active(store)},env));
    if(ctx.channel==='desk'&&ctx.record.details.method==='delivery'&&!ctx.record.details.recipientOther)
      await addressSync?.committed(saved.id);
    return {...saved,path:'/v2/orders/'+ctx.key};
  }
  const staffHistory=(scope:Scope,index:Index)=>scope&&index?connect(db=>receipts.staffHistory(db,scope,index,env)):Promise.resolve(index);
  const buyerHistory=(scope:Scope,index:Index)=>scope&&index?connect(db=>receipts.buyerHistory(db,scope,index,env)):Promise.resolve(index);
  const receipt=(scope:Scope,key:string,token:string,nonce:string,ctx:ReceiptContext)=>connect(db=>receipts.receipt(db,scope,key,env,token,last.enabled&&bank?bank:null,nonce,last.enabled,ctx));
  const changes:import('./v2Changes.cts').Module=require('./v2Changes.cts');
  const loadChange=(scope:Scope,key:string,editing=false)=>connect(async db=>{
    const model=await changes.load(db,scope,key,env,last.enabled);
    if(!editing||!model?.linked)return model;
    const cleared=last.enabled&&onec&&await onec.canEdit(db,model.orderId);
    if(!cleared)return {...model,canEdit:false,block:'warehouse'};
    // The call above is outside a transaction. Re-check ownership and the
    // latest document, including a simultaneous edit by a second manager.
    return changes.load(db,scope,key,env,last.enabled);
  });
  async function saveChange({snapshot,...ctx}:Change&{snapshot?:Snapshot}){
    if(!last.enabled)throw Object.assign(Error('Приём изменений временно остановлен.'),{public:true});
    if(!ctx.payment){
      const model=await loadChange(ctx.session,ctx.key,true);
      if(model?.linked&&!model.canEdit)throw Object.assign(
        Error('Изменение недоступно. Сначала склад должен распровести свои расходные ордера.'),{public:true});
    }
    const saved=await connect(db=>changes.save(db,{...ctx,archiveService,
      ...(snapshot&&{packages:forCheckout(snapshot)})},env));
    if(ctx.record?.details.method==='delivery'&&!ctx.record.details.recipientOther)
      await addressSync?.committed(saved.id);
    return saved;
  }
  const payment=(ctx:PaymentRequest)=>last.enabled&&bank?paymentPage(ctx,connect,bank):ctx.send(404);
  const confirm=(input:import('./v2Confirmation.cts').Confirmation)=>last.enabled?
    connect(db=>(require('./v2Confirmation.cts') as import('./v2Confirmation.cts').Module).confirm(db,input,env)):
    'Обмен временно недоступен. Заказ ожидает подтверждения.';
  const sms=registrationSms.create({connect,env,request:smsRequest});
  const intake=require('./clientIntake.cts').create({connect,env,archiveService,sms});
  const tasks=require('./staffTasks.cts').create({connect,env,archiveService,store});
  const smsAccess=sms.enabled&&require('./smsAccess.cts').create({connect,env,archiveService,sms});
  const employees=require('./staffAdmin.cts').create({connect,env,store,archiveService});
  const legacyInstructions=(scope:Scope,row:import('./serverTypes.cts').Row,entry?:import('./serverTypes.cts').Row,paymentOnly=false)=>
    (require('./legacyInstructions.cts') as import('./legacyInstructions.cts').Module).allowed({scope,row,entry,connect,env,paymentOnly});
  const actions:import('./staffPayments.cts').Module=require('./staffPayments.cts');
  const legacyPayment=(scope:Scope,row:import('./serverTypes.cts').Row,entry:import('./serverTypes.cts').Row)=>
    last.enabled&&bank&&bank.ready&&production(env)&&require('./legacyBank.mts').closedAttempt(row,entry.total)?
      legacyInstructions(scope,row,entry,true).then(async allowed=>{
        if(allowed&&bank)await require('./legacyBank.mts').inspectClosed(row,entry.total,bank);
        return undefined;
      }).catch(()=>undefined):
    last.enabled&&bank&&env.LL_PAYMENT_BRIDGE?
      connect(db=>require('./legacySettlement.cts').context(db,env,scope,row,entry)).catch(()=>undefined):undefined;
  const legacyBuyerPayment=(scope:Scope,entry:import('./serverTypes.cts').Row)=>
    last.enabled&&bank&&bank.ready&&production(env)&&env.LL_PAYMENT_BRIDGE?
      (require('./legacySettlement.cts') as import('./legacySettlement.cts').Module)
        .customer(connect,env,scope,entry).catch(()=>undefined):undefined;
  const staffPayment=(input:Parameters<typeof actions.act>[3])=>last.enabled&&bank?
    connect(db=>actions.act(db,env,bank,input,smsRequest)):undefined;
  const watchPayments=(history:import('./serverTypes.cts').HistoryService)=>
    configured&&production(env)&&env.LL_PAYMENT_BRIDGE?
      require('./legacySettlement.cts').watch(history,env,connect):undefined;
  const prepareBuyers=dispatch&&production(env)&&last.confirmed?
    (history:import('./serverTypes.cts').HistoryService,status:()=>Record<string,unknown>)=>
      (require('./deskAccounts.mts') as typeof import('./deskAccounts.mts')).start(connect,history,status):undefined;
  return {intake,sms,smsAccess,tasks,employees,staffPayment,legacyPayment,legacyBuyerPayment,watchPayments,addressSync,prepareBuyers,start,health:()=>({...last,inspection}),submit,confirm,staffHistory,buyerHistory,receipt,payment,loadChange,saveChange,legacyInstructions};
}
const api={create};
export type Module=typeof api;
module.exports=api;
