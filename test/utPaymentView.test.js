const test = require('node:test');
const assert = require('node:assert/strict');
const payment = require('../src/utPaymentView');
const desk = require('../src/deskView');
const archive = require('../src/managerArchiveView');
const clients = require('../src/managerClients');
const admin = require('../src/adminViews');
const { clientOrders } = require('../src/adminClientOrders');

const snapshot={state:'paid',total:'10050',paid:'10050',due:'0',stale:false,
  checked_at:'2026-12-24T21:16:00+00:00',closed:false};
const site={id:1,subject:'u5',user_id:5,created_at:new Date(),items:[],phones:[],status:'new',
  total:105.45,points_used:10,details:{method:'courier',delivery_price:5.05,payment:'online'},
  edit_revision:2,readOnly:true,ut_payment:snapshot};
const old={id:2,num:'012',archived:true,items:[],data:{},phones:[],status:'Закрыт',
  posted:true,total:'100.50',currency:'руб.',points_used:0,ut_payment:snapshot};
const detail = (o,base='/manager/orders') => String(desk.detail(base,o,[],'','',new Map(),[],{rows:[]},0));
const render = (diff,opts={detail:true}) => String(payment.render({...site,ut_payment:{...snapshot,...diff}},opts));

test('1С summary uses order total after points plus delivery, reconciling kopecks exactly',()=>{
  assert.equal(payment.dueKopecks(site),10050);
  for (const [state,paid,due,label,amounts] of [
    ['paid',10050,0,'Оплачен','Оплачено 100,5 ₽ · Остаток 0 ₽'],
    ['unpaid',0,10050,'Не оплачен','Оплачено 0 ₽ · Остаток 100,5 ₽'],
    ['partial',775,9275,'Оплачен частично','Оплачено 7,75 ₽ · Остаток 92,75 ₽'],
    ['extra',10825,-775,'Переплата','Оплачено 108,25 ₽ · Переплата 7,75 ₽'],
  ]) {
    const out=render({state,paid,due});
    assert.ok(out.includes('1С · '+label));
    assert.ok(out.includes(amounts));
    assert.match(out,/25.12.26, 00:16 МСК/);
    assert.equal(out.includes('ds-payment-paid'),state==='paid');
  }
});

test('invalid, unverified, old or conflicting snapshots never show green or suggest an amount',()=>{
  for (const diff of [{state:'review'},{state:'pending'},{stale:true},{stale:null},
    {total:10051,paid:10051},{paid:null},{due:null},{paid:'9007199254740993'},
    {paid:10049,due:1},{due:-1},{state:'extra'},{paid:'<script>'}]) {
    for (const detail of [true,false]) {
      const out=render(diff,{detail});
      assert.match(out,/1С · Требуется сверка/);
      assert.match(out,/25.12.26, 00:16 МСК/);
      assert.doesNotMatch(out,/ds-payment-paid|Оплачено|Остаток|<script>/);
    }
  }
  assert.match(render({checked_at:'invalid'}),/Время сверки неизвестно/);
  assert.match(render({checked_at:null}),/Требуется сверка/);
  for (const delivery_price of [null,'','0.001',-1]) {
    assert.match(String(payment.render({...site,details:{method:'courier',delivery_price},total:110.5})),/Требуется сверка/);
  }
  assert.equal(payment.render({...site,ut_payment:null}),'');
});

test('staff order details show 1С and a separate bank check, no duplicate bank placeholder',()=>{
  const bank={state:'pending',revision:2,amount:10050,checkedAt:snapshot.checked_at};
  for (const base of ['/manager/orders','/admin/desk']) {
    const out=detail(site,base);
    assert.equal(out.match(/1С · Оплачен/g)?.length,2);
    assert.match(out,/Оплачено 100,5 ₽ · Остаток 0 ₽/);
    assert.doesNotMatch(out,/Оплата не проверена|Сбер/);
    assert.match(detail({...site,payment_check:bank},base),/Сбер · Ожидает оплаты/);
    const conflict=detail({...site,payment_check:{...bank,state:'paid'},
      ut_payment:{...snapshot,state:'unpaid',paid:0,due:10050}},base);
    assert.match(conflict,/Проверьте расхождение с 1С/);
    assert.doesNotMatch(conflict,/Остаток 100,5/);
    assert.match(detail({...site,ut_payment:null},base),/Оплата не проверена/);
    assert.doesNotMatch(detail({...site,total:106},base),/ds-payment-paid/);
  }
});

test('staff lists, customer history and archive link statuses to their own totals',async()=>{
  for (const base of ['/manager/orders','/admin/desk']) {
    const out=String(desk.queue(base,{rows:[site],view:'open',counts:{},filters:{},page:1},null,[old],1));
    assert.equal(out.match(/1С · Оплачен/g)?.length,2);
  }
  for (const shop of [true,false]) {
    const out=String(archive.index({rows:[shop?site:old],shop,page:1}));
    assert.match(out,/1С · Оплачен/);
  }
  const customer=String(clients.card({selected:{subject:'u5',name:'Клиент'},rows:[],fields:{},viewerId:7},
    {orders:[{...site,details:undefined,method:'courier',fee:'5.05'},old],actions:[],addresses:[]},''));
  assert.equal(customer.match(/1С · Оплачен/g)?.length,2);
  assert.match(String(admin.orders({list:[site],counts:{}})),/1С · Оплачен/);
  assert.match(String(await clientOrders({query:async()=>({rows:[site]})},'u5')),/1С · Оплачен/);
  assert.match(String(archive.detail(old,new Map())),/Оплачено 100,5 ₽ · Остаток 0 ₽/);
  for (const change of [{posted:false},{currency:'USD'},{total:100.51},{status:'Отменён'}]) {
    assert.match(String(archive.detail({...old,...change},new Map())),/Требуется сверка/);
  }
});
