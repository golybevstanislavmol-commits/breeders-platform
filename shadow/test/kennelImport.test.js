'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {openMemory}=require('../v2Memory');
const {openStore}=require('../store');
const {backfill}=require('../kennelImport.mts');

test('Справочник · однократный перенос названия с проверкой истории, поиска и архива без личного кабинета',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  store.withProfile=async(work,apply)=>{
    await db.exec('BEGIN; SET LOCAL search_path=pg_catalog');
    try{
      const result=await work(db);
      apply(result);
      await db.exec('COMMIT');
      return result;
    }catch(e){await db.exec('ROLLBACK');throw e}
  };
  const read=async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await work(db)}finally{await db.exec('ROLLBACK')}
  };
  const phone=id=>'+7900000000'+id;
  await db.exec('CREATE SCHEMA v2');
  await require('../v2Ledger').install(db);
  const catalog=[];
  for(const id of [1,2,3,4,5,6,7]){
    await db.query("INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES ($1,$2,$3,'customer')",
      [id,phone(id),'Покупатель '+id]);
    if(id===4)continue;
    await db.query(`INSERT INTO users(id,name,phone,role,password_hash,referral_code,kennel)
      VALUES ($1,$2,$3,'breeder','private',$4,$5)`,[id,'Покупатель '+id,phone(id),'r'+id,id===3?'Своё название':'']);
    const details={kind:id===2?'owner':'breeder'};
    const comment=id===7?'Питомник «Тёплый дождь»':'';
    await db.query("INSERT INTO orders(id,user_id,items,address,total,status,details,comment) VALUES($1,$1,'[]','',100,'shipped',$2,$3)",
      [id,details,comment]);
    catalog.push({id:String(id),order:{id,user_id:id,details,comment,status:'shipped',items:[],total:100,created_at:'2026-12-10'},
      related:{buyer:{id,name:'Покупатель '+id,phone:phone(id)}},events:[]});
  }
  await db.query("INSERT INTO archive_groups(id,phones) VALUES (6,$1)",[[phone(2),phone(6)]]);
  await db.query("INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES (8,$1,'Покупатель','customer')",[phone(8)]);
  await db.exec('ALTER TABLE v2.orders ALTER COLUMN user_id DROP NOT NULL');
  await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
      acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
    VALUES(88,'KM-000088',$1,repeat('a',64),'desk',3,'manager',false,NULL,'breeder',
      '[{"name":"Корм","sku":"123","qty":1,"unit":10000}]',$2,10000,0,10000,'confirmed')`,
    [randomUUID(),{buyerSubject:'c8',buyer_phone:phone(8),kennel:'Ночь; Солнце'}]);
  let n=0;
  for(const [id,title] of [[1,'Лунный свет'],[1,'ЛунныйСвет'],[2,'Другой'],[3,'Архивный'],
    [4,'Радуга'],[4,'Радуга'],[5,'Корги'],[5,'Паллада'],[6,'Тайна'],[7,'Чужой']]){
    const data={note:'Питомник «'+title+'»\nАдрес: Тула, ул. Почтовая, д. 5, кв. 11',lines:[{qty:1,amount:100,name:'Корм'}]};
    if(id===7)Object.assign(data,{note:'Получатель: питомник «Чужой»',kennel:'Чужой'});
    await db.query(`INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data,group_id)
      VALUES ($1,$2,$3,'2025-10-12',true,'Закрыт',100,'RUB',$4,$5,$6)`,
      [++n,randomUUID(),'A'+n,id===6?[phone(2),phone(6)]:[phone(id)],data,id===6?6:null]);
  }
  store.page(catalog);store.publish({count:catalog.length,readOnly:true,source:'test'},new Date().toISOString());
  const history=require('../historySync').create(store,{}, {read,direct:{refresh:async data=>data}});
  await history.refresh();
  assert.equal(history.state(),'ready');
  const stats=await backfill(store,history);
  assert.equal(stats.multiple,2);
  assert.equal(stats.contacts,2);
  assert.equal(stats.fromComments,4);
  assert.equal(stats.profiles,3);
  assert.equal(stats.contactBook.added,1);
  const check=()=>{
    const index=history.current();
    const name=id=>index.users.get(id).kennel;
    assert.equal(name(1),'Лунный свет');
    assert.equal(name(2),'');
    assert.equal(name(3),'Своё название');
    assert.deepEqual(name(5).split('; ').sort(),['Корги','Паллада']);
    assert.equal(index.contacts.get(phone(8)).kennel,'Ночь; Солнце');
    assert.equal(name(6),'');
    assert.equal(name(7),'Тёплый дождь');
    assert.equal(index.contacts.get(phone(4)).kennel,'Радуга');
  };
  check();
  await history.refresh();
  check();
  const desk=require('../deskBuyers').create(read,history,true);
  assert.equal((await desk.clients({q:'лунный свет'})).items[0].kennel,'Лунный свет');
  assert.equal((await desk.clients({q:'Радуга'})).items[0].kennel,'Радуга');
  await db.exec("UPDATE public.users SET kennel='' WHERE id=1");
  assert.equal(await backfill(store,history),undefined);
  await history.refresh();
  assert.equal(history.current().users.get(1).kennel,'');
});
