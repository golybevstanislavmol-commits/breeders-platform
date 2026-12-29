'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('HOME-07 AC-62-04 · при закрытии видны ожидающие возвраты только своего профиля и предупреждение о второй роли',async t=>{
 const {one,browser,manager}=await purchase(t);
 const u=await browser('owner'),other=await browser('owner'),path='/app/home/privacy';
 const {id}=await one(`INSERT INTO orders(user_id,items,address,total,status,details)
    VALUES($1,'[]','Тест',100,'delivered','{"version":2,"kind":"owner"}') RETURNING id`,u.uid);
 await one(`INSERT INTO level_spending(order_id,user_id,kind,version_id,snapshot)
    SELECT $1,$2,'owner',id,'{}' FROM level_versions ORDER BY id LIMIT 1`,id,u.uid);
 await one(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
    VALUES('check-closure',$1,'owner',1,now(),false,10000,0)`,u.uid);
 await one("INSERT INTO led_credits(order_id,ref,credited_at,earned) VALUES($1,'check-closure',now(),0)",id);
 const {id:claim}=await one(`INSERT INTO ret_claims(order_id,kind,actor,reason,total)
    VALUES($1,'physical',$2,'Контроль',10000) RETURNING id`,id,manager.uid);
 const read=async buyer=>(await buyer.visit(path)).html;
 assert.match(await read(u),new RegExp('заявка № '+claim+' · на рассмотрении'));
 assert.doesNotMatch(await read(other),/Возврат по заказу|Выход закроет оба/);
 await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','application')",u.uid);
 await one("UPDATE iam_active SET kind='breeder',epoch=epoch+1 WHERE user_id=$1",u.uid);
 const changed=await read(u);
 assert.match(changed,/Выход закроет оба профиля/);
 assert.match(changed,/переключитесь на «Для себя»/);
 assert.doesNotMatch(changed,/Возврат по заказу|на рассмотрении/);
 await one("UPDATE iam_active SET kind='owner',epoch=epoch+1 WHERE user_id=$1",u.uid);
 await one("UPDATE ret_claims SET status='approved' WHERE id=$1",claim);
 assert.match(await read(u),new RegExp('заявка № '+claim+' · одобрена'));
 await one("UPDATE ret_claims SET status='closed' WHERE id=$1",claim);
 assert.doesNotMatch(await read(u),/Возврат по заказу/);
});
