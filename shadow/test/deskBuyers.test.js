'use strict';
const test=require('node:test');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {openMemory}=require('../v2Memory.cts');
const {create}=require('../deskBuyers.cts');
const {clients,client,resolveBuyer,addresses}=require('../deskLookup.cts');
const {buyerOf,pathFor}=require('../v2Checkout.cts');

const control={id:'100',order:{id:100,user_id:31,status:'new',details:{},items:[
    {product_id:2,sku:'34100028',pack:'17 кг',price:8017,qty:1}]},
  related:{buyer:{id:31,name:'Гость клуба',phone:'79000000031',desk_guest:true},ut:{number:'00УТ-019766'}}};
const store={orderRevision:1,currentOrders:()=>[control],get:id=>String(id)==='100'?control:null};

function source(db){
  return async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL search_path=pg_catalog');
    try{return await work(db)}
    finally{await db.exec('ROLLBACK')}
  };
}
const readOnly=db=>create(source(db));

test('Гостевой заказ найден и без связи с каталогом клиентов, чужой или отозванный выбор запрещён',()=>{
  assert.equal(pathFor(control),'/manager/v2-orders/create/31?from=100');
  assert.equal(buyerOf(control).phone,'+79000000031');
  assert.equal(client(store,'u31').guest,true);
  for(const q of ['№100','№ 100','заказ 100','КМ-000100','100 — 19766','00ут-019766','19766','клуба гость'])
    assert.equal(clients(store,{q}).items[0].subject,'u31');
  for(const diff of [{stopped:true},{unavailable:true},{id:12}]){
    const row={...control,related:{buyer:{...control.related.buyer,...diff}}};
    assert.equal(pathFor(row),null);
    assert.equal(buyerOf(row),null);
  }
});

