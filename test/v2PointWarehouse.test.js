'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./v2DeptFixture');
const {purchase}=require('./v2PurchaseFixture');
const {moscowDay}=require('../src/delivery/runs');
const {processQueue}=require('../src/services/v2/msg');
const hold=require('../src/services/v2/pointHold');

test('SHIP-04 OPS-01 AC-52-02 · привязка склада города отозвана после приглашения на самовывоз',async t=>{
 const {one,admin,manager,browser,run,db}=await purchase(t);
 const buyer=await browser('owner');
 await buyer.visit('/app/orders/notifications',{action:'sandbox'});
 const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
   VALUES ('Марка','Корм','POINT-CITY','1 кг',900,true,100) RETURNING id`);
 await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1100)',pid);
 const url='/manager/v2-orders/create/'+buyer.uid;
 const data={...(await manager.visit(url)).hidden,method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem:0,['qty_'+pid]:2};
 const view=await manager.visit(url,{...data,action:'recalc'},200);
 const done=await manager.visit(url,{...data,...view.hidden,action:'confirm'});
 const id=+done.to.split('/').at(-1),card='/app/orders/'+id,desk='/manager/v2-orders/'+id;
 const act=(action,revision=1,status=303)=>admin.visit('/admin/exchange',{id,action,revision},status);
 const tick=()=>run(tx=>processQueue(tx,{at:new Date(Date.now()+60000)}));
 const sent=async kind=>(await one("SELECT count(*)::int n FROM msg_outbox WHERE order_id=$1 AND kind=$2 AND status='sent'",id,kind)).n;
 const change={action:'reschedule',date:moscowDay(3),revision:1,agreed:1,reason:'Согласовано с покупателем'};
 const {cities,owner,breeder,low,high}=await one("SELECT * FROM sku_config WHERE id");
 const map=c=>admin.visit('/admin/sku/settings',{owner,breeder,low,high,cities:JSON.stringify(c)});
 const state=async()=>one('SELECT details,ship_on_hold(details) AS stopped FROM orders WHERE id=$1',id);
 const ready=async allowed=>{
   const {details,stopped}=await state();
   assert.equal(details.warehouse,cities['москва']);
   assert.equal(stopped,!allowed,'SQL для списка');
   assert.equal(await hold.held(db,details),!allowed,'склад в текущем состоянии');
   for(const path of [card,'/app/orders']){
     const {html}=await buyer.visit(path);
     if(allowed)assert.match(html,/Можно забирать/);
     else{
       assert.match(html,/Выдача приостановлена/);
       assert.doesNotMatch(html,/Можно забирать/);
     }
   }
 };
 await act('accept');await act('ready');await tick();
 assert.equal(await sent('ready'),1);
 await ready(true);
 await map({...cities,'тула':randomUUID()});
 await ready(true);
 await map({'москва':randomUUID()});
 await ready(false);
 await act('shipped',1,409);
 await manager.visit(desk+'/ops',change,409);
 await tick();await tick();
 assert.equal(await sent('pickup_paused'),1);
 await map({});
 await ready(false);
 await act('ready',1,409);
 await manager.visit(desk+'/ops',change,409);
 await map(cities);
 await ready(false);
 await act('shipped',1,409);
 await manager.visit(desk+'/ops',change);
 await act('accept',2);
 await act('ready',2);
 await tick();
 await ready(true);
 assert.equal(await sent('ready'),2);
 await act('shipped',2);
});

test('OPS-05 SHIP-04 AC-09-33 AC-48-02 · смена способа получения с учётом города пункта и явного склада',async t=>{
 const {m,warehouse,create,one,db}=await fixture(t);
 const foreign=randomUUID();
 const map=cities=>one('UPDATE sku_config SET cities=$1',cities);
 const city={'орел центр':warehouse};
 await map(city);
 await one(`INSERT INTO ship_points(point,city,address,hours,warehouse,enabled) VALUES
   ('CITY','  ОрЁл   ЦеНтр  ','Пункт города','Утро',NULL,true),
   ('UNLINKED','Тула','Нет привязки','Утро',NULL,true),
   ('EXPLICIT','Орёл центр','Другой склад','Утро',$1,true)`,foreign);
 const id=await create();
 const desk='/manager/v2-orders/'+id;
 const post=(point,status=303)=>m.visit(desk+'/ops',{revision:1,action:'pickup',agreed:1,reason:'Согласовано',
   recipient:'me',point,date:moscowDay(3)},status);
 const visible=await m.visit(desk);
 assert.match(visible,/value="CITY"/);
 assert.doesNotMatch(visible,/value="(?:EXPLICIT|UNLINKED)"/);
 await post('EXPLICIT',422);
 await post('UNLINKED',422);
 await map({'орел центр':foreign});
 await post('CITY',422);
 await map(city);
 await post('CITY');
 const {details,stopped}=await one('SELECT details,ship_on_hold(details) stopped FROM orders WHERE id=$1',id);
 assert.equal(details.point,'CITY');
 assert.equal(details.warehouse,warehouse);
 assert.equal(stopped,false);
 assert.equal(await hold.held(db,details),false);
 const mismatch={...details,warehouse:foreign};
 assert.equal(await hold.held(db,mismatch),true);
 assert.equal((await one('SELECT ship_on_hold($1) stopped',mismatch)).stopped,true);
 assert.equal(await hold.reopen(db,{...details}),true);
 const explicit=await create('pickup');
 await map({'москва':foreign});
 const fixed=await one('SELECT details,ship_on_hold(details) stopped FROM orders WHERE id=$1',explicit);
 assert.equal(fixed.stopped,false);
 assert.equal(await hold.held(db,fixed.details),false);
});

test('SHIP-04 · неизвестная привязка при совпадении версии не разрешает выдачу',async t=>{
 const {one,db,warehouse}=await fixture(t);
 await one("INSERT INTO ship_points(point,city,address,hours,enabled) VALUES('UNKNOWN','Тула','Пункт','Утро',true)");
 for(const wh of [null,warehouse]){
   const details={method:'pickup',point:'UNKNOWN',pointGeneration:0,warehouse:wh};
   assert.equal((await one('SELECT ship_on_hold($1) stopped',details)).stopped,true);
   assert.equal(await hold.held(db,details),true);
   assert.equal(await hold.reopen(db,details),false);
 }
});
