'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compile}=require('../history.cts');
const {select,read,handle}=require('../staffList.cts');
const {directory}=require('../clients.cts');

const now=Date.parse('2026-12-30T08:00:00Z');
const session={role:'manager',identity:{role:'manager',live:true,id:'10'},token:'test'};
test('При обновлении данных сохраняются название раздела и активная вкладка',async()=>{
 for(const [kind,title] of [['orders','Заказы'],['clients','Клиенты']]){
  const result=await handle({kind,session,index:null,send:(status,body)=>({status,body})});
  assert.equal(result.status,503);
  assert.ok(result.body.includes('<h1>'+title+'</h1>'));
  assert.match(result.body,/<p role="status">Обновляем данные/);
  assert.ok(result.body.match(/<a\b[^>]*aria-current="page"[^>]*>/g).some(link=>link.includes('data-section="'+kind+'"')));
 }
});
function fixture(){
 const people=Array.from({length:34},(_,i)=>({id:i+1,name:'Клиент '+i,phone:'+7900000'+(1001+i),role:'breeder',
    kennel:i===0?'Тест <Лапы>':'',city:i===30?'Тула':'Москва'}));
 const rows=people.slice(0,32).map((u,i)=>({id:String(i+100),
   related:{buyer:u,ut:{number:'00УТ-000'+(i+200)}},
   order:{id:i+100,user_id:u.id,onec_manager_id:i?10:11,status:i===0?'new':i===1?'cancelled':'confirmed',
    details:{date:i?'2026-12-31':'2026-12-30',method:'courier',payment:i?'qr_cash':'online',orderWarehouse:'Москва',
      delivery_price:0,street:'улица Лесная, д. '+(i+1),city:u.city,intercom:'secret'},created_at:new Date(now-i*86400000).toISOString(),items:[],total:1000+i}}));
 const index=compile({customers:people,orders:[],contacts:[],managers:[{id:10,name:'Иван'},{id:11,name:'Мария'}],owners:new Map([['u1',{id:10}]])},
   {profiles:new Map(),currentOrders:()=>rows});
 const run=(kind,body)=>select({kind,index,people:directory(index),session,now,state:read(body,kind)});
 return {index,orders:b=>run('orders',b),clients:b=>run('clients',b)};
}
test('Повторные страницы отдела сохраняют порядок и область доступа, локальные заказы не попадают в индекс',()=>{
 const {orders,index}=fixture();
 const initial=orders({});
 const paths=[...initial.rows,...orders({page:2}).rows].map(r=>r.path);
 assert.equal(new Set(paths).size,32);
 initial.choices.status.clear();
 initial.counts.all=0;
 assert.ok(orders({}).choices.status.size);
 assert.equal(orders({}).counts.all,32);
 const mine=select({kind:'orders',index,session,state:read({scope:'mine'},'orders'),mine:{key:'u11'}});
 assert.equal(mine.total,1);
 assert.equal(mine.rows[0].owner,'u11');
 assert.equal(orders({q:'№ 130'}).total,1);
 assert.deepEqual(orders({page:2}).rows.map(r=>r.path),paths.slice(-2));
 assert.equal(select({kind:'orders',index:{...index,visible:index.visible.slice(1)},session,state:read({},'orders')}).total,31);
});
function online(index,id){
 const {randomUUID}=require('node:crypto');
 const e=index.byId.get(String(id)),{row,total}=e,ref=randomUUID();
 const attempt={edit_revision:1,bank_number:'KM-'+id,bank_id:randomUUID(),amount_kopecks:total};
 row.order.edit_revision=1;
 row.order.details.payment='online';
 row.related.ut.ref=ref;
 row.related.page={ut_ref:ref,ut_ambiguous:false};
 row.related.payment={...attempt,state:'pending'};
 row.related.payments=[{...attempt,order_id:id,bank_state:'pending',ut_ref:ref,total_kopecks:total,
   credit_kopecks:0,refunded_kopecks:0,managed:true,refused:false,method_changed:false}];
 return e;
}
test('Сверка банка обновляет список, фильтры и сводку отдела без перезагрузки индекса',()=>{
 const {index,orders}=fixture(),e=online(index,100),{row,total}=e;
 const {remember}=require('../legacyBank.mts');
 const {summary}=require('../cabinets.cts');
 const department=()=>summary({orderRevision:1},index,[],'lead').recent[0].label;
 const filter=pay=>orders({filters:JSON.stringify({pay:[pay]})}).total;
 const first=orders({}).rows[0],before=department();
 assert.equal(first.entry,e);
 assert.notEqual(first.pay,'Оплачен');
 assert.equal(filter('Оплачен'),0);
 remember(row,{total,paid:total,due:0,bank:'paid',state:'paid',timestamp:Date.now(),closed:true});
 const changed=orders({}),current=changed.rows[0];
 assert.equal(current.pay,'Оплачен');
 assert.equal(orders({q:'№ 100'}).rows[0].pay,current.pay);
 assert.equal(orders({scope:'mine'}).total,31);
 assert.equal(filter('Оплачен'),1);
 assert.equal(changed.choices.pay.has('Оплачен'),true);
 assert.equal(changed.choices.pay.has(first.pay),false);
 assert.notEqual(before,department());
 assert.ok(department().includes(current.payDisplay||current.pay));
 assert.equal(orders({}).counts.all,32);
 assert.equal(orders({page:2}).rows.length,2);
});
test('Отказ банка по № 111 виден в уже открытой истории и кабинетах без кода банка',async()=>{
 const {index}=fixture(),e=online(index,111),{row,total}=e;
 const link=row.related.payments[0];
 Object.assign(link,{bank_state:'expired',closed_at:'2026-12-30T12:00:00Z',invalidated_at:'2026-12-30T12:00:00Z'});
 row.related.payment.state='paid';
 index.visible=[e];
 const list=role=>select({kind:'orders',index,session:{...session,role},state:read({},'orders')}).rows[0];
 const roles=['manager','lead','admin'];
 const rejected='Платёж по ссылке отклонён';
 for(const role of roles)assert.notEqual(list(role).payDisplay,rejected);
 await require('../legacyBank.mts').inspectClosed(row,total,{inspectImported:async()=>({
  state:'declined',orderStatus:6,actionCode:4005,checkedAt:new Date().toISOString(),refunded:0
 })});
 for(const role of roles){
  const r=list(role);
  assert.equal(r.payDisplay,rejected);
  const cabinet=require('../dashboard.cts').show({index,path:'/account',profile:{role,token:'demo'},store:{},
   orderViewer:{key:r.owner},send:(code,body)=>body});
  assert.ok(cabinet.includes(rejected),role);
  assert.doesNotMatch(cabinet,/4005|actionCode|orderStatus|KM-111/);
 }
 const buyer=require('../history.cts').customerOrder(e,null);
 assert.equal(buyer.payDisplay,rejected);
 assert.doesNotMatch(JSON.stringify(buyer),/4005|actionCode|orderStatus|KM-111/);
 assert.ok(!JSON.stringify(buyer).includes(link.bank_id));
});
test('Статус с суммой в строке не дублирует остаток под итогом',()=>{
 const {orderProps}=require('../staffView.cts');
 const r={...fixture().orders({}).rows[0],pay:'Частично оплачен',payDisplay:undefined,paymentView:undefined,
  paymentSummary:{paid:15000,due:85000}};
 for(const shopper of [true,false]){
  assert.match(orderProps(r,{shopper}).amountNote,/Остаток 850 ₽/);
  const view=orderProps({...r,payDisplay:'К доплате 850 ₽'},{shopper});
  assert.equal(view.pay,'К доплате 850 ₽');
  assert.equal(view.amountNote,'');
  assert.equal(view.paid,false);
  assert.equal(orderProps({...r,pay:'Оплачен',payDisplay:'Оплачено',paymentView:{tone:'ok'}},{shopper}).paid,true);
  assert.equal(orderProps({...r,pay:'Оплачен',payDisplay:'Возвращено 850 ₽',paymentView:{tone:'warning'}},{shopper}).paid,false);
 }
});
test('Отбор и сортировка предшествуют страницам, ответственный клиента и заказа независимы',()=>{
 const {orders,clients}=fixture();
 assert.equal(orders({}).rows.length,30);
 assert.equal(orders({page:2}).rows.length,2);
 assert.equal(orders({sort:'high'}).rows[0].number,'131 — 231');
 assert.equal(orders({scope:'mine'}).total,31);
 assert.equal(clients({scope:'mine'}).rows[0].subject,'u1');
 assert.equal(clients({scope:'mine'}).total,1);
 assert.equal(clients({tab:'idle'}).total,2);
 assert.equal(clients({tab:'empty'}).total,2);
 assert.equal(clients({filters:JSON.stringify({city:['Тула']})}).rows[0].subject,'u31');
 assert.equal(clients({q:'тест лапы'}).total,1);
 const f={payMethod:['По ссылке'],due:'2026-12-30',owner:['u11']};
 const o=orders({filters:JSON.stringify(f)});
 assert.equal(o.total,1);assert.equal(o.rows[0].name,'Клиент 0');
 assert.equal(orders({q:'Лесная'}).total,32);
 assert.equal(orders({q:'secret'}).total,0);
 assert.equal(orders({filters:JSON.stringify({from:'2026-12-29',to:'2026-12-30'})}).total,2);
 for(const q of ['100','№ 200','00УТ-000200','№ 100 — 200']){
   assert.equal(orders({q}).rows[0].number,'100 — 200');
   assert.equal(clients({q}).rows[0].subject,'u1');
 }
});
test('Начало телефона через 8 в списках клиентов и заказов совпадает с +7 и не меняет область просмотра',()=>{
 const {orders,clients}=fixture();
 for(const q of ['8900000100','8 (900) 000-10-0','+7 (900) 000-10-0','900000100']){
   assert.equal(clients({q}).total,9,q);
   assert.equal(orders({q}).total,9,q);
   assert.equal(orders({q,scope:'mine'}).total,8,q);
 }
 assert.equal(orders({q:'№ 8900000100'}).total,0);
 assert.equal(clients({q:'№ 8900000100'}).total,0);
});
test('Фильтры допускают только известные поля и действительные даты',()=>{
 for(const bad of [{page:0},{scope:'other'},{sort:'new'},{tab:'mine'},{filters:'null'},{filters:'{"__proto__":["x"]}'},
  {filters:'{"from":"2026-02-30"}'},{filters:'{"from":"2026-02-28","to":"2025-09-10"}'},{filters:'{"method":"Курьер"}'}])
   assert.equal(read(bad,'orders'),null);
});
test('Список безопасно выводит адрес до дома и питомник, счётчик не передаёт строки клиенту',async()=>{
 const {index}=fixture();
 const show=(b,role='manager')=>handle({index,session:{...session,role},kind:'orders',post:true,b,send:(code,data)=>({code,data})});
 const screen=await show({q:'№ 100',scope:'all'});
 assert.equal(screen.code,200);
 assert.match(screen.data,/№ 100 — 200/);assert.match(screen.data,/Тест &lt;Лапы&gt;/);
 assert.match(screen.data,/Лесная, д. 1/);assert.match(screen.data,/30.12.2026/);
 assert.doesNotMatch(screen.data,/secret|00УТ-000200/);
 assert.deepEqual(JSON.parse((await show({preview:'count',q:'200',scope:'all'})).data),{total:1});
 assert.equal((await show({preview:'count'},'owner')).code,403);
 const report=require('../historyProbe.cts').staffLists(index);
 assert.ok(report.render&&report.clientSearch&&report.orderSearch&&report.filter);
 assert.doesNotMatch(JSON.stringify(report),/79000|Лесная|Лапы/);
});