test('Подбор покупателя по части телефона в PostgreSQL учитывает префикс и видимость профиля',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec(`
    INSERT INTO users(id,name,phone,role,password_hash,referral_code) VALUES
      (41,'Основной','+79000001234','breeder','!','t41'),
      (42,'По фрагменту','+79238900000','breeder','!','t42'),
      (43,'Другой','+79234900000','breeder','!','t43'),
      (44,'Запрещённый','+79000001235','breeder','!','t44'),
      (45,'Сотрудник','+79000001236','manager','!','t45');
    INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES
      (21,'+79000001237','Служебный','service'),
      (22,'+79000001238','Архивный','customer');
    INSERT INTO analytics_actions(subject,result,note) VALUES ('u44','stop','restricted');
    INSERT INTO verified_phones(uid,phone) VALUES (42,'+79012341234');
  `);
  const live=readOnly(db);
  const lookup=body=>clients(store,body,live);
  for(const q of ['+7 (900) 000','90000012','000123','890000012','8900000','8 (900) 000-12']){
    assert.deepEqual(await lookup({phone:q}),{items:[],conflict:false},q);
    const {items,conflict}=await lookup({q});
    const expected=q==='8900000'?['c22','u41','u42']:['c22','u41'];
    assert.deepEqual(items.map(c=>c.subject).sort(),expected,q);
    assert.equal(conflict,false,q);
  }
  const verified={phone:'8 (901) 234-12-34'};
  // A verified alternate number cannot expose an unassigned client without orders.
  assert.deepEqual(await lookup(verified),{items:[],conflict:true});
  await db.exec("INSERT INTO orders(id,user_id,items,address,total,status,details) VALUES(301,42,'[]','',100,'new','{}')");
  for(const q of ['8901234','+7 (901) 234','901234'])
    assert.deepEqual((await lookup({q})).items,[],q);
  const alt=await lookup(verified);
  assert.equal(alt.conflict,true);
  assert.deepEqual(alt.items.map(c=>[c.subject,c.alternatePhone]),[['u42',true]]);
  assert.deepEqual(await lookup({phone:'89000001235'}),{items:[],conflict:true});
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
  const live=readOnly(db);
  for(const q of ['№ 100','00УТ-019766','Гость Клуба','клуба гость','00УТ-011034','№ 11034','11034','УТ-11034']){
    const result=await clients(store,{q},live);
    assert.deepEqual(result.items.map(c=>c.subject),['c11'],q);
    assert.equal(result.items[0].profileSubject,'u31');
  }
  for(const q of ['№102','00УТ-011002','11002','№ 102 — 11002'])
    assert.equal((await clients(store,{q},live)).items[0].subject,'u34');
  await db.exec("INSERT INTO orders(id,user_id,items,address,total,status,details) VALUES (11034,32,'[]','11034',500,'new','{}')");
  for(const [q,keys] of [['11034',['c11','u32']],['КМ-11034',['u32']],['УТ-11034',['c11']],['102 — 11034',[]]])
    assert.deepEqual((await clients(store,{q},live)).items.map(c=>c.subject).sort(),keys,q);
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
  assert.equal(hints.items[0].intercom,'secret');
  assert.doesNotMatch(JSON.stringify(hints),/private|note/);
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
  const snapshot=require('../catalog.cts').build({source:'fixture',readOnly:true,expected:1,
    rows:[pack(1,'34200059',635400)],excluded:[pack(2,'34100028',0)]},'fixture',Date.now());
  const repeat=require('../deskRepeat.cts'),checkout=require('../v2Checkout.cts').checkout();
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
  const result=await require('../desk.cts').submit({store:copy,b,session,sid:randomUUID(),snapshot,checkout,desk,valid:()=>true});
  assert.equal(result.error,undefined);
  assert.equal(trials.length,1);
  assert.equal(trials[0].buyerSubject,'c11');
  assert.equal(trials[0].total,8017);
  assert.equal(trials[0].repeatedFrom,'100');
  const snap=require('../catalog.cts').build({source:'fixture',readOnly:true,expected:2,rows:[
    pack(1,'34100009',41798),pack(3,'34100013',43751)],excluded:[pack(2,'34100028',0)]},'fixture',Date.now());
  const sample={...control,order:{...control.order,items:[...control.order.items,
    {product_id:1,sku:'34100009',qty:3},{product_id:3,sku:'34100013',qty:6}]}};
  const source={...copy,currentOrders:()=>[sample],get:id=>id==='100'?sample:null};
  const verified=await require('../deskCheck.cts').check({snapshot:snap,store:source,checkout,desk:{...desk,
    options:async()=>({pickup:[point],warehouses:[{id:'Варшавка',name:'Москва'}],managers:[{id:1,revision:0,name:'Тест',value:'1:0'}]}),
    terms:{settings:async()=>require('../deskTerms.mts').config(),quote:async()=>({quote:{price:0}}),validate:async()=>({fee:0,workerPayment:'qr_cash',payment:'qr_cash'})},
    inventory:async()=>({items:[{id:2,tracked:true,series:[{key:'d'.repeat(32),label:'Серия',packs:2}]}]}),
    validate:async({items})=>({orderWarehouse:'Варшавка',items:items.map(i=>i.id===3?{...i,shortage:6}:i)})}});
  for(const flag of ['guest','linked','validPhone','eligible','archive','site','ut','name','number','phone','identity','history',
    'phoneMask','phoneLength','phoneFields','sameClient','composition','form','submitted','idempotent','manual','lot','receipt','edited','methodChanged','courier','addressRestored','addressRepeat','addressIsolated','unchanged'])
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
  await require('../source.cts').scan('postgres://test:fixture@127.0.0.1/fixture',page=>mirror.push(...page));
  assert.equal(mirror[0].related.buyer.stopped,true);
  assert.equal(pathFor(mirror[0]),null);
  assert.equal(mirror[1].related.buyer.stopped,undefined);
  assert.equal(pathFor(mirror[2]),'/manager/v2-orders/create/34?from=102');
  await db.exec('RESET search_path');
  await db.query("DELETE FROM verified_phones WHERE uid=32");
  assert.deepEqual(await clients(store,{phone:'89000000044'},live),{items:[],conflict:false});
});

