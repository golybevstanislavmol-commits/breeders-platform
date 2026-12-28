'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
async function fixture(t){
 const {manager,lead,browser,one,base,admin}=await purchase(t);
 const buyer=await browser('owner');
 const compose=user=>({id:user.uid,visit:async(...args)=>(await user.visit(...args)).html});
 let count=0;
 const create=async()=>{
   const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
     VALUES ('Марка','Корм',$1,'1 кг',800,true,100) RETURNING id`,'CONTACT-'+(++count));
   await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,800)',pid);
   const checkout='/manager/v2-orders/create/'+buyer.uid;
   const fields={...(await manager.visit(checkout)).hidden,method:'pickup',point:'TEST-MSK',
      payment:'online',redeem:0,['qty_'+pid]:1};
   const preview=await manager.visit(checkout,{...fields,action:'recalc'},200);
   const result=await manager.visit(checkout,{...fields,...preview.hidden,action:'confirm'});
   const id=Number(result.to.split('/').at(-1));
   await admin.visit('/admin/exchange',{id,revision:1,action:'accept'});
   return id;
 };
 return {m:compose(manager),n:compose(await browser('manager')),l:compose(lead),admin:compose(admin),
   a:compose(buyer),b:compose(await browser('owner')),one,create,base};
}
const path='/manager/v2-contacts';
const general={manager:0,phone:'+79004444000',chat:'https://t.me/department_test'};
const owner={phone:'+79004444001',chat:'https://t.me/manager_test'};
const substitute={phone:'+79004444002',chat:'https://t.me/substitute_test'};
const links=s=>Array.from(s.matchAll(/href="((?:tel:|https:\/\/t\.me\/)[^"]+)"/g),m=>m[1]);
const expected=(contact,id)=>['tel:'+contact.phone,contact.chat+(id?'?text='+encodeURIComponent('Заказ № '+id):'')];

test('OPS-07 AC-12-05 · свои каналы и резерв отдела, ограничения ролей и проверка данных',async t=>{
 const {m,n,l,admin,a,one,base}=await fixture(t);
 await l.visit(path,general);
 await admin.visit(path,{...substitute,manager:n.id});
 const staff=await m.visit('/manager/v2-orders');
 assert.match(staff,/href="\/manager\/v2-contacts">Мой контакт/);
 const before=await m.visit(path);
 assert.equal((before.match(/name="manager"/g)||[]).length,1);
 assert.doesNotMatch(before,/79004444|79000030701|substitute_test|department_test/);
 await m.visit(path,{...owner,manager:m.id,phone:'8 (900) 444-40-01'});
 assert.ok((await m.visit(path)).includes(owner.phone));
 for(const manager of [0,n.id,l.id])await m.visit(path,{...owner,manager},403);
 for(const manager of ['', '  ', '1e0','-1',a.id])await l.visit(path,{...owner,manager},422);
 await a.visit(path,null,403);
 await a.visit(path,{...owner,manager:m.id},403);
 assert.equal((await fetch(base+path,{redirect:'manual'})).status,403);
 const badLink=await m.visit(path,{...owner,manager:m.id,chat:'invalid'},422);
 assert.match(badLink,/href="\/manager\/v2-contacts">Вернуться к контактам/);
 const head=await l.visit(path);
 for(const c of [general,owner,substitute])assert.ok(head.includes(c.chat));
 for(const chat of ['http://t.me/someone','https://t.me/..','https://t.me/one?text=oops','https://t.me.evil.example/hello']){
   await m.visit(path,{...owner,chat,manager:m.id},422);
 }
 assert.equal((await one('SELECT actor FROM ops_contacts WHERE manager=0')).actor,l.id);
 assert.equal((await one('SELECT actor FROM ops_contacts WHERE manager=$1',m.id)).actor,m.id);
 await m.visit(path,{manager:m.id,chat:'',phone:''});
 assert.equal((await one('SELECT phone FROM ops_contacts WHERE manager=$1',m.id)).phone,null);
 await one("INSERT INTO iam_absences(manager_id,until_at) VALUES($1,now()+interval '1 day')",m.id);
 await m.visit(path,null,403);
 await m.visit(path,{...owner,manager:m.id},403);
});

test('OPS-07 AC-46-01 AC-17-07 AC-12-05 AC-12-06 AC-12-10 · до первого заказа, после закрепления и при недостатке одного контакта',async t=>{
 const {m,l,a,b,base,create,one}=await fixture(t);
 await l.visit(path,general);
 await l.visit(path,{manager:m.id,...owner});
 assert.deepEqual(links(await a.visit('/help')),expected(general));
 assert.deepEqual(links(await (await fetch(base+'/help')).text()),[]);
 const id=await create();
 const card=()=>a.visit('/app/orders/'+id);
 assert.deepEqual(links(await a.visit('/help')),expected(owner));
 assert.deepEqual(links(await b.visit('/help')),expected(general));
 await b.visit('/app/orders/'+id,null,403);
 await one("UPDATE iam_memberships SET status='pending' WHERE user_id=$1",a.id);
 assert.deepEqual(links(await a.visit('/help')),expected(general));
 await one("UPDATE iam_memberships SET status='approved' WHERE user_id=$1",a.id);
 const page=await card();
 assert.equal((page.match(/Связаться с менеджером/g)||[]).length,1);
 assert.deepEqual(links(page),expected(owner,id));
 assert.doesNotMatch(page,/79000030701|79004444000/);
 assert.match(page,/номер партии/);
 assert.match(page,/срок годности/);
 await l.visit(path,{manager:m.id,phone:owner.phone,chat:''});
 assert.deepEqual(links(await card()),expected({...general,phone:owner.phone},id));
 await l.visit(path,{manager:m.id,phone:'',chat:owner.chat});
 assert.deepEqual(links(await card()),expected({...owner,phone:general.phone},id));
 await one("UPDATE ut_state SET shipped=true WHERE order_id=$1",id);
 const staff=await m.visit('/manager/v2-orders/'+id);
 assert.match(staff,/артикул, количество, сборку и отгрузку/);
 assert.match(staff,/согласуйте разницу в цене/);
 assert.match(staff,/Фото.*по возможности/i);
 await one("UPDATE users SET role='breeder' WHERE id=$1",m.id);
 assert.deepEqual(links(await card()),expected(general,id));
});

test('OPS-07 AC-12-05 AC-25-06 · замещение действует только для взятого заказа, возвращение и повторное отсутствие',async t=>{
 const {a,m,n,l,create,one}=await fixture(t);
 await l.visit(path,general);
 await l.visit(path,{manager:m.id,...owner});
 await l.visit(path,{manager:n.id,...substitute});
 const first=await create(),second=await create();
 const check=async(id,c)=>assert.deepEqual(links(await a.visit('/app/orders/'+id)),expected(c,id));
 await check(first,owner);
 const absence=()=>one("INSERT INTO iam_absences(manager_id,until_at) VALUES($1,now()+interval '1 day') RETURNING lease",m.id);
 const {lease}=await absence();
 await check(first,general);
 await one('UPDATE crm_order_work SET coverage=$1,substitute=$2 WHERE order_id=$3',lease,n.id,first);
 await check(first,substitute);
 await check(second,general);
 assert.deepEqual(links(await a.visit('/help')),expected(general));
 await one("INSERT INTO iam_absences(manager_id,until_at) VALUES($1,now()+interval '1 day')",n.id);
 await check(first,general);
 await one('DELETE FROM iam_absences');
 await check(first,owner);
 await absence();
 await check(first,general);
});