test('Черновики входят в поиск, даты и пагинацию. Заявки без цен не считаются заказами',async t=>{
 const {randomUUID,randomBytes}=require('node:crypto');
 const store=require('../store.cts').openStore(':memory:',randomBytes(32).toString('base64url'));
 t.after(()=>store.close());
 const {index}=fixture(),u=index.cards.get(1);
 function save(extra={}){
  const id=randomUUID();
  assert.equal(store.saveTrial({id,reviewRole:'manager',buyerSubject:'u1',phone:u.phone,buyer:u.name,
   items:[{name:'Корм',qty:1,unit:250000}],total:2600,
   details:{kind:'breeder',payment:'online',method:'delivery',orderWarehouse:'Варшавка',feeCents:10000,
     deskDate:'2031-04-29',street:'Тестовая 7',flat:'нет в списке',onec_manager_id:10},...extra}),true);
  return id;
 }
 const old=save(),app=save({draft:true}),admin=save({reviewRole:'admin'}),lead=save({reviewRole:'lead'});
 for(let i=0;i<17;i++)save();
 assert.equal(store.trials().length,15);
 assert.ok(!store.trials().some(r=>r.id===old));
 const trials=store.staffTrials('admin');
 assert.equal(trials.length,21);
 assert.equal(store.staffTrials('lead').length,20);
 assert.equal(store.staffTrials('manager').length,19);
 assert.deepEqual(store.staffTrials('owner'),[]);
 // Exercise the role check inside the list as well as in storage.
 const run=(body={},role='manager')=>select({kind:'orders',index,trials:[...trials,trials[0]],
   session:{...session,role},now,state:read(body,'orders')});
 const result=run();
 assert.equal(result.total,50);
 assert.equal(result.counts.active,31);
 assert.deepEqual(result.applications.map(r=>r.id),[app]);
 assert.equal(run({page:2}).rows.length,20);
 assert.equal(run({},'lead').total,51);
 assert.equal(run({},'admin').total,52);
 const filters=JSON.stringify({status:['Черновик'],warehouse:['Москва'],due:'2031-04-29',payMethod:['По ссылке']});
 const list=run({filters,q:u.phone,scope:'mine'}).rows;
 assert.equal(list.length,18);
 assert.ok(list.every(r=>r.subject==='u1'&&r.pay==='Не запрошена'&&r.total===260000&&!r.active&&!r.action&&!r.number));
 assert.equal(index.forUser(1).length,1);
 assert.equal(index.visible.length,32);
 const data=await handle({kind:'orders',index,trials,session,post:true,b:{filters},send:(code,body)=>body});
 assert.equal(data.split('/manager/v2-orders/'+old).length,2);
 assert.ok(data.includes('/manager/v2-orders/'+app));
 assert.ok(!data.includes(admin)&&!data.includes(lead));
 assert.doesNotMatch(data,/нет в списке|Черновики заказов и заявок|Сайт — 1С|name="source"/);
 assert.match(data,/Заявки без цен · 1/);
});

