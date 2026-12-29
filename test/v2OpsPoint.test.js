'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./v2DeptFixture');
const sandbox=require('../src/services/v2/sandbox');
const {addressHash}=require('../src/onec/deliveryPoints');

test('V2 · восстановление точки курьерской доставки в имитаторе',async t=>{
 const {db,m,n,a,one,create,warehouse}=await fixture(t);
 const address='Тестовый город, Тестовая ул., д. 1',zone='zone_1',partner=randomUUID();
 const id=await create('delivery',{address,zoneId:zone,feeCents:0});
 const path='/manager/v2-orders/'+id;
 await one('UPDATE crm_order_work SET taken_at=now(),taken_by=$2 WHERE order_id=$1',id,m.id);
 await one('UPDATE ord_approval SET snapshot=to_jsonb(o) FROM orders o WHERE o.id=$1 AND order_id=o.id',id);
 await one('DELETE FROM ut_state WHERE order_id=$1',id);
 const source={userId:a.id,revision:1,warehouse,zone,partner,addressHash:addressHash(address),complete:true,
  points:['A1','A2','STOP'].map(code=>({ref:randomUUID(),code,zone,owner:partner,active:code!=='STOP',verified:true,addressHash:addressHash(address)}))};
 const set=points=>one('UPDATE ut_queue SET delivery_options=$2 WHERE order_id=$1',id,points);
 const doc=()=>one('SELECT * FROM ut_sandbox WHERE order_id=$1',id);
 const page=()=>m.visit(path);
 const act=(b,status=409,user=m)=>user.visit(path+'/ops',b,status);
 await set(source);
 assert.equal((await sandbox.advance(db,id,'accept',1)).issue,'delivery_point');
 assert.equal(await doc(),undefined);
 const html=await page();
 assert.match(html,/Точка № A1/);
 assert.doesNotMatch(html,/Точка № STOP/);
 assert.ok(!html.includes(source.points[1].ref));
 assert.doesNotMatch(await a.visit('/app/orders/'+id),/name="pointVersion"|Точка № A2/);
 const choice=html.match(/value="([a-f0-9]{64})">Точка № A2/)[1];
 const pointVersion=html.match(/name="pointVersion" value="([a-f0-9]{64})"/)[1];
 const b={action:'deliveryPoint',revision:1,choice,pointVersion,verified:1,reason:'Сверены адрес и документы'};
 await act(b,403,n);
 await act({...b,verified:0},422);
 await act({...b,choice:source.points[1].ref});
 await act({...b,order_id:100},422);
 for(const changed of [{complete:false},{userId:n.id},{warehouse:randomUUID()},{addressHash:'x'},
     {points:source.points.map(p=>({...p,verified:false}))},{points:source.points.map(p=>({...p,owner:randomUUID()}))},
     {points:source.points.map(p=>({...p,active:false}))},{points:source.points.slice(1)}]){
   await set({...source,...changed});
   await act(b);
   assert.equal(await doc(),undefined);
 }
 await set(source);
 await one('UPDATE ut_queue SET dispatched=true WHERE order_id=$1',id);
 await act(b);
 assert.equal(await doc(),undefined);
 await one('UPDATE ut_queue SET dispatched=false WHERE order_id=$1',id);
 await act(b,303);
 const created=await doc();
 assert.equal(created.documents.length,1);
 assert.equal(created.documents[0].deliveryPoint,source.points[1].ref);
 assert.equal(created.bills.length,1);
 await act(b);
 assert.deepEqual(await doc(),created);
 assert.equal((await one("SELECT details FROM crm_events WHERE order_id=$1 AND action='ops_deliveryPoint'",id)).details.code,'A2');
});

test('E08 · администратор готовит две точки до отправки, исполнитель выбирает одну из карточки',async t=>{
 const {m,n,a,one,create}=await fixture(t);
 await n.signInAsAdmin();
 const admin='/admin/exchange';
 const make=async(method='delivery')=>{
  const id=await create(method,{address:'Тестовая ул., 3',zoneId:'test-route',feeCents:0});
  await one('UPDATE crm_order_work SET taken_at=now(),taken_by=$2 WHERE order_id=$1',id,m.id);
  await one('UPDATE ord_approval SET snapshot=to_jsonb(o) FROM orders o WHERE o.id=$1 AND order_id=o.id',id);
  await one('DELETE FROM ut_state WHERE order_id=$1',id);
  return id;
 };
 const id=await make(),url='/manager/v2-orders/'+id;
 const demo={id,action:'demoPoints',revision:1};
 const read=()=>one('SELECT * FROM ut_queue WHERE order_id=$1',id);
 const doc=()=>one('SELECT * FROM ut_sandbox WHERE order_id=$1',id);
 await n.visit(admin,{action:'switch',feature:'ut_dispatch',previous:1,controlRev:0});
 assert.match(await n.visit(admin),/value="demoPoints">Две тестовые точки по этому адресу/);
 await a.visit(admin,demo,403);
 await m.visit(admin,demo,403);
 await n.visit(admin,{...demo,revision:2},409);
 await n.visit(admin,{...demo,points:'[]'},422);
 await n.visit(admin,{...demo,id:await make('pickup')},409);
 assert.equal((await read()).delivery_options,null);
 await n.visit(admin,demo);
 const {delivery_options:source}=await read();
 assert.equal(source.demo,true);
 assert.deepEqual(source.points.map(p=>p.code),['TEST-1','TEST-2']);
 assert.equal(await doc(),undefined);
 await n.visit(admin,demo,409);
 assert.deepEqual((await read()).delivery_options,source);
 assert.match(await n.visit(admin),/Две тестовые точки подготовлены/);
 assert.doesNotMatch(await m.visit(url),/name="pointVersion"/);
 await n.visit(admin,{action:'switch',feature:'ut_dispatch',previous:0,controlRev:1});
 await n.visit(admin,{...demo,action:'accept'},409);
 assert.equal(await doc(),undefined);
 const page=await m.visit(url);
 assert.match(page,/Это тестовые точки/);
 const choice=page.match(/value="([a-f0-9]{64})">Точка № TEST-2/)[1];
 const pointVersion=page.match(/name="pointVersion" value="([a-f0-9]{64})"/)[1];
 await m.visit(url+'/ops',{action:'deliveryPoint',revision:1,verified:1,choice,pointVersion,reason:'Проверено в имитаторе'});
 assert.equal((await doc()).documents[0].deliveryPoint,source.points[1].ref);
 assert.equal((await doc()).bills.length,1);
 await n.visit(admin,demo,409);
 const sent=await make();
 await n.visit(admin,{...demo,id:sent,action:'accept'});
 await n.visit(admin,{...demo,id:sent},409);
});
