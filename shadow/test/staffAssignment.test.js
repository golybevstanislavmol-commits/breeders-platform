'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compile}=require('../history.cts');
const {client,order,current}=require('../staffAssignment.mts');

const ref=n=>'abbaabcd-aaaa-bbbb-cccc-'+String(n).padStart(12,'0');
const managers=[{id:1,name:'Алексей',ref:ref(1)},{id:2,name:'Алексей',ref:ref(2)}];
const owners=new Map([['u11',{id:2}],['c11',{id:1}],['c13',{id:9,admin:true}],['u14',{id:8}]]);
const make=(staff=managers)=>compile({orders:[],customers:[],contacts:[],managers:staff,owners},
  {profiles:new Map(),currentOrders:()=>[]});
const login=(id,role='manager')=>({role,identity:{live:true,id:String(id),role}});

test('В фильтре «Мои» используется учётная запись сотрудника, без подмены через администратора и пробные роли',()=>{
  const index=make();
  for(const role of ['manager','lead'])assert.equal(current(index,login(1,role)).key,'u1');
  for(const invalid of [login(1,'admin'),login(1,'breeder'),login('acting.manager'),login(20),
    {...login(1),admin:{id:'2'}},{...login(1),role:'lead'},{role:'manager',identity:{role:'manager',id:'1'}}])
    assert.equal(current(index,invalid),null);
});

test('Вход за сотрудника открывает его фильтр «Мои», выбор менеджера 1С и сохранённый склад',()=>{
  const defaults=require('../deskDefaults.mts'),store={profiles:new Map()};
  const index=make(),options={managers:managers.map(m=>({...m,value:m.id+':1'})),warehouses:[{id:'Москва'}]};
  for(const role of ['manager','lead']){
    const direct=login(1,role),admin={id:'2',epoch:'0',role:'admin'};
    direct.identity.version='staff-1';
    const delegated={role,admin,identity:{id:'acting.'+role,role,owner:admin},employee:direct.identity};
    assert.deepEqual(current(index,delegated),current(index,direct));
    assert.equal(defaults.key(delegated),defaults.key(direct));
    assert.equal(defaults.read(store,delegated),null);
    defaults.write(store,delegated,'Москва','2:1');
    const state=defaults.resolve(store,direct,options);
    assert.deepEqual(defaults.resolve(store,delegated,options),state);
    assert.equal(state.manager.id,role==='lead'?2:1);
    assert.equal(state.warehouse.id,'Москва');
    assert.equal(defaults.read(store,{...delegated,employee:{...direct.identity,version:'staff-2'}}),null);
  }
});

test('Клиент закреплён последним действием по его ключу, независимо от менеджера заказа',()=>{
  const index=make(),user={id:11,subject:'u11',phone:'+79000000000',orders:[{managerRef:ref(1)}]};
  const mine=current(index,login(1));
  assert.notEqual(client(index,user).key,mine.key);
  assert.deepEqual(client(index,{...user,guest:true,contactId:11}),mine);
  assert.deepEqual(client(index,{subject:'c11'}),mine);
  assert.equal(client(index,{...user,id:12,subject:'u12'}),null);
  assert.equal(client(index,{subject:'c13'}).name,'Администратор');
  assert.equal(client(index,{subject:'u14'}).name,'Сотрудник недоступен');
  assert.equal(client({...index,owners:null},user).name,'Нет данных');
  assert.deepEqual(order(index,user.orders[0]),mine);
});

test('Заказ использует идентификатор 1С, включая смену привязки и тёзок',()=>{
  const index=make(),mine=current(index,login(1));
  assert.deepEqual(order(index,{order:{managerRef:ref(1).toUpperCase()}}),mine);
  assert.deepEqual(order(index,{row:{order:{onec_manager_id:1}}}),mine);
  assert.deepEqual(order(index,{row:{order:{details:{onec_manager_id:1}}}}),mine);
  assert.equal(order(index,{managerRef:ref(2),row:{order:{onec_manager_id:1}}}).key,'u2');
  assert.equal(order(index,{manager:mine.name}),null);
  const other=order(index,{managerRef:ref(3),manager:mine.name});
  assert.notEqual(other.key,mine.key);
  assert.ok(!other.key.includes(ref(3)));
  assert.notEqual(other.key,order(index,{managerRef:ref(4),manager:mine.name}).key);
  const ambiguous=make([...managers,{id:3,name:'Другой сотрудник',ref:ref(1)}]);
  assert.notEqual(order(ambiguous,{managerRef:ref(1)}).key,mine.key);
});
