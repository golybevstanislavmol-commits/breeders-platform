'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('Подсказки · область, разбор полной строки, квартира и адрес без зоны',async()=>{
 const {choices}=require('../src/services/v2/shipHints');
 const config={enabled:false,zones:[{active:true,include:['Московская область / Пушкино','Другая область / Пушкино','ФИАС 123']}]};
 const both=await choices({city:'пушк'},[],config);
 assert.equal(both.choices.length,2);
 assert.ok(!both.matched&&!both.complete);
 const full=await choices({city:'Москва',street:'Рязань, ул. Ленина, д. 10 к. 2, кв. 927, домофон 73'},[],config);
 assert.equal(full.complete,true);assert.equal(full.matched,false);
 assert.equal(full.choices[0].city,'Рязань');
 assert.equal(full.choices[0].street,'ул. Ленина, д. 10 к. 2');
 assert.doesNotMatch(JSON.stringify(full),/927|73/);
 const same=await choices({city:'Тула',street:'Ленина, д. 3'},[],config);
 assert.equal(same.choices[0].city,'Тула');
 assert.equal((await choices({city:'Тула',street:'8 Марта'},[],config)).complete,false);
});

test('Подсказки · изоляция личной книги, группы и получателей, служебная форма не раскрывает адреса',async t=>{
 const {browser,manager,one}=await purchase(t);
 const a=await browser('breeder'),b=await browser('breeder');
 const book='/app/checkout/addresses',url=book+'/suggest',desk='/manager/v2-orders/addresses/suggest';
 await a.visit(book,{action:'address',city:'Москва',street:'Берёзовая, 25',flat:'876',intercom:'992',note:'Во дворе'});
 const form=(await a.visit(book)).html;
 assert.match(form,/data-address-hints/);assert.match(form,/v2Address.js/);
 for(const [kind,recipientOther,street] of [['breeder',false,'Березовая, 26'],['owner',false,'Березовая, 27'],['breeder',true,'Березовая, 28']]){
   await one(`INSERT INTO orders(user_id,items,address,total,status,details)
     VALUES ($1,'[]','Личный адрес',200,'delivered',$2) RETURNING id`,a.uid,{version:2,kind,method:'delivery',city:'Москва',street,recipientOther});
 }
 const q={city:'Москва',street:'берез'};
 const result=(await a.visit(url,q,200)).html;
 assert.deepEqual(JSON.parse(result).choices.map(x=>x.street),['Берёзовая, 25','Березовая, 26']);
 assert.doesNotMatch(result,/876|992|Во дворе/);
 assert.doesNotMatch((await b.visit(url,q,200)).html,/Бер[её]зовая/);
 assert.doesNotMatch((await manager.visit(desk,q,200)).html,/Бер[её]зовая/);
 await a.visit(desk,q,403);
 await a.visit(url,{...q,user_id:b.uid},422);
 await a.visit(url,{city:'а'.repeat(121)},422);
 assert.equal((await one('SELECT count(*)::int AS n FROM user_addresses WHERE user_id=$1',a.uid)).n,1);
});

test('Менеджер выбирает адрес только своего покупателя и меняет доставку только для заказа',async t=>{
  const {browser,manager,one}=await purchase(t);
  const a=await browser('breeder'),b=await browser('breeder');
  const {id}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES ('Клуб','Тестовый корм','2 кг',990,'DELIVERY-1') RETURNING id");
  for(const [user,street] of [[a,'Берёзовая, 25'],[b,'Осенняя, 98']]){
    await user.visit('/app/checkout/addresses',{action:'address',city:'Москва',street,flat:'78',note:'Вход со двора'});
  }
  const path='/manager/v2-orders/create/'+a.uid;
  const first=await manager.visit(path);
  assert.match(first.html,/data-desk-address=.+Берёзовая/);
  assert.match(first.html,/id="df-full-address"/);
  assert.match(first.html,/deskAddress.js/);
  assert.doesNotMatch(first.html,/Осенняя|name="saveRecipient"/);
  const form={...first.hidden,['qty_'+id]:1,method:'delivery',addressId:'new',addressBase:'new',
    city:'Москва',street:'Малая, 11',flat:'2',entrance:'3',floor:'4',intercom:'002',
    recipient:'other',recipientName:'Получатель',recipientPhone:'+79000002444',contact:'call',
    payment:'online',orderNote:'Позвонить',comment:'Позвонить при въезде',redeem:'0'};
  const second=await manager.visit(path,{...form,action:'recalc'},200);
  await manager.visit(path,{...form,...second.hidden,action:'submit'});
  const order=await one('SELECT details FROM orders WHERE user_id=$1',a.uid);
  for(const key of ['city','street','flat','floor','entrance','intercom','orderNote','comment','recipientName'])
    assert.equal(order.details[key],form[key],key);
  assert.equal((await one('SELECT count(*)::int AS n FROM user_addresses WHERE user_id=$1',a.uid)).n,1);
  assert.equal((await one('SELECT street FROM user_addresses WHERE user_id=$1',a.uid)).street,'Берёзовая, 25');
});
