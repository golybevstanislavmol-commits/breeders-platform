'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const level=require('../src/services/v2/level');
const led=require('../src/services/v2/led');
const paths=['/app/home/points','/app/profile/level'];
const visible=s=>s.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
const rows=s=>[...s.matchAll(/<li class="wallet-item"[\s\S]*?<\/li>/g)].map(m=>visible(m[0]).trim());

test('LED-03 LED-04 LEVEL-01 AC-13-04 AC-13-05 AC-13-07 · баланс после возврата и доступ к операциям',async t=>{
 const {db,browser,one,run,manager,admin,base}=await purchase(t);
 const buyer=await browser('owner'),breeder=await browser('breeder');
 const account={userId:buyer.uid,kind:'owner'};
 const postOrder=async(goods,requested,qty)=>{
   const quote=await level.quote(db,{...account,goods,requested});
   const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
     VALUES($1,'[]','Тест',$2,$3,1,'confirmed') RETURNING id`,buyer.uid,quote.turnover/100,{kind:'owner'});
   await run(tx=>level.spend(tx,{...account,orderId:id,quote,lines:[{id:1,qty,cash:quote.turnover,redeemed:quote.redeem*100}]}));
   return {orderId:id,ref:'TEST-'+id,revision:1,at:new Date(),buyerVerified:true,utPaid:true,paid:quote.turnover,shipped:true};
 };
 const h=await postOrder(1854000,450,10);
 await run(db=>led.qualify({db},h));
 await postOrder(900000,773,1);
 for(let n=0;n<2;n++)await run(db=>led.refund(db,{orderId:h.orderId,ref:'return.1',cash:180900,
   lines:[{id:1,qty:1}],confirmed:true,matched:true}));
 const read=async (suffix='',actor=buyer)=> (await actor.visit(paths[0]+suffix)).html;

 await t.test('Оба адреса показывают одну выписку с реальным списанием, восстановлением и корректировкой',async()=>{
   for(const path of paths){
     const {html}=await buyer.visit(path);
     const plain=visible(html);
     assert.match(plain,/−27 баллов/);
     assert.match(plain,/Новые начисления покроют минус/);
     assert.match(plain,/16 281 ₽/);
     const history=rows(html);
     assert.equal(history.length,6);
     for(const sample of [/Вернули списанные баллы.*\+45/,/Пересчёт за покупку.*−72/,/За покупку.*\+723/,
       /Списание.*−773/,/Списание.*−450/,/Приветственные баллы.*\+500/]){
       assert.equal(history.filter(s=>sample.test(s)).length,1,sample.toString());
     }
     assert.ok(html.includes('href="/app/orders/'+h.orderId+'"'));
     assert.doesNotMatch(html,/TEST-|return\.1|restore:|sale:/);
   }
 });

 await t.test('Фильтр возвратов, отказ другим ролям и отсутствие доступа к чужому заказу через параметры',async()=>{
   const filtered=await read('?filter=returns');
   assert.equal(rows(filtered).length,2);
   assert.ok(rows(filtered).every(s=>s.includes('Заказ № '+h.orderId)));
   const other=await read('?userId='+buyer.uid+'&kind=owner&orderId='+h.orderId,breeder);
   assert.ok(!other.includes('href="/app/orders/'+h.orderId+'"'));
   assert.equal(rows(other).length,0);
   assert.match(other,/Операций пока нет/);
   for(const path of paths){
     await manager.visit(path,null,403);
     await admin.visit(path,null,403);
     assert.equal((await fetch(base+path,{redirect:'manual'})).status,302);
   }
 });

 await t.test('Профили одного человека разделены. Для приглашения нет ссылок, сведений о семье или номеров её заказа',async()=>{
   const next=await postOrder(100000,0,1);
   await run(db=>led.qualify({db},next));
   assert.match(visible(await read()),/13 баллов/);
   await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','application')",buyer.uid);
   await one("INSERT INTO level_lots(user_id,kind,source,amount) VALUES($1,'breeder','referral:987654:sale.987654',312)",buyer.uid);
   assert.doesNotMatch(visible(await read('?kind=breeder')),/312 баллов/);
   await buyer.visit('/app/membership',{kind:'breeder',epoch:1},302);
   const page=await read('?kind=owner');
   assert.match(visible(page),/312 баллов/);
   assert.match(page,/За приглашение/);
   assert.doesNotMatch(page,/987654|Приветственные баллы|href="\/app\/orders\/\d/);
   await one(`INSERT INTO level_lots(user_id,kind,source,amount) VALUES
     ($1,'breeder','referral:987654:refund.321',-500),($1,'breeder','referral:876543:refund.321',460)`,buyer.uid);
   const changes=await read('?filter=returns');
   assert.equal(rows(changes).length,2);
   assert.ok(rows(changes).every(v=>v.includes('Пересчёт за приглашение')));
   assert.doesNotMatch(changes,/987654|876543|href="\/app\/orders\/\d/);
   await one("UPDATE iam_memberships SET status='pending' WHERE user_id=$1 AND kind='breeder'",buyer.uid);
   for(const path of paths)await buyer.visit(path,null,403);
 });
});

test('LEVEL-05 AC-20-07 AC-54-03 · защита уровня, срок срочной партии и страницы истории',async t=>{
 const {browser,one}=await purchase(t);
 const buyer=await browser('owner');
 const read=async suffix=>(await buyer.visit(paths[1]+suffix)).html;
 await one(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned) VALUES
   ('last-year',$1,'owner',1,now()-interval '12 months 2 days',true,150000,0),
   ('active',$1,'owner',1,now()-interval '1 month',true,850000,0)`,buyer.uid);
 await one("UPDATE level_lots SET issued_at=now()-interval '91 days',expires_at=now()-interval '1 day' WHERE user_id=$1",buyer.uid);
 await one(`INSERT INTO level_lots(user_id,kind,source,amount)
   SELECT $1,'owner','review:'||i,1 FROM generate_series(1,23)i`,buyer.uid);
 const main=await read('');
 assert.match(visible(main),/Сохраните уровень/);
 assert.match(visible(main),/1 500 ₽/);
 assert.equal(rows(main).length,20);
 const second=await read('?filter=credit&page=2');
 assert.equal(rows(second).length,4);
 assert.match(second,/filter=credit&amp;page=1/);
 const expired=rows(await read('?filter=expiry'));
 assert.equal(expired.length,1);
 assert.match(expired[0],/Срок действия истёк.*−500/);
 assert.equal(rows(await read('?filter=other&filter=returns&page=-2')).length,20);
});

