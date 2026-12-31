'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compile}=require('../history');
const {select,read,handle}=require('../staffList');
const {directory}=require('../clients');

const now=Date.parse('2026-12-30T08:00:00Z');
const session={role:'manager',identity:{role:'manager',live:true,id:'10'},token:'test'};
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
test('Фильтры допускают только известные поля и действительные даты',()=>{
 for(const bad of [{page:0},{scope:'other'},{sort:'new'},{tab:'mine'},{filters:'null'},{filters:'{"__proto__":["x"]}'},
  {filters:'{"from":"2026-02-30"}'},{filters:'{"from":"2026-02-28","to":"2025-09-10"}'},{filters:'{"method":"Курьер"}'}])
   assert.equal(read(bad,'orders'),null);
});
test('Список безопасно выводит адрес до дома и питомник, счётчик не передаёт строки клиенту',async()=>{
 const {index}=fixture();
 const show=(b,role='manager')=>handle({index,session:{...session,role},kind:'orders',post:true,b,send:(code,data)=>({code,data})});
 const screen=await show({q:'№ 100'});
 assert.equal(screen.code,200);
 assert.match(screen.data,/№ 100 — 200/);assert.match(screen.data,/Тест &lt;Лапы&gt;/);
 assert.match(screen.data,/Лесная, д. 1/);assert.match(screen.data,/30.12.2026/);
 assert.doesNotMatch(screen.data,/secret|00УТ-000200/);
 assert.deepEqual(JSON.parse((await show({preview:'count',q:'200'})).data),{total:1});
 assert.equal((await show({preview:'count'},'owner')).code,403);
 const report=require('../historyProbe').staffLists(index);
 assert.ok(report.render&&report.clientSearch&&report.orderSearch&&report.filter);
 assert.doesNotMatch(JSON.stringify(report),/79000|Лесная|Лапы/);
});