test('Повторный выбор клиента показывает его адреса из заказов менеджера и V2',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const live=readOnly(db);
  await db.exec(`
    INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES
      (11,'+79000000031','Клиент','customer'),(12,'+79000000012','Без профиля','customer');
    INSERT INTO users(id,name,phone,role,password_hash,referral_code,desk_guest,desk_contact_id)
      VALUES (31,'Клиент','79000000031','breeder','!','g1',true,11),
             (32,'Покупатель','+79000000032','breeder','!','u2',false,NULL),
             (33,'Менеджер','+79000000033','manager','!','s3',false,NULL),
             (34,'Гость','79000000034','breeder','!','g4',true,NULL),
             (35,'Покупатель','+79000000035','breeder','!','u5',false,NULL);
  `);
  const address={city:'Москва',street:'Тестовая, 9',flat:'2А',entrance:'3',floor:'4'};
  const legacy={method:'courier',phone:'8 (900) 000-00-31',addr_label:'private',addr:{...address,intercom:'secret',note:'private',label:'private'}};
  const old=(uid,day,status,d,staff=33)=>db.query(`INSERT INTO public.orders
    (user_id,created_by,created_at,items,address,total,status,details)
    VALUES ($1,$2,$3,'[]','private',100,$4,$5)`,[uid,staff,'2026-10-'+day+'T14:00:00Z',status,d]);
  await old(31,10,'delivered',legacy,null);
  await old(31,12,'confirmed',{...legacy,addr:{...address,street:' ТЕСТОВАЯ,  9 ',intercom:'new code'}});
  await old(31,11,'new',{method:'delivery',buyer_phone:'+79000000031',...address,flat:'12'});
  await old(34,13,'new',{...legacy,phone:'79000000034'},null);
  const hints=await clients(store,{q:'Клиент'},live);
  assert.equal(hints.items[0].hasAddresses,true);
  assert.doesNotMatch(JSON.stringify(hints),/Тестовая|street|entrance|flat|secret|private/i);
  const first=await live.addresses('u31');
  assert.deepEqual(first,await live.addresses('c11'));
  assert.deepEqual(first.items.map(a=>[a.flat,a.day]),[['2А','12.10.2026'],['12','11.10.2026']]);
  assert.equal(first.items[0].intercom,'new code');
  assert.deepEqual((await live.addresses('u34')).items,[{...address,day:'13.10.2026',intercom:'secret'}]);
  assert.doesNotMatch(JSON.stringify(first),/secret|private|note|phone/);

  const own={...legacy,phone:'+79000000032'};
  for(const [status,details] of [
    ['cancelled',own],['draft',own],['new',{...own,for_other:true}],['confirmed',{...own,recipientOther:true}],
    ['new',{...own,method:'pickup'}],['new',{...own,addr:{city:'Москва'}}],
    ['new',{...own,recipientPhone:'+79000000031'}],['new',{...own,buyer_phone:'+79000000031'}],
    ['new',{...own,phone:''}],['new',legacy]
  ])await old(32,14,status,details);
  await old(35,16,'new',own); // A matching phone on someone else's order grants no access.
  await old(32,15,'new',own,null); // Self-service order with no current address book entry.
  assert.equal((await live.client('u32')).hasAddresses,false);
  assert.deepEqual((await live.addresses('u32')).items,[]);
  await db.query("INSERT INTO user_addresses(user_id,city,street,flat,entrance,floor) VALUES(32,'Москва','Тестовая, 9','2А','3','4')");
  await old(32,10,'delivered',{...own,addr:{...address,flat:'5'}});
  await old(32,15,'confirmed',{...own,addr:{...address,intercom:'changed'}},null);
  await old(32,16,'delivered',{...own,addr:{...address,floor:'1',intercom:'other floor'}},null);
  await old(32,17,'delivered',{...own,for_other:true},null);
  await old(32,18,'cancelled',own,null);
  assert.deepEqual((await live.addresses('u32')).items.map(a=>[a.flat,a.intercom]),[['2А','changed'],['5','']]);
  await old(32,19,'new',{...own,addr:address},null);
  assert.equal((await live.addresses('u32')).items[0].intercom,'');
  await db.exec('DELETE FROM user_addresses WHERE user_id=32');
  assert.deepEqual((await live.addresses('u32')).items,[{...address,flat:'5',day:'10.10.2026',intercom:''}]);

  await db.exec('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  const current=(id,uid,details,status='new')=>db.query(`INSERT INTO v2.orders
    (id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,user_id,kind,
     items,details,goods_cents,total_cents,status,created_at)
    VALUES ($1,$2,gen_random_uuid(),repeat('a',64),'desk',33,'manager',false,$3,'breeder',
      '[{}]',$4,100,100,$5,'2026-10-20T23:00:00Z')`,[id,'KM-'+String(id).padStart(6,'0'),uid,details,status]);
  const d={...address,method:'delivery',intercom:'secret',onecNotes:{delivery:'private'},buyer_phone:'+79000000035'};
  await current(201,35,{...d,recipientOther:true});
  await current(202,35,{...d,recipientPhone:'+79000000031'});
  await current(203,35,d,'cancelled');
  await current(206,35,{...d,buyerSubject:'u31'});
  await current(207,35,{...d,recipientScope:'deliveryOnly'});
  await current(208,35,{...d,intercom:{note:'private'}});
  assert.equal((await live.client('u35')).hasAddresses,false);
  await current(204,35,d);
  const summary=await live.client('u35');
  assert.equal(summary.hasAddresses,true);
  assert.doesNotMatch(JSON.stringify(summary),/secret|intercom|private|Тестовая/);
  assert.deepEqual((await live.addresses('u35')).items,[{...address,day:'21.10.2026',intercom:'secret'}]);
  await current(209,35,{...d,addr_label:'Питомник'});
  await current(210,35,{...d,intercom:'',addr_label:''});
  await current(211,35,{...d,addr_label:'Чужой адрес',recipientOther:true});
  assert.deepEqual((await live.addresses('u35')).items,[{...address,day:'21.10.2026',intercom:'',addr_label:'Питомник'}]);
  assert.doesNotMatch(JSON.stringify(await live.client('u35')),/Питомник|addr_label/);
  await current(205,31,{...d,buyer_phone:'+79000000031',buyerSubject:'c11',flat:'12'});
  assert.deepEqual((await live.addresses('c11')).items.map(a=>[a.flat,a.day]),[['12','21.10.2026'],['2А','12.10.2026']]);

  const local=card=>{
    assert.equal(card.subject,'c11');
    assert.equal(card.profileSubject,'u31');
    return [{...address,label:'Последний заказ'}];
  };
  const combined=await live.addresses('u31',local);
  assert.deepEqual(combined.items,[{...address,label:'Последний заказ'},{...address,flat:'12',day:'21.10.2026',intercom:'secret'}]);
  await db.exec("UPDATE archive_contacts SET phone='+79000000019' WHERE id=11");
  assert.deepEqual(await live.addresses('c11',()=>assert.fail('Номер изменился')),{items:[]});
  await db.exec("UPDATE archive_contacts SET phone='+79000000031' WHERE id=11");
  await db.exec("INSERT INTO analytics_actions(subject,result,note) VALUES ('u31','stop','restricted')");
  for(const key of ['u31','c11','c12','u33','invalid']){
    assert.deepEqual(await live.addresses(key,()=>assert.fail('Недоступный клиент')),{items:[]});
  }
});

test('После привязки архивного контакта менеджер видит прежние адреса только в подтверждённой карточке',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const phone='+79000000013',read=source(db);
  await db.exec('CREATE SCHEMA v2');
  const ledger=require('../v2Ledger.cts');
  await ledger.install(db);
  await db.exec(`
    INSERT INTO users(id,name,phone,role,password_hash,referral_code)
      VALUES (31,'Другой покупатель','+79000000031','breeder','!','u31');
    INSERT INTO orders(id,user_id,items,address,total,details) VALUES(100,31,'[]','',100,'{}');
    INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES (13,'${phone}','Покупатель','customer');
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES(13,gen_random_uuid(),'00УТ-001313','2026-09-01',true,'Закрыт',500,'RUB',ARRAY['${phone}'],
        '{"lines":[{"qty":1}],"address":"Тула, Садовая, 5"}');
    INSERT INTO archive_contact_addresses(contact_id,source_order_id,source_hash,city,street)
      SELECT 13,id,md5(jsonb_build_array(data->>'address',data->>'note',data->>'delivery',data->>'extra')::text),
        'Тула','Садовая, 5' FROM archive_orders WHERE id=13;
    INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
      VALUES (30,'${phone}','!','Покупатель','Тула','','breeder');
    INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,
      breeds,pet,email,status,reviewer,subject,match_subject)
      VALUES (gen_random_uuid(),30,0,'signup/30/0','${phone}','Покупатель','Тула','','breeder',
        '','','','approved','desk_account','u30','c13')`);
  for(const target of ['onec','bank'])await ledger.heartbeat(db,target,true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:ledger.number(100)});
  const history=require('../historySync.cts').create({profiles:new Map(),currentOrders:()=>[]},{},
    {read,direct:{refresh:async r=>r}});
  await history.refresh();
  assert.equal(history.current().contactAccount(phone).id,30);
  const live=create(read,history,true),rows=async()=> (await live.addresses('u30')).items;
  const summary=async expected=>{
    const card=await live.client('u30');
    assert.equal(card.hasAddresses,expected);
    assert.doesNotMatch(JSON.stringify(card),/Садовая|Мира|домофон|c13/);
  };
  await summary(true);
  assert.deepEqual((await rows()).map(a=>a.street),['Садовая, 5']);
  assert.deepEqual(await live.addresses('c13'),{items:[]});
  await db.exec("UPDATE archive_contact_addresses SET source_hash='expired'");
  await summary(false);
  const add=(id,uid,details)=>db.query(`INSERT INTO v2.orders
    (id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,user_id,kind,
      items,details,goods_cents,total_cents,status,created_at)
    VALUES ($1,$2,gen_random_uuid(),repeat('a',64),'desk',2,'manager',false,$3,'breeder',
      '[{}]',$4,100,100,'confirmed','2026-10-01')`,[100+id,ledger.number(100+id),uid,
      {method:'delivery',city:'Тула',street:'Мира, 7',buyer_phone:phone,buyerSubject:'c13',...details}]);
  await add(1,null,{recipientOther:true});
  await add(2,null,{buyer_phone:'+79000000014'});
  await add(3,null,{buyerSubject:'c14'});
  await add(4,31,{buyerSubject:'c13'});
  await summary(false);
  await add(5,null,{addr_label:'Питомник'});
  await summary(true);
  assert.equal((await rows())[0].addr_label,'Питомник');
  assert.deepEqual(await create(read,{current:()=>null},true).addresses('u30'),{items:[]});
  const index=history.current();
  const ambiguous=create(read,{current:()=>({...index,contactAccount:()=>({id:31,matchedContact:'c13'})})},true);
  assert.deepEqual(await ambiguous.addresses('u30'),{items:[]});
  await add(6,30,{buyerSubject:'u30',intercom:'домофон'});
  await add(7,30,{buyerSubject:'u30',street:'Новая, 1'});
  assert.deepEqual((await rows()).map(a=>[a.street,a.addr_label,a.intercom]),
    [['Новая, 1',undefined,''],['Мира, 7','Питомник','домофон']]);
  // A stale in-memory link must not grant access after the contact changed.
  await db.exec("UPDATE archive_contacts SET phone='+79000000014' WHERE id=13");
  assert.ok((await rows()).every(a=>!a.addr_label));
  await db.exec(`UPDATE archive_contacts SET phone='${phone}',suspect=true WHERE id=13`);
  assert.ok((await rows()).every(a=>!a.addr_label));
  await db.exec(`UPDATE archive_contacts SET suspect=false WHERE id=13;
    INSERT INTO analytics_actions(subject,result,note) VALUES ('c13','stop','restricted')`);
  assert.ok((await rows()).every(a=>!a.addr_label));
});

test('Личная книга после переноса V1 в V2 сохраняет только адреса этого профиля и сверенные домофоны',async t=>{
  const src=await openMemory();
  t.after(()=>src.close());
  const phone='+79000000041',other='+79000000042';
  const address={city:'Москва',street:'Тестовая, 19',flat:'21',entrance:'4',floor:'3'};
  const own={method:'courier',phone,addr:{...address,intercom:'22К',note:'private'}};
  await src.exec(`
    INSERT INTO users(id,name,phone,role,password_hash,referral_code,desk_guest) VALUES
      (41,'Владелец','${phone}','breeder','!','a1',false),
      (42,'Другой клиент','${other}','breeder','!','a2',false),
      (43,'Гость','79000000043','breeder','!','a3',true),
      (44,'Менеджер','+79000000044','manager','!','a4',false);
    INSERT INTO products(id,brand,name,price) VALUES(1,'Тест','Тест',100);
    INSERT INTO user_addresses(user_id,city,street,flat,entrance,floor,intercom,note) VALUES
      (41,'Москва','Тестовая, 19','21','4','3','hidden','private'),
      (41,'Москва','Без заказа, 5','','','','hidden','private'),
      (42,'Москва','Только чужой, 1','','','','hidden','private'),
      (43,'Москва','Гостевая, 1','','','','hidden','private'),
      (44,'Москва','Служебная, 1','','','','hidden','private');
  `);
  async function old(d,uid=41,creator=null,status='new'){
    await src.query(`INSERT INTO orders(user_id,created_by,items,address,total,details,status)
      VALUES ($1,$2,'[]','private',100,$3,$4)`,[uid,creator,d,status]);
  }
  await old({...own,addr:{...address,intercom:'old'}});
  await old(own);
  const rejected={...own,addr:{...address,intercom:'denied'}};
  await old(rejected,42);
  await old(rejected,41,44);
  await old(rejected,41,null,'cancelled');
  await old({...rejected,phone:other});
  await old({...rejected,for_other:true});
  await old({...rejected,recipientOther:true});
  await old({...rejected,method:'pickup'});
  await old({...rejected,addr:{...rejected.addr,street:'Удалённая, 1'}});
  for(const k of Object.keys(address))await old({...rejected,addr:{...rejected.addr,[k]:address[k]+'1'}});
  const expected=[{...address,intercom:'22К'},{city:'Москва',street:'Без заказа, 5',flat:'',entrance:'',floor:'',intercom:''}];
  assert.deepEqual(await readOnly(src).personalAddresses(41,phone),expected);
  // Exercise the actual V2 projection. Its user_addresses has no id, code,
  // note, label or used_at. Never read these columns even when V1 has them.
  const db=await require('@electric-sql/pglite').PGlite.create('memory://');
  t.after(()=>db.close());
  await require('../v2Import.cts').copyOnce(db,{origin:'1'.repeat(64),destination:'2'.repeat(64),
    tables:require('../v2Tables.cts').tables,read:source(src),
    install:target=>require('../v2Ledger.cts').install({query:sql=>target.exec(sql)})});
  const {personalAddresses}=readOnly(db);
  assert.deepEqual(await personalAddresses(41,phone),expected);
  const sample=await readOnly(db).checkPersonal();
  assert.ok(sample.checked>0&&sample.matched===sample.checked&&sample.loaded===sample.checked);
  assert.deepEqual(Object.keys(sample),['checked','loaded','matched','withCode']);
  for(const [uid,number] of [[41,other],[42,phone],[43,'+79000000043'],[44,'+79000000044'],
    ['u41',phone],[null,phone],[2147483648,phone],[41,''],[41,null]])assert.deepEqual(await personalAddresses(uid,number),[]);
  const current=async(id,details,channel='shop')=>db.query(`INSERT INTO v2.orders
    (id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,user_id,kind,
     items,details,goods_cents,total_cents,status,created_at)
    VALUES ($1,$2,gen_random_uuid(),repeat('a',64),$4,41,'owner',false,41,'owner',
      '[{}]',$3,100,100,'new',now()+interval '1 day')`,[id,'KM-'+String(id).padStart(6,'0'),details,channel]);
  const d={...address,method:'delivery',buyer_phone:phone,recipientPhone:phone,intercom:'new'};
  await current(101,d);
  await current(102,{...d,street:'Удалённая, 2'});
  await current(103,{...d,recipientPhone:other,intercom:'denied'});
  await current(104,{...d,intercom:'denied'},'desk');
  assert.deepEqual(await personalAddresses(41,phone),[{...address,intercom:'new'},expected[1]]);
  await current(105,{...d,intercom:''});
  assert.equal((await personalAddresses(41,phone))[0].intercom,'');
  await db.query("DELETE FROM public.user_addresses WHERE user_id=41 AND flat='21'");
  assert.deepEqual(await personalAddresses(41,phone),[expected[1]]);
  await db.query("UPDATE public.users SET home_closed_at=now() WHERE id=41");
  assert.deepEqual(await personalAddresses(41,phone),[]);
  const failed=create(work=>work({query:async()=>{throw Error('unavailable')}}));
  await assert.rejects(failed.personalAddresses(41,phone),/unavailable/);
});

test('Менеджер оформляет повтор с ценами по проведённой покупке без учётной записи',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const phone='+79000000012',name='Покупатель без профиля',subject='c12';
  await db.query("INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES(12,$1,$2,'customer')",[phone,name]);
  const item=randomUUID(),unit=randomUUID(),sku='34100009';
  const snapshot=require('../catalog.cts').build({source:'fixture',readOnly:true,expected:1,rows:[
    {id:1,sku,cents:41798,pack:'17 кг',name:'Корм',brand:'BOWL WOW',active:true,linked:true,onec_ref:item,onec_pack:unit,onec_units:1,priced:true}
  ],excluded:[]},'fixture',Date.now());
  const original={id:45388,ref:randomUUID(),num:'00УТ-019467',primary:phone,phones:[phone],name,posted:true,
    status:'Закрыт',total:100,currency:'RUB',date:'2026-02-01T10:00:00Z',lines:[{ref:item,packRef:unit,sku,qty:3,pack:3,name:'Корм'}]};
  const trials=[],copy={currentOrders:()=>[],profiles:new Map(),saveTrial:r=>trials.push(r)};
  const compile=diff=>require('../history.cts').compile({managers:[],customers:[],
    contacts:[{id:12,name,phone,disposition:'customer'}],orders:[{...original,...diff}]},copy);
  let index=compile({});
  const archiveService={current:()=>index},buyers=create(source(db),archiveService);
  for(const q of ['№ 19467','19467','УТ-19467','00УТ-019467'])
    assert.deepEqual((await clients(copy,{q},buyers)).items.map(c=>c.subject),[subject],q);
  assert.deepEqual((await clients(copy,{q:'КМ-19467'},buyers)).items,[]);
  assert.ok(!(await buyers.client(subject)).pending);
  assert.ok(!(await buyers.orderCards([subject]))[0].pending);
  assert.ok(!(await clients(copy,{phone},buyers)).items[0].pending);
  const selected=await resolveBuyer(copy,subject,buyers);
  assert.equal(selected.buyer.id,null);
  assert.equal(selected.buyer.contactId,12);
  const repeat=require('../deskRepeat.cts'),checkout=require('../v2Checkout.cts').checkout();
  t.after(()=>checkout.close());
  const desk={buyers,stocks:async()=>new Map(),validate:async({items})=>({orderWarehouse:'Варшавка',items})};
  const point={point:'Варшавка',city:'Москва',address:'Тестовый пункт'};
  const session={role:'manager',token:randomUUID(),forms:new Map()};
  const ctx={store:copy,desk,session,sid:randomUUID(),snapshot,archiveService,checkout,valid:()=>true};
  const preset=await repeat.load({...ctx,id:'a45388',key:subject});
  assert.equal(preset.client.subject,subject);
  assert.equal(preset.repeat.lines[0].p.price,417.98);
  assert.equal(preset.repeat.lines[0].qty,3);
  assert.deepEqual((await repeat.history(copy,desk,subject,archiveService)).map(e=>e.ref),['a45388']);
  const earlier=index;
  index=require('../history.cts').compile({managers:[],customers:[],contacts:[{id:12,name,phone,disposition:'customer'}],
    orders:Array.from({length:41},(_,i)=>({...original,id:i+1,ref:randomUUID(),date:'2026-12-30T21:45:00Z'}))},copy);
  const rows=await repeat.history(copy,desk,subject,archiveService);
  assert.equal(rows.length,41);
  assert.equal(rows[0].day,'31.12.2026');
  index=earlier;
  const form=require('../desk.cts');
  function open(){
    form.page({pickup:[point],warehouses:[{id:point.point,name:point.city}],managers:[]},session,preset.client,preset.repeat);
    return {key:[...session.forms.keys()].at(-1),subject,repeat_id:'a45388',method:'pickup',point:'0',
      payment:'qr_cash',orderWarehouse:point.point,lines:JSON.stringify([{id:1,sku,qty:3,price:417.98}])};
  }
  const result=await form.submit({...ctx,b:open()});
  assert.equal(result.error,undefined);
  assert.equal(trials.length,1);
  const record=trials[0];
  assert.ok(!record.draft);
  assert.equal(record.total,1253.94);
  assert.equal(record.buyerSubject,subject);
  assert.equal(record.details.buyer_phone,phone);
  assert.equal(record.repeatedFrom,'a45388');
  assert.doesNotMatch(JSON.stringify(record),/2147483644/);
  assert.equal((await db.query('SELECT id FROM users')).rows.length,0);
  const merge=()=>require('../staffHistory.cts').merge(index,[{id:101,channel:'desk',user_id:null,number:'KM-101',
    details:{...record.details,buyerSubject:subject},kind:'breeder',lines:record.items,created_at:new Date(),
    fee_cents:0,status:'confirmed'}],()=>({total_cents:125394,path:'/v2/orders/'+randomUUID(),label:'Заказ'}));
  assert.ok(require('../clients.cts').contact(merge(),subject,phone).orders.some(e=>e.ref==='v101'));
  const stale=open();
  for(const diff of [{status:'Отменён'},{posted:false},{total:0},{shared:true,phones:[phone,'+79000000013']}]){
    index=compile(diff);
    assert.equal((await buyers.client(subject)).pending,true);
  }
  assert.match((await form.submit({...ctx,b:stale})).error,/изменились/);
  assert.equal(trials.length,1);
});
