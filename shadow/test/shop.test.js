'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog.cts');
const {checkout}=require('../v2Checkout.cts');
const {handle,size,last}=require('../shop.cts');

function fixture(kind='owner'){
  const row={id:11,sku:'P-11',name:'Корм <test>',brand:'Тест',pack:'3 кг',cents:103425,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const report={readOnly:true,source:'fixture',expected:1,rows:[row]};
  const snapshot=build(report,'fixture',Date.now());
  const session={token:randomUUID(),role:kind};
  const point={point:'Тестовый пункт',address:'Пример, 7',hours:'9–18',city:'Москва',note:''};
  const desk={options:async()=>({pickup:[point]})};
  const purchases=[];
  const ctx={session,role:kind,kind,snapshot,desk,sid:randomUUID(),current:()=>true,
    send:(status,body)=>({status,body}),redirect:location=>({status:303,location}),
    store:new Proxy({},{get(){assert.fail('No access to production orders or trials')}}),
    checkout:{async place(input){
      purchases.push(input);
      const {id,sku,pack}=row;
      return {order:{total:input.expectedCents/100,items:[{id,sku,pack,qty:+input.fields.qty_11,unit:snapshot.products[0][ctx.kind]}]}};
    }}};
  const go=(path,body,purchaseRef)=>handle({...ctx,path,purchaseRef,post:!!body,b:body&&{token:session.token,kind:ctx.kind,...body}});
  const add=(extras={})=>go('/cart/add',{id:'11',...extras});
  const review=async()=>{
    const {body,status}=await go('/checkout');
    assert.equal(status,200);
    const key=body.match(/name="key" value="([^"]+)"/)?.[1];
    assert.ok(key);
    return {key,method:'pickup',point:'0',payment:'qr_cash'};
  };
  return {ctx,session,point,purchases,snapshot,p:snapshot.products[0],row,go,add,review};
}

