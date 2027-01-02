'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http.cts');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const {base}=require('../v2Checkout.cts');

const warehouse='Варшавка',manager={id:7,revision:1,name:'Тестовый менеджер',value:'7:1'};
const lot={key:'1'.repeat(32),label:'Тестовая серия',packs:3,freeUnits:3};
const priced={id:1,sku:'34200059',qty:1,price:6354,seriesChoice:null};
const manual={id:2,sku:'34100028',qty:1,price:0,customPrice:'8017,25',seriesChoice:null};
const client='u27';
const newPath=base+'/new';
function mockDesk(){
  const checks=[];
  const stocks=new Map([[1,{[warehouse]:4}],[2,{[warehouse]:3}]]);
  return {
    checks,options:async()=>({pickup:[{point:'Варшавка',city:'Москва',address:'Пример, 42',hours:'10–19',note:''}],warehouses:[{id:warehouse,name:'Москва'}],managers:[manager]}),
    stocks:async()=>stocks,
    inventory:async({ids,store})=>store===warehouse&&String(ids)==='2'?
      {items:[{id:2,sku:manual.sku,store_stock:stocks.get(2),series:[lot],tracked:true}],stale:false}:null,
    async validate({order_manager,orderWarehouse,items}){
      checks.push({order_manager,orderWarehouse,items});
      if(order_manager!==manager.value||orderWarehouse!==warehouse)return {error:'Склад или менеджер изменился.'};
      if(items.some(p=>p.seriesChoice?.some(s=>s.key!==lot.key||s.packs>lot.packs)))return {error:'Серия недоступна.'};
      return {orderWarehouse,manager,items:items.map(({id,sku,qty,seriesChoice})=>({id,sku,qty,
        ...(seriesChoice&&{seriesChoice:seriesChoice.map(s=>({...s,label:lot.label}))})}))};
    }
  };
}

