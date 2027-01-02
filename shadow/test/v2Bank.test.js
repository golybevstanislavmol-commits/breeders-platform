'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const ledger=require('../v2Ledger.cts');
const {create,install}=require('../v2Bank.cts');
const root='https://ll-shadow-production.up.railway.app';
const env={V2_SBER_ENABLED:'1',V2_SBER_USERNAME:'test-terminal-v2',V2_SBER_PASSWORD:'secret-pass',
  V2_SBER_SECRET:randomUUID(),SBER_PROD_USERNAME:'wrong',SBER_PROD_PASSWORD:'wrong',
  PUBLIC_URL:'https://wrong.invalid',SESSION_SECRET:'legacy'};
const path='https://epay.sberbank.ru/ecomm/gw/partner/api/v1/';
const form=id=>'https://epay.sberbank.ru/pp/pay_ru?orderId='+id;
const last=url=>url.split('/').at(-1);
test('Без отдельных настроек V2, сверки и явного транспорта регистрация выключена',async()=>{
  const options={verify:assert.fail,transport:assert.fail};
  for(const key of ['V2_SBER_ENABLED','V2_SBER_USERNAME','V2_SBER_PASSWORD','V2_SBER_SECRET']){
    const bank=create({...env,[key]:undefined},options);
    assert.equal(bank.ready,false);
    assert.deepEqual(await bank.tick(),{state:'disabled'});
    assert.equal(await bank.open(null,'a'.repeat(43)),null);
    assert.equal(await bank.callback(null,'a'.repeat(43)),false);
    assert.equal(await bank.link(null,100),null);
  }
  assert.equal(create(env).ready,false);
  assert.equal(create(env,{verify:assert.fail}).ready,false);
  assert.equal(create(env,{transport:assert.fail}).ready,false);
});

