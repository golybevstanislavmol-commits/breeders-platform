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

test('Независимая оплата V2 и восстановление без повторной регистрации',async t=>{
  const engine=await PGlite.create('memory://');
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
      total:10030,paid:1000,due:9030,invoice:{ref:randomUUID(),posted:true,total:10030}};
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
    const payment=await one('SELECT * FROM v2.bank_payments WHERE bank_number=$1 OR bank_id=$2',
      [body.orderNumber||null,body.orderId||null]);
    assert.ok(payment,'Attempt must already be committed');
    const result=register?(registerReply?await registerReply():{orderId:bankId,formUrl:form(bankId)}):
      {orderStatus:0,orderId:bankId,orderNumber:payment.bank_number,amount:Number(payment.amount_cents),currency:'643',...reply};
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
});