async function fixture(t,phone='+79000000001',active=false,orders){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const row={id:'42',events:[],order:{id:42,user_id:27,status:'delivered',total:'3000',items:[{product_id:1,sku:priced.sku,qty:2,price:3999},{product_id:2,sku:manual.sku,qty:1,price:8017}],
    details:{method:'courier',addr:{city:'Москва',street:'Тестовая, 1',flat:'8',intercom:'private-door'}}},
    related:{buyer:{id:27,name:'Тестовый покупатель',phone,city:'Москва',email:'private-email'}}};
  if(active){
    Object.assign(row.order,{status:'new',created_at:new Date().toISOString(),total:priced.price,onec_manager_id:manager.id,
      items:[{product_id:priced.id,name:'Корм',sku:priced.sku,qty:1,price:priced.price}],
      details:{method:'pickup',point:warehouse,payment:'qr_cash',orderWarehouse:warehouse,kind:'breeder',
        pickup_location:(await mockDesk().options()).pickup[0]}});
    Object.assign(row.related.buyer,{role:'breeder',epoch:1});
  }
  store.page([row]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const make=line=>({id:line.id,sku:line.sku,cents:line.price*100,pack:'17 кг',name:'Корм',brand:'BOWL WOW',
    active:!!line.price,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,
    priced:!!line.price,unpriced:!line.price});
  const report={source:'test',readOnly:true,expected:1,rows:[make(priced)],excluded:[make(manual)]};
  let snapshot=build(report,'test',Date.now());
  const desk=mockDesk();
  const before=store.get('42');
  const server=web({store,desk,catalog:()=>snapshot,status:()=>store.status(),training:false,
    ...(active&&{liveAccess:{isOwner:()=>true,login:async()=>null,current:async()=>false},
      orders:orders||{health:()=>({enabled:false,confirmed:false}),submit:()=>assert.fail('Не создавать заказ при изменении')}}),
    access:{login:async(_,secret)=>secret==='fixture'?{id:'7',epoch:'1'}:null,current:async()=>true}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{
    server.close();
    server.closeAllConnections();
    store.close();
  });
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function visit(path,body){
    assert.ok(typeof path==='string'&&path.startsWith('/')&&new URL(path,origin).origin===origin);
    return fetch(origin+path,{redirect:'manual',headers:{origin,cookie},
      ...(body&&{method:'POST',body:new URLSearchParams(body)})});
  }
  const hidden=(html,name)=>html.match(new RegExp('name="'+name+'" value="([^"]+)"'))?.[1];
  async function form(){
    const response=await visit(base);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('referrer-policy'),'same-origin');
    const html=await response.text();
    const key=hidden(html,'key'),token=hidden(html,'token');
    assert.ok(key&&token,'both the CSRF token and operation key must be in the form');
    return {html,key,token};
  }
  async function login(){
    const response=await visit('/login',{password:'fixture',catalog:'manager'});
    assert.equal(response.status,303);
    cookie=response.headers.get('set-cookie').split(';')[0];
    return form();
  }
  return {store,desk,before,form,visit,login,report,hidden,
    stale(){snapshot.stale=true;},
    reprice(){const changed={...report,rows:[{...report.rows[0],cents:111100}]};
      snapshot=build(changed,'test',Date.parse(snapshot.at)+1000);}
  };
}

const order=({token,key},lines=[priced])=>({token,key,revision:'shadow',subject:client,
  order_manager:manager.value,orderWarehouse:warehouse,method:'pickup',point:'0',payment:'qr_cash',
  who:'me',points:'0',expected_delivery:'0',lines:JSON.stringify(lines)});
const fresh=form=>({...order(form,[priced,manual]),subject:'new',kind:'breeder',name:'Новый покупатель',phone:'+79000000009',
  kennel_names:'Питомник; питомник; Другой'});
async function rejected(response){
  const text=await response.text();
  assert.ok([400,409].includes(response.status),response.status+' '+text.slice(0,120));
  const data=JSON.parse(text);
  assert.ok(data.error&&!data.url);
}
async function saved(response){
  const text=await response.text();
  assert.equal(response.status,200,text.slice(0,160));
  const {url,error}=JSON.parse(text);
  assert.ok(!error&&url?.startsWith(base+'/'));
  return url;
}

test('Вход открывает единый экран, поиск клиентов, адресов, товаров и серий работает внутри сессии',async t=>{
  const {login,visit,report}=await fixture(t);
  assert.equal((await visit(base+'/products?browse=1')).status,403);
  const direct=await visit(newPath);
  assert.equal(direct.status,200);
  const entry=await direct.text();
  assert.match(entry,/Заказ менеджера/);
  assert.match(entry,/name="catalog" value="manager"/);
  assert.doesNotMatch(entry,/df-client|df-address-list/);
  assert.equal((await visit(newPath,{})).status,403);
  const {html,token,key}=await login();
  for(const id of ['df-client','df-picker-open','df-product','df-filters','df-full-address','df-lots']){
    assert.ok(html.includes('id="'+id+'"'),id);
  }
  assert.match(html,/class="ll-head"/);
  assert.match(html,/<form\b[^>]* data-draft-only\b/);
  assert.match(html,/Заказ сохранится как черновик и не поступит в обработку\./);
  assert.match(html,/class="df-submit"[^>]*>Сохранить черновик</);
  assert.match(html,/Комментарии сохранятся в черновике\./);
  assert.doesNotMatch(html,/тенев|пробны|Без оплаты, резерва/i);
  assert.match(html,/href="\/manager\/v2-orders" aria-current="page"/);
  assert.doesNotMatch(html,/href="\/roles"/);
  for(const name of ['phone','r_phone']){
    assert.ok(html.match(/<input\b[^>]*>/g).some(tag=>tag.includes('type="tel"')&&tag.includes('name="'+name+'"')),name);
  }
  assert.doesNotMatch(html,/\/(?:checkoutAddress|deskPrice|deskBuyerLookup|v2Address|v2DeskPicker|v2Ord|v2Ship)\.(?:js|css)/);
  for(const asset of ['shadow-shell.css','deskTheme.css','deskTheme.js','deskPhone.js','deskLots.js','deskFilters.js','deskAddress.js','uiRuntime.js','deskForm.js']){
    assert.equal(html.split('/'+asset).length,2,asset+' подключается один раз');
    const response=await visit('/'+asset);
    assert.equal(response.status,200);
    const body=await response.text();
    assert.ok(body.length>100);
    if(asset==='deskTheme.js')assert.doesNotMatch(body,/matchMedia|innerWidth|screen\.width/);
    if(asset==='deskForm.js')assert.doesNotMatch(body,/deskOffers|deskPoints|\/app\/product\/|jsxDEV|__LL_V2__/);
  }
  assert.ok(html.indexOf('/uiRuntime.js')<html.indexOf('/deskForm.js'));
  assert.ok(html.indexOf('/uiRuntime.js')<html.indexOf('/deskFilters.js'));
  assert.ok(html.indexOf('/uiRuntime.js')<html.indexOf('/deskAddress.js'));
  assert.ok(html.indexOf('/deskForm.js')<html.indexOf('/deskTheme.js'));
  assert.equal(html.split('id="df-picker"').length,2);
  assert.equal(html.split('id="df-cart"').length,2);
  assert.equal((html.match(/<form\b[^>]* data-shadow\b/g)||[]).length,1);
  assert.doesNotMatch(html,/action="\/logout"|ll-who/);
  assert.ok(html.match(/<form\b[^>]* data-shadow\b[^>]*>[^]*?<\/form>/)?.[0].includes(token));
  assert.match(html,/name="orderWarehouse"/);
  assert.ok(html.indexOf('name="orderWarehouse"')<html.indexOf('id="df-picker-open"'),
    'Склад заказа выбирают до подбора товаров');
  assert.match(html,/name="order_manager"/);
  assert.match(html,/value="7:1"/);
  assert.doesNotMatch(html,/private-door|private-email|Тестовый покупатель/);
  const preset=await visit(base+'/create/27?from=42');
  assert.equal(preset.status,200);
  const presetHtml=await preset.text();
  assert.match(presetHtml,/Тестовый покупатель/);
  assert.doesNotMatch(presetHtml,/private-door|private-email/);
  assert.equal((await visit(base+'/create/28?from=42')).status,403);
  assert.equal((await visit(base+'/clients',{q:'42'})).status,403);
  assert.equal((await visit(base+'/addresses',{subject:client})).status,403);
  assert.equal((await visit(newPath,order({key,token:'wrong'}))).status,403);
  for(const [suffix,body] of [['',{q:'№ 42'}],['?info=phone',{phone:'8 (900) 000-00-01',search:'1'}]]){
    const found=await visit(base+'/clients'+suffix,{token,...body});
    assert.equal(found.status,200);
    const {items}=await found.json();
    assert.deepEqual(items.map(c=>c.subject),[client]);
    assert.equal(items[0].hasAddresses,true);
    assert.doesNotMatch(JSON.stringify(items),/Тестовая, 1|private-/);
  }
  const address=await (await visit(base+'/addresses',{token,subject:client})).json();
  assert.deepEqual(address.items.map(a=>a.street),['Тестовая, 1']);
  assert.equal(address.items[0].intercom,'private-door');
  assert.doesNotMatch(JSON.stringify(address),/private-email|recipient|comment/);
  const query=new URLSearchParams({browse:'1',available:warehouse,q:manual.sku});
  const products=await (await visit(base+'/products?'+query)).json();
  assert.deepEqual(products.items.map(p=>[p.id,p.price,p.manualPrice,p.store_stock[warehouse]]),[[2,0,true,3]]);
  const pack=report.excluded[0];
  for(const ref of [pack.onec_ref,pack.onec_pack])assert.ok(!JSON.stringify(products).includes(ref));
  query.set('facets','1');
  const filter=await (await visit(base+'/products?'+query)).json();
  assert.equal(filter.total,1);
  assert.ok(filter.groups.some(g=>g.key==='brand'));
  const inventory=await (await visit(base+'/product-series?'+new URLSearchParams({ids:'2',store:warehouse,date:''}))).json();
  assert.equal(inventory.items[0].series[0].key,lot.key);
});

test('Рабочая форма менеджера создаёт заказ без подсказок о черновике',async()=>{
  const options=await mockDesk().options();
  const session={role:'manager',token:'local',identity:{id:manager.id}};
  const html=require('../desk.cts').page({...options,working:true},session);
  assert.match(html,/class="df-submit"[^>]*>Создать заказ</);
  assert.match(html,/В 1С уйдёт текст из этих полей/);
  assert.doesNotMatch(html,/data-draft-only|черновик|тенев|пробны|не поступит в обработку/i);
});

test('Подбор возвращает серии только для своей страницы, склада и даты, без повторного запроса к источнику',async t=>{
  const {visit,login,desk,report,stale}=await fixture(t);
  const {refresher}=require('../deskRefresh.cts');
  const {preview}=require('../deskData.cts');
  const expiry=require('../../src/delivery/runs').moscowDay(10);
  const lotId=randomUUID(),products=[...report.rows,...report.excluded];
  let now=Date.now();
  const feed=refresher({clock:()=>now,stores:[warehouse],read:async()=>({products}),
    registers:{load:async()=>new Map(products.map(p=>[p.id,new Map([[warehouse,{
      tracked:true,available:3,store_stock:{[warehouse]:3},lots:[{id:lotId,label:'А',expiry,free:3}],stale:false
    }]])]))}});
  desk.availability=feed.availability;
  const query=new URLSearchParams({browse:'1',seriesStore:warehouse,q:manual.sku});
  const path=()=>base+'/products?'+query;
  const load=async()=>{const res=await visit(path());assert.equal(res.status,200);return res.json()};
  assert.equal((await visit(path())).status,403);
  await login();
  assert.equal((await load()).preview,undefined);
  await feed.update();
  const stock=t.mock.method(desk,'stocks'),inventory=t.mock.method(desk,'inventory');
  const plain=await load();
  assert.equal(plain.preview,undefined);
  assert.equal(plain.items[0].store_stock[warehouse],3);
  desk.preview=(...args)=>preview(feed,...args);
  const page=await load();
  assert.deepEqual(page.items.map(p=>[p.id,p.manualPrice,p.store_stock[warehouse]]),[[2,true,3]]);
  assert.equal(page.preview.store,warehouse);
  assert.equal(page.preview.inventoryAt,new Date(now).toISOString());
  assert.deepEqual(page.preview.items.map(p=>[p.id,p.sku,p.series[0].packs]),[[2,manual.sku,3]]);
  assert.deepEqual(Object.keys(page.preview.items[0].series[0]).sort(),['label','packs']);
  for(const raw of [lotId,report.excluded[0].onec_pack,report.excluded[0].onec_ref])
    assert.ok(!JSON.stringify(page).includes(raw));
  query.set('seriesDate',expiry);
  const later=await load();
  assert.equal(later.preview.date,expiry);
  assert.equal(later.preview.items[0].noneAvailable,true);
  assert.deepEqual(later.preview.items[0].series,[]);
  query.set('seriesDate','bad');
  assert.equal((await load()).preview,undefined);
  query.delete('seriesDate');
  query.set('seriesStore','СПБ');
  assert.equal((await load()).preview,undefined);
  query.set('seriesStore',warehouse);
  query.set('facets','1');
  assert.equal((await load()).preview,undefined);
  query.delete('facets');
  assert.equal(stock.mock.callCount(),0);
  assert.equal(inventory.mock.callCount(),0);
  now+=600000;
  const retained=await load();
  assert.deepEqual(retained.preview,page.preview);
  assert.equal(retained.items[0].store_stock[warehouse],3);
  assert.equal(stock.mock.callCount(),0);
  stale();
  assert.equal((await visit(path())).status,409);
});

test('Подбор покупателя по части телефона принимает 8 и +7, проверка номера остаётся точной',async t=>{
  const {visit,login}=await fixture(t,'+79000001234');
  const {token}=await login();
  async function lookup(body){
    const response=await visit(base+'/clients',{token,...body});
    assert.equal(response.status,200);
    return response.json();
  }
  for(const q of ['+7 (900) 000','7900000','900000','01234','8900000','8 (900) 000']){
    assert.deepEqual(await lookup({phone:q}),{items:[],conflict:false},q);
    const {items,conflict}=await lookup({q});
    assert.deepEqual(items.map(c=>c.subject),[client],q);
    assert.equal(conflict,false,q);
  }
  assert.equal((await lookup({phone:'8 (900) 000-12-34'})).conflict,true);
  for(const q of ['890','№ 8900000'])assert.deepEqual((await lookup({q})).items,[],q);
});

test('Подбор покупателя по части телефона сохраняет совпадения восьмёрки внутри номера',()=>{
  const phones=['+79000001234','+79238900000','+79234900000','+79238901230','+79239901230'];
  const rows=phones.map((phone,i)=>({id:String(101+i),order:{id:101+i,user_id:1+i},
    related:{buyer:{id:1+i,name:'Клиент '+i,phone}}}));
  const store={currentOrders:()=>rows};
  const search=q=>require('../deskLookup.cts').clients(store,{q}).items.map(c=>c.subject).sort();
  assert.deepEqual(search('890123'),['u4']);
  assert.deepEqual(search('8900000'),['u1','u2']);
});

test('Незаконченный телефон с кодом +7 не находит другого покупателя по десяти цифрам',async t=>{
  // При ошибочной подстановке второго кода страны неполный номер совпал бы с покупателем.
  const {visit,login}=await fixture(t,'+77900000001');
  const {token}=await login();
  const lookup=async phone=>{
    const response=await visit(base+'/clients?info=phone',{token,phone});
    assert.equal(response.status,200);
    return response.json();
  };
  const found=await lookup('+7 (790) 000‑00‑01');
  assert.equal(found.conflict,true);
  assert.deepEqual(found.items.map(c=>c.subject),[client]);
  assert.deepEqual(await lookup('+7 900 000-00-1'),{items:[],conflict:false});
  assert.deepEqual(await lookup('+7 790 000-00-013'),{items:[],conflict:false});
});

test('Прямая отправка не сохраняет неполный или слишком длинный телефон покупателя и получателя',async t=>{
  const {store,login,visit,form,before}=await fixture(t);
  const request=fresh(await login());
  const delivery={...order(await form()),who:'other',r_name:'Другой получатель'};
  for(const phone of ['+7 900 000-00-1','8 900 000-00-1','+790000000012','890000000012','8988888888888888888']){
    await rejected(await visit(newPath,{...request,phone}));
    await rejected(await visit(newPath,{...delivery,r_phone:phone}));
  }
  assert.equal(store.trials().length,0);
  assert.deepEqual(store.get('42'),before);
});

test('Телефон из мессенджера с неразрывными пробелами и дефисами сохраняется в заказе в формате +7',async t=>{
  const {store,login,visit}=await fixture(t);
  const request=fresh(await login());
  await saved(await visit(newPath,{...request,phone:'8\u00a0(900) 000‑00–09'}));
  assert.equal(store.trial(request.key).phone,'+79000000009');
});

test('Телефон другого получателя нормализуется отдельно от номера покупателя с сохранением кода страны',async t=>{
  const {store,login,visit,form,before}=await fixture(t);
  await login();
  for(const [r_phone,expected] of [['8 (900) 000‑00‑02','+79000000002'],['+375 29 000-00-03','+375290000003']]){
    const body={...order(await form()),who:'other',r_name:'Другой получатель',r_phone};
    await saved(await visit(newPath,body));
    const {details}=store.trial(body.key);
    assert.equal(details.recipientOther,true);
    assert.equal(details.recipientPhone,expected);
  }
  assert.deepEqual(store.get('42'),before);
});

test('Сохранение отклоняет подмену цены, покупателя, менеджера, серии и устаревший прайс',async t=>{
  const {store,before,visit,login,form,reprice,stale}=await fixture(t);
  await login();
  for(const changes of [
    {key:randomUUID()}, {lines:'[]'}, {lines:JSON.stringify([priced,priced])},
    {subject:'u28'}, {subject:'c27'}, {order_manager:'7:2'}, {orderWarehouse:'Чужой склад'},
    {lines:JSON.stringify([{...priced,qty:0}])}, {lines:JSON.stringify([{...priced,price:0}])},
    {lines:JSON.stringify([{...priced,price:1}])}, {lines:JSON.stringify([{...priced,customPrice:'-1'}])},
    {lines:JSON.stringify([{...manual,customPrice:''}])}, {lines:JSON.stringify([{...manual,customPrice:'0,00'}])},
    {lines:JSON.stringify([{...manual,customPrice:'0'}])}, {lines:JSON.stringify([{...priced,sku:manual.sku}])},
    {lines:JSON.stringify([{...manual,seriesChoice:[{key:'f'.repeat(32),packs:1}]}])}
  ]){
    await rejected(await visit(newPath,{...order(await form()),...changes}));
  }
  const old=order(await form());
  reprice();
  await rejected(await visit(newPath,old));
  const expired=order(await form());
  stale();
  await rejected(await visit(newPath,expired));
  assert.equal(store.trials().length,0);
  assert.deepEqual(store.get('42'),before);
});

test('Новый клиент получает заказ с ценами, дубль и прежняя форма без цен отклоняются',async t=>{
  const {store,desk,login,visit,before}=await fixture(t);
  const body=fresh(await login());
  for(const changes of [{kind:''},{kind:'manager'},{name:' '},{name:'Клиент\nДругой'},{kennel_names:'; ;'},{kennel_names:'a'.repeat(151)},
    {method:''},{payment:''},{lines:JSON.stringify([{...manual,customPrice:''}])}]){
    await rejected(await visit(newPath,{...body,...changes}));
  }
  const {key,token,subject,name,phone}=body;
  await rejected(await visit(newPath,{key,token,subject,name,phone,lines:JSON.stringify([{id:2,sku:manual.sku,qty:2}])}));
  const conflict=await visit(newPath,{...body,phone:'+79000000001'});
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).phoneConflict,true);
  assert.equal(store.trials().length,0);
  const url=await saved(await visit(newPath,body));
  assert.equal(await saved(await visit(newPath,body)),url);
  const receipt=await visit(url);
  assert.equal(receipt.status,200);
  const html=await receipt.text();
  assert.match(html,/Черновик заказа сохранён/);
  assert.match(html,/Заказ не передан в обработку\./);
  assert.doesNotMatch(html,/тенев|пробны|Заказ сохранится как черновик/i);
  assert.match(html,/34100028/);
  assert.match(html,/₽/);
  assert.doesNotMatch(html,/заявк[аи] без цен|одобрени|Повторить заказ|Изменить черновик/iu);
  const trial=store.trial(key);
  assert.equal(trial.buyer,name);
  assert.equal(trial.buyerSubject,undefined);
  assert.equal(trial.phone,phone);
  assert.equal(trial.details.kennel,'Питомник; Другой');
  assert.equal(trial.total,14371.25);
  assert.equal(desk.checks.length,1);
  assert.equal(store.trials().length,1);
  assert.deepEqual(store.get('42'),before);
});

