'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compile}=require('../history.cts');
const {project,number,path,byNumber,matches}=require('../staffOrder.mts');

const buyer={id:8,phone:'+79000000008',name:'Ольга Ясная',kennel:'Жёлтые звёзды',role:'breeder',
  verified:['+79000000009'],city:'Химки'};
const date='2026-04-24T06:30:00.000Z',ref='11111111-3333-4111-8111-111111111111';
function site(extra={}){
  return {id:'100',order:{id:100,user_id:8,total:'400.55',status:'confirmed',created_at:date,
    edit_revision:2,items:[],onec_manager_id:12,
    details:{method:'courier',addr:{city:'Москва',street:'ул. Мира, 4',intercom:'9176'},
      date:'2026-04-29',delivery_price:30,orderWarehouse:'Варшавка',payment:'online',...extra}},
    related:{buyer:{...buyer},ut:{number:'00УТ-000123',ref,version:'2'}},
    ut:{ref,shippingDate:'2026-04-25'}};
}
function archive(extra={}){
  return {id:91,ref,num:'00УТ-000091',date,primary:buyer.phone,phones:[buyer.phone],name:'Ольга',
    posted:true,status:'Закрыт',total:105,currency:'руб.',lines:[],...extra};
}
function snapshot(rows=[],orders=[],customers=[buyer],contacts=[]){
  return compile({customers,orders,contacts,managers:[{id:12,name:'Сотрудник'}]},
    {profiles:new Map(),currentOrders:()=>rows});
}
test('Связанный документ сайта определяет менеджера заказа независимо от закрепления клиента',()=>{
  const row=site(),first='12345678-1234-1234-1234-123456789012',next='12345678-1234-1234-1234-123456789013';
  const data={customers:[buyer],orders:[],contacts:[],managers:[{id:12,name:'Прежний',ref:first},{id:13,name:'Назначенный',ref:next}],
    owners:new Map([['u8',{id:12}]]),siteManagers:new Map([[ref,{managerRef:next,manager:'Назначенный'}]])};
  const read=()=>{
    const index=compile(data,{profiles:new Map(),currentOrders:()=>[row]});
    const entry=index.visible[0];
    return {index,entry,shown:project(entry,index)};
  };
  assert.equal(read().shown.manager,'Назначенный');
  row.order.onec_manager_id=null;
  const {shown,entry,index}=read();
  assert.equal(entry.managerRef,next);
  assert.equal(shown.owner,'u13');
  assert.equal(shown.manager,'Назначенный');
  assert.equal(shown.operational,'');
  assert.equal(index.forUser(buyer.id)[0],entry);
  assert.equal(require('../historyReport.cts').summary(index).rows[0].name,'Назначенный');
  data.siteManagers.clear();
  assert.equal(read().shown.manager,'');
  assert.equal(read().shown.operational,'');
  data.siteManagers.set(ref,{managerRef:null,manager:''});
  assert.equal(read().shown.operational,'Назначить менеджера');
});

test('Двойной номер, оба пространства идентификаторов и исходные ссылки',()=>{
  const e=snapshot([site()]).visible[0];
  assert.equal(number(e),'100 — 123');
  assert.equal(path(e),'/orders/100');
  for(const query of ['№ 100','123','00УТ-000123','000123','УТ-123','100 — 123',
      'Заказ № 100 — 00УТ-000123','100 - 123','100—№123','100–123'])assert.ok(byNumber(e,query),query);
  for(const query of ['','10','№ 12','Заказ','100 — 124','УТ-100','КМ-123','123 — 100'])assert.ok(!byNumber(e,query),query);
  delete e.row.related.ut;
  assert.equal(number(e),'100');
  const a=snapshot([],[archive()]).visible[0];
  assert.equal(number(a),'91');
  assert.equal(path(a),'/history/a91');
  assert.ok(byNumber(a,'№ УТ-91'));
  assert.ok(!byNumber(a,'КМ-91'));
  const v={origin:'v2',path:'/v2/orders/key',number:'KM-000101',row:{ut:{number:'00УТ-000345'}}};
  assert.equal(number(v),'101 — 345');
  assert.equal(path(v),v.path);
  assert.ok(byNumber(v,'KM-000101'));
  assert.ok(byNumber(v,'101 — 345'));
});

test('При скрытой сверке сохраняется поиск по дополнительному телефону для всех сотрудников',()=>{
  const idx=snapshot([site({payment_review:true})]),entry=idx.visible[0];
  for(const role of ['admin','manager','lead']){
    const model=require('../staffList.cts').project(entry,idx,role);
    assert.equal(matches(model,'+79000000009'),true);
    assert.equal(matches(model,'+79000000007'),false);
    assert.equal(model.action==='Сверить оплату',role==='admin');
    assert.ok(!Object.hasOwn(model,'phones'));
  }
});

