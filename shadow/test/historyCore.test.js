'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compile,stats,purchases,key}=require('../history');
const {build}=require('../catalog');

const admin={id:50,role:'admin'};
const phone='+79000000001',alternate='+79000000002',other='+79000000003';
const uuid=n=>'bbbbbbbb-aaaa-cccc-dddd-'+String(n).padStart(12,'0');
const item={ref:uuid(101),variantRef:uuid(102),packRef:uuid(103),sku:'07',name:'Сухой корм',
  qty:6,pack:2,price:50.24,amount:90,vatTotal:100.48,cancelled:false};
function archive(id,extra={}){
  return {id,ref:uuid(Math.abs(id)),num:'УТ-'+Math.abs(id),date:'2024-01-02T00:45:00+03:00',
    phones:[phone],primary:phone,shared:false,name:'Анна Зимина',kennel:'Ёлка',
    city:'Тула',street:'Примерная, 5',posted:true,status:'Закрыт',total:100.48,currency:'руб.',
    lines:[{...item}],manager:'',payment:null,...extra};
}
function site(id,extra={}){
  return {id:String(id),related:{buyer:{id:11,phone,name:'Анна Зимина'},
    ut:{ref:uuid(id),number:'00УТ-0'+id}},order:{id,user_id:11,status:'delivered',
    total:100.48,created_at:'2024-01-01T22:00:00Z',manager_note:'private',
    details:{kind:'breeder',method:'pickup',phone:other},items:[
      {sku:'07',name:'Сухой корм',product_id:21,qty:2,price:50.24}],...extra}};
}
function fixture(orders,rows=[]){
  const main={id:11,name:'Анна Зимина',phone,verified:[alternate],kennel:'Ёлка',city:'Тула',
    epoch:2,role:'breeder',guest:false,approved:true,blocked:false};
  const data={orders,contacts:[],managers:[{id:42,name:'Ольга'}],customers:[
    main,{...main,id:12,name:'Мария Летова',phone:other,verified:[],role:'owner'},
    {...main,id:13,guest:true},{...main,id:14,blocked:true}]};
  const store={profiles:new Map(),currentOrders:()=>rows,get:id=>rows.find(r=>r.id===id)};
  return {main,data,store,index:()=>compile(data,store)};
}
function decision(view,ref,scope='order',uid=11){
  const e=view.byId.get(ref),user=view.users.get(uid);
  return {ref,scope,action:uid?'link':'separate',...(uid?{uid:String(uid)}:{}),proof:view.proof(e,scope,user)};
}
function apply(f,ref,scope,uid){
  const view=f.index();
  assert.equal(view.decide(decision(view,ref,scope,uid),admin),true);
  return f.index();
}
const refs=(index,uid=11)=>index.forUser(uid).map(e=>e.ref);

test('Имя, основной и дополнительный номера дают подсказку. Доступ даёт только подтверждение администратора',()=>{
  const f=fixture([archive(1),archive(2,{phones:[alternate],primary:alternate})],[site(100,{created_at:'2025-01-01T16:30:00Z'})]);
  const v=f.index();
  assert.deepEqual(refs(v),['100']);
  assert.deepEqual(refs(v,12),[]);
  assert.deepEqual([...v.users.keys()],[11,12]);
  for(const ref of ['a1','a2']){
    const row=v.byId.get(ref);
    assert.deepEqual(v.candidates(row).map(u=>u.id),[11]);
    assert.equal(row.decided,false);
  }
  for(const term of ['№ 100','00ут-0100','8 (900) 000-00-02','Зимина елка','u11'])
    assert.deepEqual(v.search(term).map(u=>u.id),[11]);
  assert.deepEqual(v.search('№ УТ-1'),[]);
  assert.equal(v.list('№ УТ-1',1,'archive').total,1);
  assert.equal(v.list('№ УТ-1',1,'site').total,0);
  const b=decision(v,'a1');
  for(const role of ['lead','manager','applicant','breeder','owner'])
    assert.equal(v.decide(b,{id:51,role}),false);
  for(const change of [{ref:'100'},{ref:'a2'},{scope:'group'},{proof:'bad'},{uid:'12'},
    {uid:'13'},{uid:'14'},{uid:'011'},{action:'separate'}])
    assert.equal(v.decide({...b,...change},admin),false);
  assert.equal(f.store.profiles.size,0);
  assert.equal(v.decide(b,admin),true);
  assert.equal(v.decide(b,admin),false);
  const next=f.index();
  assert.equal(next.decide(b,admin),false);
  assert.deepEqual(refs(next),['100','a1']);
  assert.deepEqual(next.search('№ УТ-1').map(u=>u.id),[11]);
  const state=f.store.profiles.get(key);
  assert.equal(state.revision,1);
  assert.equal(state.audit.length,1);
  assert.equal(state.audit[0].actor,admin.id);
  assert.doesNotMatch(JSON.stringify(state),/Зимина|7900000|Примерная|Ёлка/);
});

