'use strict';
const test=require('node:test');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {openMemory}=require('../v2Memory');
const {create}=require('../deskBuyers');
const {clients,client,resolveBuyer,addresses}=require('../deskLookup');
const {buyerOf,pathFor}=require('../v2Checkout');

const control={id:'100',order:{id:100,user_id:31,status:'new',details:{},items:[
    {product_id:2,sku:'34100028',pack:'17 кг',price:8017,qty:1}]},
  related:{buyer:{id:31,name:'Гость клуба',phone:'79000000031',desk_guest:true},ut:{number:'00УТ-019766'}}};
const store={orderRevision:1,currentOrders:()=>[control],get:id=>String(id)==='100'?control:null};

test('Гостевой заказ найден и без связи с каталогом клиентов, чужой или отозванный выбор запрещён',()=>{
  assert.equal(pathFor(control),'/manager/v2-orders/create/31?from=100');
  assert.equal(buyerOf(control).phone,'+79000000031');
  assert.equal(client(store,'u31').guest,true);
  for(const q of ['№100','№ 100','заказ 100','00ут-019766','клуба гость'])
    assert.equal(clients(store,{q}).items[0].subject,'u31');
  for(const diff of [{stopped:true},{unavailable:true},{id:12}]){
    const row={...control,related:{buyer:{...control.related.buyer,...diff}}};
    assert.equal(pathFor(row),null);
    assert.equal(buyerOf(row),null);
  }
});

