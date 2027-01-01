'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {update,render,assets}=require('../logisticsPickup.cts');
const {config,dayOptions,deliveryPrice}=require('../../src/checkout');
const {locations}=require('../../src/pickup');
const {page:deskPage}=require('../desk.cts');
const {shopScreen}=require('../dist/server.cjs');
const {moscowDay}=require('../../src/delivery/runs');

const payments={paymentOptionsVersion:3,payments:['online','custom_r_1111111111111111'],
  customPayments:[{key:'custom_r_1111111111111111',label:'Скрытое название',hint:'Не показывать'}],
  onecPaymentForms:{online:'Скрытая привязка'},extra:{untouched:true}};
const base={token:'csrf',revision:'current',courier:'1',courier_price:'450',free_from:'3000',
  courier_note:'  Доставим до двери  ',days:'3',slots:'10–12\r\n\n  14–18  '};
const moscow={pickup_enabled_0:'1',pickup_address_0:'  Лесная,  2  ',pickup_hours_0:'Пн–пт 10–18',pickup_note_0:'Въезд <А>'};
const page=(checkout={},extra={})=>render({token:base.token,revision:base.revision,checkout,...extra});

test('Админская форма одна для всех складов, без копий кнопки и полей оплаты',()=>{
  const output=page(payments,{zones:{enabled:true}});
  assert.match(output,/action="\/admin\/checkout" method="post"/);
  assert.match(output,/name="token" value="csrf"/);
  assert.match(output,/name="revision" value="current"/);
  assert.equal((output.match(/<button\b/g)||[]).length,1);
  assert.match(output,/Стоимость и даты определяются по маршруту/);
  for(const city of ['Москва','Краснодар','Санкт-Петербург'])assert.match(output,new RegExp('Самовывоз · '+city));
  assert.doesNotMatch(output,/Скрытая привязка|Скрытое название|custom_r_|payments|onec_form|Варшавка/);
  const names=[...output.matchAll(/ name="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(names).size,names.length);
  for(const m of output.matchAll(/href="([^"?]+)\?v=\d+"/g)){
    assert.equal(assets.get(m[1])?.type,'text/css');
    assert.ok(assets.get(m[1]).body.length);
  }
});

test('Самовывоз и тариф меняются вместе, оплата и посторонние поля остаются в исходном виде',()=>{
  const before=structuredClone(payments);
  const saved=update(payments,{...base,...moscow,pickup_address_1:'Скрытый адрес',pickup_enabled_2:'1',pickup_address_2:'Мира, 5'});
  assert.deepEqual(payments,before);
  for(const key of Object.keys(payments))assert.deepEqual(saved[key],before[key]);
  assert.deepEqual(saved.pickup_points,['Варшавка','СПБ']);
  assert.equal(saved.pickup_locations[1].address,'Скрытый адрес');
  const cfg=config(JSON.stringify(saved));
  assert.deepEqual(locations(cfg)[0],{city:'Москва',point:'Варшавка',address:'Лесная, 2',hours:'Пн–пт 10–18',note:'Въезд <А>'});
  assert.deepEqual(locations(cfg).map(p=>p.city),['Москва','Санкт-Петербург']);
  assert.equal(deliveryPrice(cfg,'pickup',1000),0);
  assert.equal(deliveryPrice(cfg,'courier',2999),450);
  assert.equal(deliveryPrice(cfg,'courier',3000),0);
  assert.deepEqual(saved.slots,['10–12','14–18']);
  assert.equal(saved.courier_note,'Доставим до двери');
  assert.equal(saved.days,3);
  assert.match(page(saved),/Въезд &lt;А&gt;/);
});

test('Старый ключ выдачи сохраняется при изменении адреса. Для выключенных складов можно сохранить данные заранее',()=>{
  const {courier,...onlyPickup}=base;
  const legacy={pickup:true,pickup_points:['Москва, Старая 1 · 10–18']};
  const saved=update(legacy,{...onlyPickup,...moscow});
  assert.deepEqual(saved.pickup_points,legacy.pickup_points);
  assert.equal(saved.courier,false);
  assert.equal(saved.pickup_locations[0].address,'Лесная, 2');
  const partial={pickup_locations:[saved.pickup_locations[0]]};
  assert.equal((page(partial).match(/name="pickup_address_/g)||[]).length,3);
  const hidden=update(partial,{...base,days:'0',courier_price:'',free_from:'',slots:''});
  assert.equal(hidden.pickup,false);
  assert.equal(hidden.pickup_locations[0].address,'Лесная, 2');
  assert.deepEqual(hidden.pickup_points,[]);
  assert.equal(hidden.days,0);
  assert.equal(hidden.free_from,null);
  assert.equal(hidden.courier_price,null);
  assert.deepEqual(hidden.slots,[]);
});

test('Форма отклоняет недоступные способы получения, подмены и обрезку данных',()=>{
  const {courier,...noMethods}=base;
  assert.throws(()=>update({},noMethods),/Включите курьера/);
  assert.throws(()=>update({},{...base,pickup_enabled_0:'1'}),/укажите адрес/);
  for(const extra of [
    {pickup_address_1:'а'.repeat(201)},{pickup_note_0:'\u0001'},{pickup_enabled_99:'1'},
    {pickup_point_0:'Замена'},{payments:'online'},{new_payment_label:'Карта'},{courier:'0'},
    {slots:'д'.repeat(41)},{slots:Array(31).fill('10–12').join('\n')},{days:'15'},{days:'-1'},
    {free_from:'1e6'},{courier_price:'0.5'},{courier_price:'-20'},{courier_note:'x'.repeat(301)}
  ])assert.throws(()=>update(payments,{...base,...extra}));
});

test('После ошибки видны введённые поля, текст и адрес экранированы, настройки не изменились',()=>{
  const values={...base,...moscow,pickup_note_1:'"><script>bad()</script>',slots:'</textarea><script>bad()</script>'};
  const html=page(payments,{values,zones:{enabled:true},error:'Введите <адрес>'});
  assert.match(html,/role="alert">Введите &lt;адрес&gt;/);
  assert.match(html,/name="pickup_address_0"[^>]*value="  Лесная,  2  "/);
  assert.match(html,/name="pickup_enabled_0"[^>]*checked/);
  assert.match(html,/&lt;script&gt;bad/);
  assert.doesNotMatch(html,/<script>/);
  assert.equal(payments.pickup_locations,undefined);
});

test('Только у покупателя общий тариф ограничивает даты от завтра по Москве. Маршруты и менеджер сохраняют собственные правила',()=>{
  const cfg=config(JSON.stringify(update({},{...base,...moscow})));
  const [first,,last]=dayOptions(cfg);
  const customer=(days,date,delivery)=>shopScreen({screen:'checkout',kind:'breeder',items:[],email:{text:'',limit:160},
    sections:{settings:{...cfg,days,delivery},points:[],rules:require('../checkoutTerms.mts'),values:{method:'delivery',date}}});
  const dateField=html=>html.match(/<input\b(?=[^>]*type="date")(?=[^>]*name="date")[^>]+>/)?.[0];
  const date=dateField(customer(3,last.value));
  assert.ok(date.includes('min="'+first.value+'"'));
  assert.ok(date.includes('max="'+last.value+'"'));
  assert.ok(date.includes('value="'+last.value+'"'));
  assert.doesNotMatch(date,/required/);
  assert.match(dateField(customer(3,moscowDay(4))),/value=""/);
  assert.equal(dateField(customer(0)),undefined);
  for(const body of [customer(0,'',{enabled:true}),customer(undefined),deskPage({settings:cfg,warehouses:[]},{role:'manager',token:'token'})]){
    assert.ok(dateField(body).includes('min="'+moscowDay()+'"'));
    assert.doesNotMatch(dateField(body),/max=/);
  }
});

test('Общий период проверяется на сервере с учётом роли, режима и ревизии формы',()=>{
  const {terms,config,allowedDate}=require('../deskTerms.mts');
  const settings=config(update({},{...base,...moscow}));
  const input={method:'courier',city:'Москва',street:'Лесная, 2',payment:'online',expected_delivery:'450'};
  const verify=(date,customer=true,actual=settings)=>terms({settings:actual},{...input,date},1000,{settings,customer});
  for(const date of ['',moscowDay(1),moscowDay(3)])assert.equal(verify(date).fee,450);
  for(const date of [moscowDay(),moscowDay(4),'2042-02-31'])assert.match(verify(date).error,/дату/);
  for(const date of [moscowDay(),moscowDay(4)])assert.equal(verify(date,false).fee,450);
  const disabled=config({...settings,days:0});
  assert.match(verify(moscowDay(1),true,disabled).error,/изменились/);
  assert.equal(allowedDate(disabled,'',true),true);
  assert.equal(allowedDate(disabled,moscowDay(1),true),false);
  assert.equal(allowedDate(config(),moscowDay(14),true),true);
  assert.equal(allowedDate(config({days:0},{config:{enabled:true}}),moscowDay(21),true),true);
  assert.equal(config({days:'42'}).days,14);
  assert.equal(config({days:'0'}).days,0);
});
