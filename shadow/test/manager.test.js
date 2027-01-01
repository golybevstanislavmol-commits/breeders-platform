'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http.cts');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const {base}=require('../v2Checkout.cts');

test('V2 in shadow uses the manager checkout and stores a single encrypted trial outside the mirror',async t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const row={id:'42',order:{id:42,user_id:27,details:{method:'courier',addr:{city:'Москва',street:'ул. Тестовая, д. 12',flat:'8',intercom:'DOOR-SECRET'}},status:'delivered',total:'3000'},events:[],
    related:{buyer:{id:27,name:'Покупатель <пример>',phone:'+79000000001',city:'Москва'}}};
  store.page([row]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const before=store.get('42'),state=store.status();
  const pack=(id,sku,cents)=>({id,sku,cents,pack:'17 кг',name:'Корм',brand:'BOWL WOW',
    active:!!cents,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,priced:!!cents,unpriced:!cents});
  const report={source:'test',readOnly:true,expected:1,rows:[pack(1,'34200059',635400)],
    excluded:[pack(2,'34100028',0),pack(3,'DEL-401',0),{...pack(4,'REJECTED',0),linked:false}]};
  let snapshot=build(report,'test',Date.now());
  const legacyCheckout=require('./legacyCheckout').checkout();
  const server=web({store,legacyCheckout,training:false,catalog:()=>snapshot,status:()=>({...state,training:false}),
    access:{login:async(_p,pwd)=>pwd==='fixture'?{id:12}:null,current:async()=>true}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const visit=(path,body)=>fetch(origin+path,{redirect:'manual',headers:{origin,cookie},
    ...(body&&{method:'POST',body:new URLSearchParams(body)})});
  const path=base+'/create/27?from=42';
  const shortcuts=['/manager/orders/new','/admin/desk/new',base+'/create'];
  for(const shortcut of shortcuts)assert.equal((await visit(shortcut)).status,403);
  assert.equal((await visit(path)).status,403);
  const signin=await (await visit(base)).text();
  assert.match(signin,/Вход в ЛигаЛап/);
  assert.match(signin,/Телефон или логин/);
  assert.match(signin,/name="catalog" value="manager"/);
  const login=await visit('/login',{password:'fixture',catalog:'manager'});
  assert.equal(login.headers.get('location'),base);
  cookie=login.headers.get('set-cookie').split(';')[0];
  for(const url of ['/','/catalog?kind=breeder','/catalog?kind=owner&id=1','/cjm','/orders/42']){
    const page=await (await visit(url)).text();
    assert.match(page,/<a [^>]*href="\/manager\/v2-orders"[^>]*>(?:(?!<\/a>)[\s\S])*?Создать(?: заказ)?<\/a>/);
  }
  const picker=await (await visit(base)).text();
  assert.match(picker,/<h1>Создать заказ<\/h1>/);
  assert.match(picker,/Найти клиента/);
  assert.doesNotMatch(picker,/data-checkout|name="addProduct"/);
  assert.ok(picker.includes(path));
  const token=picker.match(/name="token" value="([^"]+)"/)[1];
  for(const shortcut of shortcuts){
    const response=await visit(shortcut+'?subject=u31&repeat=9&from=15');
    assert.equal(response.status,303);
    assert.equal(response.headers.get('location'),base);
    assert.equal((await visit(shortcut,{token})).status,404);
  }
  for(const q of ['Покупатель','8 (900) 000-00-01','42']){
    const results=await (await visit('/search',{manager:'1',token,q})).text();
    assert.match(results,/Найдено · 1/);
    assert.ok(results.includes(path));
    assert.match(results,/href="\/manager\/v2-orders">Сбросить/);
    assert.doesNotMatch(results,/href="[^"]*(?:Покупатель|9000000001)/);
  }
  assert.equal((await visit('/search',{manager:'1',q:'42'})).status,403);
  assert.equal((await visit(base+'/create/28?from=42')).status,403);
  assert.equal((await visit(path,{action:'submit'})).status,403);
  const first=await visit(path);
  assert.equal(first.status,200);
  assert.equal(first.headers.get('referrer-policy'),'same-origin');
  const form=await first.text();
  assert.match(form,/data-checkout/);
  assert.match(form,/Покупатель &lt;пример&gt;/);
  assert.match(form,/34100028[^<]*Без цены/);
  assert.match(form,/id="df-picker-open"/);
  assert.match(form,/id="df-full-address"/);
  assert.match(form,/data-desk-address=.*Тестовая/);
  assert.doesNotMatch(form,/DEL-401|REJECTED|DOOR-SECRET|onec_ref|name="saveRecipient"/);
  assert.match(first.headers.get('content-security-policy'),/connect-src 'self'/);
  assert.match(form,/name="recipientPhone" type="tel"/);
  for(const asset of ['/deskPhone.js','/deskAddress.js','/v2Address.js','/v2DeskPicker.js','/v2Ord.css','/deskPrice.js','/deliveryCheckout.js','/deskForm.css']){
    assert.ok(form.includes(asset));
    assert.equal((await visit(asset)).status,200);
  }
  const hints=base+'/addresses/suggest';
  assert.equal((await visit(hints,{city:'Моск'})).status,403);
  assert.equal((await visit(hints,{token,city:'Моск',uid:'27'})).status,422);
  assert.equal((await visit(hints,{token,city:'М'.repeat(121)})).status,422);
  const cities=await (await visit(hints,{token,city:'Моск'})).json();
  assert.equal(cities.choices[0].city,'Москва');
  const address=await (await visit(hints,{token,city:'Москва',street:'ул. Новая, 6, кв. 942, домофон 984'})).json();
  assert.equal(address.complete,true);
  assert.doesNotMatch(JSON.stringify(address),/984|942|Тестовая/);
  const hidden=s=>Object.fromEntries([...s.matchAll(/<input type="hidden" name="(attempt|token)" value="([^"]+)"/g)].map(m=>m.slice(1)));
  const fields={method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem:'0'};
  const body={...hidden(form),...fields,action:'recalc',addProduct:'2',addPrice:'8017'};
  assert.equal((await visit(path,{...body,addPrice:'0'})).status,422);
  assert.equal((await visit(path,{...body,addProduct:'1'})).status,422);
  const quote=await visit(path,body);
  assert.equal(quote.status,200);
  const summary=await quote.text();
  assert.match(summary,/Ручная цена/);
  assert.match(summary,/8\s017 ₽/);
  const other={...fields,...hidden(summary),qty_2:'1',manual_2:'8017,00',recipient:'other',recipientName:'Получатель'};
  const recalc=async recipientPhone=>{
    const r=await visit(path,{...other,action:'recalc',recipientPhone});
    assert.equal(r.status,200);
    const html=await r.text();
    assert.match(html,/src="\/deskPhone.js\?v=\d+"/);
    return html.match(/name="recipientPhone"[^>]*value="([^"]*)"/)[1];
  };
  assert.equal(await recalc('+7 (900) 123-45-6'),'+7 (900) 123-45-6');
  assert.equal(await recalc('8 (900) 123‑45‑67'),'+79001234567');
  assert.equal(await recalc('+375 29 000-00-03'),'+375290000003');
  for(const action of ['submit','confirm']){
    for(const recipientPhone of ['+7 (900) 123-45-6','8 (900) 123-45-6','+790012345678','890012345678']){
      const rejected=await visit(path,{...other,action,recipientPhone});
      assert.equal(rejected.status,422);
      assert.match(await rejected.text(),/телефон получателя/);
    }
  }
  assert.equal(store.trials().length,0);
  const input={...other,action:'submit',recipientPhone:'8 (900) 123‑45‑67'};
  const url=path+'&attempt='+input.attempt;
  const saved=await visit(url,input);
  assert.equal(saved.status,303);
  const receipt=saved.headers.get('location');
  assert.equal((await visit(url,input)).headers.get('location'),receipt);
  const page=await (await visit(receipt)).text();
  assert.match(page,/Черновик заказа сохранён/);
  assert.match(page,/Заказ не передан в обработку\./);
  assert.doesNotMatch(page,/тенев|пробны|Подтверждён|· Создан|Заказ сохранится как черновик/i);
  assert.match(page,/34100028/);
  assert.match(page,/Итого · 8\s017 ₽/);
  assert.equal(store.trials().length,1);
  const [order]=store.trials();
  assert.equal(order.details.recipientPhone,'+79001234567');
  assert.equal(order.items[0].base_price,0);
  assert.equal(order.items[0].manual,true);
  assert.equal(order.total,8017);
  assert.deepEqual(store.get('42'),before);
  assert.deepEqual(store.status(),state);
  assert.equal(report.excluded[0].cents,0);
  snapshot={...snapshot,stale:true};
  assert.equal((await visit(path)).status,503);
});

test('A buyer delivery hint never reuses pickup, third-party or cancelled addresses',()=>{
  const {buyerOf,priorAddresses}=require('../v2Checkout.cts');
  const details={method:'delivery',recipientOther:false,city:'Москва',street:'Мира, 8',flat:'72'};
  const source={id:'5',order:{user_id:27,status:'delivered',details},
    related:{buyer:{id:27,name:'Клиент',phone:'+79000000001'}}};
  const buyer=buyerOf(source);
  assert.equal(priorAddresses(source,buyer)[0].street,details.street);
  assert.deepEqual(priorAddresses(source,{...buyer,id:18}),[]);
  for(const change of [{method:'pickup'},{recipientOther:true},{recipientPhone:'+79000000002'}]){
    assert.deepEqual(priorAddresses({...source,order:{...source.order,details:{...details,...change}}},buyer),[]);
  }
  assert.deepEqual(priorAddresses({...source,order:{...source.order,status:'cancelled'}},buyer),[]);
});
