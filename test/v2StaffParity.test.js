'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {purchase}=require('./v2PurchaseFixture');

test('S09 · поиски по отделу не расширяют доступ, 101-й заказ доступен',async t=>{
 const {db,manager,lead,browser,one}=await purchase(t);
 const buyer=await browser('breeder'), other=await browser('manager');
 await db.query(`INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'owner','')`,['u'+buyer.uid,manager.uid]);
 await db.query(`INSERT INTO verified_phones(uid,phone,main) VALUES($1,'+79007777778',false)`,[buyer.uid]);
 await db.query(`INSERT INTO kennel_sites(user_id,title,slug) VALUES($1,'Лунный мёд','moon'),($1,'Лунный мёд','moon2')`,[buyer.uid]);
 await db.query(`INSERT INTO orders(user_id,items,address,total,details)
   SELECT $1,'[]','Тест',110,'{"kind":"breeder","version":2,"recipientPhone":"+7 900 222-00-11"}' FROM generate_series(1,101)`,[buyer.uid]);
 const {id}=await one('SELECT min(id) AS id FROM orders WHERE user_id=$1',buyer.uid);
 for(const path of ['/manager/v2-orders','/manager/crm/orders']){
   for(const q of ['Лунный мед','8 900 222 00 11','+79007777778']){
     const url=path+'?q='+encodeURIComponent(q);
     const first=await manager.visit(url);
     assert.match(first.html,/Следующая страница/);
     assert.equal((first.html.match(/Заказ № /g)||[]).length,100);
     const second=await manager.visit(url+'&page=2');
     assert.equal((second.html.match(/Заказ № /g)||[]).length,1);
     assert.match(second.html,/Предыдущая страница/);
     assert.doesNotMatch((await other.visit(url)).html,/Заказ № /);
   }
   assert.match((await lead.visit(path+'?q='+encodeURIComponent('№ '+id))).html,new RegExp('Заказ № '+id));
 }
 for(const q of ['Москва','+79007777778','Лунный мед']){
   const html=(await manager.visit('/manager/crm/clients?q='+encodeURIComponent(q))).html;
   assert.match(html,new RegExp('/manager/crm/clients/u'+buyer.uid));
 }
});

