const test=require('node:test');
const assert=require('node:assert/strict');
const {remaining,withMethod}=require('../src/deskPaymentChange');

test('Остаток · учитываем доставку, баллы и не дублируем отражённую в 1С оплату банка',()=>{
  const order={total:325.50,points_used:25,details:{method:'courier',delivery_price:49.50},remote_ref:'order',
    ut_payment:{total:'35000',paid:'10000',due:'25000',state:'partial',stale:false,closed:false,checked_at:new Date()}};
  assert.equal(remaining(order,0),25000);
  const page={page_ref:'order',ut_total:'35000',ut_paid:'10000',ut_ambiguous:false,ut_checked_at:new Date()};
  assert.equal(remaining(order,10000,page),25000);
  assert.equal(remaining(order,10000,{}),0,'Нет подтверждения, что поступления банка вошли в 1С');
  assert.equal(remaining(order,10000,{...page,ut_ambiguous:true}),0);
  assert.equal(remaining(order,10000,{...page,page_ref:'another'}),0);
  assert.equal(remaining(order,0,{...page,ut_paid:35000,ut_checked_at:new Date(Date.now()+10000)}),0);
  assert.equal(remaining(order,0,{...page,ut_total:30000,ut_checked_at:new Date(Date.now()+10000)}),0);
  assert.equal(remaining(order,35000),0);
  assert.equal(remaining(order,45000),0);
  for(const p of [{...order.ut_payment,stale:true},null,{...order.ut_payment,total:'30000'},
      {...order.ut_payment,paid:'35000',due:'0',state:'paid'},
      {...order.ut_payment,paid:'35001',due:'-1',state:'extra'}])
    assert.equal(remaining({...order,ut_payment:p},0),0);
  assert.equal(remaining({...order,details:{method:'courier',delivery_price:null}},0),0);
  assert.equal(remaining({...order,status:'cancelled'},0),0);
});

test('Отдельное действие заменяет служебные строки. Сохраняет ручную приписку и остальные реквизиты',()=>{
  const method={payment:'qr_cash',onecPaymentForm:'Наличная'};
  const old={method:'courier',payment:'online',sberLink:true,sberNumberLink:true,offer:{discount:10},addr:{city:'Тверь'}};
  const notes={order:'Оплата: По ссылке\nПозвонить заранее',delivery:'Оплата: По ссылке\nПеред выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.\nСлужебный вход'};
  const o={details:{...old,onecNotes:notes},displayNotes:notes};
  const next=withMethod(o,method);
  assert.equal(withMethod({details:{...old,method:'pickup'}},method).delivery_price,0);
  assert.equal(next.onecNotes.delivery,'Оплата: QR или наличные при получении\nСлужебный вход');
  assert.match(next.onecNotes.order,/при получении\nПозвонить заранее/);
  assert.deepEqual(next.offer,old.offer);
  assert.deepEqual(next.addr,old.addr);
  assert.equal(next.sberLink,undefined);
  assert.equal(next.sberNumberLink,undefined);
  assert.equal(o.details.sberLink,true);
  assert.equal(o.details.payment,'online');
  assert.equal(next.onecPaymentForm,'Наличная');
});

test('Служебные строки в комментариях УТ меняются без перезаписи адреса, свободного текста и переводов строк',()=>{
  const old={payment:'qr_cash',method:'courier',delivery_price:0};
  const note='Оплата: QR или наличные при получении';
  const manual='Для курьера: позвонить\r\nК получению: 50 ₽\r\n'+note;
  const notes={
    order:'Получатель: А\r\n'+note+'\r\nКомментарий: свои условия\r\n'+note,
    delivery:'Когда: 15:00\r\n'+note+'\r\nК получению: 350 ₽\r\nВход со двора\r\n'+manual
  };
  const o={details:{...old,onecNotes:notes},points_used:0,total:350};
  const next=withMethod(o,{payment:'online'});
  assert.equal(next.onecNotes.order,notes.order.replace(note,'Оплата: По ссылке'));
  const warning='Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
  assert.equal(next.onecNotes.delivery,'Когда: 15:00\r\nОплата: По ссылке\r\n'+warning+'\r\nВход со двора\r\n'+manual);
  const back=withMethod({...o,details:next},old);
  assert.equal(back.onecNotes.delivery,notes.delivery.replace('К получению: 350 ₽\r\n',''));
  assert.equal(back.onecNotes.order,notes.order);
  const edited='Особое условие\nОплата: по договорённости\nК получению: 10 ₽';
  assert.equal(withMethod({...o,displayNotes:{order:edited,delivery:edited}},{payment:'online'}).onecNotes.delivery,edited);
});

test('После уменьшения заказа с 36 222 до 32 701 ₽ прежнюю сумму не поручаем курьеру',()=>{
  const label='Оплата: QR или наличные при получении';
  const warning='Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
  const manual='Для курьера: позвонить\r\n'+label+'\r\nК получению: 36 222 ₽';
  function change(delivery){
    const o={total:32701,points_used:0,details:{payment:'qr_cash',method:'courier',delivery_price:0,
      onecNotes:{order:'',delivery}}};
    return withMethod(o,{payment:'online'}).onecNotes.delivery;
  }
  for(const amount of ['36 222 ₽','36\u00a0222 ₽','36\u202f222 ₽','36222 ₽','36 222,50 ₽']){
    assert.equal(change(label+'\r\nК получению: '+amount+'\r\n'+manual),
      'Оплата: По ссылке\r\n'+warning+'\r\n'+manual);
  }
  const {collectionLine}=require('../src/onec/paymentNotes');
  for(const note of ['36 22 ₽','-350 ₽','36 222,001 ₽','100 ₽ плюс доставка','100','']){
    assert.equal(collectionLine('К получению: '+note),null);
  }
  const suffix='Вход со двора\nК получению: 36 222 ₽';
  assert.equal(change(label+'\n'+suffix),'Оплата: По ссылке\n'+warning+'\n'+suffix);
  assert.equal(change('  Для курьера : просьба\n'+label+'\nК получению: 36 222 ₽'),
    '  Для курьера : просьба\n'+label+'\nК получению: 36 222 ₽');
});
