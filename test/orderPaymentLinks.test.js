const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startLocal}=require('../scripts/local-test');
const {fingerprint}=require('../src/onec/exchange');
const {service,panel}=require('../src/payments/orderLinks');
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

test('Рабочий шлюз принимает только известные формы, не даёт доступа к возвратам',async()=>{
  const id=randomUUID(),url='https://payeko.ru/new/pay_ru?orderId='+id;
  assert.ok(liveForm(url,id));
  for(const v of [url+'&x=1',url.replace('.ru/','.ru.example/'),url.replace('https','http'),url+'#',url.replace(id,randomUUID())])assert.ok(!liveForm(v,id));
  const g=createOrderGateway(env,async(target,opts)=>{
    assert.equal(target,'https://epay.sberbank.ru/ecomm/gw/partner/api/v1/register.do');
    assert.equal(JSON.parse(opts.body).userName,'user');
    return Response.json({errorCode:'0',orderId:id,formUrl:url});
  });
  await assert.rejects(g.call('refund',{}));
  assert.equal((await g.call('register',{})).formUrl,url);
});

test('Подтверждённый заказ, ссылка, СМС, сверка и блокировка после оплаты',async t=>{
  const {db,base,close}=await startLocal();t.after(close);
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
  const sent=[],regs=[],bankId=randomUUID(),formUrl='https://payeko.ru/new/pay_ru?orderId='+bankId;
  let paid=false,lost=false;
  const bank={async call(op,data){
    if(op==='register'){regs.push(data);if(lost)throw Error('timeout');return {orderId:bankId,formUrl}}
    assert.equal(op,'getOrderStatusExtended');
    if(lost)throw Error('timeout');
    return {orderId:bankId,errorCode:'0',amount:2300,currency:'643',orderNumber:regs.at(-1).orderNumber,
      actionCode:paid?0:-100,orderStatus:paid?2:0,paymentAmountInfo:paid?
        {paymentState:'DEPOSITED',depositedAmount:2300,refundedAmount:0}:{paymentState:'CREATED'}};
  }};
  const api=service({db,tx,bank,company:async()=>'1234567890',env,send:async(...args)=>{sent.push(args);return true}});
  const o=await order();
  assert.equal((await fetch(base+'/pay')).status,200);
  assert.equal((await fetch(base+'/pay/open',{method:'POST',body:new URLSearchParams({code:'bad'})})).status,409);
  assert.equal((await fetch(base+'/manager/orders/'+o.id+'/payment',{method:'POST',redirect:'manual'})).status,302);
  assert.equal((await panel(db,o,env)).create,true);
  await assert.rejects(api.execute(req(o,'create',{kopecks:'1'})));
  await api.execute(req(o,'create'));
  await api.execute(req(o,'create'));
  assert.equal(regs.length,1);
  assert.equal(regs[0].phone,'79000000002');
  assert.equal(regs[0].orderBundle.cartItems.items[0].tax.taxType,13);
  const link=await panel(db,o,env);
  assert.match(link.url,/^https:\/\/test.example\/pay#[\w-]{22}$/);
  const body=String(paymentPanel({...o,checkoutLink:link},'/test','token'));
  assert.match(body,/Покупатель/);assert.match(body,/Получатель/);
  assert.ok(!body.includes(bankId));
  const sms=recipient=>api.execute(req(o,'sms',{code:link.code,recipient,phone:'+79005555555'}));
  await assert.rejects(sms('custom'));
  await sms('recipient');
  assert.equal(sent[0][0],'+79000000003');
  assert.ok(sent[0][1].includes(link.url));
  await assert.rejects(sms('buyer'),/минуту/);
  await db.query("UPDATE order_payment_sms SET requested_at=now()-interval '2 minutes'");
  await sms('buyer');assert.equal(sent[1][0],'+79000000002');
  assert.equal((await api.customer(link.code,false)).redirect,formUrl);
  await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[o.id]);
  await assert.rejects(api.customer(link.code,false));
  await db.query("UPDATE orders SET status='confirmed' WHERE id=$1",[o.id]);
  paid=true;
  await assert.rejects(sms('recipient'));
  assert.equal(sent.length,2);
  assert.equal((await first('SELECT state FROM order_payment_checks WHERE order_id=$1',[o.id])).state,'paid');
  await assert.rejects(api.customer(link.code,false));
  await assert.rejects(api.execute(req(o,'create')));
  assert.equal(regs.length,1);
  lost=true;
  const other=await order();
  await assert.rejects(api.execute(req(other,'create')),/Ответ Сбера/);
  await api.execute(req(other,'create'));
  assert.equal(regs.length,2);
  assert.equal((await panel(db,other,env)).sync,true);
});
