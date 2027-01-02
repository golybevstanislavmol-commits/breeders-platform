'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compile,stats,purchases,key}=require('../history.cts');
const {build}=require('../catalog.cts');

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
    {...main,id:13,guest:true,phone:'+79000000013',verified:[]},
    {...main,id:14,blocked:true,phone:'+79000000014',verified:[]}]};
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
const purchaseRefs=(index,uid=11,preview=false)=>purchases(index,uid,null,preview).map(e=>e.ref);

test('Единственный покупатель по основному или подтверждённому дополнительному номеру получает заказы сразу. Ручное решение принимает только админ',()=>{
  const f=fixture([archive(1),archive(2,{phones:[alternate],primary:alternate})],[site(100,{created_at:'2025-01-01T16:30:00Z'})]);
  const v=f.index();
  assert.deepEqual(refs(v),['100','a2','a1']);
  assert.deepEqual(purchaseRefs(v),refs(v));
  assert.deepEqual(refs(v,12),[]);
  assert.deepEqual([...v.users.keys()],[11,12]);
  for(const ref of ['a1','a2']){
    const row=v.byId.get(ref);
    assert.deepEqual(v.candidates(row).map(u=>u.id),[11]);
    assert.equal(row.uid,11);
    assert.equal(row.decided,true);
    assert.equal(row.automatic,true);
  }
  for(const term of ['№ 100','00ут-0100','8 (900) 000-00-02','Зимина елка','u11'])
    assert.deepEqual(v.search(term).map(u=>u.id),[11]);
  assert.deepEqual(v.search('№ УТ-1').map(u=>u.id),[11]);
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
  assert.deepEqual(refs(next),refs(v));
  assert.ok(!next.byId.get('a1').automatic);
  assert.equal(next.byId.get('a2').automatic,true);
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
  assert.deepEqual(new Set(refs(v)),new Set(['a1','a2','a3','a4']));
  for(const r of ['a1','a2'])assert.ok(!v.byId.get(r).automatic);
  for(const r of ['a3','a4'])assert.equal(v.byId.get(r).automatic,true);
  assert.equal(v.byId.get('a5').single,true);
  f.data.orders.push(archive(6),archive(7,{name:'',kennel:''}));
  v=f.index();
  assert.deepEqual(new Set(refs(v)),new Set(['a1','a2','a3','a4','a6','a7']));
  assert.ok(!v.byId.get('a6').automatic);
  assert.equal(v.byId.get('a7').automatic,true);
  v=apply(f,'a2','order',null);
  assert.equal(v.byId.get('a2').decided,true);
  assert.equal(v.byId.get('a2').uid,null);
  v=apply(f,'a2','order',12);
  assert.deepEqual(refs(v,12),['a2']);
  v=apply(f,'a1','group',null);
  assert.deepEqual(new Set(refs(v)),new Set(['a3','a4','a7']));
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
  assert.deepEqual(refs(v),['100','d2']);
  assert.deepEqual(purchaseRefs(v),refs(v));
  v=apply(f,'d2','order',12);
  assert.deepEqual(refs(v),['100']);
  assert.deepEqual(refs(v,12),['d2']);
  f.data.orders=[archive(202,{ref:uuid(2),status:'КОтгрузке'})];
  v=f.index();
  assert.deepEqual(refs(v,12),['a202']);
  assert.deepEqual(purchaseRefs(v,12),['a202']);
  assert.ok(!v.byId.get('a202').automatic);
  assert.deepEqual(refs(v),['100']);
  assert.equal(v.byId.get('a202').statusLabel,'К отгрузке');
  f.data.orders.push(archive(202));
  assert.throws(f.index,/history_id/);
});