test('Подтверждённый покупатель, питомник, телефоны и адрес только до дома',()=>{
  const idx=snapshot([site()]);
  const p=project(idx.visible[0],idx);
  assert.equal(p.subject,'u8');
  assert.equal(p.name,buyer.name);
  assert.equal(p.kennel,buyer.kennel);
  assert.equal(p.phone,buyer.phone);
  assert.equal(p.warehouse,'Москва');
  assert.equal(p.address,'Москва, ул. Мира, 4');
  assert.equal(p.due,'2026-04-29');
  assert.equal(p.active,true);
  assert.equal(p.status,'Подтверждён');
  assert.equal(p.manager,'Сотрудник');
  assert.equal(p.total,43055);
  assert.equal(p.payMethod,'По ссылке');
  assert.equal(p.payLabel,'Оплата по ссылке');
  assert.equal(p.pay,'Нет данных');
  for(const q of ['ЖЕЛТЫЕ звезды','8 (900) 000-00-08','+79000000009','Мира 4','Москва Ольга'])assert.ok(matches(p,q),q);
  assert.ok(!matches(p,'9176'));
  // A customer showing their history must not reset a staff member's search.
  project(idx.visible[0]);
  assert.ok(matches(p,'+79000000009'));
  const other=site({addr:null,address:'ул. Цветочная, 5, кв. 9, домофон 01',date:'2026-02-30'});
  const n=project(snapshot([other]).visible[0]);
  assert.equal(n.address,'ул. Цветочная, 5');
  assert.equal(n.due,'');
  assert.equal(n.action,'Назначить дату');
});

test('Самовывоз показывает пункт и адрес. Неподтверждённая дата отмечается отдельно',()=>{
  const r=site({method:'pickup',point:'Центральный',pickup_location:{city:'Тула',address:'Садовая, 2',note:'внутреннее'}});
  const p=project(snapshot([r]).visible[0]);
  assert.equal(p.method,'Самовывоз');
  assert.equal(p.address,'Центральный · Тула, Садовая, 2');
  const v=site({method:'delivery',requestedDate:true,payment:'custom_r_aaaaaaaaaaaaaaaa',paymentLabel:'Касса'});
  const item=project({...snapshot([v]).visible[0],origin:'v2',paymentReason:'bank_pending'});
  assert.equal(item.action,'Согласовать дату');
  assert.equal(item.payMethod,'Касса');
  assert.equal(item.pay,'Ожидается');
});

test('История не подставляет город профиля вместо заказа и не додумывает статус оплаты',()=>{
  const idx=snapshot([],[archive()]);
  const p=project(idx.visible[0],idx);
  assert.equal(p.name,buyer.name);
  assert.equal(p.kennel,buyer.kennel);
  assert.equal(p.address,'');
  assert.equal(p.due,'');
  assert.equal(p.active,false);
  assert.equal(p.status,'Закрыт');
  assert.equal(p.payMethod,'Не указан');
  assert.equal(p.pay,'Нет данных');
  const contact={id:40,phone:buyer.phone,disposition:'customer',kennel:'Счастье'};
  const b=archive({city:'Тула',street:'Мира, 10',payment:{state:'partial'}});
  const standalone=snapshot([],[b],[],[contact]);
  const c=project(standalone.visible[0],standalone);
  assert.equal(c.subject,'c40');
  assert.equal(c.kennel,contact.kennel);
  assert.equal(c.address,'Тула, Мира, 10');
  assert.equal(c.pay,'Частично оплачен');
  const shared=snapshot([],[{...b,shared:true}],[],[contact]);
  assert.equal(project(shared.visible[0],shared).subject,'');
});

test('Недоступный контакт нельзя найти через адрес, телефон или питомник',()=>{
  const r=site();
  r.related.buyer.stopped=true;
  const idx=snapshot([r]);
  const p=project(idx.visible[0],idx);
  for(const key of ['address','kennel','phone','subject'])assert.equal(p[key],'');
  for(const q of ['Мира',buyer.kennel,buyer.phone,buyer.name])assert.equal(matches(p,q),false);
});

test('Для расчётов при получении учитываются ревизия, устаревание и расхождение суммы',()=>{
  const r=site({payment:'qr_cash'});
  const pay=r.related.ut_payment={ref,stale:false,state:'paid',total:'43055',paid:'43055',due:'0',source_version:'s:100:confirmed:2:2'};
  const result=()=>project(snapshot([r]).visible[0]);
  assert.equal(result().pay,'Оплачен');
  pay.stale=true;
  assert.equal(result().action,'Сверить оплату');
  pay.stale=false;
  pay.source_version='s:100:confirmed:1:1';
  assert.equal(result().pay,'На проверке');
  pay.source_version='s:100:confirmed:2:2';
  pay.total=pay.paid='40055';
  assert.equal(result().pay,'На проверке');
});

