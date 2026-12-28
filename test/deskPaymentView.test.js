const test=require('node:test');
const assert=require('node:assert/strict');
const {detail,queue}=require('../src/deskView');
const {orderPage,ordersPage}=require('../src/checkout');

const data={rows:[],filters:{all:'Все'},counts:{all:1},view:'all',team:true,page:2,pages:2};
const options=[{key:'online',label:'Оплата по ссылке'},{key:'qr_cash',label:'QR или наличные при получении'}];
const editor={version:'v1',mode:'sync',options,due:12575};
const order={
  id:10,user_id:2,created_by:1,subject:'u2',name:'Клиент',created_at:new Date(),edit_revision:1,
  status:'shipped',exchange:'synced',warehouse_state:'locked',warehouse_status:'shipped',
  items:[{name:'Корм',qty:1,price:150}],total:150,points_used:0,
  details:{method:'courier',payment:'online',delivery_price:0},
  ut_payment:{stale:false,state:'partial',total:15000,paid:2425,due:12575,checked_at:new Date()},
  checkoutLink:{url:'https://example.test/p/10',state:'pending',canPay:true,total:15000,paid:2425,due:12575,
    code:'old',contacts:[{key:'client',label:'Клиент'}],sync:true},
  paymentEditor:editor,
};
const card=(o,base='/manager/orders',token='csrf')=>String(detail(base,o,[],token,'',null,[],data,3));
const choice=o=>o.match(/<details[^>]*data-payment-choice[\s\S]*?<\/details>/)?.[0] || '';
const selected={...order,payment_choice:{payment:'qr_cash'},paymentEditor:null};
const failed={...selected,payment_choice:{...selected.payment_choice,error:'Ошибка 1С <test> & 2'},
  paymentEditor:{...editor,mode:'retry',options:[options[1]]}};

test('Менеджер и администратор меняют способ для остатка независимо от склада, с версией и защитой формы',()=>{
  for(const base of ['/manager/orders','/admin/desk']) {
    const page=card(order,base);
    const form=choice(page);
    assert.ok(form.includes('Изменить оплату'));
    assert.ok(form.includes('method="post" action="'+base+'/10/payment-method?team=1&amp;view=all&amp;page=2&amp;row=3"'));
    assert.match(form,/name="token" value="csrf"/);
    assert.match(form,/name="version" value="v1"/);
    assert.match(form,/type="radio" name="payment" value="qr_cash" required/);
    assert.doesNotMatch(form,/value="online"|checked|disabled|data-warehouse/);
    assert.match(form,/125,75 ₽/);
    assert.match(form,/>Сохранить<\/button>/);
    assert.doesNotMatch(form,/Сверьте|только на сайте|Отправить в 1С|Как в заказе/);
    assert.match(page,/data-copy-payment/);
    assert.doesNotMatch(page,/Изменить заказ/);
  }
});

test('Кнопка недоступна без прав, разрешения сервера, остатка, другого варианта, версии или CSRF',()=>{
  for(const o of [{...order,readOnly:true},{...order,paymentEditor:null},
      ...[{due:0},{due:-1},{options:[options[0]]},{version:''}].map(diff=>({...order,paymentEditor:{...editor,...diff}}))]) {
    assert.equal(choice(card(o)),'');
  }
  assert.equal(choice(card(order,'/manager/orders','')),'');
});

test('Локальная и автоматическая смена имеют одну и ту же форму без выбора отправки',()=>{
  const forms=['local','sync'].map(mode=>choice(card({...order,status:'new',
    paymentEditor:{...editor,mode,options:[{key:'cash',label:'Тест <b> & К'}]}})));
  assert.match(forms[0],/Тест &lt;b&gt; &amp; К/);
  assert.match(forms[0],/>Сохранить<\/button>/);
  assert.equal(forms[0],forms[1]);
});

test('До окончания смены менеджер видит исходный способ, цель и факты оплаты без выдачи ссылки и обратного выбора',()=>{
  const page=card(selected);
  assert.match(page,/Оплата<\/b><small>Оплата по ссылке/);
  assert.match(page,/Меняем способ оплаты · QR или наличные при получении/);
  assert.match(page,/1С · Оплачен частично/);
  assert.match(page,/Оплата · Частично оплачено/);
  assert.match(page,/Оплачено 24,25 ₽ · Остаток 125,75 ₽/);
  assert.doesNotMatch(page,/Нужна сверка с 1С|Как в заказе|data-payment-retry|data-payment-choice/);
  assert.doesNotMatch(page,/example.test|data-copy-payment|Отправить по СМС|value="sms"|value="renew"/);
  assert.match(page,/name="action" value="sync">Проверить оплату/);
  const read=card({...selected,readOnly:true});
  assert.match(read,/Меняем способ оплаты/);
  assert.equal(choice(read),'');
  assert.doesNotMatch(read,/value="sync"/);
  assert.match(String(queue('/manager/orders',{...data,rows:[selected],managers:[]},null,[],1)),/Меняем способ оплаты/);
});