test('Совпавшие корзины не объединяют покупки и менеджеров без решения администратора',()=>{
  const mirrored=site(100);
  delete mirrored.related.ut;
  const f=fixture([archive(1,{managerId:42}),archive(2,{name:'Мария Летова',phones:[other],primary:other})],[mirrored]);
  let v=f.index();
  assert.equal(v.documentPairs.size,1);
  assert.equal(v.byId.get('a1').automatic,true);
  assert.equal(v.byId.get('a1').needsReview,false);
  assert.deepEqual(refs(v),['100','a1']);
  assert.deepEqual(purchaseRefs(v),['100','a1']);
  assert.deepEqual(purchaseRefs(v,12),['a2']);
  assert.equal(v.duplicates,0);
  assert.equal(v.byId.get('100').manager,'');
  assert.equal(stats(v.forUser(11)).total,20096);
  const form=action=>{
    const [{pair,proof,entry}]=v.documentPairs.values();
    return {ref:entry.ref,scope:'document',action,pair,proof};
  };
  const link=form('merge');
  assert.equal(v.decide(link,{role:'manager',id:9}),false);
  assert.equal(v.decide({...link,ref:'a2'},admin),false);
  assert.equal(v.decide(link,admin),true);
  v=f.index();
  assert.equal(v.decide(link,admin),false);
  assert.equal(v.byId.get('a1').duplicate,'100');
  assert.equal(v.byId.get('100').manager,'Ольга');
  assert.equal(v.duplicates,1);
  assert.deepEqual(purchaseRefs(v),['100']);
  assert.equal(stats(v.forUser(11)).total,10048);
  assert.equal(v.decide(form('undo'),admin),true);
  v=f.index();
  assert.equal(v.byId.get('100').manager,'');
  assert.deepEqual(purchaseRefs(v),['100','a1']);
  assert.equal(v.decide(form('distinct'),admin),true);
  v=f.index();
  assert.deepEqual(purchaseRefs(v),['100','a1']);
  assert.equal(v.decide(form('merge'),admin),false);
  assert.equal(v.decide(form('undo'),admin),true);
  v=f.index();
  assert.equal(v.decide(form('merge'),admin),true);
  v=apply(f,'a1','order',12);
  assert.equal(v.documentPairs.size,0);
  assert.equal(v.duplicates,0);
  assert.equal(v.forUser(12).length,2);
});

test('Связь документа допускает только одну пару, подтверждённый GUID приоритетнее совпадения',()=>{
  const mirrored=site(100);
  delete mirrored.related.ut;
  const f=fixture([archive(1),archive(2)],[mirrored]);
  let v=f.index();
  assert.equal(v.documentPairs.size,2);
  const [{pair,proof}]=v.documentPairs.values();
  assert.equal(v.decide({scope:'document',action:'merge',ref:'a1',pair,proof},admin),true);
  v=f.index();
  assert.equal(v.documentPairs.size,1);
  assert.deepEqual(refs(v),['100','a2']);
  mirrored.related.ut={ref:uuid(2)};
  v=f.index();
  assert.equal(v.documentPairs.size,0);
  assert.deepEqual(refs(v),['100','a1']);
  assert.equal(v.duplicates,1);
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
  const v=f.index();
  assert.equal(v.byId.get('a1').automatic,true);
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
  assert.equal(p.address,'Тула, Примерная, 5');
  assert.doesNotMatch(JSON.stringify(p),/private|Зимина|7900000|bbbbbbbb/);
  assert.deepEqual(purchases(v,12,snapshot),[]);
  snapshot.stale=true;
  assert.deepEqual(purchases(v,11,snapshot)[0].reorder,[]);
});