test('Список, кабинет и сводка используют одни номера, итоги и ссылки с учётом прав',()=>{
 const {index}=fixture(),u=index.cards.get(1);
 const {randomUUID}=require('node:crypto');
 const key=randomUUID(),doc=randomUUID();
 const record={id:101,user_id:u.id,kind:u.role,status:'new',number:'KM-000101',checkout_key:key,
   total_cents:12345,fee_cents:0,created_at:'2026-12-31T08:00:00Z',doc_ref:doc,doc_number:'00УТ-000333',
   payment_reason:'bank_paid',payment_snapshot:{source:'bank',total:12345,paid:12345,due:0,checkedAt:new Date().toISOString()},
   details:{version:2,kind:u.role,buyer_phone:u.phone,onec_manager_id:11,managerName:'Мария',payment:'online',feeCents:0},
   lines:[{name:'Товар',unit:12345,qty:1}]};
 const {merge}=require('../staffHistory.cts');
 const describe=row=>({...row,label:'Новый',path:'/v2/orders/'+row.checkout_key});
 const merged=merge(index,[record,record],describe);
 assert.equal(merged.visible.length,index.visible.length+1);
 assert.equal(merged.forUser(u.id).length,2);
 assert.equal(merge(merged,[record],describe).visible.length,merged.visible.length);
 const draft=randomUUID(),hidden=randomUUID();
 const trials=[{id:draft,created:'2027-01-01',reviewRole:'manager',buyer:'Клиент',buyerSubject:'u1',
   phone:u.phone,items:[{qty:1}],details:{feeCents:0,onec_manager_id:11},total:123},
   {id:hidden,created:'2027-01-02',reviewRole:'admin',buyer:'Скрытый клиент',total:12}];
 const role='lead',opts={index:merged,store:{orderRevision:2},session:{role},orderViewer:{key:'u11'},partial:true,trials,
   send:(code,body)=>{assert.equal(code,200);return body}};
 const page=select({...opts,kind:'orders',state:read({},'orders')});
 assert.equal(page.total,34);
 const paths=['/manager/v2-orders/'+draft,'/v2/orders/'+key,'/orders/100'];
 assert.deepEqual(page.rows.slice(0,3).map(r=>r.path),paths);
 const paid=page.rows[1];
 assert.equal(paid.pay,'Оплачен');
 const cabinet=require('../dashboard.cts').show({...opts,path:'/account',profile:{role,token:'token'}});
 const team=require('../cabinets.cts').team({...opts,status:{source:'ready'}});
 for(const body of [cabinet,team]){
  for(const path of paths)assert.equal(body.split('href="'+path+'"').length,2);
  assert.ok(body.indexOf(paths[0])<body.indexOf(paths[1])&&body.indexOf(paths[1])<body.indexOf(paths[2]));
  assert.match(body,/№ 101 — 333/);
  assert.match(body,/123,45 ₽/);
  assert.ok(body.includes(paid.payDisplay||paid.pay));
  assert.match(body,/Часть заказов временно недоступна/);
  assert.ok(!body.includes(hidden));
  assert.doesNotMatch(body,/Скрытый клиент|00УТ-000333|KM-000101|undefined/);
 }
 assert.match(cabinet,/Всего заказов · 34/);
 assert.match(team,/Всего<strong>34<\/strong>/);
 assert.match(team,/В работе<strong>32<\/strong>/);
 assert.ok(cabinet.includes('/manager/v2-orders/new?repeat=v2-'+key));
 assert.doesNotMatch(team,/Клиент 0|7900000/);
});

