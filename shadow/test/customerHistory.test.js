'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog.cts');
const {show}=require('../dashboard.cts');
const {handle,last,size}=require('../shop.cts');
const {html,catalog}=require('../view.cts');
const repeatSummary=/Доступно для повтора|Товары в корзине после повтора|Доставку рассчитаем при оформлении/;

function fixture(role='owner'){
  const row={id:11,sku:'T-11',name:'Сухой корм',brand:'Клуб',pack:'3 кг',cents:127050,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[row]},'test',Date.now());
  const p=snapshot.products[0];
  p.breeder=118000;
  const item={id:11,qty:2,unit:90900,sku:p.sku,name:'Корм <архив>',pack:p.pack,brand:p.brand,sum:181800};
  const doc={mirrored:true,origin:'archive',ref:'a3',number:'УТ-003',displayNumber:'3',date:'2024-03-10T00:00:00Z',
    total:181800,statusLabel:'Отгружен',payment:'Карта',receiving:'Самовывоз',items:[item],
    reorder:[{p:{id:11,sku:p.sku,name:p.name,pack:p.pack,price:1},qty:2,name:item.name}]};
  const site={...doc,origin:'site',ref:'100',number:100,displayNumber:'100',date:'2025-01-10T00:00:00Z',statusLabel:'Доставлен'};
  const direct={...doc,ref:'d4398046511104001',number:'УТ-007',displayNumber:'7',date:'2024-11-10T00:00:00Z',
    statusLabel:'Отменён',items:[{...item,cancelled:true}],reorder:[]};
  const shop={kind:role,lines:new Map(),history:[],sequence:0};
  const session={role,token:randomUUID(),purchases:[doc,site,direct],shop,personal:{entries:[],favorites:[]},
    statistics:html`<p>Сводка заказов</p>`};
  const stocks=new Map([[11,{Варшавка:0,СПБ:0,Краснодар:0}]]);
  const ctx={session,role,kind:role,snapshot,availability:{stocks},current:()=>true,
    send:(status,body)=>({status,body}),redirect:location=>({status:303,location}),
    store:new Proxy({},{get(){assert.fail('No access to the shared order store')}})};
  const go=(path,b,purchaseRef,access)=>handle({...ctx,...access,path,post:!!b,purchaseRef,
    b:b&&{token:session.token,kind:role,...b}});
  const repeat=(ref,extra={})=>go('/cart',{action:'repeatPurchase',ref,...extra});
  const account=()=>show({...ctx,path:'/account',profile:session}).body;
  const cards=()=>catalog({snapshot,profile:session,token:session.token,role});
  return {session,doc,site,direct,row,stocks,snapshot,p,account,cards,go,repeat};
}