test('Синхронизация публикует целый индекс, обновляет решения и закрывает устаревшее представление',async()=>{
  let now=Date.UTC(2025,0,1),failed=false;
  const rows=[],f=fixture([archive(1)],rows);
  const service=require('../historySync.cts').create(f.store,{},{
    clock:()=>now,read:()=>assert.fail('В тесте нет внешнего источника'),
    load:async()=>{if(failed)throw Error('offline');return structuredClone(f.data)},
    direct:{refresh:async report=>report}
  });
  assert.equal(service.current(),null);
  await service.refresh();
  const first=service.current();
  assert.deepEqual(refs(first),['a1']);
  assert.equal(first.byId.get('a1').automatic,true);
  assert.equal(first.decide(decision(first,'a1'),admin),true);
  service.changed();
  assert.deepEqual(refs(service.current()),['a1']);
  assert.ok(!service.current().byId.get('a1').automatic);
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
  assert.deepEqual(refs(view,11),[]);
  assert.deepEqual(purchaseRefs(view,11),[]);
  const b={action:'link',ref:'a1',scope:'group',uid:'10',proof:view.proof(view.byId.get('a1'),'group',guest)};
  assert.equal(view.decide(b,admin),true);
  const next=f.index();
  assert.deepEqual(purchases(next,10,null),[]);
  assert.equal(purchases(next,10,null,true).length,3);
  assert.equal(refs(next,10).length,3);
  assert.deepEqual(refs(next,11),[]);
  guest.contactId=83;
  assert.deepEqual(refs(f.index(),10),['100']);
});

test('Заказы по подтверждённым номерам объединяются по дате без повторов, отзыв номера сразу меняет историю',()=>{
  const f=fixture([
    archive(1,{date:'2023-04-01T12:00:00Z'}),
    archive(2,{date:'2023-08-01T12:00:00Z',phones:[alternate],primary:alternate}),
    archive(-3,{date:'2024-05-01T12:00:00Z'}),
    archive(4,{date:'2023-11-01T12:00:00Z',status:'Отменён'})
  ],[site(100)]);
  // The main number can also appear in the verified set.
  f.main.verified=[phone,alternate];
  const v=f.index();
  assert.deepEqual(refs(v),['d3','100','a4','a2','a1']);
  for(const preview of [false,true])assert.deepEqual(purchaseRefs(v,11,preview),refs(v));
  assert.deepEqual(refs(v,12),[]);
  assert.deepEqual(refs(v,14),[]);
  assert.equal(v.byId.get('a2').needsReview,false);
  assert.deepEqual(v.search('№ УТ-2').map(u=>u.id),[11]);
  assert.equal(stats(v.forUser(11)).total,40192);
  assert.equal(f.store.profiles.size,0);
  f.main.verified=[];
  const next=f.index();
  assert.deepEqual(refs(next),['d3','100','a4','a1']);
  assert.deepEqual(purchaseRefs(next),refs(next));
  assert.deepEqual(next.search('№ УТ-2'),[]);
  assert.equal(next.byId.get('a2').uid,null);
  assert.equal(next.byId.get('a2').decided,false);
});

test('Заказы с общим номером или несколькими телефонами не привязываются автоматически даже при явном основном номере',()=>{
  const shared={shared:true,phones:[phone,other]};
  const f=fixture([
    archive(1,{...shared,primary:null}),
    archive(2,{...shared,primary:other}),
    archive(3,{phones:[phone],primary:alternate}),
    archive(4,{...shared,primary:phone}),
    archive(5,{phones:[],primary:null}),
    archive(6,{shared:true}),
    archive(7,{phones:[phone,alternate]}),
    archive(8,{primary:null})
  ]);
  const v=f.index();
  for(const e of v.visible){
    assert.equal(e.uid,null);
    assert.equal(e.decided,false);
    assert.equal(e.needsReview,true);
    assert.ok(!e.automatic);
  }
  for(const uid of [11,12]){
    assert.deepEqual(refs(v,uid),[]);
    assert.deepEqual(purchaseRefs(v,uid),[]);
  }
  const linked=apply(f,'a4','order',11);
  assert.deepEqual(purchaseRefs(linked),['a4']);
  assert.deepEqual(purchaseRefs(linked,12),[]);
});

