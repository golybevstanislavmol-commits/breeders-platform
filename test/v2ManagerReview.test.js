'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {purchase}=require('./v2PurchaseFixture');

test('CJM 30–32 · карточка клиента и повтор заказа',async t=>{
 const {one,db,browser,manager,lead,admin}=await purchase(t);
 const rep=require('../src/services/v2/rep');
 const buyer=await browser('breeder'),owner=await browser('owner'),other=await browser('manager');
 const subject='u'+buyer.uid,path='/manager/repeat/'+subject;
 for(const c of [buyer,owner])await one(`INSERT INTO analytics_actions(subject,actor,manager,owner_change,result,note)
    VALUES($1,$2,$2,true,'owner','Закреплён')`,'u'+c.uid,manager.uid);
 const [a,b]=(await db.query('SELECT id FROM products WHERE active ORDER BY id LIMIT 2')).rows.map(p=>p.id);
 const kennel=async (uid,title,slug)=>(await one('INSERT INTO kennel_sites(user_id,title,slug) VALUES($1,$2,$3) RETURNING id',uid,title,slug)).id;
 const north=await kennel(buyer.uid,'Север','north-rep'),south=await kennel(buyer.uid,'Юг','south-rep');
 const outside=await kennel(other.uid,'Другой','outside-rep');
 await one("INSERT INTO ship_recipients(user_id,name,phone) VALUES($1,'Получатель Ирина','+79000004123')",buyer.uid);
 await one("INSERT INTO crm_events(subject,actor,action,category,note) VALUES($1,$2,'agreement','terms','Только после обеда')",subject,manager.uid);
 assert.ok(await rep.importArchive(db,{ref:'test-rep-review',archive:true,buyerVerified:true,fullyPaid:true,fullyShipped:true,revision:1,
    goods:15000,paid:15000,at:new Date(),kind:'breeder',userId:buyer.uid,lines:[{id:a,qty:8,returned:1,gift:1}]}));
 const {id}=await one(`INSERT INTO orders(user_id,total,status,address,details,items,edit_revision)
   VALUES($1,500,'confirmed','Москва','{"kind":"breeder","version":2}',$2,1) RETURNING id`,buyer.uid,JSON.stringify([{id:a,qty:3,gift:1}]));
 await t.test('30-01/06, 31-04, 32-05 · сумма прошлой покупки, доступные контакты и совпадения без подарков',async()=>{
   for(const staff of [manager,lead,admin]){
     const {html}=await staff.visit(path);
     for(const label of ['Получатель Ирина','+79000004123','Только после обеда','За товары оплачено · 150','№ '+id+'</a> · 2 шт.','6 шт.'])
       assert.ok(html.includes(label),label);
   }
 });
 await t.test('31-03 · несколько питомников требуют явного выбора, включая общий заказ',async()=>{
   const {html,hidden}=await manager.visit(path);
   assert.ok(html.includes('value="general"'));
   const options=html.match(/<input type="radio" name="kennelId"[^>]*>/g)||[];
   assert.equal(options.length,3);
   assert.ok(options.every(tag=>tag.includes('required')&&!tag.includes('checked')));
   const repeat=hidden.repeat,ctx={user:{id:buyer.uid},iam:{kind:'breeder',status:'approved'}};
   for(const kennelId of [undefined,String(outside)])await assert.rejects(rep.prefill(db,ctx,{repeat,kennelId}),{iamStatus:422});
   for(const kennelId of ['general',String(north),String(south)]){
     const values=await rep.prefill(db,ctx,{repeat,kennelId});
     assert.equal(values.kennelId,kennelId==='general'?'':kennelId);
     assert.equal(values['qty_'+a],'6');
   }
 });
 await t.test('30-04 · закрепления для питомника, защита чужих и устаревших данных, снятие',async()=>{
   const {hidden}=await manager.visit(path+'?target='+north);
   assert.ok(hidden.packStamp);
   const body={action:'packs',kind:'breeder',target:north,packStamp:hidden.packStamp};
   const form=new URLSearchParams(body);
   for(const pid of [a,b])form.append('packs',pid);
   await manager.visit(path,form);
   await manager.visit(path,form,409);
   await manager.visit(path,{...body,target:outside},404);
   const get=async id=>manager.visit(path+'?target='+id);
   const selected=await get(north);
   assert.equal((selected.html.match(/name="packs" value="\d+" checked/g)||[]).length,2);
   assert.ok(!(await get(south)).html.includes('Закреплено · 2'));
   await manager.visit(path,{...body,packStamp:selected.hidden.packStamp});
   assert.ok(!(await get(north)).html.includes('Закреплено · 2'));
 });
 await t.test('31-05/06 · закрепления сотрудника не изменяют общий профиль питомца',async()=>{
   const {id:pet}=await one("INSERT INTO iam_pets(owner_id,pet,species,diet,food_id) VALUES($1,'Мурзик','cat','Без злаков',$2) RETURNING id",owner.uid,a);
   await one("INSERT INTO iam_pets(owner_id,pet,species,diet,home_extra) VALUES($1,'Луна','cat','Только рыба',true)",owner.uid);
   const url='/manager/repeat/u'+owner.uid;
   const {hidden,html}=await manager.visit(url+'?target='+pet);
   assert.ok(!html.includes('Только рыба'));
   await manager.visit(url,{action:'packs',kind:'owner',target:pet,packs:b,packStamp:hidden.packStamp});
   assert.deepEqual(await one('SELECT diet,food_id FROM iam_pets WHERE id=$1',pet),{diet:'Без злаков',food_id:a});
 });
 await t.test('AC-30-01, AC-31-07 · в карточке сразу видны покупки и ближайшее дело, в предпросмотре только данные клиента',async()=>{
   await one("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Связаться о корме','2099-01-01',$2)",subject,manager.uid);
   const {html}=await manager.visit('/manager/crm/clients/'+subject);
   for(const text of ['Последняя покупка','Связаться о корме','6 шт.','Повторить заказ','Заводчик'])assert.ok(html.includes(text),text);
   const details=(await manager.visit('/manager/repeat/u'+owner.uid)).html;
   const preview=details.match(/<summary>Как видит клиент<\/summary>([\s\S]*?)<\/details>/)?.[1];
   assert.ok(preview);
   assert.match(preview,/Без злаков/);
   assert.doesNotMatch(preview,/Закреплено|Только рыба|Только после обеда/);
 });
 await t.test('32 · справочник коллег доступен, частные сведения и чужие правки закрыты',async()=>{
   const {html}=await other.visit('/manager/crm/clients/'+subject);
   assert.doesNotMatch(html,/Получатель Ирина|79000004123|Только после обеда/);
   await other.visit(path,null,403);
   await other.visit(path,{action:'packs',kind:'breeder',target:north},403);
   await buyer.visit(path,null,403);
 });
 await t.test('AC-25-06, AC-32-07 · временный исполнитель видит своё дело до возврата постоянного менеджера',async()=>{
   const {id}=await one("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Сверить дату','2099-01-02',$2) RETURNING id",subject,manager.uid);
   const job='/manager/crm/tasks/'+id;
   const mark=until=>lead.visit('/manager/crm/absence',{employee:manager.uid,until,reason:'Отпуск'},302);
   await mark('2099-01-01T12:00');
   await other.visit(job,{action:'claim'},302);
   const temp=await other.visit(job);
   assert.match(temp.html,/Сверить дату/);
   assert.doesNotMatch(temp.html,/Связаться о корме|Получатель Ирина|Только после обеда/);
   await other.visit(path,null,403);
   await mark('');
   await other.visit(job,{version:temp.hidden.version,action:'done',result:'Готово'},403);
   await manager.visit(job);
 });
});
