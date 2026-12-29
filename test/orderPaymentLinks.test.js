const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {startLocal}=require('../scripts/local-test');
const {fingerprint}=require('../src/onec/exchange');
const {service,panel,methodChanged}=require('../src/payments/orderLinks');
const {liveForm,createOrderGateway}=require('../src/payments/gateway');
const {paymentPanel}=require('../src/payments/orderLinkView');
const {parse}=require('../public/deskAddress');
const {project}=require('../src/onec/archive');
const {phoneSearch}=require('../src/input');

test('Вставка адреса сохраняет округ, деревню, территорию, улицу и дом',()=>{
  const a=parse('Московская область, м.о. Чехов, д Горелово, тер. ТСН Ромашкино-2, ул Ромашковая, д. 11');
  assert.equal(a.city,'Московская область, м.о. Чехов, д Горелово');
  assert.equal(a.street,'тер. ТСН Ромашкино-2, ул Ромашковая, д. 11');
  assert.deepEqual(parse('г Москва, проспект Мира, 188Бк3, кв. 2, подъезд 4, этаж 5'),
    {city:'г Москва',street:'проспект Мира, 188Бк3',flat:'2',entrance:'4',floor:'5',intercom:''});
  assert.equal(parse('Московская область, г Домодедово, деревня Ляхово, д. 22').street,'д. 22');
  assert.equal(parse('Москва, ул. Мира'),null);
  assert.equal(parse('Москва, Тверская, 12').street,'Тверская, 12');
});
test('Неразрывный дефис в архиве, дубли и служебные телефоны',()=>{
  const x=project({Комментарий:'8 (900) 123‑45‑67',АдресДоставки:'Курьер +7 900 222‑33‑44',
    ДополнительнаяИнформация:'8 900 123–45–67',Товары:[]});
  assert.deepEqual(x.phones,['+79001234567','+79002223344']);
  assert.deepEqual(x.data.service,['+79002223344']);
  assert.equal(phoneSearch('8 (900) 123‑45‑67'),'79001234567');
});
const vat=randomUUID(),env={SESSION_SECRET:'fake',PUBLIC_URL:'https://test.example',
  SBER_PROD_USERNAME:'user',SBER_PROD_PASSWORD:'password',SMSC_LOGIN:'mock',SMSC_PASSWORD:'mock',
  SBER_PROD_COMPANY_EMAIL:'seller@example.com',ONEC_VAT_RATES:JSON.stringify({[vat]:22})};

test('Чек предоплаты учитывает только платные позиции после сверки подарков и общей суммы',()=>{
  const {basket}=require('../src/payments/orderBill');
  const o={items:[{name:'Пробник',price:0,base_price:35,qty:2},{name:'Корм',price:23.45,qty:2}],total:46.9,points_used:0,details:{}};
  const gift={Цена:0,Сумма:0,СуммаСНДС:0,СуммаНДС:0,КоличествоУпаковок:1};
  const paid={Цена:23.45,СуммаСНДС:46.9,КоличествоУпаковок:2,СтавкаНДС_Key:vat};
  const job={hash:fingerprint(o),action:'poll',posted:true,names:['Пробник','Пробник','Корм'],
    doc:{ЦенаВключаетНДС:true,СуммаДокумента:46.9,Товары:[gift,gift,paid]}};
  const bill=()=>basket(o,job,env,'1234567890');
  assert.equal(bill().total,4690);
  assert.deepEqual(bill().cartItems.items.map(i=>[i.name,i.itemPrice,i.itemAmount]),[['Корм',2345,4690]]);
  job.doc.Товары[0]={...gift,КоличествоУпаковок:2};
  assert.throws(bill,/подарки/);
  job.doc.Товары[0]={...gift,СуммаСНДС:1};
  assert.throws(bill);
  job.doc.Товары[0]=gift;
  job.doc.Товары[2]={...paid,Цена:23,СуммаСНДС:46};
  assert.throws(bill,/Сумма/);
});

test('При выключенной выдаче шлюз Сбера разрешает только проверку статуса ранее выданных ссылок',async()=>{
  const id=randomUUID(),url='https://payeko.ru/new/pay_ru?orderId='+id;
  assert.ok(liveForm(url,id));
  for(const v of [url+'&x=1',url.replace('.ru/','.ru.example/'),url.replace('https','http'),url+'#',url.replace(id,randomUUID())])assert.ok(!liveForm(v,id));
  const requests=[];
  const g=createOrderGateway({...env,SBER_ORDER_LINKS:'0'},async(target,opts)=>{
    requests.push(target);
    assert.equal(JSON.parse(opts.body).userName,'user');
    return Response.json({errorCode:'0',orderId:id});
  });
  await assert.rejects(g.call('refund',{}));
  await assert.rejects(g.call('register',{}));
  assert.equal(requests.length,0);
  assert.equal((await g.call('getOrderStatusExtended',{orderId:id})).orderId,id);
  assert.deepEqual(requests,['https://epay.sberbank.ru/ecomm/gw/partner/api/v1/getOrderStatusExtended.do']);
});

