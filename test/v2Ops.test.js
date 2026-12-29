const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
test('OPS-01…08 · контракты',async()=>{
 const ops=require('../src/services/v2/ops');
 assert.equal(ops.pickupClock({},{readyDay:20,planDay:22,channels:0}).taskDay,23);
 assert.equal(ops.pickupClock({},{readyDay:20,planDay:22,channels:1}).taskDay,25);
 assert.equal(ops.incident({},{attempt:'A',reports:2}).openCases,1);
 assert.equal(ops.archiveOrder({},{paid:true,shipped:true,nextDay:true,failed:true}).active,true);
 assert.equal(ops.secondRide({},{debt:12000,rideAllowed:true}).stillDue,12000);
 assert.equal(ops.switchPoint({},{departed:false,shipmentStore:1,pickupStore:1}).deliveryFee,0);
 assert.equal(ops.receiver({},{changed:true,previousNotified:true}).withdrawOld,true);
 assert.equal(ops.issue({},{managerChat:null,departmentChat:'general'}).chat,'general');
 assert.equal(ops.solution({},{ordered:6,kept:5,refundChosen:true}).redeliver,false);
});
test('OPS-03 AC-10-07 · после срыва доставки кабинет и список сохраняют активный заказ до решения менеджера',async t=>{
 const {a,b,m,one,create}=await fixture(t);
 const id=await create(),link='href="/app/orders/'+id+'"';
 await one(`UPDATE ut_state SET shipped=true,paid=bill_total,shipped_at=now()-interval '3 days',
   paid_at=now()-interval '2 days' WHERE order_id=$1`,id);
 const check=async (user,expected)=>{
   const orders=await user.visit('/app/orders');
   const segment=orders.split('<h2>Активные</h2>')[1]?.split('<h2>История</h2>')[0]||'';
   assert.equal(segment.includes(link),expected==='active','Активные заказы');
   assert.equal(orders.includes(link),expected!=='hidden','Мои заказы');
   for(const path of ['/app/home','/app/home/privacy'])
     assert.equal((await user.visit(path)).includes(link),expected==='active',path);
 };
 const ops='/manager/v2-orders/'+id+'/ops';
 await check(a,'history');
 await m.visit(ops,{action:'fail',revision:1,fault:'buyer',location:'Склад',agreed:1,reason:'Не удалось вручить'});
 await check(a,'active');
 await check(b,'hidden'); // Recipient, not the buyer.
 await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'breeder','approved','application')",a.id);
 await one("UPDATE iam_active SET kind='breeder',epoch=epoch+1 WHERE user_id=$1",a.id);
 await check(a,'hidden');
 await one("UPDATE iam_active SET kind='owner',epoch=epoch+1 WHERE user_id=$1",a.id);
 await check(a,'active');
 await m.visit(ops,{action:'close',revision:1,agreed:1,reason:'Подтвердили получение'});
 await check(a,'history');
});
test('OPS · действия отдела и складской факт',async t=>{
 const {a,m,n,l,one,db,create}=await fixture(t);
 const url=id=>'/manager/v2-orders/'+id+'/ops';
 const act=(id,action,b={},status=303)=>m.visit(url(id),{revision:1,action,...b},status);
 const sent=async id=>one(`UPDATE ut_state SET shipped=true,paid=bill_total,shipped_at=now()-interval '3 days',
    paid_at=now()-interval '2 days' WHERE order_id=$1`,id);
 const agreed={agreed:1,reason:'Согласовано по телефону',location:'Склад',fault:'buyer'};
 await t.test('OPS-02 AC-11-04 AC-09-26 AC-09-29 AC-12-04 AC-52-03 OPS-03 AC-09-27 AC-09-32 AC-10-07 AC-12-03',async()=>{
   const id=await create();
   await sent(id);
   const active=async()=>(await one('SELECT active FROM ops_activity WHERE order_id=$1',id)).active;
   assert.equal(await active(),false);
   await n.visit(url(id),{action:'fail',revision:1,...agreed},403);
   await act(id,'fail',agreed);await act(id,'fail',agreed);
   assert.equal(await active(),true);
   assert.equal((await one("SELECT count(*)::int n FROM crm_tasks WHERE order_id=$1",id)).n,1);
   assert.equal((await one("SELECT count(*)::int AS n FROM v2_events WHERE order_id=$1 AND kind='delivery_failed'",id)).n,1);
   await act(id,'close',{reason:'Согласовали передачу клиенту',agreed:1});
   assert.equal(await active(),false);
 });
 await t.test('OPS-04 AC-09-28 AC-09-31 AC-12-11 · повторный выезд не превращает долг в оплату',async()=>{
   const id=await create();
   await sent(id);await act(id,'fail',{...agreed,fault:'company'});
   await act(id,'ride',{...agreed,date:'2099-01-20',fee:'120',allow:1},422);
   await act(id,'ride',{...agreed,date:'2099-01-20',fee:'0',allow:1});
   const o=await one('SELECT * FROM orders WHERE id=$1',id);
   assert.equal(+o.total,850);assert.equal(o.edit_revision,2);
   assert.equal((await one('SELECT revision FROM ord_approval WHERE order_id=$1',id)).revision,2);
   await act(id,'ride',{...agreed,date:'2099-01-20',fee:'0',allow:1},409);
 });
 await t.test('OPS-05 AC-09-33 AC-09-34 AC-09-35 AC-52-02 OPS-06 AC-09-36 AC-52-01 · склад и получатель',async()=>{
   const id=await create();
   const pick={...agreed,point:'TEST-MSK',date:'2099-01-20',fee:'0'};
   await act(id,'pickup',pick,422);
   await act(id,'pickup',{...pick,recipient:'me',point:'other'},422);
   await act(id,'pickup',{...pick,recipient:'me'});
   const o=await one('SELECT * FROM orders WHERE id=$1',id);
   assert.equal(o.details.method,'pickup');assert.equal(o.details.recipientPhone,a.phone);
   assert.equal(+o.total,800);
   assert.equal(await one("SELECT FROM v2_events WHERE kind='ready' AND order_id=$1",id),undefined);
 });
 await t.test('OPS-01 AC-09-20 AC-09-22 AC-09-23 AC-09-24 AC-09-25 AC-12-02 · пересчёт срока и остановка после выдачи',async()=>{
   const id=await create('pickup');
   await one("UPDATE ut_state SET ready=true WHERE order_id=$1",id);
   await one("INSERT INTO v2_events(order_id,kind,event_key,created_at) VALUES($1,'ready',$2,'2027-01-20T13:00:00Z')",id,id+':ready:1');
   const tick=day=>require('../src/services/v2/ops').remind(db,id,new Date('2027-01-'+day+'T11:00:00Z'));
   const tasks=async()=>(await one('SELECT count(*)::integer n FROM crm_tasks WHERE order_id=$1 AND done_at IS NULL',id)).n;
   await tick(22);assert.equal(await tasks(),0);
   await tick(23);await tick(25);assert.equal(await tasks(),1);
   await sent(id);await tick(26);assert.equal(await tasks(),0);
 });
 await t.test('OPS-07 AC-12-05 AC-12-06 AC-12-10 OPS-08 AC-12-08 AC-12-09 AC-52-04 AC-52-05 · служебная связь и недостача',async()=>{
   const id=await create();await sent(id);
   await l.visit('/manager/v2-contacts',{manager:0,phone:'+79000099123',chat:'https://t.me/testdept'});
   const {panel}=require('../src/services/v2/ops');
   const o=await one('SELECT * FROM orders WHERE id=$1',id);
   const html=String(await panel(db,{},o,{staff:false}));
   assert.match(html,/t.me\/testdept/);assert.doesNotMatch(html,/79000066001/);
   const body={...agreed,line:'sku-1',qty:1,type:'shortage',choice:'redeliver'};
   await act(id,'goods',body);await act(id,'dispatched',body);
   await act(id,'goods',{...body,choice:'refund'},409);
   await act(id,'goods',{...body,line:'wrong'},422);
   await act(id,'goods',{...body,qty:7},422);
 });
});
