'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const {importBook,prepareInitialBook,liveKey}=require('../addressImport.mts');
const {create,consume,sync}=require('../deskAddressBook.mts');
const {seed,replace}=require('../shopAddresses.mts');
const {lookup}=require('../liveAccess.cts');
const {stamp}=require('../history.cts');

test('Адреса после создания кабинета для прежней карточки клиента',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  const site={id:11,phone:'+79000000011',role:'breeder',epoch:0,applicationApproved:true,convertedGuest:true};
  const archive={...site,id:30,phone:'+79000000030',convertedGuest:false,matchedContact:'c13'};
  const users=new Map([[site.id,site],[archive.id,archive]]);
  const entries=new Map([[site.id,[{uid:11,origin:'site',row:{order:{id:120,user_id:11}}}]],
    [archive.id,[13,14].map(id=>({uid:30,origin:'archive',sale:true,needsReview:id===14,
      order:{id,phones:[archive.phone],primary:archive.phone,shared:false}}))]]);
  const index={cards:users,users,contactAccount:phone=>phone===archive.phone?archive:undefined,forUser:id=>entries.get(id)};
  const history={current:()=>index};
  const marker='address-import/orders/v1';
  const profiles=new Map([[marker,{clients:7}],[marker+'/11',{stamp:stamp({...site,guest:true}),
    addresses:[{city:'Прежний',street:'Чужая, 1'}]}]]);
  const store={profiles,withProfile:(work,apply)=>ledger.transaction(db,async()=>{
    const result=await work(db);
    apply(result);
    return result;
  })};
  await db.exec(`INSERT INTO public.users(id,phone,name,role,desk_guest,password_hash,referral_code) VALUES
      (2,'+79000000002','Менеджер','manager',false,'!','manager'),
      (11,'${site.phone.slice(1)}','Клиент','breeder',true,'!','legacy');
    INSERT INTO public.archive_contacts(id,phone,display_name,disposition)
      VALUES(13,'${archive.phone}','Клиент','customer');
    INSERT INTO public.archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES(13,gen_random_uuid(),'13',now(),true,'Закрыт',200,'RUB',ARRAY['${archive.phone}'],
        '{"note":"Адрес доставки: Казань, ул. Школьная, д. 10, кв. 2"}'),
        (14,gen_random_uuid(),'14',now(),true,'Закрыт',200,'RUB',ARRAY['${archive.phone}'],
        '{"note":"Адрес: Москва, ул. Чужая, д. 8"}');
    INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind) VALUES
      (11,'${site.phone}','!','Клиент','Москва','','breeder'),(30,'${archive.phone}','!','Клиент','Казань','','breeder');
    INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,breeds,pet,
        email,status,subject,match_subject,reviewer,decided_at)
      SELECT gen_random_uuid(),id,epoch,'signup/'||id||'/'||epoch,phone,name,city,kennel,kind,'','','','approved',
        'u'||id,CASE WHEN id=30 THEN 'c13' ELSE 'u'||id END,'desk_account',now()
      FROM v2.client_accounts;`);
  await db.query(`INSERT INTO public.orders(id,user_id,created_by,details,status,total,address,items)
    VALUES(120,11,2,$1,'confirmed',100,'','[]')`,[{method:'courier',phone:site.phone,
      addr:{city:'Москва',street:'Лесная, 1',label:'Дача'}}]);
  for(const target of ['onec','bank'])await ledger.heartbeat(db,target,true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:ledger.number(120)});
  await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
      acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
    VALUES(121,$1,gen_random_uuid(),repeat('d',64),'desk',2,'manager',false,NULL,'breeder','[{}]',$2,10000,0,10000,'confirmed')`,
    [ledger.number(121),{method:'delivery',buyer_phone:archive.phone,buyerSubject:'c13',
      addr_label:'Дом',city:'Казань',street:'Луговая, 7'}]);
  const book=create(store,history);
  const read=async buyer=>{
    await book.firstBook(buyer);
    const data={};
    seed(data);
    importBook(profiles,buyer,data,false);
    consume(profiles,buyer,data,false);
    return data;
  };
  await t.test('Перепроверка телефона и исходной связки c → u перед чтением архива',async()=>{
    await prepareInitialBook(store,history,{...archive,phone:site.phone});
    await prepareInitialBook(store,{current:()=>({...index,contactAccount:()=>undefined})},archive);
    await db.exec("UPDATE public.archive_contacts SET suspect=true WHERE id=13");
    await prepareInitialBook(store,history,archive);
    assert.equal(profiles.has(marker+'/30'),false);
    await db.exec("UPDATE public.archive_contacts SET suspect=false WHERE id=13");
  });
  await t.test('Книга по старому заказу собирается заново без переноса устаревшего снимка гостя',async()=>{
    const data=await read(site);
    assert.deepEqual(data.addresses.map(a=>[a.city,a.street,a.label]),[['Москва','Лесная, 1','Дача']]);
    assert.equal(profiles.get(marker+'/11'),null);
  });
  await t.test('Существующая доставка менеджера дополняется адресом из комментария после входа по СМС',async()=>{
    await sync(store,history,121);
    await db.exec("UPDATE v2.client_applications SET verified_at=now() WHERE user_id=30");
    const data=await read(archive);
    assert.equal(data.addresses.length,2);
    assert.ok(data.addresses.some(a=>a.street==='Луговая, 7'&&a.label==='Дом'));
    assert.ok(data.addresses.some(a=>a.street.includes('Школьная')&&a.flat==='2'));
    assert.doesNotMatch(JSON.stringify(data),/Чужая/);
    replace(data,[]);
    const {identity}=await lookup(db,{id:archive.id});
    profiles.set(liveKey(archive),{version:identity.version,data});
    await book.firstBook(archive);
    assert.equal(importBook(profiles,archive,data,false),false);
    assert.deepEqual(profiles.get(liveKey(archive)).data.addresses,[]);
    assert.equal(profiles.get(marker+'/30'),null);
    assert.deepEqual(profiles.get(marker),{clients:7});
  });
});
