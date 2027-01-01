'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const {client,clients,addresses,resolveBuyer,products}=require('../deskLookup.cts');

const phone='+79000000001',stamp='2026-12-29T00:00:00.000Z';
function order(id,{uid=27,buyer={},details={},order={}}={}){
  return {id:String(id),events:[],related:{buyer:{id:uid,name:'Семён Лапин',phone,
    city:'Москва',email:'private@example.org',kennel:'Тестовый питомник',...buyer}},
    order:{id,user_id:uid,status:'delivered',total:3900,details:{method:'delivery',kind:'owner',
      city:'Москва',street:'Тестовая, 1',floor:'5',recipientPhone:phone,intercom:'secret',...details},...order}};
}
function publish(store,rows){
  store.page(rows);
  store.publish({count:rows.length,source:'test',readOnly:true},stamp);
}
function data(t,rows){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  publish(store,rows);
  return store;
}
test('Клиент по заказу, телефону и имени · один subject и только реквизиты карточки',t=>{
  const record=order(42);
  record.related.ut={number:'СПБ-007',ref:'private'};
  const s=data(t,[record,order(17),order(1,{uid:28,buyer:{name:'Тёзка',phone:'+79000000002'}})]);
  const card={subject:'u27',name:'Семён Лапин',phone,city:'Москва',kind:'owner',hasAddresses:true};
  for(const q of ['№ 42','заказ #42','17','СПБ-007','СЕМЕН лапин','Питомник Семён','8 (900) 000-00-01']){
    assert.deepEqual(clients(s,{q}).items,[card],q);
  }
  assert.deepEqual(clients(s,{phone:'+7 900 000‑00‑01'}),{items:[card],conflict:true});
  assert.deepEqual(clients(s,{phone:'0001',q:'Семен'}),{items:[],conflict:false});
  assert.deepEqual(client(s,'u27'),card);
  const selected=resolveBuyer(s,'u27');
  assert.equal(selected.buyer.id,27);
  assert.equal(selected.buyer.kind,'owner');
  assert.equal(selected.row.id,'42');
  for(const subject of ['c27','u027','u28 suffix','27',undefined,['u27'],'new','u0','u99']){
    assert.equal(resolveBuyer(s,subject),null);
    assert.equal(client(s,subject),null);
    assert.deepEqual(addresses(s,subject),{items:[]});
  }
});
test('Недоступные записи, смена привязки, исчезновение и возврат заказа сбрасывают индекс',t=>{
  const s=data(t,[order(1),order(2,{uid:41,buyer:{desk_guest:true}}),
    order(3,{uid:42,buyer:{phone:null}}),order(4,{uid:43,order:{user_id:27}})]);
  assert.deepEqual(clients(s,{phone}).items.map(i=>i.subject),['u27']);
  for(const q of ['№2','№3','№4','private','secret','900',''])assert.deepEqual(clients(s,{q}).items,[]);
  publish(s,[order(1,{uid:28,buyer:{phone:'+79000000002'}})]);
  assert.equal(resolveBuyer(s,'u27'),null);
  assert.deepEqual(clients(s,{phone}).items,[]);
  assert.equal(client(s,'u28').phone,'+79000000002');
  assert.deepEqual(addresses(s,'u28').items,[]);
  publish(s,[]);
  assert.equal(resolveBuyer(s,'u28'),null);
  publish(s,[order(1)]);
  assert.equal(client(s,'u27').name,'Семён Лапин');
});
test('Адреса с домофоном только из собственных доставленных заказов, без дублей и чужих получателей',t=>{
  const s=data(t,[order(51), order(52,{details:{street:' ТЕСТОВАЯ,  1 '}}),
    order(57,{details:{method:'courier',addr:{city:'Тула',street:'Примерная, 2',flat:'3',intercom:'secret'}}}),
    order(60,{order:{status:'cancelled'}}),order(61,{order:{created_by:2}}),
    order(62,{details:{for_other:true}}),order(63,{details:{method:'pickup'}}),
    order(64,{details:{recipientOther:true}}),order(65,{details:{recipientPhone:'+79000000002'}}),
    order(66,{uid:28,details:{street:'Чужой адрес'}})]);
  const result=addresses(s,'u27');
  assert.deepEqual(result.items.map(a=>a.label),['Из заказа № 57','Из заказа № 52']);
  assert.deepEqual(result.items[0],{label:'Из заказа № 57',city:'Тула',street:'Примерная, 2',flat:'3',entrance:'',floor:'',intercom:'secret'});
  assert.doesNotMatch(JSON.stringify(result),/recipient|private|Чужой/);
});