test('Карточка нового клиента создаётся один раз после проверки заказа. При рабочем обмене за неё отвечает обработчик заказа',async t=>{
  const created=[],submitted=[];
  let active=false;
  const conflict=Object.assign(Error('Телефон уже занят'),{public:true,phoneConflict:true});
  const orders={
    health:()=>({enabled:active,confirmed:active}),
    intake:{createGuest:async({session,buyer,record,key})=>{
      if(buyer.phone==='+79000000010')throw conflict;
      created.push({session,buyer,key,record:structuredClone(record)});
      return {subject:'u333'};
    }},
    submit:async ctx=>{
      if(ctx.buyer.phone==='+79000000010')throw conflict;
      submitted.push(ctx);
      return {path:'/v2/orders/'+ctx.key};
    }
  };
  const {store,login,visit,form}=await fixture(t,undefined,true,orders);
  const body=fresh(await login());
  for(const changes of [{orderWarehouse:'Чужой'},{payment:'bad'},{lines:JSON.stringify([{...priced,price:1}])}])
    await rejected(await visit(newPath,{...body,...changes}));
  const checkConflict=async input=>{
    const failure=await visit(newPath,{...input,phone:'+79000000010'});
    assert.equal(failure.status,409);
    assert.deepEqual(await failure.json(),{error:conflict.message,phoneConflict:true});
    assert.equal(store.trial(input.key),null);
  };
  await checkConflict(body);
  assert.equal(created.length,0);
  await Promise.all([visit(newPath,body).then(saved),visit(newPath,body).then(saved)]);
  assert.equal(created.length,1);
  const [{session,buyer,key,record}]=created;
  assert.equal(session.role,'admin');
  assert.deepEqual(buyer,{id:null,fresh:true,kind:'breeder',name:body.name,phone:body.phone,city:''});
  assert.equal(key,body.key);
  assert.equal(record.buyerSubject,'new');
  assert.equal(record.details.onec_manager_id,manager.id);
  assert.equal(record.total,14371.25);
  assert.equal(store.trial(key).buyerSubject,'u333');
  assert.equal(submitted.length,0);
  active=true;
  const live={...fresh(await form()),phone:'+79000000011'};
  await checkConflict(live);
  const response=await visit(newPath,live);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{url:'/v2/orders/'+live.key});
  assert.equal(created.length,1);
  assert.equal(submitted.length,1);
  assert.equal(submitted[0].buyer.fresh,true);
  assert.equal(submitted[0].record.buyerSubject,'new');
  assert.equal(store.trial(live.key),null);
});