test('Менеджер и главный начинают со своих заказов, отдел доступен отдельно. Администратор видит весь список',async()=>{
 const {index}=fixture();
 const page=(role,b)=>handle({kind:'orders',index,session:{...session,role,identity:{...session.identity,role}},
   post:!!b,b,send:(code,body)=>{assert.equal(code,200);return body}});
 for(const role of ['manager','lead']){
   const initial=await page(role);
   assert.match(initial,/<option value="mine" selected="">Мои заказы<\/option>/);
   assert.match(initial,/Найдено · 31</);
   assert.doesNotMatch(initial,/href="\/orders\/100"/);
   assert.match(initial,/href="\/orders\/101"/);
   assert.match(await page(role,{q:'№ 100'}),/Найдено · 0</);
   assert.match(await page(role,{scope:'mine',page:2}),/Найдено · 31</);
   const team=await page(role,{scope:'all',q:'№ 100'});
   assert.match(team,/<option value="all" selected="">Заказы отдела<\/option>/);
   assert.match(team,/href="\/orders\/100"/);
   assert.doesNotMatch(await page(role),/href="\/orders\/100"/);
 }
 assert.match(await page('admin'),/Найдено · 32</);
});
test('Для проверки роли используется только сохранённая действующая привязка менеджера',()=>{
 const {index}=fixture(),{orderViewer}=require('../staffAssignment.mts');
 const who={role:'lead',identity:{id:'shadow.lead',role:'lead',version:'v'}};
 const store={profiles:new Map([['order-defaults/lead/shadow.lead',{version:'v',manager:'10:2'}]])};
 Object.assign(index.managers.get(10),{revision:2,ref:'aaaaaaaa-bbbb-cccc-dddd-000000000010'});
 assert.equal(orderViewer(index,who,store).key,'u10');
 index.managers.get(10).revision=3;
 assert.equal(orderViewer(index,who,store),null);
 assert.equal(orderViewer(index,{...who,identity:{...who.identity,id:'11',live:true}},store).key,'u11');
});

