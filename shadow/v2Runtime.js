'use strict';

const database=require('./v2Database');
const ledger=require('./v2Ledger');
const registrationSms=require('./registrationSms');
const orderWriter=require('./v2Orders');
const receipts=require('./v2Receipts');
const {forCheckout}=require('./catalog');
const {paymentPage}=require('./v2PaymentPage');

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
  onecApi=require('./v2Onec'),bankApi=require('./v2Bank')}={}){
  if(database.mode(env)!=='v2')throw Error('V2_CONFIG');
  // The V2-only service can run indefinitely on its own DB before cutover.
  // Neither copied credentials nor a restart are an instruction to send.
  const dispatch=env.V2_ORDER_MODE==='live'&&env.V2_PREVIOUS_EXCHANGE==='stopped'&&
    /^KM-\d{6,10}$/.test(env.V2_FINAL_KM||'')&&env.RAILWAY_PUBLIC_DOMAIN==='ll-shadow-production.up.railway.app';
  const onec=dispatch&&onecApi.create(env.V2_ONEC_CREDENTIALS==='local'?onecSettings(env):env);
  const bank=dispatch&&bankApi.create(env,{transport:fetch,verify:(db,o)=>onec.verify(db,o)});
  const configured=!!(dispatch&&onec.ready&&bank.ready);
  let last={enabled:false},stopped=false,task,timer;
  let inspection;
  async function report(db){
    const status=await ledger.status(db);
    const {rows:[counts]}=await db.query(`SELECT (SELECT count(*)::int FROM v2.orders) AS orders,
      (SELECT count(*)::int FROM v2.queue) AS jobs,
      (SELECT count(*)::int FROM v2.bank_payments) AS payments,
      (SELECT count(*)::int FROM v2.onec_documents) AS documents`);
    last={settings:env.V2_SETTINGS,prepared:env.V2_ORDER_MODE==='prepared',enabled:configured&&status.enabled&&env.V2_FINAL_KM===status.importedNumber,
      confirmed:status.activated,configured,consistent:status.consistent,importedNumber:status.importedNumber,
      lastNumber:status.lastNumber,...counts};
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
  });
  async function cycle(){
    if(!configured||stopped)return;
    await connect(async db=>{
      const before=await ledger.status(db);
      if(!before.consistent||before.importedNumber!==env.V2_FINAL_KM){
        last.enabled=false;return;
      }
      if(!await onec.heartbeat(db)){last.enabled=false;return}
      await ledger.heartbeat(db,'bank',bank.ready);
      const state=await ledger.status(db);
      if(!state.ready||stopped){last.enabled=false;return}
      if(!state.activated)await ledger.activate(db,{confirmedStopped:true,finalNumber:env.V2_FINAL_KM});
      await report(db);
    });
    if(!last.enabled||stopped)return;
    await connect(db=>onec.runOnce(db));
    if(!stopped)await connect(db=>bank.tick(db));
    await connect(report);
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
      }).finally(()=>{if(!stopped)timer=setTimeout(loop,20000)});
    }
    loop();
    return ()=>{stopped=true;clearTimeout(timer);return task};
  }
  async function submit({snapshot,...ctx}){
    // An incomplete quote belongs to the authenticated buyer's order history.
    // It cannot enter the KM counter, bank or dispatch queue before cutover.
    if(ctx.channel==='shop'&&ctx.record?.items?.some(l=>l.unpriced&&l.unit==null)){
      const auth=await connect(db=>ledger.transaction(db,()=>orderWriter.authorize(db,ctx,env)));
      if(!ctx.current()||!require('./orderChanges').prepared({health:()=>last}))
        throw Object.assign(Error('Проверьте условия оформления заказа.'),{public:true});
      return require('./priceOrders').save(store,{...auth,key:ctx.key,record:ctx.record});
    }
    if(!last.enabled)throw Object.assign(Error('Приём заказов ещё не открыт. Состав и выбранные товары сохранены в форме.'),{public:true});
    const saved=await connect(db=>orderWriter.submit(db,{...ctx,archiveService,packages:forCheckout(snapshot),
      activeDiscounts:()=>require('./discountPrice').active(store)},env));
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
