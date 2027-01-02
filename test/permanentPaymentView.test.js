const test=require('node:test');
const assert=require('node:assert/strict');
const {publicRoutes,paymentPanel,paymentBadge,customerPayment}=require('../src/payments/orderLinkView');
const ut=require('../src/utPaymentView');

const code='A'.repeat(22), attempt='B'.repeat(22);
const url='https://shop.example/pay#'+code;
const bill={number:'00УТ-012345',state:'pending',total:50075,amount:50075,paid:30000,due:20075,
  overpaid:0,canPay:true,expires:'2099-01-01T19:40:00Z',ticket:'approved-amount'};
const redirect='https://bank.example/pay';

test('После возврата или отмены на публичной странице нет остатка к оплате',async()=>{
 for(const state of ['partial','refunded','reversed']){
  const request=routes({preview:async()=>({...bill,state,canPay:false})});
  const response=await request('/p/:number',{},false,{number:'70'});
  assert.equal(response.code,200);
  assert.match(response.html,/Частичный возврат|Оплата возвращена|Платёж отменён/);
  assert.doesNotMatch(response.html,/Остаток|К оплате|К доплате|name="ticket"/);
 }
});

function routes(service) {
  const handlers={};
  publicRoutes({get:(path,f)=>{handlers[path]=f;},post:(path,f)=>{handlers[path]=f;}},service);
  return async(path,body={},kennelSub=false,params={})=>{
    const res={code:200,headers:{},
      set(h){Object.assign(this.headers,h);},
      status(n){this.code=n;return this;},
      sendStatus(n){this.code=n;},
      send(html){this.html=html;},
      redirect(n,target){this.code=n;this.location=target;}
    };
    await handlers[path]({path,body,kennelSub,params},res);
    return res;
  };
}

test('Короткий адрес не работает на поддоменах и ограничивает запросы по номеру',async t=>{
  t.mock.method(Date,'now',()=>10000);
  let views=0,reads=0;
  const run=routes({preview:async()=>{views++;return null;},resolveNumber:async()=>{reads++;return null;}});
  assert.equal((await run('/p/:number',{},true,{number:'101'})).code,404);
  assert.equal(views,0);
  for(let i=0;i<12;i++) assert.equal((await run('/pay/open',{number:String(i+1)})).code,409);
  const blocked=await run('/pay/open',{number:'101'});
  assert.equal(blocked.code,429);
  assert.equal(blocked.headers['Retry-After'],'60');
  assert.equal(reads,12);
  assert.equal((await run('/pay')).code,200);
});

test('Открытие и обновление показывают остаток. Переход в банк возможен только после подтверждения',async()=>{
  const calls=[];
  const run=routes({
    summary:async(...args)=>{calls.push(args);return {...bill,phone:'Секретный телефон',history:[{number:'Служебный номер'}]};},
    confirm:async(...args)=>{calls.push(args);return {redirect};}
  });
  for (const [path,back] of [['/pay','0'],['/pay/result','1']]) {
    const entry=await run(path);
    assert.match(entry.html,/action="\/pay\/open"/);
    assert.ok(entry.html.includes('name="back" value="'+back+'"'));
    assert.match(entry.html,/openPayment\.js/);
    const page=await run('/pay/open',{code,back});
    assert.equal(page.code,200);
    assert.equal(page.location,undefined);
    assert.equal(page.headers['Cache-Control'],'no-store');
    assert.equal(page.headers['Referrer-Policy'],'same-origin');
    assert.equal(page.headers['X-Frame-Options'],'DENY');
    assert.match(page.html,/Заказ № 00УТ-012345/);
    assert.match(page.html,/Сумма заказа<\/dt><dd>500,75 ₽/);
    assert.match(page.html,/Оплачено<\/dt><dd>300 ₽/);
    assert.match(page.html,/К доплате<\/dt><dd>200,75 ₽/);
    assert.doesNotMatch(page.html,/Оплатить можно до|01\.01\.99|22:40|МСК/);
    assert.match(page.html,/action="\/pay\/confirm"/);
    assert.match(page.html,/name="ticket" value="approved-amount"/);
    assert.match(page.html,/Доплатить 200,75 ₽/);
    assert.doesNotMatch(page.html,/Обновить статус|Проверить оплату/);
    assert.doesNotMatch(page.html,/Секретный телефон|Служебный номер|bank\.example|<script|name="amount"/);
  }
  assert.deepEqual(calls,[[code,false],[code,true]]);
  const confirmed=await run('/pay/confirm',{code,ticket:bill.ticket,amount:'1'});
  assert.equal(confirmed.code,303);
  assert.equal(confirmed.location,redirect);
  assert.deepEqual(calls.at(-1),[code,bill.ticket]);
});

