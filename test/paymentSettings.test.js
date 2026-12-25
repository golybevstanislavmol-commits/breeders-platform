const test = require('node:test');
const assert = require('node:assert/strict');
const co = require('../src/checkout');
const {reviewPayment} = require('../src/orderFlow');
const {reason} = require('../src/cancelPayment');
const {eligible} = require('../src/payments/orderBill');
const draft = require('../src/orderDraft');

test('Свой способ оплаты не разрешает автоматическую выдачу ссылки и сохраняет правила отмены', () => {
  for (const mode of ['receipt','prepaid']) {
    const errors = [];
    const stored = co.configFromForm({courier:'1', new_payment_label:'Свой вариант',
      new_payment_onec:'СистемаБыстрыхПлатежей', new_payment_mode:mode, new_payment_enabled:'1'},co.config(),errors);
    assert.deepEqual(errors, []);
    const cfg = co.config(JSON.stringify(stored));
    const [payment] = cfg.payments;
    assert.equal(cfg.payments.length,1);
    const {details, errors:issues} = co.parseCheckout({payment, method:'courier',city:'Москва',street:'Тестовая 3'},
      cfg,{name:'Тест',phone:'+79000000001'},[]);
    assert.deepEqual(issues,[]);
    const order = {status:'confirmed', points_used:0, total:100, items:[{price:100,qty:1}], details};
    assert.equal(reviewPayment(order),mode==='prepaid');
    assert.equal(!!reason(order),mode==='prepaid');
    assert.equal(eligible({...order, exchange:'synced',details:{...details,delivery_price:0}}),false);
    const body={revision:'a'.repeat(43),seq:'1',draft:JSON.stringify({fields:{payment},lines:[]})};
    assert.equal(draft.parse(body).fields.payment,payment);
  }
});

test('Похожие названия, многострочные подписи и неправильные формы не проходят проверку', () => {
  const fields = {payments:'online',new_payment_label:'Терминал',new_payment_mode:'receipt',new_payment_onec:''};
  const current = co.config(JSON.stringify(co.configFromForm(fields)));
  for (const change of [
    {new_payment_label:' ТЕРМИНАЛ '}, {new_payment_label:'Оплата   по ссылке'},
    {new_payment_label:'Карта\nОтдать без оплаты'}, {new_payment_label:['Карта','СБП']},
    {new_payment_label:'a'.repeat(81)}, {new_payment_label:'Почта',new_payment_hint:'a'.repeat(181)},
    {new_payment_label:'Почта',new_payment_onec:'БонусныеБаллы'}, {new_payment_label:'Почта',new_payment_mode:''}
  ]) {
    const errors=[];
    co.configFromForm({...fields,...change},current,errors);
    assert.ok(errors.length);
    assert.equal(current.customPayments.length,1);
  }
  const form=co.config(JSON.stringify(co.configFromForm({...fields,new_payment_label:'Карта <пример>'},current)));
  const page=String(co.adminSettings({cfg:form,token:'t',revision:'r'}));
  assert.ok(page.includes('Карта &lt;пример&gt;'));
  assert.ok(!page.includes('Карта <пример>'));
});