test('Нативная форма и расчёт V2 сохраняют смешанный заказ с ручной ценой один раз',async t=>{
  const {store,desk,login,visit,before}=await fixture(t);
  const body=order(await login(),[priced,{...manual,seriesChoice:[{key:lot.key,packs:1}]}]);
  const [url,repeat]=await Promise.all([visit(newPath,body).then(saved),visit(newPath,body).then(saved)]);
  assert.equal(repeat,url);
  assert.equal(await saved(await visit(newPath,body)),url);
  await rejected(await visit(newPath,{...body,lines:JSON.stringify([priced])}));
  assert.equal(desk.checks.length,1);
  assert.equal(store.trials().length,1);
  const [result]=store.trials();
  assert.equal(result.total,14371.25);
  assert.match(result.details.address,/Пример, 42/);
  const line=result.items.find(i=>i.sku===manual.sku);
  assert.equal(line.unit,801725);
  assert.equal(line.manual,true);
  assert.equal(line.base_price,0);
  assert.deepEqual(line.seriesChoice,[{key:lot.key,label:lot.label,packs:1}]);
  assert.equal(result.details.orderWarehouse,warehouse);
  assert.equal(result.details.managerName,manager.name);
  assert.equal(result.details.managerRevision,1);
  assert.equal(desk.checks[0].order_manager,manager.value);
  assert.equal(desk.checks[0].orderWarehouse,warehouse);
  const receipt=await visit(url);
  assert.equal(receipt.status,200);
  const html=await receipt.text();
  assert.match(html,/34100028/);
  assert.match(html,/34200059/);
  assert.doesNotMatch(html,/Начислим баллов|Тестовый пункт|Уточняем/);
  assert.doesNotMatch(html,/private-/);
  assert.deepEqual(store.get('42'),before);
});