test('При возврате из банка и повторном открытии по номеру видны иллюстрация и расчёт оплаты',async()=>{
  const number='101';
  for (const change of [
    {state:'pending',paid:0,due:bill.total},
    {state:'pending'},
    {state:'paid',paid:50075,due:0,canPay:false},
    {state:'overpaid',paid:55075,due:0,overpaid:5000,canPay:false},
  ]) {
    const data={...bill,...change,siteNumber:number,phone:'Секретный телефон',history:[{number:'Служебный номер'}]};
    const run=routes({preview:async()=>data,summary:async()=>data});
    const result=await run('/pay/open',{code,back:'1'});
    if (data.state!=='pending') {
      assert.equal(result.code,303);
      assert.equal(result.location,'/p/101');
    } else {
      assert.match(result.html,/не платите повторно/);
      assert.match(result.html,/data-number="101"/);
    }
    const preview=await run('/p/:number',{},false,{number});
    for (const response of data.state==='pending' ? [result,preview] : [preview]) {
      assert.equal(response.code,200);
      assert.equal(response.location,undefined);
      const html=response.html;
      assert.match(html,/<img src="\/brand\/cat\.svg"/);
      assert.match(html,/<link rel="icon"[^>]+\/brand\/cat\.svg\?v=/);
      assert.match(html,/method="post" action="\/p\/101\/items"/);
      assert.match(html,/name="digits"[^>]+inputmode="numeric"/);
      assert.doesNotMatch(html,/data-pay-result|pay-description|catalog-img/);
      assert.doesNotMatch(html,/Обновить статус|Проверить оплату/);
      assert.match(html,/500,75 ₽/);
      assert.doesNotMatch(html,/00УТ-012345|name="code"|Секретный телефон|Служебный номер/);
      if (data.state==='pending') {
        if (data.paid===0) {
          assert.match(html,/Ожидает оплаты/);
          assert.match(html,/Оплатить 500,75 ₽/);
          assert.doesNotMatch(html,/Доплатить|К доплате|Частично оплачено/);
        } else {
          assert.match(html,/Частично оплачено/);
          assert.match(html,/300 ₽/);
          assert.match(html,/Доплатить 200,75 ₽/);
        }
        assert.doesNotMatch(html,/Оплатить можно до|01\.01\.99|22:40|МСК/);
        assert.match(html,/action="\/pay\/confirm"/);
        assert.match(html,/name="ticket" value="approved-amount"/);
      } else {
        assert.doesNotMatch(html,/\/pay\/confirm|name="ticket"|Доплатить/);
        if (data.state==='paid') {
          assert.match(html,/Оплачено/);
          assert.match(html,/Остаток[^]*>0 ₽/);
        } else {
          assert.match(html,/Переплата/);
          assert.match(html,/550,75 ₽/);
          assert.match(html,/>50 ₽/);
          assert.match(html,/менеджер/i);
          assert.match(html,/возврат/i);
        }
      }
    }
  }
});

test('Изменение суммы показывает новое подтверждение. Ошибка сверки не открывает прежний путь в банк',async()=>{
  let confirmed=0, legacy=0;
  const run=routes({
    confirm:async()=>{confirmed++;throw Error('Служебная ошибка');},
    summary:async()=>({...bill,due:31000,total:61000,ticket:'updated'}),
    customer:async()=>{legacy++;return {redirect};}
  });
  for(const ticket of [bill.ticket,undefined,['a','b']]) {
    const response=await run('/pay/confirm',{code,ticket});
    assert.equal(response.code,409);
    assert.equal(response.location,undefined);
    assert.match(response.html,/role="alert"/);
    assert.match(response.html,/Доплатить 310 ₽/);
    assert.match(response.html,/name="ticket" value="updated"/);
    assert.doesNotMatch(response.html,/Служебная ошибка|approved-amount|<script/);
  }
  assert.equal(confirmed,1);
  const fail=routes({summary:async()=>{throw Error('Служебная ошибка');},customer:async()=>{legacy++;}});
  assert.equal((await fail('/pay/open',{code})).code,409);
  assert.equal(legacy,0);
  for (const path of ['/pay/open','/pay/confirm']) {
    assert.equal((await run(path,{code},true)).code,404);
    assert.equal((await run(path,{code:[code]})).code,409);
  }
});

test('До оформления ордера сотрудники видят ожидание расходника, покупатель — согласование заказа',async()=>{
  const link={state:'waiting',total:50075,amount:50075};
  const panel=String(paymentPanel({checkoutLink:link},'/payment','token'));
  assert.match(String(paymentBadge(link)),/Оплата · Ждем расходник/);
  assert.match(panel,/Оплата · Ждем расходник/);
  assert.match(panel,/расходного ордера на весь заказ/);
  const page=await routes({summary:async()=>link})('/pay/open',{code});
  for (const view of [String(customerPayment(link)),page.html]) {
    assert.match(view,/Заказ согласовывается/);
    assert.doesNotMatch(view,/расходник|склад|готовится|\/pay\/confirm|Оплатить заказ/i);
  }
});