const image='https://cdn.kotmatros.ru/wa-data/public/shop/products/12/43/55/images/32/3234.970.jpg';
function item(id,changes={}){
  return {id,name:'Сухой корм для взрослых кошек',brand:'Лапа',pack:'1 кг',pet:'cat',category:'dry',
    barcode:'46000000'+id,features:[['Вкус','Курица']],sku:'ART-'+id,image,cents:120045,
    onec_ref:'private-ref',onec_pack:'private-pack',onec_variant:'private-variant',onec_units:2,linked:true,...changes};
}
function snapshot(rows,excluded=[]){
  return build({rows,excluded,expected:rows.length,source:'test',readOnly:true},'test',Date.now());
}
function lookup(s,fields,stocks){
  return products(s,new URLSearchParams({browse:'1',...fields}),stocks);
}
const manual=item(9,{sku:'34100028',unpriced:true,active:false,cents:0,pack:'17 кг'});
test('Одна фасовка на строку, точный SKU и штрихкод, нулевая цена, остатки по складам без идентификаторов 1С',()=>{
  const s=snapshot([item(1),item(2,{sku:'341000280',image:'https://unsafe.test/private'}),item(3,{linked:false})],
    [manual,item(10,{active:false,priced:true}),item(11,{linked:false,unpriced:true}),
    {...manual,id:12,sku:'DEL-401'},{...manual,id:13,name:'АРХИВ пример'},
    {...manual,id:14,onec_pack:'00000000-0000-0000-0000-000000000000'},
    {...manual,id:15,onec_units:1000001},{...manual,id:16,sku:' '}]);
  const stocks=new Map([[1,{}],[9,{'Варшавка':7,'СПБ':2,internal:'private',Краснодар:-10}]]);
  const response=lookup(s,{},stocks);
  assert.equal(response.total,3);
  assert.doesNotMatch(JSON.stringify(response),/private|onec_|unsafe|internal|barcode|variant/);
  const regular=response.items.find(p=>p.id===1);
  assert.equal(regular.price,1200.45);
  assert.equal(regular.image,image);
  assert.deepEqual(regular.store_stock,{});
  const unknown=response.items.find(p=>p.id===2);
  assert.equal(unknown.image,null);
  assert.equal(unknown.store_stock,null);
  for(const q of ['34100028',manual.barcode]){
    const {items,total}=lookup(s,{q},stocks);
    assert.equal(total,1);
    assert.equal(items[0].id,9);
    assert.equal(items[0].price,0);
    assert.equal(items[0].manualPrice,true);
    assert.equal(items[0].image,image);
    assert.deepEqual(items[0].store_stock,{Варшавка:7,СПБ:2});
  }
  assert.equal(lookup(s,{available:'СПБ'},stocks).total,1);
  for(const available of ['Краснодар','private','__proto__'])assert.equal(lookup(s,{available},stocks).total,0);
  s.stale=true;
  assert.throws(()=>lookup(s,{}),/catalog_unavailable/);
  assert.throws(()=>lookup({...s,stale:false},{}),/catalog_unavailable/);
});
test('Общий с V1 разбор фасовок, выбранных фильтров, сортировки и счётчиков работает без пула БД',()=>{
  const s=snapshot([item(1),item(2,{brand:'Другая',pack:'2 кг',cents:200000}),
    item(3,{category:'wet',pet:'dog',name:'Влажный корм для собак',pack:'500 г'})],[manual]);
  const stocks=new Map([[1,{Варшавка:5}],[2,{Варшавка:8}],[9,{}]]);
  assert.equal(lookup(s,{q:'кошки',filter:'brand',value:'Другая'}).total,1);
  assert.deepEqual(lookup(s,{q:'сухой корм для кошек 2 кг'}).items.map(p=>p.id),[2]);
  assert.deepEqual(lookup(s,{q:'сухой корм до 1 кг',pmin:'1200'}).items.map(p=>p.id),[1]);
  assert.deepEqual(lookup(s,{q:'корм',pet:'cat',pmin:'1250'}).items.map(p=>p.id),[2]);
  const facets=lookup(s,{facets:'1',available:'Варшавка',brand:'Другая'},stocks);
  assert.equal(facets.total,1);
  assert.deepEqual(facets.stops,[500,1000,2000,17000]);
  const groups=Object.fromEntries(facets.groups.map(g=>[g.key,g]));
  assert.equal(groups.pack.label,'Фасовка');
  assert.equal(groups.brand.values.length,2);
  assert.ok(groups.brand.values.every(v=>v.count===1));
  assert.equal(groups.pet.values.find(v=>v.value==='cat').count,1);
  const repeated=new URLSearchParams('browse=1&pack=1+кг&pack=2+кг&sort=expensive');
  assert.deepEqual(products(s,repeated).items.map(p=>p.id),[2,1]);
  assert.equal(require.cache[require.resolve('../../src/db')],undefined);
});
test('Догрузка выдачи по 25 шт. и отказ от просроченной копии',()=>{
  const s=snapshot(Array.from({length:55},(_,i)=>item(i+1)));
  const pages=[0,25,50].map(offset=>lookup(s,{offset}));
  assert.deepEqual(pages.map(p=>[p.total,p.items.length,p.next]),[[55,25,25],[55,25,50],[55,5,null]]);
  assert.equal(new Set(pages.flatMap(p=>p.items.map(r=>r.id))).size,55);
  assert.deepEqual(products(s,new URLSearchParams('q=A')).items,[]);
});