test('В обеих клиентских ролях кабинет и список показывают один остаток, технических полей нет',async()=>{
 const {customerOrder}=require('../history.cts');
 const payDisplay='К доплате 850 ₽';
 const projection={pay:'Частично оплачен',payDisplay,total:181800,number:'100',payMethod:'По ссылке',
  paymentView:{label:payDisplay,tone:'amber',advice:'Оплатите остаток',history:[['12:00','Списание подтверждено','private-code']],
   internal:'private-bank-number',url:'private-link'},
  paymentSummary:{paid:96800,due:85000,bank_id:'private-bank-id'},admin:'private-detail'};
 const order=customerOrder({origin:'site',ref:'100',row:{order:{id:100,details:{payment:'online'}}}},null,projection);
 assert.deepEqual(order.paymentView.history,[['12:00','Списание подтверждено']]);
 assert.equal(order.paymentView.advice,'Оплатите остаток');
 assert.equal(order.payDisplay,payDisplay);
 assert.doesNotMatch(JSON.stringify(order),/private-/);
 for(const kind of ['owner','breeder']){
  const {site,go,account}=fixture(kind);
  Object.assign(site,{pay:order.pay,payDisplay:order.payDisplay,paymentSummary:order.paymentSummary,paymentView:order.paymentView});
  for(const html of [(await go('/purchases')).body,account()]){
   assert.equal(html.split(payDisplay).length,2,kind);
   assert.doesNotMatch(html,/Остаток 850|Частично оплачен|Списание подтверждено|private-/);
  }
 }
});
for(const kind of ['owner','breeder'])test(kind+' · Все заказы и черновики в одной хронологии с единой карточкой',async()=>{
  const {session,doc,go,account,cards,row,direct}=fixture(kind);
  const trial={number:1,repeatKey:'trial-key',date:'2025-01-01',items:doc.items,total:doc.total,payment:'online'};
  session.shop.history.push(trial);
  const url='/v2/orders/'+randomUUID();
  session.purchases.push({...doc,origin:'v2',ref:'v111',number:'KM-000111',displayNumber:'111 — 735',
    path:url,date:'2024-12-01'});
  const all=(await go('/purchases')).body;
  for(const content of [all,account()])assert.doesNotMatch(content,/Статистика покупок|Сводка заказов|Средний чек|Следующая покупка/);
  assert.equal((all.match(/<li class="sl-row sl-orders">/g)||[]).length,5);
  assert.match(all,/Заказ № 100[\s\S]*Черновик заказа № 1[\s\S]*Не отправлен[\s\S]*Заказ № 111 — 735[\s\S]*Заказ № 7[\s\S]*Заказ № 3/);
  assert.match(all,/Отменён/);
  assert.ok(all.includes('href="'+url+'"'));
  assert.equal((await go('/purchases',null,'v111')).location,url);
  assert.equal((await go('/purchases',null,'v112')).status,404);
  assert.match(all,/1\s818 ₽/);
  assert.doesNotMatch(all,/1\s270,5 ₽|<архив>|УТ-|KM-|name="ref" value="d4398046511104001"|Черновики заказов ·/);
  for(const ref of ['a3','100',direct.ref,'t1']){
    assert.ok(all.includes('href="/purchases?order='+ref+'"'));
    const {body,status}=await go('/purchases',null,ref);
    assert.equal(status,200);
    assert.equal((body.match(/class="order-card"/g)||[]).length,1);
    assert.match(body,/Корм &lt;архив&gt;/);
    const links=body.match(/<a class="oc-product"[^>]*>[\s\S]*?<\/a>/g);
    assert.equal(links?.length,1);
    assert.ok(links[0].includes('href="/catalog?kind='+kind+'&amp;id=11"'));
    assert.match(links[0],/shop-thumb[\s\S]*Корм &lt;архив&gt;/);
    assert.match(body,/1\s818 ₽/);
    assert.doesNotMatch(body,/1\s270,5 ₽|<архив>|УТ-|KM-|Менеджер 1С|Изменить заказ/);
    assert.ok(!body.includes(row.onec_ref));
    if(ref===direct.ref){
      assert.match(body,/Отменён[\s\S]*Отменено/);
      assert.doesNotMatch(body,/repeatPurchase/);
    }else if(ref==='t1'){
      // This old draft has no package identity and cannot be transferred safely.
      assert.match(body,/Нет доступных товаров для повтора/);
      assert.doesNotMatch(body,/>Повторить заказ</);
    }else{
      assert.equal((body.match(/>Повторить заказ</g)||[]).length,1);
      assert.match(body,/Перенесём доступные товары в корзину по текущим ценам/);
      assert.doesNotMatch(body,repeatSummary);
      assert.doesNotMatch(body,/shop-repeat-plan/);
    }
  }
  assert.ok(!all.includes(row.onec_ref));
  assert.equal(last(session).number,100);
  assert.match(account(),/Заказ № 100[\s\S]*Доставлен[\s\S]*Черновик заказа № 1[\s\S]*Не отправлен[\s\S]*Заказ № 111 — 735/);
  for(const body of [all,account()])assert.doesNotMatch(body,/Пробны[ей] заказ|Теневой режим|Создан в Shadow|Черновик заказа № 100/);
  for(const body of [all,account()]){
    assert.match(body,/href="\/purchases\?order=100#repeat"/);
    assert.doesNotMatch(body,/repeatPurchase/);
  }
  assert.doesNotMatch(cards(),/repeatPurchase|name="ref" value="100"/);
  for(const body of [all,account()])assert.doesNotMatch(body,/Источник заказа|Архив 1С|Сайт ·|\/purchases\?source=/);
  assert.deepEqual(session.purchases.map(o=>o.ref),['a3','100','d4398046511104001','v111']);
});

