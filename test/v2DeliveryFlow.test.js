'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,confirmBank}=require('./v2PurchaseFixture');
const sandbox=require('../src/services/v2/sandbox');
const ut=require('../src/services/v2/ut');
const exchange='/admin/exchange';

test('UT-02 PAY-01 · платная доставка в имитаторе, настройка, очередь и повторная сверка',async t=>{
 const {db,one,admin,manager,lead,browser,run,base}=await purchase(t);
 const buyer=await browser('owner');
 const setting={action:'demoDelivery',configRev:'0',enable:'1'};
 const shipment={version:2,feeCents:45000,warehouse:'TEST-MSK',kind:'owner',method:'delivery',payment:'online'};
 async function order(){
  const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
    VALUES($1,$2,'Тест',9550,$3,1,'confirmed') RETURNING id`,buyer.uid,
    JSON.stringify([{id:18,sku:'TEST-1',name:'Тестовый товар',qty:10,cash:910000}]),shipment);
  await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
    SELECT id,1,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE id=$1`,id,manager.uid);
  return id;
 }
 const id=await order();
 const act=(action,expected)=>admin.visit(exchange,{id,revision:1,action},expected);
 const doc=()=>one('SELECT * FROM ut_sandbox WHERE order_id=$1',id);
 const pending=()=>one('SELECT amount FROM pay_attempts WHERE order_id=$1',id);
 await act('accept',409);
 assert.equal(await doc(),undefined);
 assert.equal((await ut.state(db,id)).issue,'terms');
 assert.equal(await pending(),undefined);
 assert.match((await admin.visit(exchange)).html,/Платная доставка · выключена/);
 assert.equal((await fetch(base+exchange,{method:'POST',headers:{origin:base},body:new URLSearchParams(setting)})).status,403);
 for(const actor of [manager,lead,buyer])await actor.visit(exchange,setting,403);
 await admin.visit(exchange,{...setting,configRev:'-1'},422);
 await admin.visit(exchange,{...setting,enable:'yes'},422);
 await admin.visit(exchange,{action:'switch',feature:'demoDelivery',previous:0},422);
 await admin.visit(exchange,{action:'switch',feature:'ut_dispatch',previous:1,controlRev:0});
 const results=await Promise.all([1,2].map(()=>admin.visit(exchange,setting,[303,409])));
 assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
 await admin.visit(exchange,setting,409);
 assert.match((await admin.visit(exchange)).html,/Платная доставка · включена/);
 await run(sandbox.tick);
 assert.equal(await doc(),undefined);
 await act('accept',409);
 await admin.visit(exchange,{action:'switch',feature:'ut_dispatch',previous:0,controlRev:1});
 const writer=new (require('pg').Client)(db.connectionParameters);
 await writer.connect();
 try{
   await writer.query("SET lock_timeout TO '350ms'");
   await run(async tx=>{
     await sandbox.tick(tx);
     // An in-flight dispatch may not commit after the switch has been turned off.
     await assert.rejects(writer.query('INSERT INTO ut_demo_delivery(revision,enabled,actor) SELECT 2,false,actor FROM ut_demo_delivery'),{code:'55P03'});
   });
 }finally{await writer.end();}
 const {documents,bills}=await doc();
 assert.equal(documents.length,1);
 assert.equal(bills.length,1);
 assert.equal(documents[0].total,955000);
 assert.equal(bills[0].total,955000);
 assert.equal(documents[0].items[0].cash,910000);
 assert.deepEqual(documents[0].items[1],{service:'00000000-0000-4000-a000-000000000888',qty:1,cash:45000});
 assert.equal(await pending(),undefined);
 await act('partial');
 assert.equal(await pending(),undefined);
 const other=await order();
 await act('accept');
 await admin.visit(exchange,{...setting,configRev:1,enable:0});
 await admin.visit(exchange,setting,409);
 assert.equal((await one('SELECT count(*)::int n FROM ut_demo_delivery WHERE actor=(SELECT id FROM users WHERE is_admin LIMIT 1)')).n,2);
 await run(sandbox.tick);
 assert.equal((await ut.state(db,other)).issue,'terms');
 await act('ready');
 await act('ready');
 assert.equal((await doc()).packages.length,1);
 assert.equal(Number((await pending()).amount),955000);
 assert.equal((await one('SELECT count(*)::int n FROM pay_attempts WHERE order_id=$1',id)).n,1);
 await confirmBank(admin,id,1);
 await act('settle');
 assert.equal(Number((await ut.state(db,id)).paid),955000);
 assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='accepted'",id)).n,1);
 assert.equal(ut.simulation.service,undefined);
});
test('UT-05 AC-09-12 AC-09-14 · техническая ревизия и перестановка строк не меняют покупку',()=>{
 const items=[{sku:'КОТ',lineId:'x',qty:2,cash:32000},{sku:'ПЁС',lineId:'y',qty:3,cash:60000}];
 const initial={items,revision:1,warehouse:'A',method:'pickup',total:92000};
 const back={...initial,revision:3,warehouse:'B',items:[...items].reverse()};
 const b={...initial,revision:2,items:[items[0],{...items[1],qty:4,cash:80000}],total:112000};
 assert.equal(ut.changes({},{initial,changes:[b,back]}).showDiff,false);
 // Original documents from the previous build do not record pickup dates or gifts.
 assert.equal(ut.changes({},{initial:{...initial,date:null},changes:[{...back,date:'2034-05-15',interval:null,items:[items[0],{...items[1],gift:1}]}]}).showDiff,false);
 const result=ut.changes({},{initial,changes:[b]});
 assert.equal(result.showDiff,true);
 assert.equal(result.delta,20000);
 assert.equal(result.lines.length,1);
 assert.equal(result.lines[0].before.sku,'ПЁС');
 assert.equal(result.lines[0].after.qty,4);
 assert.equal(ut.changes({},{initial,changes:[{...initial,items:[...items,{service:'demo',qty:1,cash:35000}],total:127000}]}).fee.after,35000);
 assert.equal(ut.changes({},{initial,changes:[{...initial,items:[{...items[0],sku:'НОВЫЙ'},items[1]]}]}).showDiff,true);
 assert.equal(ut.changes({},{initial,changes:[{...initial,items:[items[0]]}]}).lines[0].after,null);
});