test('S02, S06–S08 · профиль клиента, стоп, история отдела, назначение, повторная миграция',async t=>{
 const {db,manager,lead,admin,browser,one}=await purchase(t);
 const buyer=await browser('breeder'),next=await browser('manager');
 const sub='u'+buyer.uid, path='/manager/crm/clients/'+sub;
 const save=async(actor,url,data,status=302)=>actor.visit(url,{...(await actor.visit(url)).hidden,...data},status);
 const addOrder=async uid=>(await one(`INSERT INTO orders(user_id,items,address,total,details)
    VALUES($1,'[]','Первый адрес',110,'{"kind":"breeder","version":2}') RETURNING id`,uid)).id;
 const id=await addOrder(buyer.uid);
 await manager.visit('/manager/crm/orders/'+id,{action:'claim',target:next.uid},403);
 await admin.visit('/manager/crm/orders/'+id,{action:'claim',target:manager.uid},302);
 const card=await manager.visit(path);
 const data={action:'profile',name:'Имя после правки',city:'Омск',address:'Новый адрес',kennel:'Лес; Мёд',breeds:'Спаниель',email:'customer@example.invalid'};
 await next.visit(path,{...card.hidden,...data},403);
 await manager.visit(path,{...card.hidden,...data},302);
 await manager.visit(path,{...card.hidden,...data},409);
 assert.equal((await one('SELECT address FROM orders WHERE id=$1',id)).address,'Первый адрес');
 assert.equal((await one('SELECT name FROM users WHERE id=$1',buyer.uid)).name,data.name);
 await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,due)
   VALUES($1,$2,'waiting','Уточнить заказ','2099-05-02')`,[sub,manager.uid]);
 assert.match((await manager.visit('/manager/crm')).html,/Перезвонить · Уточнить заказ/);
 assert.match((await manager.visit(path+'?filter=talk')).html,/Уточнить заказ/);
 await save(manager,path,{action:'transfer',target:next.uid,reason:'Просьба'});
 const migration=readFileSync(require.resolve('../src/db/v2-crm.sql'),'utf8');
 await db.query(migration);
 await db.query(migration);
 const tasks=()=>one(`SELECT count(*)::int AS n,max(worker) AS worker FROM crm_open_tasks WHERE subject=$1`,sub);
 assert.deepEqual(await tasks(),{n:1,worker:next.uid});
 await save(next,path,{action:'contact',channel:'phone',note:'Ответил',result:'Планирует заказ',outcome:'waiting',due:'2099-05-03T14:00'});
 assert.equal((await tasks()).n,2);
 const report=async()=> (await admin.visit('/admin/analytics?tab=team')).html;
 await db.query("UPDATE orders SET status='confirmed' WHERE id=$1",[id]);
 const analytics=require('../src/analytics');
 await analytics.refresh(db,analytics.day(Date.now()));
 assert.match(await report(),/срок 2099-05-02/);
 const oldTask=await one('SELECT id FROM crm_tasks WHERE subject=$1 AND legacy_action IS NOT NULL',sub);
 await save(next,'/manager/crm/tasks/'+oldTask.id,{action:'reschedule',due:'2099-05-06T13:00',reason:'Просьба'});
 assert.match(await report(),/срок 2099-05-03/);
 await db.query(`INSERT INTO msg_contacts(user_id,repeat_tg,marketing_tg) VALUES($1,true,true)
   ON CONFLICT(user_id) DO UPDATE SET repeat_tg=true,marketing_tg=true`,[buyer.uid]);
 assert.equal((await one('SELECT result FROM analytics_actions WHERE subject=$1 AND crm_event_id IS NOT NULL',sub)).result,'waiting');
 await save(next,path,{action:'block',reason:''},422);
 await save(next,path,{action:'block',reason:'Клиент попросил не звонить'});
 assert.equal((await one('SELECT stopped FROM crm_clients WHERE subject=$1',sub)).stopped,true);
 assert.equal((await tasks()).n,0);
 assert.deepEqual(await one('SELECT repeat_tg,marketing_tg FROM msg_contacts WHERE user_id=$1',buyer.uid),{repeat_tg:false,marketing_tg:false});
 await save(next,path,{action:'contact',channel:'phone',note:'Попытка',result:'Набрать',due:'2099-05-03T14:00'},403);
 await save(next,path,{action:'unblock',reason:'Попытка'},403);
 await save(next,path,{action:'transfer',target:manager.uid,reason:'Подмена'});
 assert.equal((await one('SELECT stopped FROM crm_clients WHERE subject=$1',sub)).stopped,true);
 await db.query('UPDATE users SET home_opt_out=true WHERE id=$1',[buyer.uid]);
 await save(admin,path,{action:'unblock',reason:'Снят только запрет отдела'});
 assert.equal((await one('SELECT stopped FROM crm_clients WHERE subject=$1',sub)).stopped,true);
 const old=await browser('breeder');
 await db.query("UPDATE iam_memberships SET basis='archive' WHERE user_id=$1",[old.uid]);
 const item='/manager/crm/orders/'+await addOrder(old.uid);
 await manager.visit(item,{action:'claim'},403);
 await admin.visit(item,{action:'claim',target:next.uid},302);
 const {cid}=await one(`INSERT INTO archive_contacts(phone,disposition,display_name) VALUES('+79001110113','customer','Архив') RETURNING id AS cid`);
 const client='/manager/crm/clients/c'+cid;
 await save(lead,client,{action:'assign',target:manager.uid,reason:'Обращение'});
 await save(manager,client,data);
 assert.equal((await one('SELECT display_name FROM archive_contacts WHERE id=$1',cid)).display_name,data.name);
});

test('S11, S12 · служебный каталог, профиль и изоляция от клиентской корзины',async t=>{
 const {manager,browser,one}=await purchase(t);
 const user=await browser('breeder');
 await user.visit('/manager/catalog',null,403);
 await manager.visit('/app/cart',null,403);
 const product=await one('SELECT id,name FROM products WHERE active LIMIT 1');
 const catalog=await manager.visit('/manager/catalog?q='+encodeURIComponent(product.name.split(' ')[0]));
 assert.match(catalog.html,/Каталог для консультаций/);
 const card=await manager.visit('/manager/catalog/'+product.id);
 assert.match(card.html,/Артикул/);
 assert.doesNotMatch(card.html,/В корзину|action="\/app\/cart/);
 const profile=await manager.visit('/manager/profile');
 assert.match(profile.html,/action="\/manager\/password"/);
 assert.match(profile.html,/href="\/manager\/v2-orders"/);
 await user.visit('/manager/profile',null,403);
 const current='oldtest-Lk2026',password='newtest-2027-LOGIN';
 const bcrypt=require('bcryptjs');
 const pwd=await bcrypt.hash(current,4);
 await one('UPDATE users SET password_hash=$2 WHERE id=$1',manager.uid,pwd);
 const phone=(await one('SELECT phone FROM users WHERE id=$1',manager.uid)).phone;
 await manager.visit('/login',{phone,password:current},302);
 const form={current,password,password2:password};
 await user.visit('/manager/password',form,403);
 assert.equal((await manager.visit('/manager/password',form,302)).to,'/manager/profile');
 const changed=await one('SELECT password_hash FROM users WHERE id=$1',manager.uid);
 assert.equal(await bcrypt.compare(password,changed.password_hash),true);
 await manager.visit('/manager/profile');
});

test('S10 · фиксированная цена, исключения, подарок отдельным артикулом и возврат',()=>{
 const calc=require('../src/services/v2/calc');
 const lines=[{id:1,unit:1300,sku:'A',brand:'K',qty:4},{id:2,unit:1900,sku:'B',brand:'K',qty:1},
   {id:3,unit:499,sku:'G',brand:'K',qty:2}];
 const base={brand:'K',id:4,exclude:['B']};
 const fixed={...base,mode:'fixed',fixed:1100};
 assert.equal(calc.quote(lines,[fixed]).discount,800);
 const gift={...base,mode:'gift',giftSku:'G',giftId:3,award:lines[2],buy:2,free:1,repeat:2,min:5100};
 const actual=calc.quote(lines,[gift]);
 assert.equal(actual.gifts,2);
 assert.equal(actual.discount,998);
 assert.deepEqual(actual.lines[2].giftBasis.ids,[1]);
 assert.equal(actual.lines[2].qty,4);
 assert.equal(calc.quote(lines.slice(0,2),[gift]).lines[2].autoGift,2);
 assert.equal(calc.quote(lines.slice(0,2),[gift]).total,7100);
 assert.equal(calc.quote(lines,[{...gift,min:5201}]).gifts,0);
 const review=require('../src/services/v2/returnGift').review;
 const claim=id=>review(actual.lines,1,[],[{product:id,claim_id:1,id:10}],[]);
 assert.deepEqual(claim(1).scope.gifts,[3]);
 assert.equal(claim(2),null);
});

test('S10 · перенос акции по явному выбору, роли, правка, пауза и возобновление',async t=>{
 const {manager,admin,lead,one}=await purchase(t),path='/manager/terms';
 const a=await one("SELECT id,sku FROM products WHERE active AND sku IS NOT NULL AND sku<>'' LIMIT 1");
 const source=await one(`INSERT INTO product_offers(title,rule,starts_on,ends_on) VALUES('Прежняя цена',$1,'2026-01-01','2099-01-01') RETURNING id`,
   {mode:'fixed',fixed:10.25,ids:[a.id],brands:[],exclude:[],channel:'all'});
 assert.equal((await admin.visit('/manager/offers',null,302)).to,path);
 await manager.visit('/manager/offers',null,403);
 const {html}=await lead.visit(path+'?legacy='+source.id);
 assert.match(html,/Прежняя цена/);
 const excluded=await one("INSERT INTO products(brand,name,sku,price) VALUES ('Исключение','Не участвует','STAFF-NO',111) RETURNING sku");
 const form={title:'Новая цена',mode:'fixed',fixed:'12,30',min:'123,45',exclude:excluded.sku,kind:'breeder',skus:a.sku,starts:'2026-01-01',ends:'2099-01-01'};
 const input={legacy:source.id,sourceVersion:1,sourceStamp:html.match(/name="sourceStamp" value="([^"]+)"/)[1]};
 await manager.visit(path,input,403);
 await lead.visit(path,{...form,...input},409);
 await lead.visit(path,input);
 await admin.visit(path,input,409);
 const {id,params}=await one('SELECT id,params FROM v2_campaigns');
 assert.equal(params.fixed,1025);
 assert.equal(params.min,0);
 await admin.visit(path,{stop:id,version:1});
 await admin.visit(path,{resume:id,version:1},409);
 await admin.visit(path,{resume:id,version:2});
 await lead.visit(path,{...form,edit:id,version:3});
 const modified=await one('SELECT params FROM v2_campaigns WHERE id=$1',id);
 assert.equal(modified.params.fixed,1230);
 assert.equal(modified.params.min,12345);
 await lead.visit(path,{...form,edit:id,fixed:'10',version:4});
 const row=await one('SELECT count(*) OVER ()::int AS n,params,enabled FROM v2_campaigns');
 assert.equal(row.n,1);
 assert.equal(row.params.fixed,1000);
 assert.equal(row.params.sourceOffer,source.id);
 assert.equal(row.enabled,true);
});