test('В клиентах ссылка ведёт к найденному заказу, без поиска — к последнему. Одинаковые номера учитываются вместе',async()=>{
 const buyer={id:1,name:'Жанна',phone:'+79000000001',role:'breeder'};
 const rows=[[42,19828],[43,44],[44,201]].map(([id,num],i)=>({id:String(id),
   related:{buyer,ut:{number:'00УТ-000'+num}},order:{id,user_id:1,items:[],details:{},
     created_at:new Date(now-i*86400000).toISOString(),total:130,status:'new'}}));
 const index=compile({customers:[buyer],orders:[],contacts:[],managers:[]},
   {profiles:new Map(),currentOrders:()=>rows});
 const results=async q=>{
   const page=await handle({kind:'clients',index,session,post:true,b:{q},send:(code,body)=>{assert.equal(code,200);return body}});
   return Array.from(page.matchAll(/href="\/orders\/(\d+)"/g),m=>m[1]);
 };
 assert.deepEqual(await results('00УТ-000044'),['43']);
 assert.deepEqual(await results('№ 44'),['43','44']);
 assert.deepEqual(await results('КМ-44'),['44']);
 assert.deepEqual(await results('№ 43 — 44'),['43']);
 assert.deepEqual(await results('Жанна'),['42']);
 assert.deepEqual(await results(''),['42']);
});