test('Рабочие заказы Сбера, запрет выдачи, ранее созданные ссылки и сверка',async t=>{
  const {db,base,password,close}=await startLocal();t.after(close);
  const first=async(q,v)=>(await db.query(q,v)).rows[0];
  const tx=async fn=>{await db.query('BEGIN');try{const result=await fn(db);await db.query('COMMIT');return result}
    catch(e){await db.query('ROLLBACK');throw e}};
  const user=await first(`INSERT INTO users(phone,name,role,password_hash,referral_code)
    SELECT '+79000000001','Менеджер','manager',password_hash,'test-m' FROM users WHERE is_admin LIMIT 1 RETURNING *`);
  const buyer=await first(`INSERT INTO users(phone,name,password_hash,referral_code)
    SELECT '+79000000002','Клиент',password_hash,'test-b' FROM users WHERE is_admin LIMIT 1 RETURNING id`);
  const order=async()=>{
    const o=await first(`INSERT INTO orders(user_id,status,total,items,details,address)
      VALUES ($1,'confirmed',23,'[{"name":"Корм","sku":"231244","qty":1,"price":23}]',
      '{"method":"pickup","payment":"online","for_other":true,"buyer":{"phone":"+79000000002"},"phone":"+79000000003"}','') RETURNING *`,[buyer.id]);
    const job={posted:true,action:'poll',hash:fingerprint(o),names:['Корм'],doc:{Организация_Key:randomUUID(),
      ЦенаВключаетНДС:true,СуммаДокумента:23,Товары:[{КоличествоУпаковок:1,Цена:23,СуммаСНДС:23,СтавкаНДС_Key:vat}]}};
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",[o.id,job]);
    return {...o,exchange:'synced'};
  };
  const req=(o,action,extra={})=>({user,params:{id:String(o.id)},session:{accessEpoch:user.access_epoch,staffEpoch:user.staff_epoch},
    body:{action,edit_revision:'0',kopecks:'2300',...extra}});
  const sent=[],calls=[],attempts=new Map();
  const seed=async(o,missingResponse=false)=>{
    const code=randomBytes(16).toString('base64url'),id=randomUUID();
    const number='LL-KM-'+String(o.id).padStart(6,'0')+'-'+randomBytes(6).toString('hex');
    const formUrl=missingResponse?null:'https://payeko.ru/new/pay_ru?orderId='+id;
    await db.query(`INSERT INTO order_payment_links
      (code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at,form_url)
      VALUES ($1,$2,$3,$4,2300,$5,now()+interval '30 minutes',$6)`,
      [code,o.id,number,o.edit_revision,user.id,formUrl]);
    if (!missingResponse) await db.query(`INSERT INTO order_payment_checks
      (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES ($1,$2,$3,$4,2300,'pending')`,[o.id,id,number,o.edit_revision]);
    const attempt={code,id,number,formUrl,state:'pending'};
    attempts.set(id,attempt);attempts.set(number,attempt);
    return attempt;
  };
  const bank={async call(op,data){
    calls.push({op,data});
    assert.equal(op,'getOrderStatusExtended');
    const {id,number,state}=attempts.get(data.orderId||data.orderNumber);
    if(state==='lost')throw Error('timeout');
    const result={orderId:id,errorCode:'0',amount:2300,currency:'643',orderNumber:number};
    if(state==='paid')return {...result,actionCode:0,orderStatus:2,
      paymentAmountInfo:{paymentState:'DEPOSITED',depositedAmount:2300,refundedAmount:0}};
    if(state==='expired')return {...result,orderStatus:6,paymentAmountInfo:{paymentState:'EXPIRED'}};
    return {...result,actionCode:-100,orderStatus:0,paymentAmountInfo:{paymentState:'CREATED'}};
  }};
  const legacy={...env,SBER_ORDER_LINKS:'0',SBER_PROD_COMPANY_EMAIL:''};
  const makeApi=env=>service({db,tx,bank,env,send:async(...args)=>{sent.push(args);return true}});
  const api=makeApi(legacy);
  const o=await order();
  const path='/manager/orders/'+o.id;
  assert.equal((await fetch(base+'/pay')).status,200);
  assert.equal((await fetch(base+'/pay/open',{method:'POST',body:new URLSearchParams({code:'bad'})})).status,409);
  assert.equal((await fetch(base+path+'/payment',{method:'POST',redirect:'manual'})).status,302);

  await t.test('Создание запрещено даже с доступом к шлюзу и включённым старым флагом',async()=>{
    for(const config of [env,{...env,SBER_ORDER_LINKS:'1'},legacy]){
      assert.equal(await panel(db,o,config),null);
      await assert.rejects(makeApi(config).execute(req(o,'create')),/больше не выдаются/);
    }
    await assert.rejects(api.execute(req(o,'sync')));
    await assert.rejects(api.execute(req(o,'sms',{recipient:'buyer'})));
    assert.equal(calls.length,0);
    assert.equal(sent.length,0);
    const login=await fetch(base+'/login',{method:'POST',body:new URLSearchParams({phone:user.phone,password}),redirect:'manual'});
    // With redirect: 'manual', fetch resolves on headers. express-session keeps
    // the response open until PostgreSQL has saved the login or flash message.
    assert.equal(login.status,302);
    await login.text();
    const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
    const card=async()=>(await fetch(base+path,{headers})).text();
    const page=await card();
    assert.doesNotMatch(page,/Создать ссылку Сбера|value="create"/);
    assert.match(page,/Ссылку покупателю отправляет менеджер вручную/);
    assert.equal(paymentPanel({...o,payment_check:{state:'paid'}},path,'token'),'');
    // У карточки без доступных действий нет формы. Берём токен из той же сессии менеджера.
    const form=await (await fetch(base+'/manager/orders/new',{headers})).text();
    const token=form.match(/(?:name="token"\s+value|data-token)="([^"]+)"/)[1];
    const body=new URLSearchParams({...req(o,'create').body,token});
    const denied=await fetch(base+path+'/payment',{method:'POST',headers,body,redirect:'manual'});
    assert.equal(denied.status,303);
    await denied.text();
    assert.match(await card(),/Новые ссылки на оплату через Сбер больше не выдаются/);
    assert.equal((await db.query('SELECT 1 FROM order_payment_links')).rowCount,0);
    assert.equal((await db.query('SELECT 1 FROM order_payment_checks')).rowCount,0);
  });

  await t.test('Старая ссылка при SBER_ORDER_LINKS=0 открывается, сверяется и отправляется только вручную',async()=>{
    const {id:bankId,formUrl,code}=await seed(o);
    const link=await panel(db,o,legacy);
    assert.equal(link.url,'https://test.example/pay#'+code);
    const body=String(paymentPanel({...o,checkoutLink:link},'/test','token'));
    assert.match(body,/Покупатель/);assert.match(body,/Получатель/);
    assert.match(body,/Проверить оплату/);
    assert.doesNotMatch(body,/Создать ссылку Сбера|value="create"/);
    assert.ok(!body.includes(bankId));
    await assert.rejects(api.execute(req(o,'create')),/больше не выдаются/);
    await assert.rejects(api.execute(req(o,'sync',{kopecks:'1'})));
    assert.equal(await panel(db,o,{...legacy,SBER_PROD_PASSWORD:''}),null);
    await assert.rejects(makeApi({...legacy,SBER_PROD_PASSWORD:''}).customer(code,false));
    assert.equal(calls.length,0);
    assert.equal(await api.execute(req(o,'sync')),'Статус оплаты обновлён.');
    assert.deepEqual(calls,[{op:'getOrderStatusExtended',data:{orderId:bankId,language:'ru'}}]);
    assert.equal((await api.customer(code,false)).redirect,formUrl);
    assert.equal((await api.customer(code,false)).redirect,formUrl);
    assert.equal(sent.length,0);
    const sms=recipient=>api.execute(req(o,'sms',{code,recipient,phone:'+79005555555'}));
    await assert.rejects(sms('custom'));
    await sms('recipient');
    assert.equal(sent[0][0],'+79000000003');
    assert.equal(link.message,'№'+o.id+' '+link.url);
    assert.equal(sent[0][1],link.message);
    await assert.rejects(sms('buyer'),/минуту/);
    await db.query("UPDATE order_payment_sms SET requested_at=now()-interval '2 minutes'");
    await sms('buyer');assert.equal(sent[1][0],'+79000000002');
    await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[o.id]);
    await assert.rejects(api.customer(code,false));
    await db.query("UPDATE orders SET status='confirmed' WHERE id=$1",[o.id]);
    attempts.get(bankId).state='paid';
    await assert.rejects(sms('recipient'));
    assert.equal(sent.length,2);
    assert.equal((await first('SELECT state FROM order_payment_checks WHERE order_id=$1',[o.id])).state,'paid');
    assert.ok((await first('SELECT closed_at FROM order_payment_links WHERE code=$1',[code])).closed_at);
    await assert.rejects(api.customer(code,false));
    await assert.rejects(api.execute(req(o,'create')));
    assert.equal(await panel(db,o,legacy),null);
  });

  await t.test('Смена оплаты блокирует прямую старую ссылку и СМС, сверка остаётся доступна',async()=>{
    const previous=await order();
    const attempt=await seed(previous);
    const updated=await first(`UPDATE orders SET payment_choice='{"payment":"qr_cash"}' WHERE id=$1 RETURNING *`,[previous.id]);
    const staff=await panel(db,{...updated,exchange:'synced'},legacy);
    assert.ok(staff.sync && !staff.message && !staff.url);
    await assert.rejects(api.customer(attempt.code,false));
    const count=sent.length;
    await assert.rejects(api.execute(req(previous,'sms',{code:attempt.code,recipient:'buyer'})));
    assert.equal(sent.length,count);
    attempt.state='paid';
    await api.execute(req(previous,'sync'));
    assert.equal((await first('SELECT state FROM order_payment_checks WHERE order_id=$1',[previous.id])).state,'paid');
  });

  await t.test('Смена после ручной выдачи закрывает переход на старую форму и отслеживает поздний платёж',async()=>{
    const previous=await order();
    const attempt=await seed(previous);
    const updated=await first(`UPDATE orders SET details=jsonb_set(details,'{payment}','"qr_cash"'),
      edit_revision=edit_revision+1 WHERE id=$1 RETURNING *`,[previous.id]);
    await methodChanged(db,updated.id);
    const panelData=await panel(db,{...updated,exchange:'synced'},legacy);
    assert.ok(panelData.sync && !panelData.url);
    await assert.rejects(api.customer(attempt.code,false));
    const request=action=>req(updated,action,{edit_revision:'1',code:attempt.code,recipient:'buyer'});
    await api.execute(request('sync'));
    await assert.rejects(api.execute(request('sms')));
    attempt.state='paid';
    await api.tick();
    assert.equal((await first('SELECT state FROM order_payment_checks WHERE order_id=$1',[previous.id])).state,'paid');
  });

  await t.test('Срок истёк, сверка закрывает ссылку и сохраняет историю без повторной выдачи',async()=>{
    const other=await order(),attempt=await seed(other);
    await db.query("UPDATE order_payment_links SET expires_at=now()-interval '1 minute' WHERE code=$1",[attempt.code]);
    const link=await panel(db,other,legacy);
    assert.deepEqual(link,{sync:true,expired:true});
    const body=String(paymentPanel({...other,checkoutLink:link},'/test','token'));
    assert.match(body,/Проверить оплату/);
    assert.doesNotMatch(body,/Создать ссылку|Копировать|Отправить СМС/);
    await assert.rejects(api.customer(attempt.code,false));
    await assert.rejects(api.execute(req(other,'sms',{code:attempt.code,recipient:'buyer'})));
    attempt.state='expired';
    await api.execute(req(other,'sync'));
    const config={...env,SBER_ORDER_LINKS:'1'};
    assert.equal(await panel(db,other,config),null);
    await assert.rejects(makeApi(config).execute(req(other,'create')),/больше не выдаются/);
    assert.deepEqual((await db.query(`SELECT l.code,l.closed_at IS NOT NULL AS closed,p.state
      FROM order_payment_links l JOIN order_payment_checks p USING (order_id,bank_number) WHERE l.order_id=$1`,
      [other.id])).rows,[{code:attempt.code,closed:true,state:'expired'}]);
  });

  await t.test('При потере ответа на старую регистрацию сверка восстанавливает статус по номеру без повторной выдачи',async()=>{
    const other=await order(),attempt=await seed(other,true);
    attempt.state='lost';
    await assert.rejects(api.execute(req(other,'sync')),/Сбер не подтвердил/);
    assert.deepEqual(await panel(db,other,legacy),{sync:true,expired:false});
    attempt.state='paid';
    await api.execute(req(other,'sync'));
    assert.deepEqual(calls.at(-1).data,{orderNumber:attempt.number,language:'ru'});
    assert.deepEqual(await first('SELECT bank_id,state FROM order_payment_checks WHERE order_id=$1',[other.id]),
      {bank_id:attempt.id,state:'paid'});
    assert.equal((await db.query('SELECT 1 FROM order_payment_links WHERE order_id=$1',[other.id])).rowCount,1);
    assert.ok(calls.every(call=>call.op==='getOrderStatusExtended'));
  });
});