test('Клиент видит только свои поля, текст из истории не становится разметкой',async()=>{
  const {doc,go,session}=fixture();
  session.purchases=[doc];
  Object.assign(doc,{statusLabel:'<b>Статус</b>',manager:'Менеджер только для сотрудников',
    action:'Действие для менеджера',address:'Улица «&» <дом>'});
  doc.reorder.push({qty:1,p:null,name:'<img src="x">',sku:'А&Б'});
  const {body:list}=await go('/purchases');
  assert.match(list,/&lt;b&gt;Статус&lt;\/b&gt;/);
  assert.match(list,/Улица «&amp;» &lt;дом&gt;/);
  assert.doesNotMatch(list,/Менеджер только для сотрудников|Действие для менеджера|<b>Статус|<дом>|name="ref"/);
  const {body:card}=await go('/purchases',null,doc.ref);
  assert.match(card,/shop-repeat-missing[\s\S]*&lt;img src=&quot;x&quot;&gt; · Арт. А&amp;Б/);
  assert.doesNotMatch(card,repeatSummary);
  assert.doesNotMatch(card,/<img src="x">/);
  assert.equal(card.split('name="ref" value="a3"').length-1,1);
});

test('Новые заказы и неполная выборка не сопровождаются сообщением о пустой истории',async()=>{
  const {session,go,doc}=fixture();
  session.purchases=[{...doc,origin:'v2',number:'KM-000111',ref:'v111',displayNumber:'111',path:'/v2/orders/'+randomUUID()}];
  const page=(await go('/purchases')).body;
  assert.match(page,/Заказ № 111/);
  assert.doesNotMatch(page,/Заказов пока нет/);
  session.purchases=[];
  assert.match((await go('/purchases')).body,/Заказов пока нет/);
  const partial=(await go('/purchases',null,null,{partial:true})).body;
  assert.match(partial,/Часть заказов временно недоступна/);
  assert.doesNotMatch(partial,/Заказов пока нет|Сводка заказов/);
});

test('Повтор сайта и обоих архивов использует текущую цену роли, ноль идёт под обеспечение',async()=>{
  for(const role of ['breeder','owner']){
    const {session,doc,direct,go,repeat,p,stocks}=fixture(role);
    Object.assign(direct,{items:doc.items,reorder:doc.reorder,statusLabel:'Отгружен'});
    const before=structuredClone(session.purchases);
    for(const ref of ['a3','d4398046511104001','100']){
      session.shop.lines.clear();
      assert.equal((await repeat(ref)).location,'/cart');
      assert.equal(size(session),2);
      assert.equal(session.shop.lines.get(11).unit,p[role]);
      assert.match((await go('/cart')).body,/Под обеспечение · 2 из 2 шт/);
      assert.equal((await repeat(ref)).status,303);
      assert.equal(size(session),2);
    }
    assert.deepEqual(session.purchases,before);
    stocks.get(11).Варшавка=9;
    assert.match((await go('/cart')).body,/В наличии · По складам/);
  }
});

test('Недоступная фасовка, позиция без цены и отмена не становятся платными товарами',async()=>{
  const {doc,session,go,repeat}=fixture();
  const line=doc.reorder[0];
  doc.reorder.push({p:null,qty:1,name:'Снят <с продажи>'},
    {...line,p:{...line.p,manualPrice:true}},{...line,p:{...line.p,pack:'5 кг'}},{...line,cancelled:true});
  assert.equal((await repeat(doc.ref)).status,303);
  const cart=(await go('/cart')).body;
  assert.match(cart,/1 из 5/);
  assert.match(cart,/Снят &lt;с продажи&gt;/);
  assert.match(cart,/Подобрать замену в каталоге/);
  assert.equal(size(session),2);
  doc.reorder.shift();
  session.shop.lines.clear();
  assert.equal((await repeat(doc.ref)).status,409);
  assert.equal(size(session),0);
});