test('UT-05 AC-09-14 · новая дата самовывоза, старая готовность и возврат к первому дню',async t=>{
 const {one,admin,manager,browser}=await purchase(t);
 const buyer=await browser('breeder');
 const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
   VALUES ('Марка','Тестовый корм','DATES','1 кг',900,true,100) RETURNING id`);
 const path='/manager/v2-orders/create/'+buyer.uid;
 const first='2034-05-15',second='2034-05-16';
 const start=await manager.visit(path);
 const fields={...start.hidden,method:'pickup',point:'TEST-MSK',desiredDate:first,payment:'online',redeem:0,['qty_'+pid]:2};
 const calc=await manager.visit(path,{...fields,action:'recalc'},200);
 const done=await manager.visit(path,{...fields,...calc.hidden,action:'confirm'});
 const id=+done.to.split('/').at(-1);
 const card=async()=> (await buyer.visit('/app/orders/'+id)).html;
 const act=(revision,action)=>admin.visit(exchange,{id,revision,action});
 const move=(revision,date)=>manager.visit('/manager/v2-orders/'+id+'/ops',{revision,date,action:'reschedule',reason:'Перенос даты',agreed:1});
 await act(1,'accept');
 await act(1,'ready');
 assert.match(await card(),/Можно забирать/);
 // Simulate an order accepted by the previous release, then upgraded.
 await one("UPDATE ut_state SET first_terms=NULL,last_terms=NULL,issue='settlement' WHERE order_id=$1",id);
 assert.match(await card(),/Можно забирать/);
 await one("UPDATE ut_state SET issue=NULL WHERE order_id=$1",id);
 await move(1,second);
 assert.doesNotMatch(await card(),/Можно забирать/);
 await act(2,'accept');
 const change=(await card()).match(/<details[^>]*><summary>Что изменилось<\/summary>[\s\S]*?<\/details>/)?.[0];
 assert.ok(change);
 assert.match(change,/15\.05\.2034/);
 assert.match(change,/16\.05\.2034/);
 assert.doesNotMatch(change,/DATES|Тестовый корм|Итого|790000/);
 await move(2,first);
 await act(3,'accept');
 assert.doesNotMatch(await card(),/Что изменилось/);
 assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='changed'",id)).n,2);
});