test('LED-04 AC-54-01 AC-54-02 · остаток округления следует за возвращённой упаковкой, подарок не даёт второго возврата',async t=>{
 const {db,browser,one,run}=await purchase(t);
 const calc=require('../src/services/v2/calc');
 const buyer=await browser('owner');
 const account={userId:buyer.uid,kind:'owner'};
 const cart=calc.quote([{id:1,sku:'A',unit:100000,qty:4},{id:2,sku:'B',unit:50500,qty:1}],
   [{id:1,skus:['A'],mode:'gift',buy:3,free:1,repeat:1}]);
 const quote=await level.quote(db,{...account,goods:cart.total,requested:163});
 const {lines}=calc.points(cart,quote.redeem,quote.earned);
 assert.deepEqual(lines.map(l=>[l.gift,l.cash,l.redeemed]),[[1,286049,13951],[0,48151,2349]]);
 const {id:orderId}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
   VALUES($1,'[]','Тест',$2,$3,1,'confirmed') RETURNING id`,buyer.uid,quote.turnover/100,{kind:'owner'});
 await run(tx=>level.spend(tx,{...account,orderId,quote,lines}));
 await run(tx=>led.qualify({db:tx},{orderId,ref:'TEST-'+orderId,revision:1,at:new Date(),
   buyerVerified:true,utPaid:true,paid:quote.turnover,shipped:true}));
 const refund=(ref,lines)=>run(tx=>led.refund(tx,{orderId,ref,lines,confirmed:true,matched:true,
   cash:lines.reduce((sum,l)=>sum+l.cash,0)}));
 const unit={id:1,qty:1,ordinals:[3],cash:95350};
 const extra={id:2,qty:1,ordinals:[1],cash:48151};
 assert.equal((await refund('gift',[{...unit,ordinals:[4]}])).matched,false);
 assert.equal((await refund('one',[unit])).restored,46);
 assert.equal((await refund('two',[unit,extra])).restored,24);
 assert.equal((await refund('two',[unit,extra])).restored,0);
 const last=await one('SELECT restored FROM led_refunds WHERE order_id=$1 ORDER BY id DESC LIMIT 1',orderId);
 assert.equal(last.restored,70);
});