test('Отказ при подмене ссылки, полей, роли и токена, отзыве привязки или повторяющемся идентификаторе',async()=>{
  const {session,doc,repeat,go,snapshot}=fixture();
  for(const ref of ['a9','102','a03',3,null,['a3'],'a3" onclick="alert(1)','__proto__','d4398046511104001'])
    assert.equal((await repeat(ref)).status,403);
  for(const extra of [{id:'11'},{qty:'5'},{key:'trial-key'},{price:'1'},{customer:'c7'},{manualPrice:'9'}])
    assert.equal((await repeat(doc.ref,extra)).status,400);
  for(const extra of [{token:'fake'},{kind:'breeder'}])
    assert.equal((await repeat(doc.ref,extra)).status,403);
  snapshot.stale=true;
  assert.equal((await repeat(doc.ref)).status,503);
  snapshot.stale=false;
  session.purchases.push({...doc});
  assert.equal((await go('/purchases',null,doc.ref)).status,404);
  assert.equal((await repeat(doc.ref)).status,403);
  session.purchases=[];
  session.shop.history=[doc];
  assert.equal((await repeat(doc.ref)).status,403);
  assert.doesNotMatch((await go('/purchases')).body,/href="\/purchases\?order=a3"/);
  assert.equal((await go('/purchases',null,'a3')).status,404);
  assert.equal(last(session),null);
  assert.equal(size(session),0);
});

test('В режиме просмотра виден состав заказа, повтор недоступен во всех точках входа',async()=>{
  const {session,go,repeat,account,cards}=fixture();
  session.readOnly=true;
  const list=(await go('/purchases')).body;
  assert.match(list,/Заказ № 3</);
  for(const body of [list,account(),cards()])assert.doesNotMatch(body,/Повторить заказ|Купить снова|repeatPurchase/);
  assert.equal((await repeat('a3')).status,403);
  assert.equal((await go('/cart/add',{id:'11'})).status,403);
  assert.equal(size(session),0);
});

test('Замена открывает каталог только с публичным брендом. Пока снимок устарел, повтор скрыт',async()=>{
  const {session,snapshot,doc,go,p}=fixture();
  p.brand='Клуб & Ко';
  const line={qty:1,name:'Старая фасовка',p:{id:27,manualPrice:true,brand:p.brand}};
  session.purchases=[{...doc,reorder:[line]}];
  const body=(await go('/purchases',null,doc.ref)).body;
  assert.ok(body.includes('/catalog?kind=owner&amp;'+new URLSearchParams({brand:p.brand})));
  assert.doesNotMatch(body,/repeatPurchase/);
  line.p.brand='Неизвестная марка';
  assert.doesNotMatch((await go('/purchases',null,doc.ref)).body,/Неизвестная марка|brand=/);
  snapshot.stale=true;
  const pending=(await go('/purchases',null,doc.ref)).body;
  assert.match(pending,/Обновляем каталог/);
  assert.doesNotMatch(pending,/Подобрать замену|repeatPurchase/);
});

