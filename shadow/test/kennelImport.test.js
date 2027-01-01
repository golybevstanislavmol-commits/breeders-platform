'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const {openStore}=require('../store.cts');
const {backfill}=require('../kennelImport.mts');

async function fixture(t){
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
  await require('../v2Ledger.cts').install(db);
  return {db,store,read,phone};
}

test('Справочник · однократный перенос названия с проверкой истории, поиска и архива без личного кабинета',async t=>{
  const {db,store,read,phone}=await fixture(t);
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
  const history=require('../historySync.cts').create(store,{}, {read,direct:{refresh:async data=>data}});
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
  const desk=require('../deskBuyers.cts').create(read,history,true);
  assert.equal((await desk.clients({q:'лунный свет'})).items[0].kennel,'Лунный свет');
  assert.equal((await desk.clients({q:'Радуга'})).items[0].kennel,'Радуга');
  await db.exec("UPDATE public.users SET kennel='' WHERE id=1");
  assert.equal(await backfill(store,history),undefined);
  await history.refresh();
  assert.equal(history.current().users.get(1).kennel,'');
});

test('Разбор упоминаний · подтверждение без дублей, сохранение старых названий, откат, идемпотентность',async t=>{
  const {review,Changed}=require('../kennelReview.mts');
  const {marker}=require('../kennelImport.mts');
  const {db,store,read,phone}=await fixture(t);
  for(const id of [1,2,3]){
    await db.query("INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES ($1,$2,$3,'customer')",
      [id,phone(id),'Покупатель '+id]);
    if(id!==1)continue;
    await db.query(`INSERT INTO users(id,name,phone,role,password_hash,referral_code,kennel)
      VALUES ($1,$2,$3,'breeder','private','r1','Моя звезда')`,[id,'Покупатель '+id,phone(id)]);
  }
  let n=0;
  for(const [id,note] of [[1,'Питомник «Моя-Звезда»'],[1,'Питомник «Невская Жемчужина»'],
    [1,'Питомник «НЕВСКАЯ-ЖЕМЧУЖИНА»'],[2,'Питомник «Радуга»\nАдрес: Тула, ул. Почтовая, д. 5'],
    [3,'Получатель: питомник «Чужой»'],[3,'Питомник «Радуга»'],[3,'Питомник Свет Луны +вн.потреб'],
    [3,'Питомник Свет Луны Анна Тестовая'],[1,'Питомник\nМоя звезда'],
    [2,'Питомник: для собак «Северный ветер» +7 900 000-00-01']]){
    await db.query(`INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES ($1,$2,$3,'2025-10-12',true,'Закрыт',100,'RUB',$4,$5)`,
      [++n,randomUUID(),'A'+n,[phone(id)],{note,lines:[{qty:1,amount:100,name:'Корм'}]}]);
  }
  const history=require('../historySync.cts').create(store,{}, {read,direct:{refresh:async data=>data}});
  await history.refresh();
  const run=form=>review(store,history,()=>true,form);
  store.profiles.set(marker,{kennelInNote:n+1});
  await assert.rejects(run(),Changed);
  store.profiles.set(marker,{kennelInNote:n});
  const {rows,report,revision}=await run();
  assert.equal(report.orders,n);
  assert.equal(report.matched,2);
  assert.equal(rows.find(r=>r.title==='Свет Луны').count,2);
  assert.ok(!JSON.stringify(rows).includes('Тестовая'));
  assert.equal(report.customers,3);
  assert.ok(!JSON.stringify(rows).match(/Почтовая|7900|000-00/));
  assert.equal(rows.find(r=>r.title==='Невская Жемчужина').count,2);
  assert.ok(rows.filter(r=>r.title==='Радуга'||r.example.includes('Чужой')).every(r=>!r.enabled));
  const form={revision,action:'apply'};
  for(const row of rows)if(row.enabled)form[row.key]=row.manual?'Северный ветер':'1';
  await assert.rejects(run({...form,revision:'expired'}),Changed);
  await assert.rejects(run({...form,[rows.find(r=>!r.enabled).key]:'1'}),Changed);
  await assert.rejects(run({...form,[rows.find(r=>r.manual&&r.enabled).key]:'Придуманный'}),Changed);
  await db.exec("UPDATE archive_contacts SET kennel='Своё' WHERE id=3");
  await assert.rejects(run(form),Changed);
  assert.equal((await db.query('SELECT kennel FROM users WHERE id=1')).rows[0].kennel,'Моя звезда');
  await db.exec("UPDATE archive_contacts SET kennel='' WHERE id=3");
  const result=await run(form);
  assert.equal(result.report.added,3);
  assert.equal(result.report.verified,3);
  assert.equal(result.report.newlyFilled,2);
  assert.deepEqual(await run(form),result);
  for(let i=0;i<2;i++){
    const index=history.current();
    assert.equal(index.users.get(1).kennel,'Моя звезда; Невская Жемчужина');
    assert.equal(index.contacts.get(phone(2)).kennel,'Северный ветер');
    assert.equal(index.contacts.get(phone(3)).kennel,'Свет Луны');
    await history.refresh();
  }
});