test('До первой оплаты показывается полная сумма. Без разрешения сервиса или подтверждения перейти в банк нельзя',async()=>{
  const first={...bill,paid:0,due:bill.total};
  const summary=data=>routes({summary:async()=>data})('/pay/open',{code});
  assert.match((await summary(first)).html,/Оплатить 500,75 ₽/);
  for (const change of [{canPay:false},{ticket:''},{expires:'2000-01-01T00:00:00Z'},{due:0}]) {
    assert.doesNotMatch((await summary({...first,...change})).html,/\/pay\/confirm|name="ticket"/);
  }
});

test('Старые ссылки сохраняют переход, а подтверждённый платёж не требует повторной оплаты',async()=>{
  const run=routes({
    summary:async()=>null,customer:async(_,back)=>back?{paid:true}:{redirect},
    confirm:async()=>({paid:true})
  });
  assert.equal((await run('/pay/open',{code})).location,redirect);
  for (const response of [await run('/pay/open',{code,back:'1'}),await run('/pay/confirm',{code,ticket:bill.ticket})]) {
    assert.match(response.html,/Оплата подтверждена/);
    assert.match(response.html,/<img src="\/brand\/cat\.svg"/);
    assert.doesNotMatch(response.html,/name="digits"/);
    assert.equal(response.location,undefined);
    assert.doesNotMatch(response.html,/\/pay\/confirm/);
  }
});

test('Одна ссылка для просмотра после оплаты и при пересчёте. СМС и доплата доступны только для разрешённого остатка',async()=>{
  const link={...bill,url,code:attempt,sync:true,contacts:[{key:'buyer',phone:'Телефон',label:'Клиент'}],
    history:[{number:'Банк-1',state:'paid',amount:30000,paid:30000,paidAt:'2026-01-01T00:00:00Z'},
      {number:'Банк-2',state:'pending',amount:20075,paid:0,createdAt:'2026-01-02T00:00:00Z'}]};
  const staff=checkoutLink=>String(paymentPanel({checkoutLink,edit_revision:3},'/payment','token'));
  const panel=staff(link);
  assert.ok(panel.includes('name="code" value="'+attempt+'"'));
  assert.ok(panel.includes('readonly value="'+url+'"'));
  assert.match(panel,/name="kopecks" value="50075"/);
  assert.match(panel,/История платежей · 2/);
  assert.match(panel,/Оплатить можно до 01\.01\.99, 22:40 МСК/);
  assert.doesNotMatch(String(customerPayment(link)),/Оплатить можно до|01\.01\.99|22:40 МСК/);
  assert.match(panel,/Банк-1[^]*01\.01\.26, 03:00 МСК[^]*Банк-2/);
  assert.match(panel,/value="sms"/);
  assert.match(String(customerPayment(link)),/Доплатить/);
  assert.doesNotMatch(String(customerPayment(link)),/Банк-1|Телефон|approved-amount/);
  for (const state of ['paid','overpaid','updating','review','cancelled','waiting','expired']) {
    const data={...link,state,canPay:false,paid:state==='overpaid'?55075:50075,due:0,overpaid:state==='overpaid'?5000:0};
    const customer=String(customerPayment(data));
    assert.ok(customer.includes('href="'+url+'"'));
    assert.doesNotMatch(customer,/Оплатить заказ|Доплатить/);
    assert.match(staff(data),/data-copy-payment/);
    assert.doesNotMatch(staff(data),/value="sms"|Телефон/);
    const page=await routes({summary:async()=>data})('/pay/open',{code});
    assert.doesNotMatch(page.html,/\/pay\/confirm|name="ticket"|Банк-1|Телефон/);
    if (state==='overpaid') assert.match(page.html,/Переплата<\/dt><dd>50 ₽/);
  }
  assert.match(String(paymentBadge({...bill,state:'paid',utPaid:50075,bankPaid:0})),/Оплата · Оплачено/);
});

test('При доплате статус 1С сравнивается с суммой всех подтверждённых операций',()=>{
  const order={total:500.75,points_used:0,details:{payment:'online',sberLink:true},
    payment_check:{state:'paid',amount:20075},checkoutLink:{total:50075,bankPaid:50075},
    ut_payment:{total:50075,paid:30000,due:20075,state:'partial',checked_at:'2026-01-01T00:00:00Z',stale:false}};
  assert.equal(ut.status(order).label,'Оплачен частично');
  assert.match(ut.status(order).reason,/Повторно деньги не принимайте/);
  assert.equal(ut.status({...order,checkoutLink:{total:50075,bankPaid:30000}}).reason,'');
});