test('CJM 27. Смешанный повтор показывает итог до переноса, разделяет фасовки и допускает отмену удаления',async()=>{
  const {session,doc,row,go}=fixture('breeder');
  const big={...row,id:12,sku:'T-12',pack:'10 кг',cents:300000,onec_pack:randomUUID()};
  const bag={...row,id:13,sku:'34100028',pack:'упак (шт)',unpriced:true,cents:null,
    name:'Товар без цены 17 кг (упак (шт))',onec_pack:randomUUID()};
  const snapshot=build({readOnly:true,source:'test',expected:2,rows:[row,big],excluded:[bag]},'test',Date.now());
  const open=(path,b,ref)=>go(path,b,ref,{snapshot});
  const pack=snapshot.products.find(p=>p.id===12);
  doc.reorder=[{...doc.reorder[0],qty:1},{p:pack,qty:1,name:row.name},
    {p:{id:13,sku:'34100028',pack:'упак (шт)',manualPrice:true},qty:1,name:'Товар без цены 17 кг (упак (шт))'}];
  for(let i=0;i<2;i++)assert.equal((await open('/cart/add',{id:'11'})).status,303);
  const before=structuredClone(session.shop.lines);
  const list=await open('/purchases');
  assert.match(list.body,/href="\/purchases\?order=a3#repeat"/);
  const preview=(await open('/purchases',null,doc.ref)).body;
  assert.doesNotMatch(preview,repeatSummary);
  assert.match(preview,/Сумма позиций с ценой \(2\) · 5\s541 ₽/);
  assert.match(preview,/Добавим без цены · 1[\s\S]*34100028[\s\S]*Цену уточнит менеджер/);
  assert.doesNotMatch(preview,/Не перенесём в корзину/);
  assert.equal(preview.split('упак (шт)').length-1,1);
  assert.deepEqual(session.shop.lines,before);
  assert.equal((await open('/cart',{action:'repeatPurchase',ref:doc.ref})).status,303);
  const after=structuredClone(session.shop.lines);
  assert.deepEqual([...after.values()].map(p=>[p.pack,p.qty]),[['3 кг',2],['10 кг',1],['упак (шт)',1]]);
  const page=(await open('/cart')).body;
  assert.match(page,/5\s541 ₽/);
  assert.match(page,/Цену уточнит менеджер/);
  assert.match(page,/href="\/checkout"/);
  assert.doesNotMatch(page,/Недоступно для заказа|\b0 ₽/);
  assert.equal((await open('/checkout')).status,503); // no checkout worker in this fixture
  for(const id of ['13','11']){
    await open('/cart',{action:'remove',id});
    const key=(await open('/cart')).body.match(/name="key" value="([^"]+)"/)[1];
    assert.equal((await open('/cart',{action:'undo',id,key})).status,303);
    assert.deepEqual(session.shop.lines,after);
  }
  await open('/cart',{action:'more',id:'13',qty:'1'});
  assert.equal(session.shop.lines.get(13).qty,2);
  assert.equal(session.shop.lines.get(13).unit,null);
  await open('/cart',{action:'remove',id:'13'});
  assert.match((await open('/cart')).body,/href="\/checkout"/);
});

test('Повтор только без цены не подставляет старую сумму и не разрешает добавить скрытый товар напрямую',async()=>{
  for(const kind of ['owner','breeder']){
    const {session,doc,row,go}=fixture(kind);
    const bag={...row,id:13,sku:'34100028',pack:'17 кг',unpriced:true,cents:null,
      name:'Мешок',onec_pack:randomUUID()};
    const snapshot=build({readOnly:true,source:'test',expected:1,rows:[row],excluded:[bag]},'test',Date.now());
    const open=(path,b,ref)=>go(path,b,ref,{snapshot});
    doc.reorder=[{p:{id:13,sku:bag.sku,pack:bag.pack,manualPrice:true},name:bag.name,qty:2,price:8017}];
    const card=(await open('/purchases',null,doc.ref)).body;
    assert.doesNotMatch(card,repeatSummary);
    assert.match(card,/Добавим без цены · 1/);
    assert.doesNotMatch(card,/8\s017 ₽|\b0 ₽|нет доступных/i);
    assert.equal((await open('/cart/add',{id:'13'})).status,409);
    assert.equal(size(session),0);
    assert.equal((await open('/cart',{action:'repeatPurchase',ref:doc.ref})).status,303);
    const page=(await open('/cart')).body;
    assert.match(page,/Цену уточнит менеджер/);
    assert.match(page,/href="\/checkout"/);
    assert.doesNotMatch(page,/\b0 ₽|8\s017 ₽/);
    assert.equal(size(session),2);
    assert.equal((await open('/checkout',{method:'pickup'})).status,503);
    const changed=build({readOnly:true,source:'test',expected:1,rows:[row],excluded:[{...bag,onec_pack:randomUUID()}]},'test',Date.now());
    assert.match((await go('/cart',null,null,{snapshot:changed})).body,/Недоступно для заказа/);
  }
});
