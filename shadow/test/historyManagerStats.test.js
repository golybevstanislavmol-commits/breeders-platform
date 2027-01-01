'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {compile,stats,project}=require('../history.cts');
const {summary}=require('../historyReport.cts');
const {check}=require('../historyProbe.cts');

test('Десять точных связей меняют покрытие менеджеров, сохраняя заказы, оборот и видимость',async()=>{
  const ref=randomUUID(),other=randomUUID(),name='Тестовый менеджер';
  const orders=Array.from({length:13},(_,i)=>({ref:randomUUID(),id:i+1,num:String(i),date:'2024-03-01T10:00:00Z',
    posted:i>=10,status:i===11?'Отменён':'Закрыт',total:75.33,currency:'руб.',phones:[],lines:[],
    managerRef:i>=10?ref:null,manager:i>=10?name:''}));
  const site={id:'100',related:{},order:{id:100,onec_manager_id:3,status:'delivered',items:[],total:10,
    created_at:'2025-03-02T10:00:00Z',details:{method:'pickup'}}};
  const store={currentOrders:()=>[site],profiles:new Map()};
  const source={orders,managers:[{id:3,ref,name}],contacts:[],customers:[],direct:{state:'ok',count:0,partial:false}};
  const before=compile(source,store);
  const data={...source,exactManagers:new Set(orders.slice(0,10).map(o=>o.ref)),
    orders:orders.map((o,i)=>i>=10?o:{...o,managerRef:i%2?ref:other,manager:name})};
  const after=compile(data,store);
  assert.equal(summary(before).missing,10);
  const s=summary(after);
  assert.equal(s.archive,13);
  assert.equal(s.assigned,13);
  assert.equal(s.missing,0);
  assert.equal(s.rows.length,2);
  assert.deepEqual(s.rows[0],{name,orders:9,documents:8,archive:2,site:1,total:16066});
  assert.deepEqual(s.rows[1],{name,orders:5,documents:5,archive:0,site:0,total:0});
  assert.deepEqual(stats(before.visible),stats(after.visible));
  assert.deepEqual(before.visible.map(project),after.visible.map(project));
  const proof=await check({history:{probe:()=>data,current:()=>after,state:()=>'ready'},store,
    snapshot:require('../catalog.cts').build({readOnly:true,source:'test',expected:0,rows:[]},'test',Date.now())});
  const m=proof.managers;
  assert.equal(m.exact,10);
  assert.equal(m.exactAssigned,10);
  assert.equal(m.exactSales,0);
  assert.equal(m.exactShown,10);
  assert.equal(m.rendered,true);
  assert.ok(m.preserved&&m.balanced);
  for(const value of [name,ref,other,orders[0].ref])assert.ok(!JSON.stringify(proof).includes(value));
});

test('Пустой идентификатор и одно имя не подтверждают менеджера архивного документа',()=>{
  const visible=[null,'','00000000-0000-0000-0000-000000000000','не ссылка'].map(managerRef=>({
    origin:'archive',managerRef,manager:'Имя без ссылки',sale:false,total:12500
  }));
  const s=summary({visible});
  assert.equal(s.assigned,0);
  assert.equal(s.missing,4);
  assert.deepEqual(s.rows,[{name:'Не указан',orders:4,documents:4,site:0,archive:0,total:0}]);
});