test('При ошибке доступен только повтор конкретной цели по правам сотрудника с версией и CSRF',()=>{
  const page=card(failed);
  assert.match(page,/Ошибка 1С &lt;test&gt; &amp; 2/);
  const form=page.match(/<form[^>]*data-payment-retry[\s\S]*?<\/form>/)?.[0]||'';
  assert.match(form,/method="post" action="\/manager\/orders\/10\/payment-method\?team=1&amp;view=all&amp;page=2&amp;row=3"/);
  assert.match(form,/name="token" value="csrf"/);
  assert.match(form,/name="version" value="v1"/);
  assert.match(form,/type="hidden" name="payment" value="qr_cash"/);
  assert.match(form,/>Повторить<\/button>/);
  assert.doesNotMatch(form,/type="radio"|value="online"/);
  for(const o of [{...failed,readOnly:true},{...failed,paymentEditor:null},
    {...selected,paymentEditor:failed.paymentEditor},{...failed,paymentEditor:editor},
    {...failed,paymentEditor:{...failed.paymentEditor,options:[options[0]]}}]){
    assert.doesNotMatch(card(o),/data-payment-retry|data-payment-choice/);
  }
  assert.doesNotMatch(card(failed,'/manager/orders',''),/data-payment-retry/);
});

test('При смене можно проверить банк с CSRF без выдачи, продления или отправки ссылки',()=>{
  const expired={...selected,checkoutLink:{...selected.checkoutLink,state:'expired',renew:true}};
  const page=card(expired);
  const panel=page.match(/<section class="ds-payment-link"[\s\S]*?<\/section>/)?.[0]||'';
  assert.match(panel,/name="token" value="csrf"/);
  assert.match(panel,/name="action" value="sync"/);
  assert.doesNotMatch(panel,/example.test|data-copy-payment|value="sms"|value="renew"/);
  assert.doesNotMatch(card({...expired,checkoutLink:{...expired.checkoutLink,sync:false}}),/value="sync"|value="renew"/);
  assert.doesNotMatch(card(expired,'/manager/orders',''),/value="sync"/);
});

test('До окончания смены в кабинете видны текущий способ, статус и сумма без ошибки или старого перехода к оплате',()=>{
  for(const o of [selected,failed,{...failed,checkoutLink:null}]) {
    const detail=String(orderPage({o,products:[]}));
    if(o.checkoutLink){
      assert.match(detail,/24,25 ₽/);
      assert.match(detail,/125,75 ₽/);
    }
    for(const page of [detail,String(ordersPage({orders:[o]}))]){
      assert.match(page,/Оплата по ссылке/);
      assert.match(page,/150 ₽/);
      assert.doesNotMatch(page,/example.test|QR или наличные|1С|Оплатить заказ|Доплатить|Ошибка|сверк|проверка оплаты/i);
    }
  }
  assert.match(String(orderPage({o:order,products:[]})),/href="https:\/\/example.test\/p\/10"/);
});

test('Подтверждённую оплату во время смены показываем клиенту без ссылки и повторной оплаты',()=>{
  const o={...failed,checkoutLink:{...failed.checkoutLink,state:'paid',paid:15000,due:0}};
  const page=String(orderPage({o,products:[]}));
  assert.match(page,/o-payment-paid/);
  assert.match(page,/Оплачено/);
  assert.doesNotMatch(page,/example.test|Ошибка|Менеджер уточняет оплату|Оплатить заказ/);
});

test('Частичная оплата только в 1С · предупреждаем, что смена не создаёт первую ссылку на остаток',()=>{
 const o={...order,bank_history:false,details:{...order.details,payment:'qr_cash'},checkoutLink:null,
  paymentEditor:{...editor,options:[options[0]]}};
 assert.match(choice(card(o)),/Ссылка на остаток автоматически не появится/);
 assert.doesNotMatch(choice(card({...o,bank_history:true})),/Ссылка на остаток автоматически не появится/);
 assert.doesNotMatch(choice(card({...o,ut_payment:{...o.ut_payment,state:'unpaid',paid:0}})),/Ссылка на остаток автоматически не появится/);
});