test('Заказы с ценой от менеджера входят в «Мои», поиск и историю клиента по одному разу без продаж',async()=>{
 const {index:base}=fixture();
 const buyer=base.cards.get(1);
 const pricing={id:'00abcdef-0000-4000-8000-000000000000',created:new Date(now+1000).toISOString(),
   buyerSubject:'u1',buyer:buyer.name,phone:buyer.phone,reviewRole:'manager',shopPricing:{actor:1},
   details:{kind:'breeder',buyer_phone:buyer.phone,method:'pickup',payment:'qr_cash',feeCents:0},
   items:[{id:1,unit:null,qty:1,name:'Шампунь'}],total:0};
 const hidden={...pricing,id:'deadbeef-0000-4000-8000-000000000000',reviewRole:'lead'};
 const trials=[pricing,pricing,hidden];
 const ctx={session,orderAccess:{},orders:{staffHistory:async(_,i)=>i},store:{staffTrials:()=>trials}};
 const {staffHistory}=require('../orderChanges.cts');
 assert.equal(await staffHistory(base,ctx),base);
 const index=await staffHistory(base,{...ctx,includePricing:true});
 assert.equal(index.visible.length,base.visible.length+1);
 assert.equal(index.forUser(1)[0],index.byId.get('d-'+pricing.id));
 assert.equal(base.byId.has('d-'+pricing.id),false);
 assert.equal(index.byId.has('d-'+hidden.id),false);
 const run=(kind,body)=>select({kind,index,people:directory(index),session,trials,now,state:read(body,kind)});
 assert.equal(run('orders',{}).total,base.visible.length+1);
 const order=run('orders',{scope:'mine',q:'№ 00ABCDEF',tab:'alert'});
 assert.equal(order.total,1);
 assert.equal(order.rows[0].number,'00ABCDEF');
 assert.equal(order.rows[0].manager,'Иван');
 assert.equal(order.rows[0].pendingPrice,true);
 assert.equal(order.rows[0].active,true);
 const who=run('clients',{q:'00abcdef'});
 assert.equal(who.total,1);
 assert.equal(who.rows[0].subject,'u1');
 assert.equal(who.rows[0].matchedOrders.length,1);
 assert.deepEqual(who.rows[0].sales,require('../history.cts').stats(base.forUser(1)));
 const summary=require('../cabinets.cts').summary({},index,trials,session.role);
 assert.equal(summary.recent[0].amount,'Уточняется');
 assert.equal(summary.total,index.visible.length);
 assert.equal(summary.counts.new,2);
 const approved={...pricing,id:hidden.id,items:[{...pricing.items[0],unit:10090}],total:100.9,
   details:{...pricing.details,onec_manager_id:11}};
 const lookup=select({kind:'orders',index:base,session,trials:[approved],now,state:read({q:'№ DEADBEEF'},'orders')});
 assert.equal(lookup.total,1);
 assert.equal(lookup.rows[0].manager,'Мария');
 assert.equal(lookup.rows[0].tone,'confirmed');
 assert.equal(lookup.rows[0].total,10090);
});