test('Одна сверка для группы сохраняется при обновлении. Разделение и перенос единичного заказа приоритетнее',()=>{
  const f=fixture([archive(1),archive(2,{name:'  АННА   Зимина ',kennel:'елка'}),
    archive(3,{name:'Другая Анна'}),archive(4,{kennel:'Другой'}),archive(5,{shared:true})]);
  let v=apply(f,'a1','group');
  assert.deepEqual(new Set(refs(v)),new Set(['a1','a2']));
  assert.equal(v.byId.get('a5').single,true);
  f.data.orders.push(archive(6),archive(7,{name:'',kennel:''}));
  assert.deepEqual(new Set(refs(f.index())),new Set(['a1','a2','a6']));
  v=apply(f,'a2','order',null);
  assert.equal(v.byId.get('a2').decided,true);
  assert.equal(v.byId.get('a2').uid,null);
  v=apply(f,'a2','order',12);
  assert.deepEqual(refs(v,12),['a2']);
  v=apply(f,'a1','group',null);
  assert.deepEqual(refs(v),[]);
  assert.deepEqual(refs(v,12),['a2']);
  assert.equal(f.store.profiles.get(key).audit.length,4);
});

test('Совместный номер требует отдельного решения. Смена владельца, телефона или роли отзывает привязку',()=>{
  const shared={shared:true,phones:[phone,other],primary:null};
  const f=fixture([archive(1,shared),archive(2,shared)]);
  let v=f.index();
  assert.equal(v.decide(decision(v,'a1','group'),admin),false);
  assert.deepEqual(v.candidates(v.byId.get('a1')).map(u=>u.id),[11,12]);
  const old=decision(v,'a1');
  f.data.orders[0].total=800;
  assert.equal(f.index().decide(old,admin),false);
  v=apply(f,'a1');
  assert.deepEqual(refs(v),['a1']);
  for(const patch of [{id:111},{phone:alternate},{epoch:3},{role:'owner'},{guest:true},{blocked:true}]){
    f.data.customers[0]={...f.main,...patch};
    assert.equal(f.index().byId.get('a1').decided,false);
    assert.deepEqual(refs(f.index()),[]);
  }
  f.data.customers[0]=f.main;
  for(const patch of [{phones:[alternate,other]},{name:'Мария Зимина'},{kennel:'Север'}]){
    f.data.orders[0]=archive(1,{...shared,...patch});
    assert.equal(f.index().byId.get('a1').decided,false);
  }
});

test('УТ, прямой просмотр и сайт объединяются по ссылке. Повторный импорт сохраняет решение по документу',()=>{
  const f=fixture([archive(1,{ref:uuid(100).toUpperCase(),managerId:42}),archive(-2),
    archive(200,{ref:uuid(2).toUpperCase()})],[site(100)]);
  let v=f.index();
  assert.equal(v.duplicates,2);
  assert.equal(v.byId.get('100').manager,'Ольга');
  assert.equal(v.visible.length,2);
  v=apply(f,'d2','order',12);
  assert.deepEqual(refs(v,12),['d2']);
  f.data.orders=[archive(202,{ref:uuid(2),status:'КОтгрузке'})];
  v=f.index();
  assert.deepEqual(refs(v,12),['a202']);
  assert.deepEqual(refs(v),['100']);
  assert.equal(v.byId.get('a202').statusLabel,'К отгрузке');
  f.data.orders.push(archive(202));
  assert.throws(f.index,/history_id/);
});

test('При совпадении строк в один московский день одна покупка учитывается единожды, другой клиент остаётся отдельно',()=>{
  const mirrored=site(100);
  delete mirrored.related.ut;
  const f=fixture([archive(1),archive(2,{name:'Мария Летова',phones:[other],primary:other})],[mirrored]);
  let v=apply(f,'a1');
  assert.deepEqual(refs(v),['100']);
  assert.equal(v.duplicates,1);
  assert.equal(stats(v.forUser(11)).total,10048);
  v=apply(f,'a2','order',12);
  assert.deepEqual(refs(v,12),['a2']);
  assert.equal(v.visible.length,2);
});

test('Статистика в копейках и по фасовкам исключает отменённые строки, отмены, непроведённые и другие валюты',()=>{
  const f=fixture([archive(1),archive(2,{date:'2024-01-06T12:00:00+03:00',total:90.07,
    lines:[{...item,pack:1,qty:3},{...item,pack:90,cancelled:true}]}),
    archive(3,{date:'2024-01-14T00:10:00+03:00',total:20}),archive(4,{posted:false}),
    archive(5,{status:'Отменён'}),archive(6,{status:'Аннулирован'}),archive(7,{currency:'USD'}),
    archive(8,{lines:[{...item,cancelled:true}]}),archive(9,{total:0})]);
  const v=apply(f,'a1','group');
  const rows=v.forUser(11),s=stats(rows);
  assert.equal(rows.length,9);
  assert.match(v.byId.get('a2').statusLabel,/частичная отмена/);
  assert.equal(s.total,21055);
  assert.equal(s.count,3);
  assert.equal(s.average,7018);
  assert.equal(s.gap,6);
  assert.equal(s.next.slice(0,10),'2024-01-20');
  assert.deepEqual(s.favorites,[{name:'Сухой корм',qty:5}]);
  assert.equal(stats(v.forUser(12)).average,null);
});

