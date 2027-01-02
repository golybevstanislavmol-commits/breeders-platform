'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {detail}=require('../view.cts');
const {instructions,allowed,canAct}=require('../legacyInstructions.cts');

function sample(){
  return {id:'119',training:false,related:{buyer:{id:4,name:'Покупатель'}},
    order:{id:119,user_id:4,created_by:2,onec_manager_id:3,onec_manager_ref:randomUUID(),items:[],
      status:'confirmed',warehouse_status:'to_ship',total:200,created_at:'2026-12-30T09:32:00Z',
      manager_note:'Личное примечание',details:{method:'courier',kind:'breeder',
        for_other:true,recipientPhone:'+79999999991',recipientName:'Другой получатель',
        onecNotes:{order:'Привезти до <обеда>\nПолучатель: Другой получатель +79999999991',
          delivery:'Предупредить за час\nДругой получатель\nДомофон 9876\nhttps://example.test/секрет'}}}};
}

test('Инструкции старого заказа доступны отдельно от комментария, контакта и внутренних полей',()=>{
  for(const role of ['manager','lead']){
    const row=sample();
    const show=canReadInstructions=>detail({row,role,canReadInstructions,token:'token'});
    const body=show(true);
    assert.match(body,/Комментарий для 1С/);
    assert.match(body,/Привезти до &lt;обеда&gt;/);
    assert.match(body,/Предупредить за час/);
    assert.doesNotMatch(body,/Комментарий к заказу|Личное примечание|Другой получатель|79999999991|9876|секрет/);
    assert.doesNotMatch(show(false),/Привезти до|Предупредить за час|Личное примечание|79999999991/);
    row.order.comment='Комментарий покупателя';
    row.order.details.addr_note='Особенности подъезда';
    for(const flag of [false,true]){
      const next=show(flag);
      assert.match(next,/Комментарий покупателя/);
      assert.match(next,/Особенности подъезда/);
    }
    row.order.details.orderNote='Привезти до <обеда>';
    assert.equal(show(true).split('Привезти до').length,2);
    row.related.buyer.stopped=true;
    assert.doesNotMatch(show(true),/Привезти до|Предупредить за час|Особенности подъезда/);
  }
  assert.match(detail({row:sample(),role:'admin',token:'token'}),/Личное примечание/);
});

test('Фильтр инструкций не переносит адресные коды, ссылки и контакты',()=>{
  for(const privateText of ['код 22#','+7 (999) 000-00-00','заказчик: А','домофон 90','логин 55',
    'example.ru/path','example@domain.test','[удалено]','https://example.test/abc','Вход по коду 7702','[ссылка удалена]']){
    assert.deepEqual(instructions({order:privateText+'\nПроверить упаковку',delivery:'Позвонить заранее\r\n'+privateText}),
      {order:'Проверить упаковку',delivery:'Позвонить заранее'});
  }
});

test('Нельзя получить доступ через неподтверждённую роль, чужой профиль, закрытый или недоступный заказ',async()=>{
  const scope={role:'manager',identity:{role:'manager',live:true,id:'3'}};
  const db={query(){assert.fail('Запрос к базе не ожидается')}};
  for(const invalid of [null,{role:'owner'},{role:'applicant'},{...scope,customer:{}},{...scope,admin:{id:'3'}}])
    assert.equal(await canAct(db,invalid,sample(),{}),false);
  for(const patch of [{status:'delivered'},{status:'cancelled'},{status:'closed'},{user_id:8}]){
    const row=sample();
    Object.assign(row.order,patch);
    assert.equal(await canAct(db,scope,row,{}),false);
  }
  assert.equal(await canAct(db,scope,{...sample(),removed:true},{}),false);
  assert.equal(await canAct(db,scope,sample(),{},{origin:'site',ref:'120'}),false);
  assert.equal(await allowed({scope,row:sample(),env:{},connect:()=>{throw Error('offline')}}),false);
});

