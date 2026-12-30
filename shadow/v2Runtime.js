'use strict';

const database=require('./v2Database');
const ledger=require('./v2Ledger');
const orderWriter=require('./v2Orders');
const receipts=require('./v2Receipts');
const {forCheckout}=require('./catalog');
const {html,rub,favicon}=require('./view').helpers;

// Use only the independent settings. Never infer permission to send from
// the existence of a working URL, an imported account, or a previous job.
function onecSettings(env){
  return {...env,V2_ONEC_ODATA_URL:env.V2_ONEC_ODATA_URL||env.SHADOW_ONEC_URL,
    V2_ONEC_USER:env.V2_ONEC_USER||env.SHADOW_ONEC_USER,
    V2_ONEC_PASSWORD:env.V2_ONEC_PASSWORD||env.SHADOW_ONEC_PASSWORD,
    V2_ONEC_PICKUP_WAREHOUSES:env.V2_ONEC_PICKUP_WAREHOUSES||env.SHADOW_PICKUP_WAREHOUSES,
    V2_ONEC_VAT_RATES:env.V2_ONEC_VAT_RATES||env.SHADOW_VAT_RATES};
}

// Bank callbacks carry no authority to mark an order as paid. The worker
// always fetches the actual status from Sber before accepting payment.
function payPage(result){
  const messages={pending:'Оплата заказа',paid:'Заказ оплачен',expired:'Срок оплаты истёк',
    review:'Сумма уточняется',checking:'Проверяем оплату'};
  const title=messages[result.state]||messages.checking;
  return html`<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
    <link rel="stylesheet" href="/style.css"><title>${title} · ЛигаЛап</title>${favicon}</head>
    <body class="ll-page"><main class="wrap"><section class="panel login"><h1>${title}</h1>
    <p>Заказ ${result.number}</p><strong>${rub(result.amount)}</strong>
    ${result.state==='pending'&&result.formUrl&&html`<p><a class="primary" rel="noreferrer" href="${result.formUrl}">Оплатить в Сбере</a></p>`}
    ${result.state==='checking'&&html`<p>Обновите страницу через минуту. Повторно оплачивать заказ не нужно.</p>`}
    <p><a href="/account">В кабинет</a></p></section></main></body></html>`.content;
}

async function create(env,{connect=work=>database.connect(env,work),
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
    last={settings:env.V2_SETTINGS,enabled:configured&&status.enabled&&env.V2_FINAL_KM===status.importedNumber,
      confirmed:status.activated,configured,consistent:status.consistent,importedNumber:status.importedNumber,
      lastNumber:status.lastNumber,...counts};
  }
  await connect(async db=>{
    await ledger.transaction(db,async()=>{
      await onecApi.install(db);
      await bankApi.install(db);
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
    if(!last.enabled)throw Object.assign(Error('Приём заказов ещё не открыт. Состав и выбранные товары сохранены в форме.'),{public:true});
    const saved=await connect(db=>orderWriter.submit(db,{...ctx,packages:forCheckout(snapshot)},env));
    return {...saved,path:'/v2/orders/'+ctx.key};
  }
  const recent=scope=>connect(async db=>receipts.recentBlock(await receipts.recent(db,scope,env)));
  const receipt=(scope,key,token)=>connect(db=>receipts.receipt(db,scope,key,env,token,last.enabled?bank:null));
  async function payment({req,path,post,send}){
    const match=path.match(/^\/v2\/(pay|sber)\/([A-Za-z0-9_-]{43})(?:\?[^#]{0,512})?$/);
    if(!last.enabled||!match||post!==(match[1]==='sber'))return send(404);
    if(post){
      let length=0;
      for await(const chunk of req){length+=chunk.length;if(length>32768)return send(413)}
      const ok=await connect(db=>bank.callback(db,match[2]));
      return send(ok?200:404,ok?'OK':'','text/plain');
    }
    const result=await connect(db=>bank.open(db,match[2]));
    return result?send(200,payPage(result)):send(404);
  }
  return {start,health:()=>({...last,inspection}),submit,recent,receipt,payment};
}
module.exports={create};