test('При повторном выборе покупателя доступны все шесть полей адреса только его собственных доставок',async t=>{
  const {login,form,visit,store,before}=await fixture(t);
  const first=await login();
  const destination={city:'Московская область, г. Химки',street:'ул. Новая, д. 21, корп. 3',
    flat:'18А',entrance:'2',floor:'10',intercom:'007К'};
  const send={...order(first),method:'courier',...destination};
  const lookup=async()=> (await visit(base+'/addresses',{token:first.token,subject:client})).json();
  assert.equal((await lookup()).items.length,1);
  const url=await saved(await visit(newPath,send));
  const list=await lookup();
  assert.deepEqual(list.items[0],{label:'Из черновика заказа',...destination});
  assert.equal(list.items.length,2);
  const repeat=await (await visit(newPath+'?repeat='+url.split('/').pop())).text();
  for(const [key,value] of Object.entries(destination)){
    const input=repeat.match(/<input\b[^>]*>/g).find(tag=>tag.includes('name="'+key+'"'));
    const length=require('../../src/checkoutFields').ADDR_FIELDS.find(f=>f[0]===key)[2];
    assert.ok(input?.includes('value="'+value+'"')&&input.toLowerCase().includes('maxlength="'+length+'"'),key);
  }
  const edit=await (await visit(newPath+'?edit='+first.key)).text();
  const key=edit.match(/name="key" value="([^"]+)"/)[1];
  await saved(await visit(newPath,{...send,key,repeat_id:first.key,intercom:'0012'}));
  assert.equal((await lookup()).items[0].intercom,'0012');
  await saved(await visit(newPath,{...send,key:(await form()).key,intercom:'0003'}));
  const latest=await lookup();
  assert.equal(latest.items.length,2);
  assert.equal(latest.items[0].intercom,'0003');
  const other=await form();
  await saved(await visit(newPath,{...send,key:other.key,flat:'99',who:'other',r_name:'Получатель',r_phone:'+79000000002'}));
  assert.deepEqual(await lookup(),latest);
  assert.deepEqual(await (await visit(base+'/addresses',{token:first.token,subject:'u28'})).json(),{items:[]});
  assert.doesNotMatch(await (await visit(base+'/clients',{token:first.token,q:'№ 42'})).text(),/Новая|007К|0003|домофон|intercom/);
  const {addresses}=require('../deskLookup.cts');
  assert.equal(addresses(store,client,null,'manager').items.length,1);
  assert.equal(addresses(store,client).items.length,1);
  assert.deepEqual(store.get('42'),before);
});

test('Название адреса сотрудника сохраняется при повторе и правке только для выбранного покупателя',async t=>{
  const {login,form,visit,store,hidden}=await fixture(t);
  const first=await login(),{token,key}=first;
  const send={...order(first),method:'courier',city:'Москва',street:'Новая, 50',addr_label:'  Питомник  ',intercom:'905'};
  const lookup=async()=> (await visit(base+'/addresses',{token,subject:client})).json();
  for(const addr_label of ['я'.repeat(41),'Дом\n1','<Дом>'])
    await rejected(await visit(newPath,{...send,addr_label}));
  await saved(await visit(newPath,send));
  const d=store.trial(key).details;
  assert.equal(d.addr_label,'Питомник');
  assert.doesNotMatch(JSON.stringify([d.address,d.onecNotes]),/Питомник/);
  assert.equal((await lookup()).items[0].addr_label,'Питомник');
  assert.doesNotMatch(await (await visit(base+'/clients',{token,q:'№ 42'})).text(),/Питомник|addr_label/);
  const repeat=await (await visit(newPath+'?repeat='+key)).text();
  const edit=await (await visit(newPath+'?edit='+key)).text();
  for(const html of [repeat,edit])
    assert.match(html,/<input\b(?=[^>]*name="addr_label")[^>]*value="Питомник"/);
  const update={...send,repeat_id:key,key:hidden(edit,'key'),addr_label:'Офис'};
  await saved(await visit(newPath,update));
  assert.equal(store.trial(key).details.addr_label,'Офис');
  assert.doesNotMatch(JSON.stringify(store.trial(key).history),/Питомник|Офис/);
  const {addr_label,...unchanged}=update;
  const again=await (await visit(newPath+'?edit='+key)).text();
  await saved(await visit(newPath,{...unchanged,key:hidden(again,'key'),intercom:'111'}));
  assert.equal(store.trial(key).details.addr_label,addr_label);
  await saved(await visit(newPath,{...send,key:(await form()).key,addr_label:'',intercom:''}));
  const latest=(await lookup()).items[0];
  assert.equal(latest.intercom,'');
  assert.equal(latest.addr_label,'Офис');
  const pickup=order(await form());
  await saved(await visit(newPath,{...pickup,addr_label:'Лишнее'}));
  assert.equal(store.trial(pickup.key).details.addr_label,undefined);
});