test('БД. Все сотрудники видят безопасные инструкции даже без назначения, при каждой проверке сверяются доступ и заказ',async t=>{
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  const connect=fn=>fn(db);
  await db.exec('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  const phone=id=>'+7900000'+String(id).padStart(4,'0');
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1)};
  const api=require('../liveAccess.cts'),login=api.create(env,{read:connect});
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const scopes={};
  for(const [id,role] of [[1,'breeder'],[2,'lead_manager'],[3,'manager'],[4,'breeder'],[5,'manager'],[6,'lead_manager']]){
    await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,is_admin,role)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,'Имя '+id,hash,phone(id),'user'+id,id===1,role]);
    if(id===4)continue;
    const identity=id===1?{role:'admin',epoch:'0',id:'1'}:await login.login(phone(id),password);
    scopes[id]=api.orderScope({identity,role:identity.role});
  }
  const row=sample(),link=row.order.onec_manager_ref,other=randomUUID();
  await db.query("INSERT INTO ut_managers(uid,manager_ref,label) VALUES(3,$1,'Первый'),(5,$2,'Второй')",[link,other]);
  await db.query(`INSERT INTO orders(id,user_id,items,address,total,status,created_by,onec_manager_id,onec_manager_ref,details)
    VALUES(119,4,'[]','',200,'confirmed',2,3,$1,$2)`,[link,JSON.stringify(row.order.details)]);
  const check=(id,entry)=>require('../v2Ledger.cts').transaction(db,()=>canAct(db,scopes[id],row,env,entry));
  for(const id of [1,2,3,5,6])assert.equal(await check(id),true);
  const admin=scopes[1].identity;
  for(const role of ['manager','lead']){
    const identity={id:'shadow.'+role,role,owner:{id:admin.id,epoch:admin.epoch}};
    const scope=api.orderScope({identity,role,admin});
    const read=scope=>allowed({connect,env,scope,row});
    assert.equal(await read(scope),true);
    const html=detail({row,role,canReadInstructions:await read(scope),token:'test'});
    assert.match(html,/Привезти до &lt;обеда&gt;/);
    assert.doesNotMatch(html,/Личное примечание|Другой получатель|79999999991|9876|секрет/);
    for(const forged of [{...scope,admin:null},{...scope,admin:scopes[5].identity},
      {...scope,identity:{...identity,owner:{id:'7',epoch:'0'}}},
      {...scope,identity:{...identity,id:'shadow.owner'}},{...scope,role:'owner'}])
      assert.equal(await read(forged),false);
  }
  await db.exec(`UPDATE orders SET details=jsonb_set(details,'{onecNotes,internal}','"Другое поле"') WHERE id=119`);
  row.order.details.onecNotes.delivery=row.order.details.onecNotes.delivery.replace(/https:.+$/, '[ссылка удалена]');
  assert.equal(await check(3),true);
  const saved=row.order.details.onecNotes.order;
  row.order.details.onecNotes.order='Устаревшая инструкция';
  assert.equal(await check(3),false);
  row.order.details.onecNotes.order=saved;
  const entry={origin:'site',ref:'119',row,managerRef:other};
  for(const id of [3,5,6])assert.equal(await check(id,entry),true);
  const wrong=structuredClone(entry);
  wrong.row.order.user_id++;
  assert.equal(await check(5,wrong),false);
  await db.exec('UPDATE orders SET created_by=3 WHERE id=119');
  assert.equal(await check(5),false);
  await db.exec("UPDATE orders SET created_by=2,total=205 WHERE id=119; UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=6");
  assert.equal(await check(6),false);
  assert.equal(await check(5),true);
  await db.exec("UPDATE orders SET status='delivered' WHERE id=119");
  assert.equal(await check(2),false);

  await t.test('После доставки любой сотрудник может проверить только привязанную операцию без выдачи ссылки',async()=>{
    const ref=randomUUID(),total=704200;
    const payment={edit_revision:2,bank_id:randomUUID(),bank_number:'KM-113',amount_kopecks:total};
    const link={...payment,order_id:113,bank_state:'paid',ut_ref:ref,total_kopecks:total,credit_kopecks:0,
      refunded_kopecks:0,managed:true,refused:false,method_changed:false,closed_at:'2026-12-30',paid_at:'2026-12-30'};
    const order={id:113,user_id:4,created_by:2,total:7042,items:[],status:'delivered',edit_revision:2,details:{payment:'online',method:'courier',delivery_price:0}};
    const row={id:'113',order,related:{buyer:{id:4},ut:{ref},payment:{...payment,state:'paid'},payments:[link],
      page:{ut_ref:ref,ut_ambiguous:false,settled_revision:2}}};
    const entry={origin:'site',ref:'113',row,total};
    await db.query(`INSERT INTO orders(id,user_id,items,address,total,status,created_by,edit_revision,details)
      VALUES(113,4,'[]','',7042,'delivered',2,2,$1)`,[JSON.stringify(order.details)]);
    const check=(id,paymentOnly=false)=>allowed({connect,env,scope:scopes[id],row,entry,paymentOnly});
    for(const id of [1,2,3,5]){
      assert.equal(await check(id),false);
      assert.equal(await check(id,true),true);
    }
    assert.equal(await check(6,true),false);
    const api=require('../staffPayments.cts');
    const render=(role='manager')=>detail({row,role,canCheckPayment:true,bankEnabled:true,token:'test'});
    const denied=detail({row,role:'manager',canCheckPayment:await check(6,true),token:'test'});
    assert.doesNotMatch(denied,/data-tbank-|Проверить оплату|Отправить СМС/);
    for(const [state,paid] of [['paid',total],['unpaid',0],['partial',10],['extra',total+1]]){
      row.related.ut_payment={ref,total,paid,due:total-paid,stale:true,state};
      const body=render();
      assert.match(body,/Оплачено/);
      assert.match(body,/Проверить оплату/);
      assert.doesNotMatch(body,/ждём отражения|Открыть оплату|Отправить СМС|Зачтено в 1С|Остаток в 1С|Переплата в 1С/);
      const admin=render('admin');
      assert.match(admin,/Оплачено/);
      assert.match(admin,/Зачтено в 1С/);
      assert.match(admin,paid>total?/Переплата в 1С/:/Остаток в 1С/);
    }
    Object.assign(row.related.ut_payment,{state:'paid',paid:total,due:0});
    let calls=0;
    const service={ready:true,checkImported:async attempt=>{
      calls++;assert.equal(attempt.amount,total);assert.equal(attempt.orderId,payment.bank_id);return 'paid';
    }};
    const run=(id,action)=>api.act(db,env,service,{scope:scopes[id],legacy:{row,entry,total},key:'113',
      body:{action},valid:()=>true});
    assert.equal(await run(6,'sync'),undefined);
    assert.match(await run(5,'sync'),/подтвердил оплату/);
    assert.equal(await run(2,'sms'),undefined);
    assert.match(await run(2,'sync'),/подтвердил оплату/);
    assert.equal(calls,2);
    entry.total++;
    assert.equal(await check(2,true),false);
    entry.total=total;
    await db.exec("UPDATE orders SET status='confirmed' WHERE id=113");
    order.status='confirmed';
    row.related.ut.closed=true;
    assert.equal(await check(2),false);
    assert.equal(await check(2,true),true);
    link.refunded_kopecks=1;
    assert.equal(await check(2,true),false);
    link.refunded_kopecks=0;
    await db.exec("UPDATE orders SET status='cancelled' WHERE id=113");
    order.status='cancelled';
    assert.equal(await check(2,true),false);
  });
});
