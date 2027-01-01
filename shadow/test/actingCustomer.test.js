'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {openStore}=require('../store.cts');
const {search,resolve,historyView}=require('../actingCustomer.cts');

const phone='+79000000001',date='2026-10-12T00:00:00Z';
function order(id,uid=7,kind='breeder',contact={}){
  return {id:String(id),events:[],related:{buyer:{id:uid,name:'Семён Лапин',city:'Москва',
      kennel:'Пример',phone,email:'private-email',...contact},ut:{number:'00УТ-0'+id,ref:'private-ref'}},
    order:{id,user_id:uid,total:'100.50',status:'delivered',created_at:date,manager_note:'private-note',
      details:{kind,method:'delivery',city:'Тула',street:'Цветочная, 1',flat:'private-flat',intercom:'private-code',
        payment:'cash',recipientPhone:phone,delivery_price:50.45},
      items:[{product_id:12,qty:2,sku:'001',name:'Корм',pack:'1 кг',price:50.25,ref:'private-item'}]}};
}
function publish(store,rows){
  store.page(rows);
  store.publish({source:'test',readOnly:true,count:rows.length},date);
}
function fixture(t,rows){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  publish(store,rows);
  return store;
}

test('Поиск по сайту, номеру 1С, телефону или имени выдаёт только карточку покупателя',t=>{
  const store=fixture(t,[order(100),order(4)]);
  for(const q of ['100','№ 100','00ут-0100','8 (900) 000-00-01','лапин семен','Пример']){
    assert.deepEqual(search(store,q),[{subject:'u7',role:'breeder',count:2,name:'Семён Лапин',phone,city:'Москва'}]);
  }
  for(const q of [null,'','\0','private','Цветочная','неизвестный','а'.repeat(161)])assert.deepEqual(search(store,q),[]);
  for(const key of ['u07','c7','7','u7a','u0','u8',['u7'],null,phone])assert.equal(resolve(store,key),null);
  for(const role of ['admin','applicant','manager','owner','toString'])assert.equal(resolve(store,'u7',role),null);
});

test('Покупки и профиль изолированы по ID и номеру, совпадение телефона не связывает пользователей',t=>{
  const other=order(101,8,'owner',{name:'Чужой клиент'});
  other.order.items[0].name='Чужой товар';
  const rows=[order(3),order(18),other,order(1,7,'owner',{phone:'+79000000002'}),
    order(6,9,'owner',{desk_guest:true}),order(50,10,'owner',{stopped:true}),order(51,11,'owner',{unavailable:true})];
  rows[1].order.details.for_other=true;
  rows[1].order.details.street='Чужая улица';
  const store=fixture(t,rows);
  const before=store.orderRevision;
  const target=resolve(store,'u7');
  assert.deepEqual(target.personal,{name:'Пример',city:'Тула',street:'Цветочная, 1',entries:[],favorites:[]});
  assert.equal(target.shop.kind,'breeder');
  assert.deepEqual(target.shop.history.map(r=>r.number),[18,3]);
  assert.equal(target.shop.history[0].total,15095);
  assert.equal(target.shop.history[0].items[0].sum,10050);
  assert.doesNotMatch(JSON.stringify(target),/private|Чуж|79000000002/i);
  for(const key of ['u9','u10','u11'])assert.equal(resolve(store,key),null);
  assert.equal(resolve(store,'u8').personal.name,'');
  target.personal.name='Подмена';
  target.shop.history[0].items[0].name='Подмена';
  target.shop.lines.set(12,1);
  const fresh=resolve(store,'u7');
  assert.equal(fresh.personal.name,'Пример');
  assert.equal(fresh.shop.history[0].items[0].name,'Корм');
  assert.equal(fresh.shop.lines.size,0);
  assert.equal(store.orderRevision,before);
  assert.deepEqual(store.trials(),[]);
});

test('У прежнего заказа без категории выбор вида обязателен, удаление заказа или стоп закрывает доступ',t=>{
  const first=order(7,7,null,{desk_guest:true});
  const store=fixture(t,[first]);
  assert.equal(search(store,'№ 7')[0].role,null);
  assert.equal(resolve(store,'u7'),null);
  for(const role of ['breeder','owner']){
    const card=resolve(store,'u7',role);
    assert.equal(card.shop.kind,role);
    assert.equal(card.personal.street,'');
  }
  publish(store,[order(7,7,'owner'),order(10,7,'breeder')]);
  assert.equal(search(store,'№ 7')[0].role,null);
  assert.equal(resolve(store,'u7'),null);
  publish(store,[order(7,7,'owner')]);
  assert.equal(resolve(store,'u7','breeder'),null);
  assert.equal(resolve(store,'u7').role,'owner');
  publish(store,[order(7,7,'owner',{stopped:true})]);
  assert.equal(resolve(store,'u7','owner'),null);
  publish(store,[]);
  assert.deepEqual(search(store,'№ 7'),[]);
});

test('В истории цены из заказов, дата, доставка и этап. Ссылка только для совпавшей фасовки. Нет отправки форм',t=>{
  const latest=order(9,7,'owner');
  Object.assign(latest.order,{total:'183.15',status:'confirmed',warehouse_status:'prepared'});
  Object.assign(latest.order.details,{version:2,feeCents:9900});
  Object.assign(latest.order.items[0],{name:'<script>корм</script>',unit:5025,cash:8415});
  const store=fixture(t,[latest]);
  const {shop:{history},role}=resolve(store,'u7');
  assert.equal(history[0].total,18315);
  assert.equal(history[0].items[0].sum,8415);
  const product={id:12,sku:'001',pack:'1 кг',owner:1200000};
  const list=historyView(history,role,{products:[product]}).content;
  assert.ok(list.includes('/purchases?order=9'));
  const card=p=>require('../customerHistory.cts').card({readOnly:true,role},history[0],role,{products:[p]}).content;
  const markup=card(product);
  for(const part of ['Заказ № 9','Подготовлен','&lt;script&gt;','84,15 ₽','Доставка</dt><dd>99 ₽','183,15 ₽','/catalog?kind=owner&amp;id=12'])
    assert.ok(markup.includes(part),part);
  assert.doesNotMatch(list+markup,/<script>|<form|private|Пробный заказ|Повторить|1200000/);
  for(const changed of [{sku:'другой'},{pack:'2 кг'}])
    assert.doesNotMatch(card({...product,...changed}),/href="\/catalog/);
});
