const test=require('node:test');
const assert=require('node:assert/strict');
const {orderPage}=require('../src/checkout');
const {detail}=require('../src/deskView');
const {paymentPanel}=require('../src/payments/orderLinkView');
const {status}=require('../src/utPaymentView');
const {reason}=require('../src/cancelPayment');

const code='A'.repeat(22);
const url='https://test.example/pay#'+code;
const order={
  id:12,user_id:5,subject:'u5',created_at:new Date(),items:[],status:'confirmed',
  details:{method:'courier',payment:'online',sberLink:true,delivery_price:0},
  total:317.85,points_used:10,edit_revision:3,exchange:'synced',
};
const pending={
  state:'pending',amount:30785,url,code,expires:new Date('2099-04-05T18:30:00Z'),sync:true,
  contacts:[{key:'buyer',label:'Покупатель',phone:'+79000000001'}],message:'Сообщение <покупателю>',
};
const buyer=link=>String(orderPage({o:{...order,checkoutLink:link},products:[]}));
const staff=(link,o={})=>String(paymentPanel({...order,...o,checkoutLink:link},'/test/payment','token'));

test('Маршрут кабинета получает ссылку только для владельца заказа с онлайн-оплатой',async t=>{
  const {pool}=require('../src/db');
  const links=require('../src/payments/orderLinks');
  let handler;
  require('../src/routes/checkout')({
    get(path,...steps) { if (path==='/app/orders/:id') handler=steps.at(-1); },
    post() {}
  });
  const panel=t.mock.method(links,'customerPanel',async(db,o)=>{
    assert.equal(db,pool);
    assert.equal(o.id,order.id);
    return pending;
  });
  t.mock.method(pool,'query',async(sql,params)=>{
    if (sql.includes('FROM products')) return {rows:[]};
    assert.match(sql,/FROM orders WHERE id=\$1 AND user_id=\$2/);
    return {rows:params[0]===order.id && params[1]===order.user_id?[{...order}]:[]};
  });
  async function page(id,desk_guest=false) {
    const req={user:{id,desk_guest,name:'Покупатель'},params:{id:String(order.id)},query:{},
      path:'/app/orders/'+order.id,session:{}};
    let body;
    await handler(req,{send:html=>{body=html;}},err=>{if (err) throw err;});
    return body;
  }
  assert.equal(await page(999),undefined);
  assert.doesNotMatch(await page(order.user_id,true),/Оплатить заказ|\/pay#/);
  assert.equal(panel.mock.callCount(),0);
  assert.match(await page(order.user_id),/Оплатить заказ/);
  assert.equal(panel.mock.callCount(),1);
});

test('В кабинете покупателя оплачивается только действующая ссылка. Контакты для СМС и служебные действия скрыты',()=>{
  const page=buyer(pending);
  assert.ok(page.includes('href="'+url+'"'));
  assert.match(page,/Оплатить заказ/);
  assert.match(page,/307,85 ₽/);
  assert.doesNotMatch(page,/Оплатить можно до|05\.04\.99|21:30 МСК/);
  assert.doesNotMatch(page,/79000000001|Сообщение|value="(?:sms|sync|renew)"|name="code"/);
  assert.doesNotMatch(buyer(null),/o-payment/);
  for (const [state,label] of Object.entries({
    waiting:'Ссылка на оплату появится',registering:'Готовим ссылку',paid:'Оплачено',
    expired:'Срок ссылки истёк',partial:'Частичный возврат',refunded:'Оплата возвращена',
    reversed:'Платёж отменён',review:'Нужна проверка оплаты'
  })) {
    const out=buyer({...pending,state});
    assert.ok(out.includes(label),state);
    assert.doesNotMatch(out,/Оплатить заказ|\/pay#/);
  }
  for (const change of [{expires:new Date(0)},{url:'javascript:alert(1)'},{url:'https://test.example/not-pay'}]) {
    assert.doesNotMatch(buyer({...pending,...change}),/Оплатить заказ|javascript:|not-pay/);
  }
});

test('Менеджер может скопировать ссылку и вручную отправить СМС. Недоступные действия не раскрывают код',()=>{
  const page=staff(pending);
  assert.ok(page.includes('readonly value="'+url+'"'));
  assert.match(page,/data-copy-payment/);
  assert.match(page,/name="recipient" value="buyer"/);
  assert.match(page,/Сообщение &lt;покупателю&gt;/);
  assert.match(page,/name="action" value="sms"/);
  assert.match(page,/name="action" value="sync"/);
  assert.match(page,/name="edit_revision" value="3"/);
  assert.match(page,/name="kopecks" value="30785"/);
  assert.doesNotMatch(page,/value="renew"/);
  for(const o of [{readOnly:true},{stopped:true},{lock_id:7}]) {
    const html=staff(pending,o);
    assert.doesNotMatch(html,/\/pay#|name="code"|79000000001|<form|data-copy-payment/);
  }
  for(const state of ['waiting','registering','review','paid','partial','reversed','refunded']) {
    assert.doesNotMatch(staff({...pending,state,renew:true}),/value="(?:sms|renew)"|data-copy-payment|\/pay#/);
  }
  const expired=staff({...pending,state:'expired',renew:true});
  assert.match(expired,/name="action" value="renew"/);
  assert.ok(expired.includes('name="code" value="'+code+'"'));
  assert.doesNotMatch(expired,/value="sms"|data-copy-payment|\/pay#/);
  assert.doesNotMatch(staff({...pending,state:'expired'}),/value="renew"/);
});

test('Подтверждение банка и ожидание отражения оплаты в 1С видны отдельно. Отмена по-прежнему заблокирована',()=>{
  const paid={...order,
    ut_payment:{state:'unpaid',total:30785,paid:0,due:30785,stale:false,checked_at:'2026-01-01T09:00:00Z'},
    payment_check:{state:'paid',amount:30785,revision:3},
    checkoutLink:{state:'paid',amount:30785,sync:true,paidAt:new Date('2026-01-01T08:45:00Z')}
  };
  for (const base of ['/manager/orders','/admin/desk']) {
    const out=String(detail(base,paid,[],'token','',new Map(),[],{rows:[],view:'all'},0));
    assert.match(out,/1С · Не оплачен/);
    assert.match(out,/Сбер · Оплачено/);
    assert.match(out,/Ждём отражения в 1С\. Повторно деньги не принимайте\./);
    assert.match(out,/Оплата · 01\.01\.26, 11:45 МСК/);
    assert.match(out,/name="action" value="sync"/);
    assert.doesNotMatch(out,/Остаток 307|1С · Требуется сверка|Оплата не проверена/);
  }
  assert.ok(reason(paid));
  assert.ok(status(paid).reason);
  for(const change of [{edit_revision:4},{details:{...order.details,sberLink:false}},
    {payment_check:{...paid.payment_check,amount:1}},{ut_payment:{...paid.ut_payment,stale:true}}]) {
    assert.equal(status({...paid,...change}).label,'Требуется сверка');
  }
});