async function localDatabase(){
  if(process.env.NODE_ENV!=='test'||!process.env.TEST_DATABASE_URL)return PGlite.create('memory://');
  const {Client}=require('pg'),url=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(url.protocol==='postgres:'&&url.hostname==='127.0.0.1'&&url.pathname==='/postgres'&&!url.search&&!url.hash);
  const owner=new Client({connectionString:url.href});
  await owner.connect();
  const name='ll_v2_bank_'+randomUUID().replaceAll('-','');
  await owner.query('CREATE DATABASE '+name);
  url.pathname='/'+name;
  const db=new Client({connectionString:url.href});
  await db.connect();
  return {exec:sql=>db.query(sql),query:(sql,args)=>db.query(sql,args),close:async()=>{
    await db.end();await owner.query('DROP DATABASE '+name);await owner.end();
  }};
}
test('Независимая оплата V2 и восстановление без повторной регистрации',async t=>{
  const engine=await localDatabase();
  t.after(()=>engine.close());
  let tx=false,crash=false;
  const db={query:async(sql,args)=>{
    assert.doesNotMatch(sql,/public\.|\b(?:INSERT INTO|UPDATE|FROM|JOIN)\s+(?:orders|ut_orders|order_payment_\w+)/i);
    if(sql.startsWith('BEGIN '))tx=true;
    if(sql==='COMMIT'||sql==='ROLLBACK')tx=false;
    if(crash&&sql.includes('UPDATE v2.bank_payments'))throw Error('test_crash');
    if(sql.includes('CREATE TABLE'))return engine.exec(sql);
    return engine.query(sql,args);
  }};
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const row=id=>one('SELECT * FROM v2.bank_payments WHERE order_id=$1',[id]);
  const job=id=>one("SELECT * FROM v2.queue WHERE target='bank' AND order_id=$1",[id]);
  const due=id=>db.query("UPDATE v2.queue SET due_at=now() WHERE target='bank' AND order_id=$1",[id]);
  await engine.exec('CREATE SCHEMA v2');
  await ledger.install(db);await install(db);await install(db);
  const orders=new Map(),calls=[],checks=[];
  const insert=async(id,replace={},onec='done')=>{
    const km=ledger.number(id),ref=randomUUID();
    const d={version:2,payment:'online',kind:'owner',method:'pickup',feeCents:0,buyerName:'private',...replace};
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
      acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents)
      VALUES($1,$2,$3,$4,'shop',9,'owner',false,9,'owner','[{"id":1,"unit":5015,"qty":2}]',$5,10030,0,10030)`,
      [id,km,randomUUID(),'a'.repeat(64),JSON.stringify(d)]);
    await db.query(`INSERT INTO v2.queue(order_id,target,job_key,state,reason)
      VALUES($1,'bank',$2,'held','awaiting_reconciliation'),($1,'onec',$3,$4,NULL)`,[id,'bank/'+km,'onec/'+km,onec]);
    const doc={external:km,ref,number:'00УТ-'+id,version:'A',posted:true,covered:true,currency:'643',
      total:10030,paid:1000,due:9030,invoice:{ref:randomUUID(),posted:true,total:10030,version:'invoice-A'}};
    orders.set(id,doc);return doc;
  };
  let patch={},registerReply,reply={},bankId=randomUUID(),failVerify=false;
  const verify=async(client,order)=>{
    assert.equal(client,db);assert.equal(tx,false);
    checks.push(order.id);
    if(failVerify)throw Error('private exception');
    return {...orders.get(order.id),checkedAt:new Date(),...patch};
  };
  const transport=async(url,options)=>{
    assert.equal(tx,false);
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    const {userName,password,...body}=JSON.parse(options.body);
    assert.equal(userName,env.V2_SBER_USERNAME);
    assert.equal(password,env.V2_SBER_PASSWORD);
    assert.ok(!JSON.stringify(body).includes('private'));
    const register=url===path+'register.do';
    if(!register)assert.equal(url,path+'getOrderStatusExtended.do');
    calls.push({register,...body});
    if(body.orderId){
      const old=await one('SELECT * FROM v2.bank_retired WHERE bank_id=$1 AND captured',[body.orderId]);
      if(old)return {ok:true,status:200,json:async()=>({errorCode:'0',orderStatus:2,actionCode:0,orderId:body.orderId,
        orderNumber:old.bank_number,amount:Number(old.amount_cents),currency:'643',
        paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:Number(old.amount_cents),refundedAmount:0}})};
    }
    const payment=await one('SELECT * FROM v2.bank_payments WHERE bank_number=$1 OR bank_id=$2',
      [body.orderNumber||null,body.orderId||null]);
    assert.ok(payment,'Attempt must already be committed');
    const result=register?(registerReply?await registerReply():{orderId:bankId,formUrl:form(bankId)}):
      {orderStatus:0,orderId:body.orderId||bankId,orderNumber:payment.bank_number,amount:Number(payment.amount_cents),currency:'643',...reply};
    return {ok:true,status:200,json:async()=>({errorCode:'0',...result})};
  };
  const registrations=()=>calls.filter(c=>c.register);
  const bank=create(env,{transport,verify});
  await t.test('Нет работы до переключения, для старых, пробных, офлайн и несверенных заказов',async()=>{
    await insert(98);
    assert.equal((await bank.tick(db)).state,'idle');
    await db.query('UPDATE v2.order_cutover SET confirmed_at=now(),imported_through=100,last_id=150');
    await insert(99);await insert(101,{trial:true});await insert(102,{payment:'qr_cash'});await insert(103,{},'queued');
    assert.equal((await bank.tick(db)).state,'idle');
    assert.equal(checks.length,0);
    assert.equal(calls.length,0);
  });
  const doc=await insert(104,{buyer_phone:'+79000001234',recipientPhone:'+79000005678'});
  await t.test('До получения свежего документа 1С и подтверждения остатка запуск невозможен',async()=>{
    await ledger.heartbeat(db,'bank',true);
    assert.equal((await bank.tick(db)).state,'idle');
    await ledger.heartbeat(db,'onec',true);
    assert.equal((await bank.pollDue(db)).state,'idle');
    assert.equal(checks.length,0);
    for(const changes of [{external:'KM-000001'},{covered:false},{posted:false},{closed:true},{deleted:true},
      {version:''},{ref:'invalid'},{checkedAt:new Date(0)},{currency:'USD'},{total:10100},{paid:-1},
      {paid:10031,due:0},{due:9031},{invoice:{...doc.invoice,posted:false}},{invoice:{...doc.invoice,total:9030}}]){
      patch=changes;await due(104);
      assert.equal((await bank.tick(db)).state,'held');
    }
    patch={};failVerify=true;await due(104);await bank.tick(db);failVerify=false;
    assert.equal((await job(104)).attempts,0);
    assert.equal(await row(104),undefined);
    assert.equal(calls.length,0);
  });
  let token,hook;
  await t.test('Одна регистрация при одновременном запуске, только на остаток, ссылки привязаны к V2',async()=>{
    await due(104);
    await Promise.all([bank.tick(db),bank.tick(db)]);
    assert.equal(registrations().length,1);
    const [r]=calls;
    assert.equal(r.amount,9030);assert.equal(r.currency,'643');
    assert.match(r.orderNumber,/^LL2-KM-000104-[0-9a-f]{16}$/);
    assert.equal((await row(104)).state,'pending');
    assert.equal((await job(104)).attempts,1);
    assert.ok(r.returnUrl.startsWith(root+'/v2/pay/'));
    assert.ok(r.dynamicCallbackUrl.startsWith(root+'/v2/sber/'));
    token=last(r.returnUrl);hook=last(r.dynamicCallbackUrl);
    assert.match(token,/^[A-Za-z0-9_-]{43}$/);assert.notEqual(token,hook);
    assert.ok(!JSON.stringify(await row(104)).includes(token));
    assert.equal(await bank.link(db,104),r.returnUrl);
    assert.equal(await bank.link(db,98),null);
    assert.equal(await bank.open(db,hook),null);
    assert.equal(await bank.callback(db,token),false);
    assert.equal(await bank.open(db,'A'.repeat(43)),null);
    assert.equal(await bank.callback(db,'A'.repeat(43)),false);
    assert.equal(calls.length,1);
    const opened=await bank.open(db,token);
    const expiresAt=+new Date((await row(104)).expires_at);
    assert.deepEqual(await bank.offer(db,104),{url:r.returnUrl,total:10030,paid:1000,amount:9030,expiresAt});
    assert.match(opened.ticket,/^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(opened,{number:'KM-000104',amount:9030,paid:1000,total:10030,state:'pending',expiresAt,ticket:opened.ticket});
    assert.equal((await bank.open(db,token,hook)).formUrl,undefined);
    assert.equal((await bank.open(db,token,opened.ticket)).formUrl,form(bankId));
    assert.equal(registrations().length,1);
  });
  await t.test('Состав защищён телефоном покупателя и лимитами. Лишние данные не раскрываются',async()=>{
    const size=calls.length;
    const unlock=(digits,addr='localhost')=>bank.contents(db,token,digits,addr);
    assert.equal((await bank.contents(db,hook,'1234','localhost')).status,404);
    assert.equal((await unlock('12345')).status,400);
    assert.equal((await unlock('5678')).status,403);
    const opened=await unlock('1234');
    assert.equal(opened.status,200);
    assert.equal(opened.items[0].qty,2);
    assert.equal(opened.total,10030);
    assert.doesNotMatch(JSON.stringify(opened),/7900000|private|bank_id|formUrl/);
    for(let n=1;n<5;n++)assert.equal((await unlock('0000')).status,403);
    assert.equal((await unlock('1234','other')).status,429);
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.bank_item_attempts')).n,5);
    await db.query("UPDATE v2.bank_item_attempts SET created=now()-interval '20 minutes'");
    assert.equal((await unlock('1234')).status,200);
    assert.equal(calls.length,size);
  });
  await t.test('Callback не меняет факт оплаты. Доверяем только проверенному статусу Сбера',async()=>{
    assert.equal(await bank.callback(db,hook),true);
    assert.equal((await row(104)).state,'pending');
    reply={orderStatus:2,actionCode:0,paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:9030,refundedAmount:0}};
    await ledger.heartbeat(db,'onec',false);
    let denied=0;
    const refused=create(env,{verify:assert.fail,transport:async()=>({ok:false,status:403}),onDenied:()=>denied++});
    assert.equal((await refused.pollDue(db)).state,'checking');
    assert.equal((await refused.pollDue(db)).state,'idle');
    assert.equal(denied,1);
    await due(104);
    assert.equal((await bank.pollDue(db)).state,'paid');
    assert.equal(registrations().length,1);
    await ledger.heartbeat(db,'onec',true);
    assert.equal((await job(104)).state,'done');
    assert.equal((await row(104)).form_url,null);
    assert.equal(await bank.link(db,104),null);
    assert.equal((await bank.contents(db,token,'1234','localhost')).status,404);
    assert.equal((await bank.open(db,token)).state,'paid');
    const payment=await row(104);
    assert.equal(await bank.checkImported({orderId:payment.bank_id,orderNumber:payment.bank_number,amount:9030}),'paid');
    assert.equal(await bank.checkImported({orderId:payment.bank_id,orderNumber:payment.bank_number,amount:100}),'review');
    assert.equal((await bank.staffState(db,104)).state,'paid');
    const before=calls.length;
    assert.equal(await bank.staffCheck(db,104),'paid');
    assert.equal((await bank.staffState(db,104)).reflected,null);
    patch={paid:10030,due:0};
    assert.equal(await bank.staffCheck(db,104),'paid');
    assert.ok((await bank.staffState(db,104)).reflected);
    patch={};
    await bank.callback(db,hook);await bank.tick(db);
    assert.equal(calls.length,before);
  });
  await t.test('При потере ответа сверяется прежний номер. Второй register запрещён даже после перезапуска',async()=>{
    await insert(105);
    bankId=randomUUID();
    registerReply=async()=>{throw Error('network error with private data')};
    assert.equal((await bank.tick(db)).state,'checking');
    const saved=await row(105);
    assert.equal(saved.bank_id,null);
    assert.equal(await bank.link(db,105),null);
    await due(105);
    const restarted=create(env,{verify,transport});
    assert.equal((await restarted.tick(db)).state,'paid');
    assert.equal(calls.at(-1).orderNumber,saved.bank_number);
    assert.equal(registrations().length,2);
    assert.equal((await job(105)).attempts,1);
  });
  await t.test('При подмене URL и расхождении валюты требуется ручная сверка',async()=>{
    await insert(106);bankId=randomUUID();
    registerReply=async()=>({orderId:bankId,formUrl:'https://wrong.invalid/orderId='+bankId});
    assert.equal((await bank.tick(db)).state,'checking');
    await due(106);reply={currency:'840'};
    assert.equal((await bank.tick(db)).state,'review');
    assert.equal(await bank.link(db,106),null);
    await due(106);await bank.tick(db);
    assert.equal(registrations().length,3);
  });
  await t.test('Выдача формы прекращается при изменении документа 1С',async()=>{
    await insert(107);bankId=randomUUID();registerReply=null;reply={};
    await bank.tick(db);
    patch={version:'B'};
    const opened=await bank.open(db,last(await bank.link(db,107)));
    assert.equal(opened.state,'review');assert.equal(opened.formUrl,undefined);
    assert.equal(await bank.link(db,107),null);
    assert.equal((await job(107)).state,'review');
    assert.equal(registrations().length,4);
  });
  await t.test('Если база недоступна после успешной регистрации, процесс восстанавливается по номеру',async()=>{
    await insert(108);bankId=randomUUID();patch={};reply={};crash=true;
    await assert.rejects(bank.tick(db),/test_crash/);
    crash=false;
    const saved=await row(108);
    assert.equal(saved.state,'checking');
    assert.equal(saved.checked_at,null);
    assert.equal((await job(108)).attempts,1);
    reply={formUrl:form(bankId)};
    await due(108);
    assert.equal((await bank.tick(db)).state,'pending');
    assert.equal(calls.at(-1).orderNumber,saved.bank_number);
    assert.equal(registrations().length,5);
    await db.query("UPDATE v2.orders SET status='warehouse' WHERE id=108");
    const url=await bank.link(db,108);
    assert.ok(url);
    reply={orderStatus:1,paymentAmountInfo:{approvedAmount:9030,paymentState:'APPROVED'}};
    assert.equal((await bank.open(db,last(url))).state,'checking');
    assert.equal(await bank.link(db,108),null);
    await db.query("UPDATE v2.orders SET status='cancelled' WHERE id=108");
    assert.equal(await bank.open(db,last(url)),null);
    assert.equal(registrations().length,5);
  });
  await t.test('Повторно использованный документ и подмена номера при сверке блокируются',async()=>{
    const duplicate=await insert(109);
    duplicate.ref=doc.ref;
    await bank.tick(db);
    assert.equal((await job(109)).state,'review');
    assert.equal(await row(109),undefined);
    assert.equal(registrations().length,5);
    await insert(110);bankId=randomUUID();
    await bank.tick(db);
    const url=await bank.link(db,110);
    reply={orderNumber:'LL2-KM-000999-0000000000000000'};
    assert.equal((await bank.open(db,last(url))).state,'review');
    assert.equal((await row(110)).form_url,null);
    assert.equal(registrations().length,6);
  });
  await t.test('При подтверждённой полной оплате в 1С не создаётся платёжная попытка',async()=>{
    await insert(111);patch={paid:10030,due:0};
    assert.equal((await bank.tick(db)).state,'paid');
    assert.equal((await job(111)).reason,'settled_in_onec');
    assert.equal((await job(111)).attempts,0);
    assert.equal(await row(111),undefined);
    assert.equal(registrations().length,6);
  });
  const reconcile=async id=>{
    await db.query("UPDATE v2.queue SET balance_due_at=now() WHERE target='bank' AND order_id=$1",[id]);
    return bank.tick(db);
  };
  const issue=async id=>{
    bankId=randomUUID();registerReply=null;reply={};patch={};
    const doc=await insert(id);
    assert.equal((await bank.tick(db)).state,'pending');
    const url=await bank.link(db,id);
    assert.ok(url);
    return {url,doc};
  };
  await t.test('Переплата до регистрации сохраняется без списания и без доступа к банку',async()=>{
    const before=calls.length;
    await insert(112);patch={paid:10200,due:-170};
    assert.equal((await bank.tick(db)).state,'paid');
    const q=await job(112);
    assert.equal(q.reason,'overpaid_in_onec');
    assert.equal(q.payment_snapshot.due,-170);
    assert.equal(await bank.link(db,112),null);
    assert.equal(await row(112),undefined);
    assert.equal(calls.length,before);
  });
  await t.test('Доплата после частичной оплаты в 1С только при подтверждённом закрытии, старая кнопка недействительна',async()=>{
    const {url}=await issue(113),key=last(url),prior=await row(113);
    const ticket=(await bank.open(db,key)).ticket;
    const before=registrations().length;
    patch={paid:8000,due:2030};
    assert.equal((await bank.open(db,key,ticket)).state,'review');
    assert.equal(await bank.link(db,113),null);
    assert.equal((await job(113)).reason,'bank_repricing');
    assert.equal((await job(113)).payment_snapshot.due,2030);
    // No local expiry, restart or callback can release a second registration.
    await db.query("UPDATE v2.bank_payments SET expires_at=now()-interval '1 hour' WHERE order_id=113");
    await due(113);await bank.pollDue(db);await reconcile(113);
    assert.equal(await bank.offer(db,113),null);
    assert.equal(registrations().length,before);
    reply={orderStatus:1,paymentAmountInfo:{approvedAmount:9030,paymentState:'APPROVED'}};
    await due(113);assert.equal((await bank.pollDue(db)).state,'checking');
    assert.equal(await bank.link(db,113),null);
    assert.equal(registrations().length,before);
    reply={orderStatus:6,paymentAmountInfo:{paymentState:'EXPIRED',approvedAmount:0}};
    await due(113);assert.equal((await bank.pollDue(db)).state,'expired');
    assert.equal(await bank.link(db,113),null);
    assert.equal(registrations().length,before);
    failVerify=true;
    assert.equal((await reconcile(113)).state,'checking');
    failVerify=false;
    assert.equal(registrations().length,before);
    bankId=randomUUID();reply={};
    await db.query("UPDATE v2.queue SET balance_due_at=now() WHERE target='bank' AND order_id=113");
    await Promise.all([bank.tick(db),bank.tick(db)]);
    assert.equal(registrations().length,before+1);
    assert.equal(registrations().at(-1).amount,2030);
    assert.equal(registrations().at(-1).returnUrl,url);
    assert.equal(await bank.link(db,113),url);
    assert.equal((await one('SELECT bank_number FROM v2.bank_retired WHERE order_id=113')).bank_number,prior.bank_number);
    const updated=await bank.open(db,key,ticket);
    assert.equal(updated.formUrl,undefined);
    assert.notEqual(updated.ticket,ticket);
    assert.equal(updated.amount,2030);assert.equal(updated.paid,8000);
    assert.equal((await bank.open(db,key,updated.ticket)).formUrl,form(bankId));
    assert.equal(registrations().length,before+1);
  });
  await t.test('Фоновое обновление без повторного запроса до срока. Полная оплата, затем переплата запрещают оплату',async()=>{
    const {url}=await issue(114);
    const before=registrations().length,inspections=checks.length;
    patch={paid:10030,due:0};
    assert.equal((await bank.tick(db)).state,'idle');
    assert.equal(checks.length,inspections);
    await reconcile(114);
    assert.equal(await bank.link(db,114),null);
    assert.equal((await job(114)).reason,'settled_in_onec');
    assert.equal((await bank.open(db,last(url))).state,'paid');
    patch={paid:12000,due:-1970};await reconcile(114);
    assert.equal((await job(114)).reason,'overpaid_in_onec');
    const open=await bank.open(db,last(url));
    assert.equal(open.overpaid,1970);
    assert.equal(open.ticket,undefined);
    assert.equal(open.formUrl,undefined);
    assert.equal(await bank.link(db,114),null);
    reply={orderStatus:6};
    await due(114);await bank.pollDue(db);await bank.tick(db);
    assert.equal((await job(114)).state,'done');
    assert.equal((await job(114)).reason,'overpaid_in_onec');
    assert.equal(registrations().length,before);
  });
  await t.test('Банк списал сумму по старой ссылке, запоздалая запись 1С не оплачивается повторно',async()=>{
    await issue(115);
    const before=registrations().length;
    patch={paid:5000,due:5030};await reconcile(115);
    assert.equal(await bank.link(db,115),null);
    reply={orderStatus:2,actionCode:0,paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:9030,refundedAmount:0}};
    await due(115);
    assert.equal((await bank.pollDue(db)).state,'paid');
    await reconcile(115);
    assert.equal((await job(115)).reason,'bank_paid');
    assert.equal((await bank.staffState(db,115)).reflected,null);
    patch={paid:10030,due:0};await reconcile(115);
    assert.ok((await bank.staffState(db,115)).reflected);
    assert.equal((await job(115)).payment_snapshot.paid,10030);
    assert.equal(await bank.link(db,115),null);
    assert.equal(registrations().length,before);
  });
  await t.test('Ошибка 1С, несоответствие суммы и изменение версии счёта запрещают новую регистрацию',async()=>{
    const {doc}=await issue(116);
    const before=registrations().length;
    reply={orderStatus:6};await due(116);await bank.pollDue(db);
    for(const changes of [{version:'foreign'},{invoice:{...doc.invoice,ref:randomUUID()}},{total:8000},{paid:0,due:10030}]){
      patch={paid:10029,due:1,...changes};
      await reconcile(116);
      assert.equal(await bank.link(db,116),null);
      assert.equal(registrations().length,before);
    }
    patch={paid:10029,due:1};bankId=randomUUID();reply={};
    await reconcile(116);
    assert.equal((await bank.offer(db,116)).amount,1);
    assert.equal(registrations().length,before+1);
  });
  await t.test('При недоступности 1С ссылка скрывается до следующей сверки, регистрация не повторяется',async()=>{
    const {url}=await issue(117);
    const before=registrations().length;
    failVerify=true;
    assert.equal((await bank.open(db,last(url))).state,'checking');
    assert.equal(await bank.link(db,117),null);
    failVerify=false;
    assert.equal(await bank.staffCheck(db,117),'pending');
    assert.equal(await bank.link(db,117),url);
    assert.equal(registrations().length,before);
  });
  await t.test('При противоречивом сообщении об истечении срока с удержанной суммой доплата запрещена',async()=>{
    await issue(118);
    const before=registrations().length;
    patch={paid:5020,due:5010};
    reply={orderStatus:6,paymentAmountInfo:{approvedAmount:9030,paymentState:'EXPIRED'}};
    await due(118);assert.equal((await bank.pollDue(db)).state,'review');
    await reconcile(118);
    assert.equal(await bank.link(db,118),null);
    assert.equal(registrations().length,before);
  });
  await t.test('Доплата после списания только при согласованной новой версии и точном отражении платежа в 1С',async()=>{
    await require('../v2Onec.cts').install(db);
    const {url,doc}=await issue(119);
    const first=bankId,before=registrations().length;
    const {ticket}=await bank.open(db,last(url));
    reply={orderStatus:2,actionCode:0,paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:9030,refundedAmount:0}};
    await due(119);assert.equal((await bank.pollDue(db)).state,'paid');
    patch={paid:10030,due:0};await reconcile(119);
    assert.ok((await row(119)).reflected_at);
    const hash='b'.repeat(64);
    await db.query(`UPDATE v2.orders SET goods_cents=15045,total_cents=15045,
      items='[{"id":1,"unit":5015,"qty":3}]',request_hash=$1 WHERE id=119`,[hash]);
    Object.assign(doc,{version:'B',total:15045,due:5015,paid:10030});
    Object.assign(doc.invoice,{version:'invoice-B',total:15045});
    patch={credits:[{cash:true,amount:1000,bankId:null},{cash:false,amount:9030,bankId:first}]};
    await reconcile(119);
    assert.equal((await job(119)).reason,'bank_review');
    assert.equal(registrations().length,before);
    await db.query(`INSERT INTO v2.order_changes(order_id,version,before_hash,after_hash,before_cents,after_cents,actor_id,actor_name,actor_role,acting,label)
      VALUES(119,2,$1,$2,10030,15045,9,'Staff','manager',false,'approved')`,['a'.repeat(64),hash]);
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,ref,number,version,invoice_ref,invoice_version,invoice_number,stage)
      VALUES(119,$1,$2,$3,$4,'B',$5,'invoice-A','inv','done')`,[doc.external,hash,doc.ref,doc.number,doc.invoice.ref]);
    await reconcile(119);
    assert.equal(registrations().length,before);
    await db.query("UPDATE v2.onec_documents SET invoice_version='invoice-B' WHERE order_id=119");
    patch.credits[1].bankId=randomUUID();
    await reconcile(119);
    assert.equal(registrations().length,before);
    patch.credits[1].bankId=first;
    bankId=randomUUID();
    await reconcile(119);
    assert.equal(registrations().length,before+1);
    assert.equal((await bank.offer(db,119)).amount,5015);
    assert.equal(await bank.link(db,119),url);
    reply={};
    const next=await bank.open(db,last(url),ticket);
    assert.ok(next.ticket&&next.ticket!==ticket);
    assert.equal(next.formUrl,undefined);
    assert.equal((await bank.open(db,last(url),next.ticket)).formUrl,form(bankId));
    await reconcile(119);
    patch.credits[1].bankId=null;
    assert.equal((await bank.open(db,last(url),next.ticket)).state,'checking');
    assert.equal(await bank.link(db,119),null);
    patch.credits[1].bankId=first;
    assert.equal(await bank.staffCheck(db,119),'pending');
    reply={orderStatus:2,actionCode:0,paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:5015,refundedAmount:0}};
    await due(119);
    assert.equal((await bank.pollDue(db)).state,'paid');
    await reconcile(119);
    assert.equal(await bank.link(db,119),null);
    assert.equal((await job(119)).reason,'bank_paid');
    assert.equal(registrations().length,before+1);
  });
});