test('Заказы из архива и текущие документы 1С показывают доставку и оплату одинаково обеим сторонам',()=>{
  const {purchases}=require('../history.cts');
  const {orderProps}=require('../staffView.cts');
  const cards=require('../orderCard.cts');
  for(const id of [91,-91])for(const role of ['breeder','owner']){
    const o=archive({id,city:'Тула',street:'Мира, 10, кв. 9, домофон 12',warehouse:'Варшавка',
      details:{method:'courier',date:'2026-04-26',paymentLabel:'СБП'},shipDate:'2026-04-25',payment:{state:'paid'}});
    const index=snapshot([],[o],[{...buyer,role}]);
    const entry=index.visible[0],p=project(entry,index),[order]=purchases(index,buyer.id,null);
    for(const projection of [p,order]){
      assert.equal(projection.due,'2026-04-26');
      assert.equal(projection.shipDate,'');
      assert.equal(projection.address,'Тула, Мира, 10');
      const list=orderProps(projection,{shopper:projection===order});
      assert.equal(list.receive,'Курьер · 26.04.2026');
      assert.equal(list.payMethod,'СБП');
      assert.equal(list.pay,'Оплачен');
    }
    for(const html of [cards.render(p,{staff:true}).content,cards.purchase(order,{kind:role}).content]){
      assert.match(html,/Дата получения[\s\S]*26\.04\.2026/);
      assert.match(html,/Способ оплаты[\s\S]*СБП/);
      assert.match(html,/Тула, Мира, 10/);
      assert.doesNotMatch(html,/Отгрузка|25\.04\.2026|домофон|Химки/);
    }
  }
});

test('Отгрузка без даты получения не заменяет её, отсутствующий способ оплаты не скрывает статус',()=>{
  const {purchases}=require('../history.cts');
  const {orderProps}=require('../staffView.cts');
  const cards=require('../orderCard.cts');
  const index=snapshot([],[archive({shipDate:'2026-04-25',payment:{state:'partial'},warehouse:'Варшавка'})]);
  const p=project(index.visible[0],index),[order]=purchases(index,buyer.id,null);
  for(const projection of [p,order]){
    const row=orderProps(projection,{shopper:projection===order});
    assert.equal(row.receive,'Отгрузка 25.04.2026');
    assert.equal(row.address,'');
    assert.equal(row.payMethod,'');
    assert.equal(row.pay,'Частично оплачен');
    assert.equal(projection.due,'');
  }
  for(const html of [cards.render(p,{staff:true}).content,cards.purchase(order,{kind:'breeder'}).content]){
    assert.match(html,/Отгрузка[\s\S]*25\.04\.2026/);
    assert.doesNotMatch(html,/Дата получения|<dt>Адрес<\/dt>/);
  }
  const pickup=snapshot([],[archive({shipDate:'0001-01-01',warehouse:'Варшавка',details:{method:'pickup'}})]);
  const r=project(pickup.visible[0],pickup);
  assert.equal(r.method,'Самовывоз');
  assert.equal(r.shipDate,'');
  assert.equal(r.address,'');
});

test('Клиент и сотрудник видят один расчёт остатка и переплаты из архива, с копейками',()=>{
  const cards=require('../orderCard.cts');
  const {purchases}=require('../history.cts');
  const {orderProps}=require('../staffView.cts');
  for(const [state,paid,due,expected] of [
    ['partial',104.99,0.01,'Остаток'],['extra',105.01,-0.01,'Переплата']
  ]){
    const index=snapshot([],[archive({payment:{state,paid,due}})]);
    const p=project(index.visible[0],index),[order]=purchases(index,buyer.id,null);
    assert.equal(orderProps(p).amountNote,expected+' 0,01 ₽');
    assert.deepEqual(order.paymentSummary,p.paymentSummary);
    for(const html of [cards.render(p,{staff:true}).content,cards.purchase(order,{kind:'breeder'}).content]){
      assert.ok(html.includes('<dt>'+expected+'</dt><dd>0,01 ₽</dd>'));
      assert.equal(html.match(/Уже оплачено/g)?.length,1);
      assert.doesNotMatch(html,/-0,01|К оплате|Перейти к оплате/);
    }
  }
});