test('Два подходящих профиля не получают заказ до ручного решения даже при совпадении имени покупателя',()=>{
  const f=fixture([archive(1),archive(2,{phones:[alternate],primary:alternate})]);
  f.data.customers[1].verified=[phone,alternate];
  const v=f.index();
  for(const uid of [11,12]){
    assert.deepEqual(refs(v,uid),[]);
    assert.deepEqual(purchaseRefs(v,uid),[]);
  }
  for(const e of v.visible)assert.ok(e.needsReview&&!e.decided&&e.uid===null);
  const linked=apply(f,'a1','order',12);
  assert.deepEqual(purchaseRefs(linked),[]);
  assert.deepEqual(purchaseRefs(linked,12),['a1']);
  f.data.customers[1].verified=[];
  const next=f.index();
  assert.deepEqual(purchaseRefs(next),['a2']);
  assert.deepEqual(purchaseRefs(next,12),['a1']);
});

test('Конфликт с неактивным аккаунтом тоже требует проверки',()=>{
  for(const id of [13,14]){
    const f=fixture([archive(1)]);
    f.data.customers.find(u=>u.id===id).phone=phone;
    const v=f.index();
    assert.deepEqual(purchaseRefs(v),[]);
    assert.equal(v.byId.get('a1').needsReview,true);
    assert.equal(v.cards.has(id),false);
  }
});

test('Разделение, перенос и устаревшее решение исключают повторную автоматическую привязку по номеру',()=>{
  const f=fixture([archive(1),archive(2),archive(3)]);
  let v=apply(f,'a1','group');
  assert.equal(refs(v).length,3);
  v=apply(f,'a2','order',null);
  assert.ok(!v.byId.get('a2').automatic);
  assert.equal(purchaseRefs(v).includes('a2'),false);
  v=apply(f,'a3','order',12);
  assert.deepEqual(purchaseRefs(v),['a1']);
  assert.deepEqual(purchaseRefs(v,12),['a3']);
  f.main.epoch++;
  f.data.customers[1].epoch++;
  v=f.index();
  for(const uid of [11,12]){
    assert.deepEqual(refs(v,uid),[]);
    assert.deepEqual(purchaseRefs(v,uid),[]);
  }
  for(const ref of ['a1','a3']){
    const e=v.byId.get(ref);
    assert.ok(e.choice&&e.needsReview&&!e.decided&&!e.automatic);
  }
  v=apply(f,'a1','group',null);
  assert.deepEqual(refs(v),[]);
  assert.deepEqual(refs(v,12),[]);
});

test('Автоматическая привязка гостю не открывает личный кабинет и не переходит новому владельцу номера',()=>{
  const row=site(100);
  row.order.user_id=10;
  Object.assign(row.related.buyer,{id:10,desk_guest:true});
  const f=fixture([archive(1)],[row]);
  const guest={id:10,phone,guest:true,staffOnly:true,blocked:true,contactId:81};
  f.data.customers=[guest];
  const v=f.index();
  assert.equal(v.byId.get('a1').automatic,true);
  assert.deepEqual(refs(v,10),['100','a1']);
  assert.deepEqual(purchaseRefs(v,10),[]);
  assert.deepEqual(purchaseRefs(v,10,true),refs(v,10));
  f.data.customers.push(f.main);
  const conflict=f.index();
  assert.deepEqual(refs(conflict,10),['100']);
  assert.deepEqual(purchaseRefs(conflict,11),[]);
  assert.equal(conflict.byId.get('a1').needsReview,true);
});

test('Вручную подтверждённая история не раскрывает адрес получателя, другого владельца или общего телефона',()=>{
  for(const doc of [archive(1,{phones:[phone,other],shared:true}),archive(1,{primary:null}),
    archive(1,{phones:[other],primary:other}),archive(1,{phones:[alternate],primary:alternate})]){
    const f=fixture([doc]);
    const index=apply(f,'a1','order',11);
    const orders=purchases(index,11,null);
    assert.equal(orders.length,1);
    assert.equal(orders[0].address,'');
    assert.equal(require('../staffOrder.mts').project(index.byId.get('a1'),index).address,'');
    assert.equal(index.list('Примерная',1,'archive').total,0);
  }
});