test('Повтор с карточки и по старой ссылке заново выбирает цены, адреса и серии',async t=>{
  const {login,visit,store,before,reprice}=await fixture(t);
  const {html,token}=await login();
  assert.doesNotMatch(html,/deskPoints|deskOffers|df-points|df-offer|Списать баллов/);
  assert.equal((await visit(base+'/clients?info=points',{token,subject:client})).status,404);
  const card=await (await visit('/orders/42')).text();
  assert.match(card,/new\?repeat=42">Повторить заказ/);
  const history=await (await visit(base+'/history',{token,subject:client})).json();
  assert.deepEqual(history.items.map(x=>x.ref),['42']);
  const link=await visit('/manager/orders/new?team=1&repeat=42&subject=u27');
  assert.equal(link.headers.get('location'),base+'/new?repeat=42&subject=u27');
  const page=await (await visit(link.headers.get('location'))).text();
  assert.match(page,/Повтор заказа/);
  assert.match(page,/name="repeat_id" value="42"/);
  assert.match(page,/34100028/);
  assert.match(page,/6354/);
  assert.match(page,/Тестовая, 1/);
  assert.match(page,/name="intercom"[^>]*value="private-door"/);
  function prices(html,expected){
    const lines=JSON.parse(html.match(/data-lines="([^"]+)"/)[1].replaceAll('&quot;','"'));
    assert.deepEqual(lines.map(l=>[l.p.sku,l.p.price,l.p.manualPrice]),[[priced.sku,expected,false],[manual.sku,0,true]]);
    for(const l of lines){
      assert.equal(l.price,null);
      for(const field of ['previousPrice','customPrice','unit','discount'])assert.ok(!Object.hasOwn(l,field),field);
    }
  }
  assert.doesNotMatch(page,/private-email|customPrice/);
  prices(page,6354);
  const key=page.match(/name="key" value="([^"]+)"/)[1];
  const post={...order({token,key},[priced,manual]),repeat_id:'42'};
  await rejected(await visit(newPath,{...post,repeat_id:'43'}));
  assert.equal((await visit(base+'/new?repeat=42&subject=u28')).status,404);
  const url=await saved(await visit(newPath,post));
  const result=await (await visit(url)).text();
  assert.match(result,/Повторить заказ/);
  assert.doesNotMatch(result,/списание баллов|начислим|скидка/i);
  reprice();
  const repeat=await (await visit(base+'/new?repeat='+url.split('/').pop())).text();
  prices(repeat,1111);
  prices(await (await visit(link.headers.get('location'))).text(),1111);
  assert.match(repeat,/34100028/);
  assert.match(repeat,/из черновика/);
  assert.doesNotMatch(repeat,/тенев|пробны/i);
  assert.deepEqual(before,store.get('42'));
});

test('Правка обычной цены действует только в конкретной пробе и не меняет прайс',async t=>{
  const {login,visit,store,form}=await fixture(t);
  const f=await login();
  const body=order(f,[{...priced,customPrice:'6000,10',qty:2}]);
  await rejected(await visit(newPath,{...body,points:'30'}));
  await rejected(await visit(newPath,{...body,expected_offer:'old'}));
  const url=await saved(await visit(newPath,body));
  const first=store.trial(url.split('/').pop());
  assert.equal(first.total,12000.2);
  assert.equal(first.items[0].base_price,6354);
  assert.equal(first.items[0].manual,true);
  const again=await (await visit(base+'/new?repeat='+first.id)).text();
  assert.match(again,/6354/);
  assert.doesNotMatch(again,/6000[.,]1|customPrice|previousPrice/);
  const next=await saved(await visit(newPath,order(await form())));
  assert.equal(store.trial(next.split('/').pop()).total,6354);
});

test('Нельзя продать прошлый автоподарок или подменить фасовку с тем же артикулом',async t=>{
  const {report}=await fixture(t);
  const snapshot=build(report,'test',Date.now());
  const p=report.rows[0],packKey=[p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units].join('/');
  const {linesOf}=require('../deskRepeat.cts');
  const line={id:p.id,sku:p.sku,qty:3,autoGift:1,packKey};
  const [current]=linesOf(snapshot,[line]);
  assert.equal(current.p.id,p.id);
  assert.equal(current.qty,2);
  assert.equal(linesOf(snapshot,[{...line,qty:1}]).length,0);
  assert.equal(linesOf(snapshot,[{...line,packKey:packKey+'0'}])[0].p,null);
});

