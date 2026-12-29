'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {purchase}=require('./v2PurchaseFixture');

test('Переход к оформлению V2 по старым ссылкам менеджера и администратора',async t=>{
  const {one,db,browser,manager,lead,admin}=await purchase(t);
  const buyer=await browser('breeder'),other=await browser('breeder'),colleague=await browser('manager');
  const old='/manager/orders/new',legacyAdmin='/admin/desk/new',picker='/manager/v2-orders/create';
  const subject='u'+buyer.uid,customer=picker+'/'+buyer.uid;
  const go=async(user,path)=>(await user.visit(path,null,302)).to;
  const product=await one(`INSERT INTO products(brand,name,sku,pack,price,weight)
    VALUES ('Тест','Корм','REPEAT','10 кг',150,10) RETURNING id`);
  const lines=[{product_id:product.id,sku:'REPEAT',name:'Корм',pack:'10 кг',price:100,qty:3,offerGiftQty:1}];
  const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details)
    VALUES ($1,$2,'Прежний адрес',200,'{"method":"courier"}') RETURNING id`,buyer.uid,JSON.stringify(lines));
  await one(`INSERT INTO analytics_actions(subject,manager,result,actor,owner_change,note)
    VALUES ($1,$2,'owner',$3,true,'Проверка перехода')`,subject,manager.uid,lead.uid);

  await t.test('Старые адреса ведут в новый выбор клиента. Старые POST отклоняются даже с действующим токеном',async()=>{
    const page=(await admin.visit('/admin/orders')).html;
    assert.match(page,/href="\/manager\/v2-orders"/);
    assert.match(page,/href="\/manager\/v2-orders\/create"/);
    assert.match(page,/href="\/admin\/shipping"/);
    assert.doesNotMatch(page,/href="\/admin\/desk\/new"/);
    assert.equal(await go(manager,old),picker);
    assert.equal(await go(admin,legacyAdmin),picker);
    await manager.visit(legacyAdmin,null,403);
    await buyer.visit(old,null,403);
    await buyer.visit(legacyAdmin,null,403);
    const {token}=(await admin.visit('/admin/users/new')).hidden;
    assert.match(token,/^[a-f0-9]{48}$/);
    await admin.visit(legacyAdmin,{token},403);
    await manager.visit(old,{token},403);
    assert.equal(await go(manager,'/manager/orders/archive'),'/manager/v2-orders?history=1');
    assert.equal(await go(manager,'/manager/orders/'+id),'/manager/v2-orders/'+id+'?history=1');
  });

  await t.test('Только одобренный и доступный профиль, без подстановки полей из старой ссылки',async()=>{
    const query='?subject='+subject;
    assert.equal(await go(manager,old+query+'&team=1&price=1&kind=owner&draft=123'),customer);
    assert.equal(await go(admin,legacyAdmin+query),customer);
    assert.equal(await go(colleague,old+query),picker);
    assert.equal(await go(manager,old+'?subject=c'+buyer.uid),picker);
    assert.equal(await go(manager,old+query+'&subject=u'+other.uid),picker);
    await one("UPDATE iam_memberships SET status='pending' WHERE user_id=$1",other.uid);
    assert.equal(await go(admin,legacyAdmin+'?subject=u'+other.uid),picker);
    await colleague.visit(customer,null,403);
  });

  await t.test('Повтор сайта сохраняет исходную роль, считает по действующим ценам и повторно проверяет фасовку',async()=>{
    await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')",buyer.uid);
    await one("UPDATE iam_active SET kind='owner',epoch=epoch+1 WHERE user_id=$1",buyer.uid);
    const query='?repeat='+id+'&subject='+subject+'&kind=owner&qty_'+product.id+'=99&price=1';
    const expected=customer+'?kind=breeder&repeat='+id+'&kennelId=general';
    assert.equal(await go(manager,old+query),expected);
    assert.equal(await go(admin,legacyAdmin+query),expected);
    assert.equal(await go(colleague,old+query),picker);
    assert.equal(await go(admin,legacyAdmin+'?repeat='+id+'&subject=u'+other.uid),picker);
    const preview=await manager.visit(expected);
    const {quote}=await one('SELECT quote FROM ord_attempts WHERE token=$1',preview.hidden.attempt);
    assert.deepEqual(quote.items.map(p=>[p.id,p.qty,p.unit]),[[product.id,2,15000]]);
    await one("UPDATE products SET pack='5 кг' WHERE id=$1",product.id);
    await manager.visit(expected,null,409);
    await one("UPDATE products SET pack='10 кг' WHERE id=$1",product.id);
  });

  await t.test('Архивный номер передаётся в V2 только при точном совпадении сверенной покупки и клиента',async()=>{
    const ref=randomUUID();
    const row=await one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES($1,'Пробный',now(),true,'Закрыт',500,'RUB','{}','{}') RETURNING id`,ref);
    const path=old+'?subject='+subject+'&repeat=a'+row.id;
    assert.equal(await go(manager,path),picker);
    const rep=require('../src/services/v2/rep');
    assert.ok(await rep.importArchive(db,{ref,archive:true,buyerVerified:true,fullyPaid:true,fullyShipped:true,
      revision:1,goods:50000,paid:50000,at:new Date(),userId:buyer.uid,kind:'breeder',lines:[{id:product.id,qty:5,gift:1}]}));
    const target=await go(manager,path);
    assert.match(target,new RegExp('^'+customer+'[?]kind=breeder&repeat=a[0-9a-f]{64}&kennelId=general$'));
    const preview=await manager.visit(target);
    const {quote}=await one('SELECT quote FROM ord_attempts WHERE token=$1',preview.hidden.attempt);
    assert.deepEqual(quote.items.map(p=>[p.id,p.qty,p.unit]),[[product.id,4,15000]]);
    await one('UPDATE archive_orders SET posted=false WHERE id=$1',row.id);
    assert.equal(await go(manager,path),picker);
  });
  assert.equal((await one('SELECT count(*)::int n FROM orders')).n,1);
  assert.equal((await one('SELECT count(*)::int n FROM ut_queue')).n,0);
});
