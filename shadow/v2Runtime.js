'use strict';

const database=require('./v2Database');
const ledger=require('./v2Ledger');
const registrationSms=require('./registrationSms');
const orderWriter=require('./v2Orders');
const receipts=require('./v2Receipts');
const {forCheckout}=require('./catalog');
const {paymentPage}=require('./v2PaymentPage');
const batchLimit=4,cycleBudget=18000,denialBackoff=300000;

// Use only the independent settings. Never infer permission to send from
// the existence of a working URL, an imported account, or a previous job.
function onecSettings(env){
  return {...env,V2_ONEC_ODATA_URL:env.V2_ONEC_ODATA_URL||env.SHADOW_ONEC_URL,
    V2_ONEC_USER:env.V2_ONEC_USER||env.SHADOW_ONEC_USER,
    V2_ONEC_PASSWORD:env.V2_ONEC_PASSWORD||env.SHADOW_ONEC_PASSWORD,
    V2_ONEC_PICKUP_WAREHOUSES:env.V2_ONEC_PICKUP_WAREHOUSES||env.SHADOW_PICKUP_WAREHOUSES,
    V2_ONEC_VAT_RATES:env.V2_ONEC_VAT_RATES||env.SHADOW_VAT_RATES};
}

async function create(env,{archiveService,store,smsRequest,connect=work=>database.connect(env,work),
  onecApi=require('./v2Onec'),bankApi=require('./v2Bank'),timers=globalThis}={}){
  if(database.mode(env)!=='v2')throw Error('V2_CONFIG');
  // The V2-only service can run indefinitely on its own DB before cutover.
  // Neither copied credentials nor a restart are an instruction to send.
  const dispatch=env.V2_ORDER_MODE==='live'&&env.V2_PREVIOUS_EXCHANGE==='stopped'&&
    /^KM-\d{6,10}$/.test(env.V2_FINAL_KM||'')&&env.RAILWAY_PUBLIC_DOMAIN==='ll-shadow-production.up.railway.app';
  // Observe denials without wrapping the bank's transport. Its certificate
  // verification depends on the original fetch identity.
  let last={enabled:false},stopped=false,task,timer;
  const pause={onec:0,bank:0};
  const denied=target=>()=>{pause[target]=Date.now()+denialBackoff;last.enabled=false};
  const onec=dispatch&&onecApi.create(env.V2_ONEC_CREDENTIALS==='local'?onecSettings(env):env,
    {onDenied:denied('onec')});
  const bank=dispatch&&bankApi.create(env,{transport:fetch,onDenied:denied('bank'),verify:(db,o)=>onec.verify(db,o)});
  const configured=!!(dispatch&&onec.ready&&bank.ready);
  let inspection;
  async function report(db){
    const status=await ledger.status(db);
    const {rows:[counts]}=await db.query(`SELECT (SELECT count(*)::int FROM v2.orders) AS orders,
      count(*)::int AS jobs,
      count(*) FILTER(WHERE state='review')::int AS review,
      count(*) FILTER(WHERE state='held' AND reason='awaiting_reconciliation')::int AS awaiting,
      count(*) FILTER(WHERE state='processing' AND target='bank' AND attempts=1)::int AS polling,
      count(*) FILTER(WHERE attempts>1)::int AS repeated,
      greatest(0,extract(epoch FROM now()-min(created_at) FILTER(WHERE state IN ('held','queued','processing'))))::int AS oldest_seconds,
      (SELECT count(*)::int FROM v2.bank_payments) AS payments,
      (SELECT count(*)::int FROM v2.onec_documents) AS documents FROM v2.queue`);
    last={settings:env.V2_SETTINGS,prepared:env.V2_ORDER_MODE==='prepared',enabled:configured&&status.enabled&&env.V2_FINAL_KM===status.importedNumber,
      confirmed:status.activated,configured,consistent:status.consistent,importedNumber:status.importedNumber,
      lastNumber:status.lastNumber,...counts,
      paused:Object.keys(pause).filter(name=>pause[name]>Date.now())};
    if(last.paused.length)last.enabled=false;
  }
  await connect(async db=>{
    await ledger.transaction(db,async()=>{
      await onecApi.install(db);
      await bankApi.install(db);
      await ledger.installChanges(db);
      await require('./staffRecords').install(db);
      await registrationSms.prune(db);
    });
    await report(db);
    if(last.confirmed){
      await require('./priceOrders').reconcile(db,store);
      if(store?.summary)await require('./savedCart.mts').reconcile(db,store);
    }
  });
  async function cycle(){
    if(!configured||stopped)return;
    await connect(async db=>{
      const before=await ledger.status(db);
      if(!before.consistent||before.importedNumber!==env.V2_FINAL_KM){
        last.enabled=false;return;
      }
      // One lease at a time, never preclaim a batch. Reserve the first bank
      // slot for a due reconciliation, including when 1C is unavailable.
      // A slow call may finish after the deadline but cannot start another.
      const until=Date.now()+cycleBudget;
      const can=target=>!stopped&&Date.now()<until&&Date.now()>=pause[target];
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
      for(const target of ['onec','bank'])if(pause[target]>Date.now())await ledger.heartbeat(db,target,false);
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
    if(!configured)return ()=>{};
    function loop(){
      task=cycle().catch(()=>{
        last={...last,enabled:false};
        console.error('V2 exchange requires review');
      }).finally(()=>{if(!stopped)timer=timers.setTimeout(loop,20000)});
    }
    if(!task&&!stopped)loop();
    return ()=>{stopped=true;timers.clearTimeout(timer);return task};
  }
  async function submit({snapshot,...ctx}){
    // An incomplete quote belongs to the authenticated buyer's order history.
    // It cannot enter the KM counter, bank or dispatch queue before cutover.
    if(ctx.channel==='shop'&&ctx.record?.items?.some(l=>l.unpriced&&l.unit==null)){
      const auth=await connect(db=>ledger.transaction(db,()=>orderWriter.authorize(db,ctx,env)));
      if(!ctx.current()||!last.enabled&&!require('./orderChanges').prepared({health:()=>last}))
        throw Object.assign(Error('Проверьте условия оформления заказа.'),{public:true});
      return require('./priceOrders').save(store,{...auth,key:ctx.key,record:ctx.record,live:last.enabled});
    }
    if(!last.enabled)throw Object.assign(Error('Приём заказов ещё не открыт. Состав и выбранные товары сохранены в форме.'),{public:true});
    const saved=await connect(db=>orderWriter.submit(db,{...ctx,archiveService,packages:forCheckout(snapshot),
      activeDiscounts:()=>require('./discountPrice.mts').active(store)},env));
    return {...saved,path:'/v2/orders/'+ctx.key};
  }
  const staffHistory=(scope,index)=>scope&&index?connect(db=>receipts.staffHistory(db,scope,index,env)):Promise.resolve(index);
  const buyerHistory=(scope,index)=>scope&&index?connect(db=>receipts.buyerHistory(db,scope,index,env)):Promise.resolve(index);
  const receipt=(scope,key,token,nonce,ctx)=>connect(db=>receipts.receipt(db,scope,key,env,token,last.enabled?bank:null,nonce,last.enabled,ctx));
  const changes=require('./v2Changes');
  const loadChange=(scope,key)=>connect(db=>changes.load(db,scope,key,env,last.enabled));
  async function saveChange({snapshot,...ctx}){
    if(!last.enabled)throw Object.assign(Error('Приём изменений временно остановлен.'),{public:true});
    return connect(db=>changes.save(db,{...ctx,archiveService,
      ...(snapshot&&{packages:forCheckout(snapshot)})},env));
  }
  const payment=ctx=>last.enabled?paymentPage(ctx,connect,bank):ctx.send(404);
  const sms=registrationSms.create({connect,env,request:smsRequest});
  const intake=require('./clientIntake').create({connect,env,archiveService,sms});
  const tasks=require('./staffTasks').create({connect,env,archiveService,store});
  const smsAccess=sms.enabled&&require('./smsAccess').create({connect,env,archiveService,sms});
  const employees=require('./staffAdmin').create({connect,env,store,archiveService});
  return {intake,sms,smsAccess,tasks,employees,start,health:()=>({...last,inspection}),submit,staffHistory,buyerHistory,receipt,payment,loadChange,saveChange};
}
module.exports={create};