test('Изменение обновляет только свою пробу и защищает от повторного сохранения старой вкладки',async t=>{
  const {login,visit,store,before}=await fixture(t);
  const f=await login();
  const original={...order(f,[manual]),onec_comment:'Сохранённая заметка'};
  const url=await saved(await visit(newPath,original));
  const id=url.split('/').pop(),edit=newPath+'?edit='+id;
  const receipt=await (await visit(url)).text();
  assert.match(receipt,/Черновик заказа сохранён/);
  assert.match(receipt,/Заказ не передан в обработку\./);
  assert.match(receipt,/Изменить черновик/);
  assert.doesNotMatch(receipt,/тенев|пробны|Подтверждён|· Создан|Заказ сохранится как черновик/i);
  assert.equal((await visit(newPath+'?edit=42')).status,404);
  assert.equal((await visit(edit+'&repeat=42')).status,400);
  const open=async()=>{
    const view=await (await visit(edit)).text();
    assert.match(view,/Сохранённая заметка/);
    assert.match(view,/<form\b[^>]* data-draft-only\b/);
    assert.match(view,/Черновик заказа · Версия 1/);
    assert.doesNotMatch(view,/тенев|пробны/i);
    assert.match(view,/Сохранить изменения/);
    assert.match(view,/8017,25/);
    const key=view.match(/name="key" value="([^"]+)"/)[1];
    return {...order({token:f.token,key},[{...manual,qty:2}]),repeat_id:id};
  };
  const one=await open(),stale=await open();
  await rejected(await visit(newPath,{...one,subject:'u32'}));
  assert.equal(await saved(await visit(newPath,one)),url);
  assert.equal(await saved(await visit(newPath,one)),url);
  await rejected(await visit(newPath,stale));
  assert.match(await (await visit(url)).text(),/Версия 2/);
  assert.equal(store.trials().length,1);
  const current=store.trial(id);
  assert.equal(current.version,2);
  assert.equal(current.total,16034.50);
  assert.equal(current.previousTotal,8017.25);
  assert.equal(current.buyerSubject,'u27');
  assert.deepEqual(store.get('42'),before);
});

test('Правки в Shadow используют исходный номер, сверяют версию и не меняют источник',async t=>{
  const {visit,login,hidden,store,before}=await fixture(t,undefined,true);
  const {token}=await login();
  const detail=()=>visit('/orders/42').then(r=>r.text());
  const editor=async()=>{
    const r=await visit(newPath+'?edit=site-42');
    assert.equal(r.status,200);
    return {...order({token,key:hidden(await r.text(),'key')},[{...priced,qty:2}]),repeat_id:'42'};
  };
  const html=await detail(),proof=hidden(html,'proof');
  assert.ok(proof&&html.includes('Изменить заказ'));
  const stale=await editor();
  const method=base+'/payment-method',body={token,proof,payment:'online',order:'site-42'};
  assert.equal((await visit(method,{...body,token:'wrong'})).status,403);
  assert.equal((await visit(method,{...body,amount:'1'})).status,400);
  assert.equal((await visit(method,{...body,payment:'fake'})).status,409);
  assert.equal(store.changes.get('42'),null);
  const res=await visit(method,body);
  assert.equal(res.status,303);
  assert.equal(res.headers.get('location'),'/orders/42');
  assert.equal((await visit(method,{...body,payment:'qr_cash'})).status,409);
  await rejected(await visit(newPath,stale));
  const data=await editor();
  await rejected(await visit(newPath,data));
  const save=()=>visit(newPath,{...data,payment:'online'}).then(r=>r.json());
  assert.deepEqual(await save(),{url:'/orders/42'});
  assert.deepEqual(await save(),{url:'/orders/42'});
  const copy=store.changes.get('42');
  assert.equal(copy.version,3);
  assert.equal(copy.history.length,2);
  assert.doesNotMatch(copy.history[0].label,/Телефон покупателя|Связь/);
  assert.equal(copy.record.items[0].qty,2);
  assert.equal(copy.record.total,12708);
  assert.equal(copy.record.details.payment,'online');
  const updated=await detail();
  assert.match(updated,/Версия 3/);
  assert.match(updated,/Исходная сумма заказа/);
  assert.match(updated,/12.708/);
  assert.deepEqual(store.get('42'),before);
  assert.deepEqual(store.trials(),[]);
  const e={ref:'42',origin:'site',row:before,total:635400};
  const projection=require('../orderChanges.cts').project({visible:[e],byId:new Map([['42',e]]),forUser:()=>[e]},store);
  for(const entry of [projection.visible[0],projection.byId.get('42'),projection.forUser(27)[0]]){
    assert.equal(entry.total,1270800);
    assert.equal(entry.row.order.details.payment,'online');
  }
  assert.equal(e.total,635400);
  const repeat=await (await visit(newPath+'?repeat=42')).text();
  assert.match(repeat,/&quot;qty&quot;:2/);
});

test('До переключения рабочий сотрудник может проверить обе правки на черновике без записи в очередь',async t=>{
  const {visit,login,hidden,store,before}=await fixture(t,undefined,true);
  const f=await login();
  assert.match(f.html,/Сохранить черновик/);
  const url=await saved(await visit(newPath,order(f)));
  const id=url.split('/').pop(),token=f.token;
  const original=await (await visit(url)).text();
  const pay=await visit(base+'/payment-method',{token,order:id,payment:'online',proof:hidden(original,'proof')});
  assert.equal(pay.status,303);
  assert.equal(pay.headers.get('location'),url);
  assert.equal(store.trial(id).details.payment,'online');
  const edit=await (await visit(newPath+'?edit='+id)).text();
  const b={...order({token,key:hidden(edit,'key')},[{...priced,qty:3}]),repeat_id:id,payment:'online'};
  assert.equal(await saved(await visit(newPath,b)),url);
  assert.equal(store.trial(id).version,3);
  assert.equal(store.trial(id).total,19062);
  assert.equal(store.trial(id).history.length,2);
  assert.equal(store.trials().length,1);
  assert.deepEqual(store.get('42'),before);
});