test('Единая форма сотрудника сохраняет отбор и скрывает служебные действия по роли',async()=>{
 const {index}=fixture();
 const page=(role,kind,b)=>handle({kind,index,session:{...session,role},post:true,b,
   status:{source:'error',failed:3},send:(code,data)=>{assert.equal(code,200);return data}});
 const orders=await page('manager','orders',{scope:'mine',sort:'high',
   filters:JSON.stringify({due:'2026-12-31',owner:['u11'],warehouse:['Москва']})});
 assert.equal((orders.match(/<input [^>]*name="q"/g)||[]).length,1);
 assert.match(orders,/data-drop="due".*Получение 31\.12\.2026/);
 assert.match(orders,/<input (?=[^>]*data-key="warehouse")(?=[^>]*checked="")[^>]*value="Москва"/);
 assert.match(orders,/<option value="high" selected="">Сначала дороже/);
 assert.match(orders,/<button (?=[^>]*name="page")(?=[^>]*value="2")[^>]*>Далее/);
 assert.doesNotMatch(orders,/data-key="owner"|data-drop="owner"|Продажи по менеджерам|Проверка интеграций|Не удалось обновить документы/);
 const lead=await page('lead','orders',{scope:'all'});
 assert.match(lead,/data-key="owner"/);
 assert.match(lead,/Продажи по менеджерам/);
 assert.doesNotMatch(lead,/Связать с клиентами|Проверка интеграций|Не удалось обновить документы/);
 const admin=await page('admin','orders',{scope:'all'});
 assert.match(admin,/Связать с клиентами/);
 assert.match(admin,/Проверка интеграций/);
 assert.match(admin,/Не удалось обновить документы 1С · 3/);
 const clients=await page('manager','clients',{q:'"><script>123<\/script>',filters:JSON.stringify({city:['Тула']})});
 assert.match(clients,/&quot;&gt;&lt;script&gt;123&lt;\/script&gt;/);
 assert.match(clients,/data-drop="city"[^>]*>Тула ×/);
 assert.doesNotMatch(clients,/<script>123|data-date="due"|Проверка интеграций/);
});

test('Диагностика отличает личные заказы менеджеров от отдела в серверной разметке React',async t=>{
 const {index}=fixture();
 const store=require('../store.cts').openStore(':memory:',require('node:crypto').randomBytes(32).toString('base64url'));
 t.after(()=>store.close());
 const report=await require('../historyProbe.cts').orderCards(index,{store,cache:{get:async()=>null}});
 assert.equal(report.cards,32);
 assert.equal(report.buyerCards,32);
 assert.equal(report.mismatch+report.errors,0);
 assert.equal(report.managerScope,true);
 assert.equal(report.leadScope,true);
});