test('Клиент получает сумму и цену из истории. Повтор проверяет текущую фасовку, исключает отменённое и скрытые данные',()=>{
  const row={sku:item.sku,id:21,brand:'Клуб',name:'Новый корм',pack:'3 кг',cents:5599,linked:true,
    onec_ref:item.ref,onec_pack:item.packRef,onec_variant:item.variantRef,onec_units:3};
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[row]},'test',Date.now());
  const f=fixture([archive(1,{payment:{state:'partial'},note:'private',lines:[
    {...item,secret:'private'},{...item,cancelled:true}]})]);
  const v=apply(f,'a1');
  const [p]=purchases(v,11,snapshot);
  assert.equal(p.payment,'Частично оплачен');
  assert.equal(p.total,10048);
  assert.equal(p.items[0].unit,5024);
  assert.equal(p.items[0].qty,2);
  assert.equal(p.items[0].sum,10048);
  assert.equal(p.items[1].cancelled,true);
  assert.equal(p.reorder.length,1);
  assert.equal(p.reorder[0].p.id,21);
  assert.equal(p.reorder[0].p.price,55.99);
  assert.equal(p.reorder[0].qty,2);
  assert.doesNotMatch(JSON.stringify(p),/private|Примерная|Зимина|7900000|bbbbbbbb/);
  assert.deepEqual(purchases(v,12,snapshot),[]);
  snapshot.stale=true;
  assert.deepEqual(purchases(v,11,snapshot)[0].reorder,[]);
});

test('Синхронизация публикует целый индекс, обновляет решения и закрывает устаревшее представление',async()=>{
  let now=Date.UTC(2025,0,1),failed=false;
  const rows=[],f=fixture([archive(1)],rows);
  const service=require('../historySync').create(f.store,{},{
    clock:()=>now,read:()=>assert.fail('В тесте нет внешнего источника'),
    load:async()=>{if(failed)throw Error('offline');return structuredClone(f.data)},
    direct:{refresh:async report=>report}
  });
  assert.equal(service.current(),null);
  await service.refresh();
  const first=service.current();
  assert.deepEqual(refs(first),[]);
  assert.equal(first.decide(decision(first,'a1'),admin),true);
  service.changed();
  assert.deepEqual(refs(service.current()),['a1']);
  rows.push(site(100,{created_at:'2025-01-01T10:00:00Z'}));
  f.store.orderRevision=1;
  assert.deepEqual(refs(service.current()),['100','a1']);
  f.main.blocked=true;
  await service.refresh();
  assert.deepEqual(refs(service.current()),[]);
  failed=true;
  now+=86400000;
  await service.refresh();
  assert.equal(service.current(),null);
  f.main.blocked=false;
  failed=false;
  await service.refresh();
  assert.deepEqual(refs(service.current()),['100','a1']);
});

test('Разные документы 1С и отмены не исчезают при совпадении суммы, даты и артикулов',()=>{
  const f=fixture([archive(1),archive(2,{status:'Отменён'})],[site(100)]);
  const v=apply(f,'a1','group');
  assert.equal(v.duplicates,0);
  assert.equal(v.forUser(11).length,3);
  assert.equal(stats(v.forUser(11)).count,2);
});

test('Сотрудник видит историю гостя и может её связать. Личный вход запрещён, совпадение при регистрации не наследует связь',()=>{
  const row=site(100);
  row.order.user_id=10;
  Object.assign(row.related.buyer,{id:10,desk_guest:true});
  const f=fixture([archive(1),archive(2)],[row]);
  const guest={id:10,phone,guest:true,staffOnly:true,blocked:true,contactId:81};
  f.data.customers.push(guest);
  const view=f.index();
  assert.equal(view.users.has(10),false);
  assert.deepEqual(refs(view,10),['100']);
  assert.equal(view.candidates(view.byId.get('a1')).length,2);
  const b={action:'link',ref:'a1',scope:'group',uid:'10',proof:view.proof(view.byId.get('a1'),'group',guest)};
  assert.equal(view.decide(b,admin),true);
  const next=f.index();
  assert.deepEqual(purchases(next,10,null),[]);
  assert.equal(purchases(next,10,null,true).length,3);
  assert.deepEqual(refs(next,11),[]);
  guest.contactId=83;
  assert.deepEqual(refs(f.index(),10),['100']);
});