// Real V1 table names, real PostgreSQL text/array semantics, no network or
// live configuration. Every application query uses the mirror's search path.
test('Поиск, проверка профиля, книга адресов и документы УТ по текущим данным V1',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec(`
    INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES
      (11,'+79000000031','Гость Клуба','customer'),
      (12,'+79000000012','Покупатель без профиля','customer'),
      (13,'+79000000013','Номер курьера','service'),
      (14,'+79000000014','Карточка с запретом','customer');
    INSERT INTO users(id,name,phone,role,password_hash,referral_code,desk_guest,desk_contact_id)
      VALUES (31,'Гость Клуба','79000000031','breeder','!','g1',true,11),
             (32,'Пользователь','+79000000032','breeder','!','u2',false,NULL),
             (33,'Ответственный','+79000000033','manager','!','s3',false,NULL),
             (34,'Другой гость','79000000034','breeder','!','g4',true,NULL),
             (35,'Новый клиент','+79000000035','breeder','!','n5',false,NULL);
    INSERT INTO analytics_actions(subject,result,note) VALUES ('c14','stop','restricted');
    INSERT INTO kennel_sites(user_id,slug,title) VALUES (32,'test','Питомник Север');
    INSERT INTO verified_phones(uid,phone) VALUES (32,'+79000000044');
    INSERT INTO orders(id,user_id,items,address,total,status,details) VALUES
      (100,31,'[]','100',11896,'new','{}'),
      (101,32,'[]','101',500,'new','{"method":"courier","addr":{"city":"Москва","street":"Улица, 42","flat":"7","intercom":"secret"}}'),
      (102,34,'[]','102',500,'new','{}');
    INSERT INTO ut_orders(order_id,state,job) VALUES (102,'synced','{"number":"00УТ-011002"}');
    INSERT INTO user_addresses(user_id,city,street,flat,intercom,note) VALUES
      (32,'Москва','Улица, 42','7','secret','private'),
      (32,'Москва','Без заказов, 1','','','');
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES(11,gen_random_uuid(),'00УТ-011034','2026-12-24',true,'Отгружен',500,'RUB',ARRAY['+79000000031'],
        '{"lines":[{"qty":4,"pack":2,"price":350,"secret":"private"},{"qty":12,"cancelled":true}]}'),
       (12,gen_random_uuid(),'00УТ-012000','2026-12-24',true,'Отменён',500,'RUB',ARRAY['+79000000031'],
        '{"lines":[{"qty":4,"pack":2}]}');
  `);
  const live=create(async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL search_path=pg_catalog');
    try{return await work(db)}
    finally{await db.exec('ROLLBACK')}
  });
  for(const q of ['№ 100','00УТ-019766','Гость Клуба','клуба гость','00УТ-011034']){
    const result=await clients(store,{q},live);
    assert.deepEqual(result.items.map(c=>c.subject),['c11'],q);
    assert.equal(result.items[0].profileSubject,'u31');
  }
  for(const q of ['№102','00УТ-011002'])
    assert.equal((await clients(store,{q},live)).items[0].subject,'u34');
  assert.equal((await client(store,'u31',live)).subject,'c11');
  const orderable=await live.orderCards(['u31','u32','c11','c12','u33','c13','c14']);
  assert.deepEqual(orderable.map(c=>c.subject).sort(),['c11','c12','u32']);
  assert.equal(orderable.find(c=>c.subject==='c11').profileSubject,'u31');
  const chosen=await resolveBuyer(store,'c11',live);
  assert.deepEqual(chosen.buyer,{id:31,name:'Гость Клуба',phone:'+79000000031',city:null,kind:'breeder'});
  assert.equal((await resolveBuyer(store,'u34',live)).buyer.id,34);
  assert.equal((await client(store,'c12',live)).pending,true);
  assert.equal((await resolveBuyer(store,'c12',live)).pending,true);
  assert.equal((await client(store,'u35',live)).name,'Новый клиент');
  assert.equal((await clients(store,{q:'север'},live)).items[0].subject,'u32');
  for(const invalid of ['u33','c13','c14','u32 ','c012','u2147483648','c0','u32\u0000','c1 OR 1=1']){
    assert.equal(await client(store,invalid,live),null);
    assert.equal(await resolveBuyer(store,invalid,live),null);
    assert.deepEqual(await addresses(store,invalid,live),{items:[]});
  }
  assert.deepEqual(await clients(store,{phone:'+79000000014'},live),{items:[],conflict:true});
  assert.deepEqual(await clients(store,{phone:'+79000000090'},live),{items:[],conflict:false});
  const alt=await clients(store,{phone:'8 (900) 000-00-44'},live);
  assert.equal(alt.conflict,true);
  assert.equal(alt.items.length,1);
  assert.equal(alt.items[0].subject,'u32');
  assert.equal(alt.items[0].phone,'+79000000032');
  assert.equal(alt.items[0].alternatePhone,true);
  assert.equal(alt.items[0].hasAddresses,true);
  assert.doesNotMatch(JSON.stringify(alt.items),/secret|private|Улица/);
  assert.deepEqual((await clients(store,{q:'0044'},live)).items,[]);
  const hints=await addresses(store,'u32',live);
  assert.deepEqual(hints.items.map(a=>a.street),['Улица, 42']);
  assert.doesNotMatch(JSON.stringify(hints),/secret|private|intercom/);
  await db.query("DELETE FROM user_addresses WHERE user_id=32");
  assert.deepEqual((await addresses(store,'u32',live)).items,[]);
  assert.equal((await client(store,'u32',live)).hasAddresses,false);
  assert.deepEqual((await live.history('c11')).map(r=>r.ref),['a11']);
  assert.equal(await live.archive('a11','u32'),null);
  assert.equal(await live.archive('a12','c11'),null);
  const original=await live.archive('a11','c11');
  assert.deepEqual(original.items.map(l=>l.pack),[2]);
  assert.doesNotMatch(JSON.stringify(original),/private|secret|cancelled|price/);
  // Exercise the actual repeat and checkout path in the isolated worker,
  // including the canonical archive identity and an unpriced linked pack.
  const pack=(id,sku,cents)=>({id,sku,cents,pack:'17 кг',name:'Корм',brand:'BOWL WOW',
    active:!!cents,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,priced:!!cents,unpriced:!cents});
  const snapshot=require('../catalog').build({source:'fixture',readOnly:true,expected:1,
    rows:[pack(1,'34200059',635400)],excluded:[pack(2,'34100028',0)]},'fixture',Date.now());
  const repeat=require('../deskRepeat'),checkout=require('../v2Checkout').checkout();
  t.after(()=>checkout.close());
  const desk={buyers:live,stocks:async()=>new Map(),validate:async({items})=>({orderWarehouse:'Варшавка',items})};
  const trials=[],key=randomUUID(),point={point:'Варшавка',city:'Москва',address:'Тестовый пункт'};
  const session={role:'manager',token:randomUUID(),forms:new Map([[key,{pickup:[point],repeat:'100',subject:'c11'}]])};
  const copy={...store,saveTrial:t=>trials.push(t)};
  assert.equal((await repeat.history(copy,desk,'c11'))[0].ref,'100');
  const preset=await repeat.load({store:copy,desk,snapshot,session,id:'100',key:'c11'});
  assert.equal(preset.client.subject,'c11');
  assert.equal(preset.repeat.lines[0].p.manualPrice,true);
  assert.equal(await repeat.load({store:copy,desk,snapshot,session,id:'100',key:'u32'}),null);
  const b={key,subject:'c11',repeat_id:'100',method:'pickup',point:'0',payment:'qr_cash',orderWarehouse:'Варшавка',
    lines:JSON.stringify([{id:2,sku:'34100028',qty:1,price:0,customPrice:'8017'}])};
  const result=await require('../desk').submit({store:copy,b,session,sid:randomUUID(),snapshot,checkout,desk,valid:()=>true});
  assert.equal(result.error,undefined);
  assert.equal(trials.length,1);
  assert.equal(trials[0].buyerSubject,'c11');
  assert.equal(trials[0].total,8017);
  assert.equal(trials[0].repeatedFrom,'100');
  const snap=require('../catalog').build({source:'fixture',readOnly:true,expected:2,rows:[
    pack(1,'34100009',41798),pack(3,'34100013',43751)],excluded:[pack(2,'34100028',0)]},'fixture',Date.now());
  const sample={...control,order:{...control.order,items:[...control.order.items,
    {product_id:1,sku:'34100009',qty:3},{product_id:3,sku:'34100013',qty:6}]}};
  const source={...copy,currentOrders:()=>[sample],get:id=>id==='100'?sample:null};
  const verified=await require('../deskCheck').check({snapshot:snap,store:source,checkout,desk:{...desk,
    options:async()=>({pickup:[point],warehouses:[{id:'Варшавка',name:'Москва'}],managers:[{name:'Тест',value:'1:0'}]}),
    terms:{settings:async()=>require('../deskTerms').config(),validate:async()=>({fee:0,workerPayment:'qr_cash'})},
    inventory:async()=>({items:[{id:2,tracked:true,series:[{key:'key',label:'Серия',packs:2}]}]}),
    validate:async({items})=>({orderWarehouse:'Варшавка',items:items.map(i=>i.id===3?{...i,shortage:6}:i)})}});
  for(const flag of ['guest','linked','validPhone','eligible','archive','site','ut','name','number','phone','identity','history',
    'phoneMask','phoneLength','phoneFields','sameClient','composition','form','submitted','idempotent','manual','lot','receipt','edited','unchanged'])
    assert.equal(verified[flag],true,flag+' '+JSON.stringify(verified));
  assert.equal(verified.total,11896);
  assert.equal(verified.shortage,6);
  assert.equal(trials.length,1);
  assert.doesNotMatch(JSON.stringify(verified),/Гость|7900|c11|u31/);
  await db.query("INSERT INTO analytics_actions(subject,result,note) VALUES ('c11','stop','contact restriction')");
  assert.equal(await client(store,'u31',live),null);
  assert.equal(await resolveBuyer(store,'c11',live),null);
  assert.deepEqual((await clients(store,{q:'№100'},live)).items,[]);
  assert.equal(await live.archive('a11','c11'),null);
  assert.deepEqual(await live.history('u31'),[]);
  // Also verify the flags in a full mirror scan through the same driver API.
  const {Client}=require('pg');
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  t.mock.method(Client.prototype,'query',async(sql,params)=>{
    if(sql.startsWith('BEGIN '))await db.exec('SET search_path=pg_catalog');
    return db.query(sql,params);
  });
  const mirror=[];
  await require('../source').scan('postgres://test:fixture@127.0.0.1/fixture',page=>mirror.push(...page));
  assert.equal(mirror[0].related.buyer.stopped,true);
  assert.equal(pathFor(mirror[0]),null);
  assert.equal(mirror[1].related.buyer.stopped,undefined);
  assert.equal(pathFor(mirror[2]),'/manager/v2-orders/create/34?from=102');
  await db.exec('RESET search_path');
  await db.query("DELETE FROM verified_phones WHERE uid=32");
  assert.deepEqual(await clients(store,{phone:'89000000044'},live),{items:[],conflict:false});
});