test('Исторические суммы оплаты при получении видны при сбое обмена',()=>{
  const r=site({payment:'qr_cash'});
  r.failed=true;
  const p=r.related.ut_payment={ref,stale:true,state:'paid',total:'43055',paid:'43055',due:'0',checked_at:date};
  const read=()=>project(snapshot([r]).visible[0]);
  const old=read();
  assert.equal(old.pay,'На проверке');
  assert.equal(old.paymentSummary.paid,43055);
  assert.equal(old.paymentSummary.due,0);
  assert.equal(old.paymentSummary.previous,true);
  const html=require('../orderCard.cts').render(old,{staff:true}).content;
  assert.match(html,/Последние данные 1С[\s\S]*МСК[\s\S]*не запрашивайте оплату повторно/);
  Object.assign(p,{verified:true,stale:false});
  assert.equal(read().pay,'Оплачен');
  assert.equal(read().paymentSummary.previous,false);
  Object.assign(p,{state:'partial',paid:'39999',due:'3056'});
  assert.equal(read().pay,'Частично оплачен');
  assert.equal(read().paymentSummary.due,3056);
  for (const changes of [{ref:'OTHER'},{paid:null},{total:123},{reason:'conflicting'},{due:3057}]){
    r.related.ut_payment={...p,...changes};
    assert.equal(read().paymentSummary,undefined);
  }
});

test('Оплата по ссылке учитывает только банковскую операцию текущей версии заказа',()=>{
  const r=site(),total=43055;
  const read=()=>project(snapshot([r]).visible[0]);
  r.related.ut_payment={ref,stale:false,state:'paid',total,paid:total,due:0};
  assert.equal(read().pay,'Нет данных');
  r.related.payment={state:'paid',edit_revision:2,amount_kopecks:total};
  assert.equal(read().pay,'На проверке');
  const attempt={order_id:100,edit_revision:2,bank_id:ref,bank_number:'M100',bank_state:'pending',
    amount_kopecks:total,total_kopecks:total,credit_kopecks:0,refunded_kopecks:0};
  r.related.payments=[attempt];
  assert.equal(read().pay,'Ожидается');
  Object.assign(attempt,{bank_state:'paid',closed_at:date,paid_at:date});
  Object.assign(r.related.ut_payment,{state:'partial',paid:1000,due:total-1000});
  r.related.payment.state='review';
  assert.equal(read().pay,'Оплачен');
  assert.equal(read().paymentSummary.paid,total);
  assert.equal(read().paymentSummary.due,0);
  for(const mismatch of [{edit_revision:1},{amount_kopecks:123},{refunded_kopecks:1},{bank_id:null},{paid_at:null}]){
    r.related.payments=[{...attempt,...mismatch}];
    assert.equal(read().pay,'На проверке');
    assert.equal(read().paymentSummary,undefined);
  }
});

test('Свежие данные банка имеют приоритет при возврате и закрытой ссылке',()=>{
  const r=site(),total=43055;
  r.failed=true;
  r.related.payment={state:'paid',edit_revision:2,amount_kopecks:total};
  const p=r.related.ut_payment={ref,stale:false,verified:true,bank:'paid',state:'paid',total,paid:total,due:0};
  const read=()=>project(snapshot([r]).visible[0]);
  assert.equal(read().pay,'Оплачен');
  for(const [bank,label] of [['refunded','Оплата возвращена'],['partial','Частичный возврат'],['reversed','Платёж отменён']]){
    p.bank=bank;
    assert.equal(read().pay,label);
    assert.equal(read().paymentSummary,undefined);
  }
  Object.assign(p,{state:'unpaid',paid:0,due:total,bank:'pending',closed:true});
  assert.match(read().pay,/Банк не подтвердил/);
  assert.equal(read().paymentSummary,undefined);
  p.closed=false;
  assert.equal(read().paymentSummary.due,total);
  Object.assign(p,{state:'extra',paid:total+1,due:-1,bank:'paid'});
  assert.equal(read().pay,'Переплата');
  assert.equal(read().paymentSummary.due,-1);
});

test('Для старой оплаты по ссылке без эквайринга информация 1С видна только администратору',()=>{
  for(const details of [{paymentLabel:'По ссылке'},{payment:'online'}]){
    const index=snapshot([],[archive({details,payment:{state:'paid',paid:105,due:0}})]);
    const e=index.visible[0],display=project(e,index);
    assert.equal(display.pay,'Нет данных банка');
    const [buyerOrder]=require('../history.cts').purchases(index,buyer.id,null);
    const render=role=>require('../historyView.cts').archive(e,index,{role,token:'test'},'').content;
    for(const html of [render('manager'),require('../orderCard.cts').purchase(buyerOrder,{kind:'breeder'}).content]){
      assert.match(html,/Нет данных банка/);
      assert.doesNotMatch(html,/Уже оплачено|Зачтено в 1С|Остаток в 1С/);
    }
    assert.match(render('admin'),/Зачтено в 1С[\s\S]*105 ₽/);
  }
});