function byCity(role){
  const f=fixture(role);
  const {session,ctx,point}=f;
  ctx.cityNonce='city-test';
  session.warehouses=[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'},{id:'Краснодар',name:'Краснодар'}];
  session.orderWarehouse='СПБ';
  ctx.availability={stocks:new Map([[11,{Варшавка:89,СПБ:1,Краснодар:0}]])};
  ctx.desk.options=async()=>({pickup:[point,{...point,point:'Пункт на Невском',city:'Санкт-Петербург'}]});
  return f;
}

test('В корзине и при оформлении видны только остаток и дефицит выбранного города. Повтор пересчитывает их',async()=>{
  for(const kind of ['owner','breeder']){
    const {go,add,review,session,ctx}=byCity(kind);
    await add();await add();await add();
    for(const path of ['/cart','/checkout']){
      const {body}=await go(path);
      assert.ok(body.includes('name="returnTo" value="'+path+'"'));
      assert.match(body,/<script src="\/shopCityClient\.js\?v=4" nonce="city-test" defer(?:="")?>/);
      const form=body.match(/<form class="shop-city"[^>]*>(.*?)<\/form>/s)[1];
      assert.doesNotMatch(form,/<button|Применить/);
      assert.match(form,/<option value="СПБ" selected="">Санкт-Петербург/);
      assert.match(body,/Санкт-Петербург · 1 шт\. · Под обеспечение · 2 из 3 шт\./);
      assert.doesNotMatch(body,/Москва · 89 шт|Краснодар · 0 шт|По складам|Тестовый пункт/);
      if(path==='/checkout')assert.match(body,/Пункт на Невском/);
    }
    assert.equal((await go('/checkout',await review())).location,'/purchases');
    session.orderWarehouse='Краснодар';
    assert.equal((await go('/cart',await repeatForm(go))).location,'/cart');
    for(const path of ['/cart','/checkout']){
      const {body}=await go(path);
      assert.match(body,/Краснодар · 0 шт\. · Под обеспечение · 3 из 3 шт\./);
      assert.doesNotMatch(body,/Москва · 89 шт|Санкт-Петербург · 1 шт|name="point"|Пункт на Невском/);
    }
    const first=(await go('/purchases',null,'t1')).body;
    assert.match(first,/Санкт-Петербург · 1 шт/);
    assert.match(first,/<option value="Краснодар" selected="">/);
    assert.doesNotMatch(first.slice(first.indexOf('<main')),/Краснодар/);
    assert.equal(session.shop.history[0].orderWarehouse,'СПБ');
    session.orderWarehouse='Варшавка';
    for(const path of ['/cart','/checkout']){
      const {body}=await go(path);
      assert.match(body,/Москва · 89 шт\./);
      assert.doesNotMatch(body,/Под обеспечение|По складам/);
    }
    session.orderWarehouse='Краснодар';
    ctx.availability.stocks.set(11,{Варшавка:89,СПБ:1});
    for(const path of ['/cart','/checkout']){
      const {body}=await go(path);
      assert.match(body,/Краснодар · Наличие уточняется/);
      assert.doesNotMatch(body,/Под обеспечение|89 шт|Санкт-Петербург · 1 шт/);
    }
    ctx.availability.stocks.set(11,{Варшавка:89,СПБ:1,Краснодар:0});
    assert.equal((await go('/checkout',{...await review(),method:'delivery',city:'Сочи',street:'Тест, 2'})).location,'/purchases');
    assert.equal(session.shop.history[0].orderWarehouse,'Краснодар');
    assert.match((await go('/purchases')).body,/Курьером · Сочи/);
  }
});

test('Старое подтверждение, подмена склада и смена города во время расчёта не приводят к заказу',async()=>{
  const {go,add,review,session,ctx,purchases}=byCity('owner');
  await add();
  const stale=await review();
  assert.equal(session.shop.quote.orderWarehouse,'СПБ');
  assert.equal((await go('/checkout',{...stale,orderWarehouse:'Варшавка'})).status,400);
  session.orderWarehouse='Варшавка';
  assert.equal((await go('/checkout',stale)).status,409);
  assert.equal(purchases.length,0);
  const next=await review();
  const place=ctx.checkout.place;
  ctx.checkout.place=async input=>{
    session.orderWarehouse='СПБ';
    return place(input);
  };
  assert.equal((await go('/checkout',next)).status,409);
  assert.equal(session.shop.history.length,0);
  assert.equal(size(session),1);
});

test('Корзина принимает только действующие фасовки и цены профиля',async()=>{
  const {go,session,p,ctx,add,snapshot}=fixture();
  p.owner=125099;
  for(const fields of [{price:'1'},{manual_11:'1'},{buyer:'2147483646'},{qty:'3'}])
    assert.equal((await add(fields)).status,400);
  for(const fields of [{token:'bad'},{kind:'breeder'}])assert.equal((await add(fields)).status,403);
  assert.equal((await add({id:'12'})).status,409);
  snapshot.stale=true;
  assert.equal((await add()).status,409);
  snapshot.stale=false;
  p.linked=false;
  assert.equal((await add()).status,409);
  p.linked=true;
  const unit=p.owner;
  p.owner=0;
  assert.equal((await add()).status,409);
  p.owner=unit;
  assert.equal(size(session,'owner'),0);
  assert.equal((await add()).location,'/cart');
  await add();
  assert.equal(size(session,'owner'),2);
  const {body}=await go('/cart');
  assert.match(body,/Корм &lt;test&gt;/);
  assert.match(body,/3 кг · Арт. P-11/);
  assert.match(body,/1\s250,99 ₽/);
  assert.match(body,/2\s501,98 ₽/);
  assert.doesNotMatch(body,/<test>|<script|https?:\/\//);
  assert.equal((await go('/cart',{action:'save',id:'11',qty:'1000'})).status,422);
  await go('/cart',{action:'save',id:'11',qty:'3'});
  assert.equal(size(session,'owner'),3);
  assert.equal(size(session,'breeder'),0);
  ctx.kind='breeder';
  assert.equal((await go('/cart')).status,403);
  assert.equal((await add({kind:'owner'})).status,403);
  const breeder=fixture('breeder');
  assert.match((await breeder.go('/cart')).body,/Корзина пуста/);
  await breeder.add();
  assert.match((await breeder.go('/cart')).body,/1\s034,25 ₽/);
  await breeder.go('/cart',{action:'remove',id:'11'});
  assert.equal(size(breeder.session),0);
  assert.equal(size(session),3);
  for(const role of ['breeder','owner','admin','applicant','manager','both']){
    ctx.role=role;
    assert.equal((await go('/cart')).status,403);
  }
});

test('Только без доступа к оформлению сохраняется черновик с предупреждением',async()=>{
  for(const kind of ['owner','breeder'])for(const working of [true,false]){
    const {ctx,add,go}=fixture(kind);
    if(working)Object.assign(ctx,{orders:{},orderAccess:{}});
    await add();
    const {body,status}=await go('/checkout');
    assert.equal(status,200);
    assert.doesNotMatch(body,/пробный заказ|на стенде|теневой режим/i);
    if(working){
      assert.match(body,/>Оформить заказ<\/button>/);
      assert.doesNotMatch(body,/черновик|не передаётся в обработку/i);
    }else{
      assert.match(body,/>Сохранить черновик<\/button>/);
      assert.match(body,/Заказ не передаётся в обработку\. Оплаты и резерва не будет\./);
      assert.doesNotMatch(body,/>Оформить заказ<\/button>/);
    }
  }
});

test('Адрес из профиля подставляется один раз и не затирает правки при ошибке',async()=>{
  const {go,session,add,review}=fixture();
  session.personal={city:'Казань',street:'Тестовая, 5'};
  await add();
  const first=await go('/checkout');
  assert.match(first.body,/name="city"[^>]*value="Казань"/);
  assert.match(first.body,/name="street"[^>]*value="Тестовая, 5"/);
  const invalid=await go('/checkout',{...await review(),method:'delivery',city:'Пермь',street:''});
  assert.equal(invalid.status,422);
  assert.match(invalid.body,/name="city"[^>]*value="Пермь"/);
  assert.doesNotMatch(invalid.body,/Тестовая, 5/);
  assert.equal(session.personal.street,'Тестовая, 5');
});

test('Повторная проверка состава, цены и пункта до оформления, отдельная история профилей',async()=>{
  const {go,ctx,add,p,session,review,purchases,point}=fixture();
  await add();
  const submit=await review();
  for(const extras of [{manual_11:'10'},{price:'10'},{user_id:'7'},{qty_11:'999'},{buyer:'7'}])
    assert.equal((await go('/checkout',{...submit,...extras})).status,400);
  p.owner++;
  assert.equal((await go('/checkout',submit)).status,409);
  const changed=(await go('/cart')).body;
  assert.match(changed,/Цена изменилась/);
  const accept=body=>({action:'accept',review:body.match(/name="review" value="([^"]+)"/)[1]});
  assert.equal((await go('/cart',{action:'accept'})).status,409);
  p.owner++;
  assert.equal((await go('/cart',accept(changed))).status,409);
  assert.equal((await go('/cart',accept((await go('/cart')).body))).status,303);
  assert.equal((await go('/checkout',submit)).status,409);
  const submit2=await review();
  p.pack='5 кг';
  assert.equal((await go('/checkout',submit2)).status,409);
  p.pack='3 кг';
  point.address='Другая, 4';
  assert.equal((await go('/checkout',submit2)).status,409);
  assert.equal(purchases.length,0);
  const fresh=await review();
  const [first,second]=await Promise.all([go('/checkout',fresh),go('/checkout',fresh)]);
  assert.equal(first.location,'/purchases');
  assert.equal(second.status,409);
  assert.equal((await go('/checkout',fresh)).status,409);
  assert.equal(purchases.length,1);
  assert.equal(purchases[0].customer,true);
  assert.equal(purchases[0].buyer.id,2147483645);
  assert.equal(purchases[0].expectedCents,p.owner);
  assert.equal(purchases[0].pickup.address,point.address);
  assert.equal(size(session,'owner'),0);
  const history=(await go('/purchases')).body;
  assert.match(history,/Черновик заказа № 1/);
  assert.match(history,/Тестовый пункт/);
  assert.doesNotMatch(history,/2147483645|70000000002|onec_/);
  ctx.kind='breeder';
  assert.equal((await go('/purchases')).status,403);
  assert.doesNotMatch((await fixture('breeder').go('/purchases')).body,/Черновик заказа № 1/);
  ctx.kind='owner';
  assert.equal(last(session).total,p.owner);
  assert.ok(!JSON.stringify(last(session)).includes('identity'));
  assert.equal((await go('/purchases')).body,history);
  ctx.current=()=>false;
  assert.equal((await go('/purchases')).status,403);
});

test('Недоступные данные, смена профиля в ходе проверки и ошибки расчёта не очищают корзину',async()=>{
  const {go,ctx,add,review,purchases,session}=fixture();
  await add();
  const f=await review();
  assert.equal((await go('/checkout',{...f,method:'delivery',city:'Москва'})).status,422);
  assert.equal((await go('/checkout',{...f,payment:'credit'})).status,422);
  const options=ctx.desk.options;
  ctx.desk.options=async()=>{session.role='breeder';return options()};
  assert.equal((await go('/checkout',f)).status,403);
  assert.equal(purchases.length,0);
  session.role='owner';
  ctx.desk.options=options;
  ctx.checkout.place=async()=>({problem:'Недоступно'});
  assert.equal((await go('/checkout',f)).status,409);
  ctx.checkout.place=async()=>({order:{total:1034.25,items:[]}});
  assert.equal((await go('/checkout',f)).status,409);
  ctx.checkout.place=async()=>{throw Error('hidden')};
  const failed=await go('/checkout',f);
  assert.equal(failed.status,503);
  assert.doesNotMatch(failed.body,/Error: hidden/);
  assert.equal(size(session,'owner'),1);
  ctx.desk.options=async()=>{await add();return options()};
  assert.equal((await go('/checkout')).location,'/cart');
  assert.equal(size(session,'owner'),2);
  assert.equal((await go('/checkout',f)).status,409);
});

test('Настоящий изолированный V2 рассчитывает покупку владельца и заводчика, самовывоз и доставку',async t=>{
  const cases={owner:fixture(),breeder:fixture('breeder')};
  const worker=checkout();
  t.after(()=>worker.close());
  for(const [kind,delivery] of [['owner',false],['breeder',true],['breeder',false],['owner',true]]){
    const {ctx,go,add,review,session}=cases[kind];
    ctx.checkout=worker;
    await add();
    if(kind==='breeder')await add();
    const submit=await review();
    if(delivery)Object.assign(submit,{method:'delivery',city:'Москва',street:'Тестовая, 3',payment:'online'});
    const response=await go('/checkout',submit);
    assert.equal(response.location,'/purchases',response.body?.match(/role="alert">([^<]*)/)?.[1]);
    assert.equal(size(session,kind),0);
    const history=(await go('/purchases')).body;
    assert.match(history,delivery?/Курьером · Москва/:/Самовывоз · Тестовый пункт/);
    assert.match(history,kind==='owner'?/1\s034,25 ₽/:/2\s068,5 ₽/);
  }
  for(const {go} of Object.values(cases))assert.match((await go('/purchases')).body,/Черновик заказа № 2/);
});

async function repeatForm(go){
  const list=(await go('/purchases')).body;
  assert.match(list,/href="\/purchases\?order=t1#repeat"/);
  assert.doesNotMatch(list,/value="repeat"/);
  const history=(await go('/purchases',null,'t1')).body;
  const key=history.match(/name="key" value="([^"]+)"/)?.[1];
  assert.ok(key);
  assert.match(history,/<button\b(?=[^>]*\sname="action")(?=[^>]*\svalue="repeat")[^>]*>Повторить заказ<\/button>/);
  return {action:'repeat',id:'1',key};
}

test('Нулевой остаток разрешает оформление под обеспечение. Повтор учитывает новый остаток и цену',async()=>{
  const {ctx,go,add,review,point,p,session,purchases}=fixture();
  point.point='Варшавка';
  ctx.availability={stocks:new Map([[11,{Варшавка:0,СПБ:0,Краснодар:0}]])};
  await add();
  await add();
  const backorder=/Под обеспечение · 2 из 2 шт\./;
  assert.match((await go('/cart')).body,backorder);
  assert.match((await go('/checkout')).body,backorder);
  assert.equal((await go('/checkout',await review())).location,'/purchases');
  const repeat=await repeatForm(go);
  ctx.availability.stocks.set(11,{Варшавка:3,СПБ:4,Краснодар:5});
  p.owner=62025;
  const history=(await go('/purchases',null,'t1')).body;
  assert.match(history,backorder);
  assert.doesNotMatch(history,/onec_|identity|name="redeem"|name="offer"|Списать баллы/);
  assert.equal((await go('/cart',repeat)).location,'/cart');
  const cart=(await go('/cart')).body;
  assert.match(cart,/Цены изменились/);
  assert.match(cart,/620,25 ₽/);
  assert.doesNotMatch(cart,/Под обеспечение|1\s034,25 ₽/);
  assert.equal((await go('/cart',repeat)).status,409);
  assert.equal(size(session,'owner'),2);
  assert.equal(purchases.length,1);
  assert.equal((await go('/checkout',await review())).location,'/purchases');
  assert.equal(purchases[1].expectedCents,124050);
});

test('При исчезновении цены повтор берёт ту же упаковку без прошлой суммы у обеих ролей',async()=>{
  for(const kind of ['breeder','owner']){
    const {ctx,go,add,review,session,row}=fixture(kind);
    await add();
    assert.equal((await go('/checkout',await review())).location,'/purchases');
    const repeat=await repeatForm(go);
    const replacement={...row,id:12,sku:'P-12',onec_pack:randomUUID()};
    ctx.snapshot=build({readOnly:true,source:'fixture',expected:1,rows:[replacement],
      excluded:[{...row,unpriced:true,cents:null}]},'fixture',Date.now());
    assert.equal((await go('/cart',repeat)).location,'/cart');
    const cart=(await go('/cart')).body;
    assert.equal(session.shop.lines.get(11).unit,null);
    assert.match(cart,/Цену уточнит менеджер/);
    assert.doesNotMatch(cart,/1\s034,25 ₽/);
    assert.match(cart,/href="\/checkout"/);
    const quote=await review();
    assert.equal((await go('/checkout',quote)).location,'/purchases');
    assert.equal(session.shop.history[0].items[0].unit,null);
  }
});

test('Недостающие упаковки считаются по складу самовывоза. Отсутствие данных не означает ноль',async()=>{
  const {ctx,go,add,review,point}=fixture();
  point.point='Варшавка';
  ctx.availability={stocks:new Map([[11,{Варшавка:1,СПБ:0,Краснодар:3}]])};
  await add();await add();await add();
  for(const route of ['/cart','/checkout']){
    const {body}=await go(route);
    assert.match(body,/Москва · 1 шт\. · Под обеспечение · 2 из 3 шт\./);
    assert.match(body,/Санкт-Петербург · 0 шт\. · Под обеспечение · 3 из 3 шт\./);
    assert.doesNotMatch(body,/Краснодар [^<]*Под обеспечение/);
  }
  assert.equal((await go('/checkout',await review())).location,'/purchases');
  let history=(await go('/purchases',null,'t1')).body;
  assert.match(history,/Под обеспечение · 2 из 3 шт\./);
  assert.doesNotMatch(history,/Под обеспечение · 3 из 3/);
  ctx.availability.stocks.set(11,{Варшавка:-1,СПБ:'0'});
  await add();
  for(const route of ['/cart','/checkout']){
    const {body}=await go(route);
    assert.match(body,/Наличие уточняется/);
    assert.doesNotMatch(body,/Под обеспечение/);
  }
  await go('/checkout',await review());
  history=(await go('/purchases',null,'t2')).body;
  assert.match(history,/Наличие уточняется/);
  assert.doesNotMatch(history,/Под обеспечение/);
});

test('Повтор покупки не переносит состав между профилями, не подменяет фасовку и не удваивает корзину',async()=>{
  const {ctx,go,add,review,p,session,snapshot,purchases}=fixture();
  await add();
  await go('/checkout',await review());
  const repeat=await repeatForm(go);
  for(const fields of [{qty:'3'},{manual_11:'1'},{price:'100'},{identity:'foreign'}])
    assert.equal((await go('/cart',{...repeat,...fields})).status,400);
  assert.equal((await go('/cart',{...repeat,token:'wrong'})).status,403);
  const breeder=fixture('breeder');
  await breeder.add();
  await breeder.go('/checkout',await breeder.review());
  assert.equal((await breeder.go('/cart',repeat)).status,409);
  assert.equal(size(breeder.session),0);
  snapshot.stale=true;
  assert.equal((await go('/cart',repeat)).status,503);
  snapshot.stale=false;
  for(const [k,v] of Object.entries({sku:'P-22',pack:'10 кг',owner:0,linked:false})){
    const original=p[k];p[k]=v;
    assert.equal((await go('/cart',repeat)).status,409);
    p[k]=original;
  }
  const raw=require('../catalog.cts').forCheckout(snapshot)[0],original=raw.unit;
  raw.unit=randomUUID();
  assert.equal((await go('/cart',repeat)).status,409);
  raw.unit=original;
  assert.equal(size(session,'owner'),0);
  await add();await add();
  const old=await review();
  assert.equal((await go('/cart',repeat)).location,'/cart');
  assert.equal(size(session,'owner'),2);
  assert.equal((await go('/checkout',old)).status,409);
  assert.equal(purchases.length,1);
  assert.equal(breeder.purchases.length,1);
  assert.ok(!(await go('/purchases')).body.includes(original));
  assert.ok(!(await go('/cart')).body.includes(original));
});

test('При частичном повторе в корзине остаются доступные фасовки с предупреждением о пропущенной',async()=>{
  const {ctx,go,add,session,review}=fixture();
  const rows=[11,12].map(id=>({id,sku:'P-'+id,name:'Корм',brand:'Тест',pack:id===11?'2 кг':'6 кг',
    cents:id*100,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}));
  const load=rows=>build({source:'fixture',readOnly:true,rows,expected:rows.length},'fixture',Date.now());
  ctx.snapshot=load(rows);
  ctx.checkout.place=async input=>({order:{total:input.expectedCents/100,
    items:rows.map(({id,sku,pack,cents})=>({id,sku,pack,qty:+input.fields['qty_'+id],unit:cents}))}});
  await add();await add({id:'12'});
  assert.equal((await go('/checkout',await review())).location,'/purchases');
  const repeat=await repeatForm(go);
  ctx.snapshot=load(rows.slice(0,1));
  assert.equal((await go('/cart',repeat)).location,'/cart');
  assert.equal(size(session,'owner'),1);
  const notice=(await go('/cart')).body;
  assert.match(notice,/1 из 2/);
  assert.match(notice,/Не добавлены · P-12/);
  const cart=(await go('/cart')).body;
  assert.match(cart,/Арт. P-11/);
  assert.doesNotMatch(cart,/P-12|6 кг|Не добавлены/);
});

test('Изменение количества возвращает к выдаче только своего каталога и не меняет роль',async()=>{
  for(const role of ['breeder','owner']){
    const {go,session,add}=fixture(role);
    const results='kind='+role+'&q=P-11&page=1&view=list';
    const other=role==='breeder'?'owner':'breeder';
    for(const bad of ['//example.org','kind='+other,results+'&kind='+other,results+'&token=bad',results+'&next=/roles']){
      assert.equal((await add({results:bad})).status,400);
      assert.equal(size(session),0);
    }
    assert.equal((await add({results})).location,'/catalog?'+results+'#product-11');
    const step=(qty,action)=>go('/cart',{id:'11',results,qty,action});
    assert.equal((await step('1','more')).status,303);
    assert.equal((await step('1','more')).status,409);
    assert.equal(size(session),2);
    assert.equal((await step('2','less')).status,303);
    assert.equal((await step('1','less')).status,303);
    assert.equal(size(session),0);
    assert.equal(session.role,role);
  }
});

test('Восстановление из пустой корзины проверяет товар, цену и отменяет прежнее оформление',async()=>{
  for(const role of ['owner','breeder']){
    const {go,p,session,add,review,purchases}=byCity(role);
    await add();await add();await add();
    const old=await review();
    await go('/cart',{action:'save',id:'11',qty:'0',expected:'3'});
    const empty=(await go('/cart')).body;
    assert.match(empty,/Удалено · 3 упаковки/);
    assert.match(empty,/Корм &lt;test&gt; · 3 кг · Арт. P-11/);
    assert.match(empty,/Корзина пуста/);
    const undo={action:'undo',id:'11',key:empty.match(/name="key" value="([^"]+)"/)[1]};
    p.pack='5 кг';
    assert.equal((await go('/cart',undo)).status,409);
    assert.equal(size(session),0);
    p.pack='3 кг';
    p[role]+=100;
    assert.equal((await go('/cart',undo)).location,'/cart');
    assert.equal(size(session),3);
    const result=(await go('/cart')).body;
    assert.doesNotMatch(result,/value="undo"/);
    assert.match(result,/Санкт-Петербург · 1 шт\. · Под обеспечение · 2 из 3 шт\./);
    assert.match(result,/Принять новые цены/);
    assert.equal((await go('/cart',{action:'accept',review:result.match(/name="review" value="([^"]+)"/)[1]})).status,303);
    assert.equal((await go('/checkout',old)).status,409);
    assert.equal(purchases.length,0);
    await go('/cart',{action:'save',id:'11',qty:'1'});
    await go('/cart',{action:'less',id:'11',qty:'1'});
    assert.match((await go('/cart')).body,/value="undo"/);
    assert.equal(size(session),0);
  }
});

for(const role of ['breeder','owner'])test('Сервер проверяет размер шоубокса и сохраняет только штуки · '+role,async()=>{
  const {go,add,p,session,review,purchases}=fixture(role);
  assert.equal((await add({box:'28'})).status,409);
  p.boxSize=28;
  for(const box of ['0','1','029','-2','2.8','', '29']){
    assert.equal((await add({box})).status,409);
    assert.equal(session.shop.lines.size,0);
  }
  assert.equal((await add({box:'28'})).status,303);
  const move=(action,qty,box='28')=>go('/cart',{id:'11',action,box,qty:String(qty)});
  assert.equal((await move('more',28)).status,303);
  assert.equal((await move('more',28)).status,409);
  assert.equal((await move('more',56,'20')).status,409);
  assert.equal((await move('save',56)).status,400);
  for(let i=0;i<3;i++)assert.equal((await add()).status,303);
  const line=session.shop.lines.get(11);
  assert.equal(line.qty,59);
  assert.equal(line.boxSize,undefined);
  line.qty=990;
  assert.equal((await move('more',990)).status,422);
  assert.equal(line.qty,990);
  line.qty=3;
  assert.equal((await move('less',3)).status,422);
  assert.equal(line.qty,3);
  await move('more',3);
  await move('more',31);
  assert.equal((await go('/checkout',await review())).location,'/purchases');
  assert.equal(+purchases[0].fields.qty_11,59);
  assert.equal(purchases[0].expectedCents,p[role]*59);
  assert.equal(purchases[0].fields.box,undefined);
});

test('Почта покупателя сохраняется только после оформления, не попадает в заказ и не меняет адрес другого получателя',async()=>{
  const {ctx,go,purchases,add,review}=fixture();
  const changes=[];
  ctx.notification={get:()=>'old@example.invalid',revision:()=>'first',set:(email,revision)=>changes.push({email,revision})};
  ctx.rememberAddress=()=>changes.push('wrong address');
  await add();
  const form=await review();
  const invalid=await go('/checkout',{...form,email:'missing-domain'});
  assert.equal(invalid.status,422);
  assert.match(invalid.body,/missing-domain/);
  assert.equal(purchases.length,0);
  const rejected=await go('/checkout',{...form,method:'delivery',city:'',email:'wrong@example.invalid'});
  assert.equal(rejected.status,422);
  assert.deepEqual(changes,[]);
  const other={...form,method:'delivery',city:'Москва',street:'Тестовая, 1',who:'other',
    r_name:'Получатель',r_phone:'+79990000101',email:' Customer@Example.Invalid '};
  const place=ctx.checkout.place;
  ctx.checkout.place=async input=>{
    const result=await place(input);
    result.order.details={recipientOther:true,recipientPhone:input.fields.recipientPhone};
    return result;
  };
  assert.equal((await go('/checkout',other)).status,303);
  assert.deepEqual(changes,[{email:'customer@example.invalid',revision:'first'}]);
  assert.doesNotMatch(JSON.stringify(purchases),/example\.invalid/i);
  assert.doesNotMatch((await go('/purchases')).body,/example\.invalid/i);
});

test('Переносы строк в комментарии адреса учитываются как один символ, остальные поля однострочные',()=>{
  const {read}=require('../shopAddresses.mts');
  const home={city:'Москва',street:'Тестовая, 1'};
  const text='я'.repeat(298);
  assert.equal(read({...home,note:text+'\r\nБ'}).note,text+'\nБ');
  assert.equal(read({...home,note:text+'\r\nБВ'}),null);
  for(const note of ['а\n<б>','а\tб','а\0б'])assert.equal(read({...home,note}),null);
  for(const key of ['label','city','street','flat','entrance','floor','intercom'])
    assert.equal(read({...home,[key]:'а\nб'}),null,key);
});

test('При оформлении адрес выбирается из личной книги, изменения записываются только с успешным заказом',async()=>{
  const book=require('../shopAddresses.mts');
  const {go,ctx,session,add,review,purchases}=fixture();
  const personal=session.personal={};
  const home={city:'Москва',street:'Тестовая, 1',flat:'1',intercom:'22'};
  book.seed(personal,[{...home,label:'Дом'},{...home,flat:'2',label:'Дача'}]);
  const [first,second]=personal.addresses;
  ctx.rememberAddress=(...args)=>book.remember(personal,...args);
  await add();
  const form={...await review(),method:'delivery',addressVersion:personal.addressVersion,addr:first.id};
  const wrong={...form,addr:randomUUID(),addr_edit:'1',...home};
  assert.equal((await go('/checkout',wrong)).status,409);
  const edit={...form,addr_edit:'1',...home,addr_label:'Новый дом',addr_note:'Со двора',intercom:'33'};
  assert.equal((await go('/checkout',{...edit,flat:second.flat})).status,422);
  assert.equal((await go('/checkout',{...edit,addr_note:'я'.repeat(301)})).status,422);
  assert.equal(purchases.length,0);
  const place=ctx.checkout.place;
  ctx.checkout.place=async()=>({problem:'Проверьте заказ.'});
  assert.equal((await go('/checkout',edit)).status,409);
  assert.equal(personal.addressVersion,form.addressVersion);
  ctx.checkout.place=place;
  assert.equal((await go('/checkout',edit)).status,303);
  assert.equal(personal.addresses.length,2);
  assert.deepEqual(personal.addresses[0],{...first,intercom:'33',label:'Новый дом',note:'Со двора'});
  await add();
  const saved={...form,...await review(),method:'delivery',addressVersion:personal.addressVersion};
  assert.equal((await go('/checkout',{...saved,street:'Не из книги',intercom:'00'})).status,303);
  assert.equal(purchases.at(-1).fields.street,home.street);
  assert.equal(purchases.at(-1).fields.intercom,'33');
  assert.equal(personal.addressVersion,saved.addressVersion);
  await add();
  const old={...edit,...await review(),method:'delivery',addressVersion:personal.addressVersion};
  book.update(personal,{action:'address-delete',id:first.id,addressVersion:old.addressVersion});
  const stale=await go('/checkout',old);
  assert.equal(stale.status,409);
  assert.doesNotMatch(stale.body,/Новый дом|Со двора/);
  assert.ok(stale.body.includes('name="addressVersion" value="'+personal.addressVersion+'"'));
  assert.equal((await go('/checkout',{...saved,key:old.key,addr:second.id,addressVersion:personal.addressVersion})).status,303);
  assert.deepEqual(personal.addresses,[second]);
});

test('Старая вкладка оформления не восстанавливает удалённый из кабинета адрес',()=>{
  const book=require('../shopAddresses.mts'),personal={};
  const home={city:'Москва',street:'Тестовая, 1',flat:'101',intercom:'123'};
  book.seed(personal,[home]);
  const addressVersion=personal.addressVersion;
  const next=book.update(personal,{id:personal.addresses[0].id,addressVersion,action:'address-delete'});
  assert.ok(next.to);
  assert.equal(book.remember(personal,addressVersion,home),false);
  book.seed(personal,[home]);
  assert.deepEqual(personal.addresses,[]);
});

test('Возврат удалённого товара ограничен по времени и не переносится при повторном открытии',async()=>{
  const {go,add,session}=fixture();
  await add();
  await go('/cart',{action:'remove',id:'11'});
  const item=session.shop.undo.removed.get(11);
  assert.match((await go('/cart')).body,/Можно вернуть до \d\d:\d\d МСК/);
  item.until=Date.now()-100;
  assert.doesNotMatch((await go('/cart')).body,/Можно вернуть|value="undo"/);
  assert.equal((await go('/cart',{id:'11',key:item.key,action:'undo'})).status,409);
  assert.equal(size(session),0);
});

test('Подтверждение актуальной цены не позволяет подменить её в запросе из открытой карточки',async()=>{
  for(const seenPrice of ['', '1']){
    const {go,add,session,review,p}=fixture();
    assert.equal((await add({seenPrice:'1.10'})).status,400);
    assert.equal((await add({seenPrice})).status,303);
    assert.equal(session.shop.lines.get(11).unit,p[session.role]);
    assert.equal((await go('/checkout')).status,409);
    const {body}=await go('/cart');
    const key=body.match(/name="review" value="([^"]+)"/)[1];
    assert.match(body,/Принять новые цены/);
    assert.equal((await go('/cart',{action:'accept',review:key})).status,303);
    assert.equal((await go('/checkout',{...await review(),seenPrice})).status,400);
    assert.equal(session.shop.lines.get(11).unit,p[session.role]);
  }
});

// Each tab gets a separate form token but shares one encrypted cart. The
// ledger accepts a given checkout key only once, even after a lost response.
function durableCart(){
  const {create}=require('../savedCart.mts');
  const f=fixture(),{ctx,session,snapshot}=f;
  const profiles=new Map(),orders=new Map(),attempts=[];
  const identity={customerId:20,version:'v1'},key='cart/account';
  let attach=create(profiles);
  const restart=()=>{attach=create(profiles)};
  const fault={fail:false};
  const set=profiles.set.bind(profiles);
  profiles.set=(k,v)=>{
    if(fault.fail)throw Error('profile unavailable');
    return set(k,v);
  };
  ctx.orderAccess={identity};
  ctx.orders={async submit({key,record,current}){
    assert.ok(current());
    attempts.push(key);
    if(orders.has(key))assert.deepEqual(record,orders.get(key));
    else orders.set(key,record);
    return {path:'/v2/orders/'+key};
  }};
  function tab(shopper){
    const {ctx:c,session:profile}=shopper;
    Object.assign(c,{snapshot,checkout:ctx.checkout,orderAccess:ctx.orderAccess,orders:ctx.orders});
    Object.defineProperty(c,'storage',{enumerable:true,get:()=>attach({identity,profile,role:session.role},'account')});
    return shopper;
  }
  return {...tab(f),tab:()=>tab(fixture()),profiles,key,orders,attempts,restart,fault};
}

test('Сбой очистки после записи не превращается в ошибку оформления. Вторая вкладка видит пустую корзину',async()=>{
  const f=durableCart(),other=f.tab();
  await f.add();
  const first=await f.review(),second=await other.review();
  assert.notEqual(first.key,second.key);
  const revision=f.profiles.get(f.key).revision;
  f.fault.fail=true;
  const result=await f.go('/checkout',first);
  assert.equal(result.status,303);
  assert.equal(result.location,'/v2/orders/'+revision);
  assert.equal(size(f.session),0);
  assert.equal((await other.go('/checkout',second)).status,409);
  assert.equal(size(other.session),0);
  f.fault.fail=false;
  await f.go('/cart');
  assert.equal(f.profiles.get(f.key).lines.length,0);
  assert.deepEqual(f.attempts,[revision]);
  // A new add is an intentional new order, even for the same pack and qty.
  await f.add();
  const next=await f.go('/checkout',await f.review());
  assert.equal(next.status,303);
  assert.notEqual(next.location,result.location);
  assert.equal(f.orders.size,2);
});

test('После сбоя профиля и перезапуска повтор той же корзины возвращает прежний заказ',async()=>{
  const f=durableCart();
  await f.add();
  const first=await f.review();
  f.fault.fail=true;
  const accepted=await f.go('/checkout',first);
  f.restart();
  f.fault.fail=false;
  const restored=f.tab();
  const again=await restored.review();
  assert.notEqual(again.key,first.key);
  assert.equal((await restored.go('/checkout',first)).status,409);
  const retry=await restored.go('/checkout',again);
  assert.equal(accepted.status,303);
  assert.deepEqual(retry,accepted);
  assert.equal(f.orders.size,1);
  assert.equal(f.attempts.length,2);
  assert.equal(f.attempts[0],f.attempts[1]);
  assert.equal(f.profiles.get(f.key).lines.length,0);
});

test('Поздний ответ оформления не стирает более новую ревизию корзины',async()=>{
  const f=durableCart();
  await f.add();
  const submit=f.ctx.orders.submit;
  f.ctx.orders.submit=async input=>{
    const result=await submit(input),cart=f.profiles.get(f.key);
    f.profiles.set(f.key,{...cart,revision:randomUUID(),lines:cart.lines.map(row=>({...row,qty:3}))});
    return result;
  };
  assert.equal((await f.go('/checkout',await f.review())).status,303);
  await f.go('/cart');
  assert.equal(size(f.session),3);
  assert.equal(f.orders.size,1);
});

test('Стабильный ключ корзины не заменяет актуальную форму и проверку версии адреса',async()=>{
  const f=durableCart(),book=require('../shopAddresses.mts');
  const personal=f.session.personal={};
  book.seed(personal,[{city:'Москва',street:'Тестовая, 1'}]);
  await f.add();
  const address=personal.addresses[0];
  const old={...await f.review(),method:'delivery',addressVersion:personal.addressVersion,addr:address.id};
  book.update(personal,{action:'address-delete',id:address.id,addressVersion:old.addressVersion});
  assert.equal((await f.go('/checkout',old)).status,409);
  assert.equal((await f.go('/checkout',{...old,key:f.profiles.get(f.key).revision})).status,409);
  assert.equal(f.orders.size,0);
  assert.equal(size(f.session),1);
});

test('Настройки и самовывоз в одном снимке. Новая проверка перед отправкой, сотрудники только менеджеру',async t=>{
  const {Client}=require('pg');
  const {ctx,review,add,go,purchases,session}=fixture();
  const location={point:'Варшавка',city:'Москва',address:'Улица Первая, 1',hours:'9–18',enabled:true};
  const cfg={pickup:true,pickup_locations:[location],courier:true,courier_price:200};
  let connections=0,settings=0,zones=0,staff=0;
  t.mock.method(Client.prototype,'connect',async()=>{connections++});
  t.mock.method(Client.prototype,'end',async()=>{});
  t.mock.method(Client.prototype,'query',async sql=>{
    if(sql.startsWith('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')||sql==='ROLLBACK')return {};
    if(sql.startsWith('SELECT current_setting'))return {rows:[{ro:'on',isolation:'repeatable read'}]};
    if(sql.includes('to_regclass'))return {rows:[{present:true}]};
    if(sql.includes('ut_managers')){staff++;return {rows:[{id:3,revision:2,name:'Сотрудник'}]}}
    if(sql.endsWith("key='checkout'")){settings++;return {rows:[{value:JSON.stringify(cfg)}]}}
    if(sql.endsWith("key='delivery_zones'")){zones++;return {rows:[]}}
    assert.fail(sql);
  });
  const counts=()=>[connections,settings,zones,staff];
  ctx.desk=require('../deskData.cts').createDesk({SHADOW_SOURCE_URL:'postgres://reader:example@127.0.0.1/test'});
  await add();
  const initial=await review();
  assert.deepEqual(counts(),[1,1,1,0]);
  assert.equal(session.shop.quote.validate,undefined);
  cfg.courier_price=300;
  const changed=await go('/checkout',{...initial,expected_delivery:'0'});
  assert.match(changed.body,/Условия доставки или оплаты изменились/);
  assert.deepEqual(counts(),[2,2,2,0]);
  const next=await review();
  location.address='Новый адрес';
  assert.match((await go('/checkout',{...next,expected_delivery:'0'})).body,/Пункт самовывоза изменился/);
  assert.deepEqual(counts(),[4,4,4,0]);
  assert.equal(purchases.length,0);
  const options=await require('../desk.cts').optionsFor(ctx.desk);
  assert.deepEqual(counts(),[5,5,5,1]);
  assert.equal(options.managers[0].value,'3:2');
  assert.equal(options.settings.courier_price,300);
  assert.equal(options.pickup[0].address,'Новый адрес');
  assert.equal(options.validate,undefined);
});