test('Заявка без цен после одобрения использует новый прайс, склад и серии. Второй вкладке нельзя оформить её ещё раз',async t=>{
  const {store,desk,login,visit,before,hidden,reprice}=await fixture(t);
  const request=fresh(await login()),other='СПБ',series={...lot,key:'2'.repeat(32),label:'Серия Петербурга'};
  // An application that predates direct staff checkout remains convertible.
  store.saveTrial({id:request.key,draft:true,buyer:request.name,phone:request.phone,orderKey:randomUUID(),
    reviewRole:'admin',items:[{id:1,sku:priced.sku,qty:3},{id:2,sku:manual.sku,qty:2}]});
  const buyer={id:29,phone:request.phone,name:request.name,kind:'breeder',city:'Санкт-Петербург'};
  const card={subject:'u29',name:buyer.name,phone:buyer.phone,city:buyer.city};
  let approved=false;
  desk.buyers={
    clients:async({full})=>({items:full===card.phone&&approved?[card]:[],conflict:approved}),
    resolveBuyer:async subject=>approved&&subject===card.subject?{subject,buyer}:null,
    client:async subject=>approved&&subject===card.subject?card:null
  };
  const url=base+'/'+request.key,application=store.trial(request.key);
  assert.ok(application.draft);
  assert.deepEqual(application.items.map(l=>[l.qty,l.price,l.unit]),[[3,undefined,undefined],[2,undefined,undefined]]);
  const receipt=await (await visit(url)).text();
  const resume=receipt.match(/href="([^"]+)">Оформить после одобрения/)[1];
  assert.equal((await visit(resume)).status,409);
  assert.equal(desk.checks.length,0);
  assert.equal(store.trials().length,1);
  approved=true;
  reprice();
  const options=await desk.options(),stocks=await desk.stocks(),inventory=desk.inventory;
  desk.options=async()=>({...options,warehouses:[...options.warehouses,{id:other,name:'Санкт-Петербург'}]});
  stocks.get(1)[other]=5;stocks.get(2)[other]=3;
  desk.inventory=async args=>args.store===other?
    {items:[{id:2,sku:manual.sku,store_stock:stocks.get(2),series:[series],tracked:true}],stale:false}:inventory(args);
  desk.validate=async input=>{
    desk.checks.push(input);
    const choice=input.items.find(l=>l.id===2).seriesChoice;
    if(input.orderWarehouse!==other||choice?.[0]?.key!==series.key)return {error:'Серия недоступна.'};
    return {orderWarehouse:other,manager,items:input.items.map(l=>l.id!==2?l:
      {...l,seriesChoice:choice.map(c=>({...c,label:series.label}))})};
  };
  const first=await (await visit(resume)).text(),second=await (await visit(resume)).text();
  assert.match(first,/из заявки/);
  assert.match(first,/value="СПБ"/);
  const lines=JSON.parse(first.match(/<input\b(?=[^>]*name="repeat_id")[^>]*data-lines="([^"]+)"/)[1].replaceAll('&quot;','"'));
  assert.deepEqual(lines.map(l=>[l.qty,l.price,l.p.price]),[[3,null,1111],[2,null,0]]);
  const lots=async store=>(await (await visit(base+'/product-series?'+new URLSearchParams({ids:'2',store,date:''}))).json()).items[0].series;
  assert.deepEqual(await lots(warehouse),[lot]);
  assert.deepEqual(await lots(other),[series]);
  const save=(html,which)=>({...order({token:request.token,key:hidden(html,'key')},
    [{...priced,price:1111,qty:3},{...manual,qty:2,seriesChoice:[{key:which.key,packs:2}]}]),
    subject:card.subject,orderWarehouse:other,repeat_id:request.key});
  approved=false;
  await rejected(await visit(newPath,save(first,series)));
  approved=true;
  buyer.phone='+79000000019';
  await rejected(await visit(newPath,save(first,series)));
  buyer.phone=card.phone;
  assert.equal(desk.checks.length,0);
  await rejected(await visit(newPath,save(first,lot)));
  const accepted=save(first,series),retry=save(second,series);
  assert.notEqual(accepted.key,retry.key);
  const [a,b]=await Promise.all([visit(newPath,accepted),visit(newPath,retry)]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const ok=a.ok?accepted:retry,path=await saved(a.ok?a:b);
  assert.equal(await saved(await visit(newPath,ok)),path);
  assert.equal((await visit(resume)).status,409);
  const result=store.trial(path.split('/').pop());
  assert.equal(result.buyerSubject,card.subject);
  assert.equal(result.repeatedFrom,request.key);
  assert.equal(result.total,1111*3+8017.25*2);
  assert.equal(result.details.orderWarehouse,other);
  assert.deepEqual(result.items.find(l=>l.id===2).seriesChoice,[{key:series.key,label:series.label,packs:2}]);
  assert.equal(store.trials().length,2);
  assert.deepEqual(store.trial(request.key),application);
  assert.deepEqual(store.get('42'),before);
});

test('В проведённом V2 проверяем склад при открытии, при сохранении передаём только заявку текущей версии',async t=>{
  const key=randomUUID(),calls=[],saved=[];
  const state={canEdit:true,canPay:false,version:3,linked:true,paid:null,record:{
    id:key,buyerSubject:client,total:priced.price,items:[{...priced,pack:'17 кг',unit:priced.price*100}],
    details:{version:2,kind:'breeder',payment:'online',feeCents:0,method:'pickup',point:warehouse,
      orderWarehouse:warehouse,onec_manager_id:manager.id,managerRevision:1,onecNotes:{order:'Сохранить текст'},
      pickup_location:(await mockDesk().options()).pickup[0]}}};
  const orders={
    health:()=>({enabled:true,confirmed:true}),
    loadChange:async(_,id,editing)=>{assert.equal(id,key);calls.push(editing);return state},
    saveChange:async input=>saved.push(input),
    submit:async()=>assert.fail('Не создавать второй заказ')
  };
  const {visit,login,hidden,desk}=await fixture(t,undefined,true,orders);
  desk.terms={settings:async()=>({courier:true,pickup:true,payments:['online'],slots:[]}),
    validate:async()=>({workerPayment:'online',payment:'online',fee:0,slot:'',paymentLabel:'Оплата по ссылке'})};
  const {token}=await login();
  const open=async()=>{
    const response=await visit(newPath+'?edit=v2-'+key);
    assert.equal(response.status,200);
    const html=await response.text();
    const data={...order({token,key:hidden(html,'key')},[{...priced,qty:2}]),repeat_id:key,onec_comment:'Сохранить текст'};
    delete data.orderWarehouse;
    delete data.payment;
    return {html,data};
  };
  const {data,html}=await open();
  assert.deepEqual(calls,[true]);
  assert.match(html,/Сохранить изменения/);
  await rejected(await visit(newPath,{...data,payment:'qr_cash'}));
  const response=await visit(newPath,data);
  assert.deepEqual(await response.json(),{url:'/v2/orders/'+key});
  assert.deepEqual(calls,[true,false]);
  assert.equal(saved.length,1);
  assert.equal(saved[0].key,key);
  assert.equal(saved[0].version,state.version);
  assert.ok(saved[0].linked);
  assert.equal(saved[0].record.items[0].qty,2);
  assert.equal(saved[0].record.details.onecNotes.order,'Сохранить текст');
  const stale=await open();
  state.linked=false;
  await rejected(await visit(newPath,stale.data));
  assert.equal(saved.length,1);
});
