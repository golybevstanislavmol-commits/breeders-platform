'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog');
const {show}=require('../dashboard');
const {handle,last,size}=require('../shop');
const {html,catalog}=require('../view');

function fixture(role='owner'){
  const row={id:11,sku:'T-11',name:'Сухой корм',brand:'Клуб',pack:'3 кг',cents:127050,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[row]},'test',Date.now());
  const p=snapshot.products[0];
  p.breeder=118000;
  const item={id:11,qty:2,unit:90900,sku:p.sku,name:'Корм <архив>',pack:p.pack,brand:p.brand,sum:181800};
  const doc={mirrored:true,origin:'archive',ref:'a3',number:'УТ-003',date:'2024-03-10T00:00:00Z',
    total:181800,statusLabel:'Отгружен',payment:'Карта',receiving:'Самовывоз',items:[item],
    reorder:[{p:{id:11,sku:p.sku,name:p.name,pack:p.pack,price:1},qty:2,name:item.name}]};
  const site={...doc,origin:'site',ref:'100',number:100,date:'2025-01-10T00:00:00Z',statusLabel:'Доставлен'};
  const direct={...doc,ref:'d4398046511104001',number:'УТ-007',date:'2024-11-10T00:00:00Z',
    statusLabel:'Отменён',items:[{...item,cancelled:true}],reorder:[]};
  const shop={kind:role,lines:new Map(),history:[],sequence:0};
  const session={role,token:randomUUID(),purchases:[doc,site,direct],shop,personal:{entries:[],favorites:[]},
    statistics:html`<p>Сводка заказов</p>`};
  const stocks=new Map([[11,{Варшавка:0,СПБ:0,Краснодар:0}]]);
  const ctx={session,role,kind:role,snapshot,availability:{stocks},current:()=>true,
    send:(status,body)=>({status,body}),redirect:location=>({status:303,location}),
    store:new Proxy({},{get(){assert.fail('No access to the shared order store')}})};
  const go=(path,b,historyFilter)=>handle({...ctx,path,post:!!b,historyFilter,
    b:b&&{token:session.token,kind:role,...b}});
  const repeat=(ref,extra={})=>go('/cart',{action:'repeatPurchase',ref,...extra});
  const account=()=>show({...ctx,path:'/account',profile:session}).body;
  const cards=()=>catalog({snapshot,profile:session,token:session.token,role});
  return {session,doc,site,direct,row,stocks,snapshot,p,account,cards,go,repeat};
}

test('Архив и сайт в одной хронологии, отдельно от проб. Фильтры сохраняют доступ к пробам',async()=>{
  const {session,doc,go,account,cards,row}=fixture();
  const trial={number:1,repeatKey:'trial-key',date:'2026-01-01',items:doc.items,total:doc.total,payment:'online'};
  session.shop.history.push(trial);
  const all=(await go('/purchases')).body;
  assert.match(all,/Сводка заказов/);
  assert.match(all,/Пробные заказы · 1[\s\S]*Пробный заказ № 1/);
  assert.match(all,/Заказ № 100[\s\S]*Заказ № УТ-007[\s\S]*Заказ № УТ-003/);
  assert.match(all,/Отменён[\s\S]*Позиция отменена/);
  assert.match(all,/Корм &lt;архив&gt;/);
  assert.match(all,/1\s818 ₽/);
  assert.doesNotMatch(all,/1\s270,5 ₽|<архив>|name="ref" value="d7"/);
  assert.ok(!all.includes(row.onec_ref));
  assert.equal(last(session).number,100);
  for(const body of [account(),cards()])assert.match(body,/name="ref" value="100"/);
  for(const filter of ['archive','site']){
    const body=(await go('/purchases',null,filter)).body;
    assert.ok(body.includes('/purchases?source='+filter+'" aria-current="page"'));
    assert.match(body,/Пробный заказ № 1/);
    assert.equal(body.includes('Заказ № 100'),filter==='site');
    assert.equal(body.includes('Заказ № УТ-003'),filter==='archive');
  }
  assert.deepEqual(session.purchases.map(o=>o.ref),['a3','100','d4398046511104001']);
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
  assert.equal((await repeat(doc.ref)).status,403);
  session.purchases=[];
  session.shop.history=[doc];
  assert.equal((await repeat(doc.ref)).status,403);
  assert.doesNotMatch((await go('/purchases')).body,/УТ-003/);
  assert.equal(last(session),null);
  assert.equal(size(session),0);
});

test('В режиме просмотра виден состав заказа, повтор недоступен во всех точках входа',async()=>{
  const {session,go,repeat,account,cards}=fixture();
  session.readOnly=true;
  const list=(await go('/purchases')).body;
  assert.match(list,/УТ-003/);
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
  const body=(await go('/purchases')).body;
  assert.ok(body.includes('/catalog?kind=owner&amp;'+new URLSearchParams({brand:p.brand})));
  assert.doesNotMatch(body,/repeatPurchase/);
  line.p.brand='Неизвестная марка';
  assert.doesNotMatch((await go('/purchases')).body,/Неизвестная марка|brand=/);
  snapshot.stale=true;
  const pending=(await go('/purchases')).body;
  assert.match(pending,/Обновляем каталог/);
  assert.doesNotMatch(pending,/Подобрать замену|repeatPurchase/);
});
