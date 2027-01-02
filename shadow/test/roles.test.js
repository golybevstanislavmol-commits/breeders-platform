'use strict';
const {issuedPassword}=require('../probeFields.cts');
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {web}=require('../http.cts');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const roles=require('../roles.mts');

function fixture(t,xml=false){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  store.page([{id:'17',order:{id:17,user_id:42,total:1,status:'new',items:[],details:{},manager_note:'PRIVATE'},
    related:{buyer:{id:42,name:'Private buyer',phone:'+70000000007',email:'PRIVATE'}},events:[]}]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const snapshot=build({expected:2,source:'test',readOnly:true,rows:[4,5].map(id=>({id,sku:id===4?'ABC':'XYZ',name:'Тест '+id,pack:'1 кг',brand:'Тест',
    ...(xml&&{xmlCatalog:{path:['Корма','Сухие'],features:[['Животное','Кошка']],vendor:'Тест'},variant_group:1}),
    cents:11000,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}))},'test',Date.now());
  const warehouses=require('../../src/cities').stores.map(id=>({id,name:require('../../src/warehouseLabel')(id)}));
  const desk={warehouses,options:async()=>({pickup:[],warehouses,managers:[{name:'Тест',id:1,revision:0,value:'1:0'}]}),
    availability:()=>({stocks:new Map([[4,{Варшавка:0,СПБ:0,Краснодар:0}],[5,{Варшавка:5,СПБ:0,Краснодар:3}]]),at:snapshot.at})};
  const status={...store.status(),owner:true,readOnly:true,training:false,matched:true};
  return {store,desk,snapshot,status};
}
test('Шесть изолированных логинов. Доступы выдаёт только администратор, ссылки и поля запроса не меняют роль',async t=>{
  const {store,desk,snapshot,status}=fixture(t);
  let epoch='1';
  const admin={phone:'+70000000000',password:'correct'};
  const server=web({store,desk,catalog:()=>snapshot,status:()=>status,access:{
    login:async(phone,pwd)=>phone===admin.phone&&pwd===admin.password?{id:'5',epoch}:null,
    current:async id=>id.id==='5'&&id.epoch===epoch}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  const visit=async(path,code,b,cookie='')=>{
    const res=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie},
      ...(b&&{method:'POST',body:new URLSearchParams(b)})});
    assert.equal(res.status,code,path);
    const body=await res.text();
    return {body,token:body.match(/name="token" value="([^"]+)"/)?.[1],to:res.headers.get('location'),
      cookie:res.headers.get('set-cookie')?.split(';')[0]};
  };
  const links=(await visit('/roles',200)).body;
  for(const destination of ['/','/login','/profile','/profile/addresses','/profile/notifications','/catalog','/manager/v2-orders','/manager/orders/new?team=1']){
    const {body}=await visit(destination,200);
    assert.match(body,/<input(?=[^>]*name="phone")[^>]*data-phone="login"/);
    assert.match(body,/<script src="\/deskPhone\.js\?v=\d+" nonce="[\w-]+" defer(?:="")?><\/script>/);
    assert.doesNotMatch(body,/Private buyer/);
  }
  assert.doesNotMatch(links,/Private buyer|\/roles\/both|Две роли|Заводчик и владелец/);
  for(const role of roles.names){
    assert.ok(links.includes('/roles/'+role));
    const login=await visit('/roles/'+role,200);
    assert.ok(!login.token&&login.body.includes('name="role" value="'+role+'"'));
    if(role!=='admin')assert.ok(login.body.includes('value="shadow.'+role+'"'));
    if(role==='admin')assert.match(login.body,/<input(?=[^>]*type="tel")(?=[^>]*name="phone")[^>]*data-phone="number"/);
    else {
      assert.match(login.body,/<input(?=[^>]*name="phone")(?=[^>]*value="shadow\.[a-z]+")[^>]*readonly/i);
      assert.doesNotMatch(login.body,/deskPhone\.js|data-phone=/);
    }
    assert.doesNotMatch(login.body,/Private buyer/);
  }
  for(const role of ['constructor','both']){
    await visit('/roles/'+role,404);
    await visit('/login',400,{...admin,role});
  }
  await visit('/login',401,{...admin,role:'manager'});
  await visit('/login',401,{phone:'shadow.manager',password:'correct'});
  const alias=await visit('/manager/orders/new?team=1',200);
  assert.match(alias.body,/name="catalog" value="manager"/);
  const root=await visit('/login',303,admin);
  assert.equal(root.to,'/account');
  const permissions=await visit('/roles',200,null,root.cookie);
  const token=permissions.token;
  assert.ok(token);
  const issue=(role,version='none')=>({token,role,action:'issue',version});
  await visit('/roles',403,{...issue('manager'),token:'other'},root.cookie);
  await visit('/roles',400,issue('admin'),root.cookie);
  await visit('/roles',400,issue('both'),root.cookie);
  await visit('/roles',400,{role:'manager',token},root.cookie);
  await visit('/roles/manager',403,null,root.cookie);
  await visit('/roles',400,{...issue('manager'),password:'never-accepted'},root.cookie);
  const clients=new Map(),secrets=new Map();
  for(const role of roles.names){
    let auth=root;
    if(role!=='admin'){
      const result=await visit('/roles',200,issue(role),root.cookie);
      const password=issuedPassword(result.body);
      assert.ok(password);
      const credentials={phone:roles.loginName(role),password};
      secrets.set(role,credentials);
      assert.equal((await visit('/roles',200,null,root.cookie)).body.includes(password),false);
      await visit('/roles',409,issue(role),root.cookie);
      auth=await visit('/login',303,{...credentials,role});
    }
    assert.equal(auth.to,roles.home(role));
    const {body,token}=await visit(auth.to,200,null,auth.cookie);
    assert.ok(token);
    clients.set(role,{cookie:auth.cookie,token});
    const check=(path,code,b)=>visit(path,code,b,auth.cookie);
    const account=(await check('/account',200)).body;
    const orderWarehouse=role==='owner'?'СПБ':'Краснодар';
    const change={token,orderWarehouse,returnTo:'/catalog?kind='+role+'&q=XYZ&sort=cheap&page=3'};
    assert.equal(account.includes('action="/shop-city"'),roles.shopper(role));
    for(const [path,action,other] of [['/profile/addresses','address-cancel','notification-email'],
      ['/profile/notifications','notification-email','address-cancel']]){
      if(!roles.shopper(role)){
        await check(path,403);
        await check(path,403,{token,action});
      }else{
        const {body}=await check(path,200);
        assert.ok(body.includes('name="returnTo" value="'+path+'"'),path);
        await check(path,403,{token:'wrong',action});
        await check(path,403,{token,action:'save',name:'Чужая форма'});
        await check(path,403,{token,action:other});
      }
    }
    await check('/shop-city',403);
    if(!roles.shopper(role))await check('/shop-city',403,change);
    else{
      assert.match(account,/<option value="Варшавка" selected="">Москва/);
      assert.match(account,/src="\/shopCityClient\.js\?v=\d+"/);
      await check('/shop-city',403,{...change,token:'wrong'});
      await check('/shop-city',422,{...change,orderWarehouse:'Москва'});
      await check('/shop-city',422,{...change,returnTo:'//example.org'});
      await check('/shop-city',422,{...change,returnTo:'/catalog?kind=admin'});
      await check('/shop-city',422,{...change,price:'1'});
      assert.ok((await check('/catalog?id=5',200)).body.includes('>5 шт.</dd>'));
      const changed=await check('/shop-city',303,change);
      assert.equal(changed.to,'/catalog?kind='+role+'&q=XYZ&sort=cheap');
      for(const returnTo of ['/profile/addresses','/profile/notifications'])
        assert.equal((await check('/shop-city',303,{...change,returnTo})).to,returnTo);
      await check('/shop-city',422,{...change,returnTo:'/profile/addresses/other'});
      const qty=role==='owner'?0:3;
      const result=(await check(changed.to,200)).body;
      assert.match(result,/src="\/catalogClient\.js\?v=\d+"/);
      assert.ok(result.includes('>'+qty+' шт.</dd>')&&!result.includes('>5 шт.</dd>'));
      await check('/cart/add',303,{kind:role,id:'5',token});
      const cart=(await check('/cart',200)).body;
      assert.match(cart,/src="\/shopCityClient\.js\?v=\d+"/);
      assert.ok(cart.includes(' · '+qty+' шт.'));
      for(const [body,active] of [[account,'account'],[result,'catalog'],[cart,'cart'],[(await check('/purchases',200)).body,'purchases']]){
        const nav=body.match(/<nav class="ll-nav"[^>]*>(.*?)<\/nav>/s)[1];
        const tabs=Array.from(nav.matchAll(/<a href="([^"]+)" aria-current="([^"]+)" data-section="([^"]+)"[^>]*>.*?<\/span>(?:<b id="ll-cart-label">)?([^<]+).*?<\/a>/gs));
        assert.deepEqual(tabs.map(([,href,,key,label])=>[href,key,label]),[
          ['/catalog','catalog','Каталог'],['/favorites','favorites','Избранное'],['/account','account','Кабинет'],
          ['/purchases','purchases','Заказы'],['/cart','cart','Корзина'],
          ['/profile','profile','Настройки']
        ]);
        assert.deepEqual(tabs.filter(m=>m[2]==='page').map(m=>m[3]),[active]);
      }
    }
    assert.ok(account.includes('data-home="'+role+'"'));
    assert.equal(account.split('class="ll-nav"').length,2);
    assert.match(account,/class="ll-nav"/);
    const fragment=async(path,mode,status)=>{
      const result=await fetch(origin+path,{headers:{origin,cookie:auth.cookie,'x-ll-catalog':mode}});
      assert.equal(result.status,status);
      return result.text();
    };
    if(role==='applicant'){
      for(const mode of ['list','mobile'])await fragment('/catalog',mode,403);
      await check('/catalog?basic=1',403);
    }
    else {
      const page=(await check('/catalog?q=ABC',200)).body;
      assert.match(page,/src="\/catalogClient.js\?v=\d+" nonce="/);
      assert.equal(page.split('class="dc-grid"').length,2);
      if(roles.shopper(role)){
        assert.ok(page.includes('class="skip" href="#catalog-content"'));
        assert.equal(page.split('id="catalog-content"').length,2);
        assert.ok(page.indexOf('id="catalog-content"')>page.indexOf('</header>'));
      }else assert.ok(page.includes('class="skip" href="#content"'));
      assert.doesNotMatch(page,/catalog-loading|catalog-grid|catalog-card/);
      assert.equal(page.includes('action="/cart/add"'),roles.shopper(role));
      await fragment('/catalog?q=ABC','mobile',400);
      const grid=await fragment('/catalog?q=ABC','list',200);
      assert.match(grid,/data-dc-fragment="list"/);
      assert.match(grid,/data-product="4"/);
      assert.ok(page.includes(grid.slice(grid.indexOf('>')+1,-6)));
      assert.equal(grid.includes('action="/cart/add"'),roles.shopper(role));
      assert.match(await fragment('/catalog?q=ABC','suggest',200),/dc-option-product/);
      await fragment('/catalog','other',400);
      if(roles.shopper(role))for(const mode of ['mobile','list','suggest'])
        await fragment('/catalog?kind='+(role==='owner'?'breeder':'owner'),mode,403);
    }
    await check('/roles/'+role,303);
    await check('/roles/'+(role==='admin'?'manager':'admin'),403);
    await check('/login',403,admin);
    if(role==='manager'){
      const page=await check('/manager/v2-orders',200);
      assert.ok(page.body.includes('id="df-picker-open"')&&!page.body.includes('Выберите клиента'));
    }
    if(role==='applicant'){
      assert.match(body,/action="\/application"/);
      await check('/club',200);
    }else await check('/club',403);
    if(role==='lead'){
      assert.equal(auth.to,'/');
      assert.match((await check('/team',200)).body,/Заказы отдела/);
    }
    if(roles.shopper(role)){
      assert.equal(auth.to,'/catalog');
      for(const entry of ['/','/login','/access','/roles/'+role])
        assert.equal((await check(entry,303)).to,'/catalog',entry);
      const catalog=await check('/catalog?basic=1',200);
      assert.match(catalog.body,/action="\/cart\/add"/);
      await check('/catalog?kind='+(role==='owner'?'breeder':'owner'),403);
      await check('/catalog?kind=owner&kind=breeder',400);
    }
    if(!roles.staff(role)){
      await check('/applications',403);
      await check('/applications',403,{token,action:'approve',id:'1'});
      assert.doesNotMatch(body,/Private buyer|\/cjm|\/manager\/v2-orders/);
      for(const path of ['/orders/17','/manager/orders/new?team=1','/manager/v2-orders','/manager/v2-orders/products'])
        await check(path,403);
      for(const path of ['/search','/manager/v2-orders/clients','/manager/v2-orders/addresses','/manager/v2-orders/new'])
        await check(path,403,{token});
    }else{
      const order=await check('/orders/17',200);
      assert.match(order.body,/Private buyer/);
      if(role!=='admin')assert.doesNotMatch(order.body,/PRIVATE|\/draft|\/cjm/);
    }
    if(!['lead','admin'].includes(role))await check('/team',403);
    if(role!=='admin'){
      await check('/roles',403);
      await check('/roles',403,{...issue('owner'),token});
      await check('/roles',403,{role:'admin',token});
      await check('/cjm',403);
      await check('/state',403);
      await check('/orders/17/draft',403,{token});
    }
  }
  const shop=secrets.get('owner');
  const owner=clients.get('owner');
  await visit('/profile',303,{token:owner.token,action:'save',name:'Только владелец'},owner.cookie);
  assert.match((await visit('/catalog',200)).body,/name="catalog" value="auto"/);
  for(const kind of ['owner','breeder']){
    const into=await visit('/login',303,{...secrets.get(kind),catalog:'auto'});
    assert.equal(into.to,'/catalog');
    assert.match((await visit(into.to,200,null,into.cookie)).body,/class="dc-grid"/);
    assert.ok((await visit(into.to+'?basic=1',200,null,into.cookie)).body.includes('name="kind" value="'+kind+'"'));
    const saved=await visit('/profile',200,null,into.cookie);
    assert.match(saved.body,/<script src="\/shopCityClient\.js\?v=\d+" nonce="[\w-]+" defer(?:="")?>/);
    const client=(await visit('/shopCityClient.js?v=4',200,null,into.cookie)).body;
    assert.equal(client,require('../uiAssets.mts').read('shopHeader'));
    assert.equal(saved.body.split('src="/uiRuntime.js').length,2);
    assert.doesNotMatch(saved.body,/catalogClient\.js/);
    assert.equal(saved.body.includes('Только владелец'),kind==='owner');
    assert.ok(saved.body.includes('<option value="'+(kind==='owner'?'СПБ':'Краснодар')+'" selected'));
  }
  await visit('/login',401,{...secrets.get('applicant'),catalog:'auto'});
  await visit('/login',401,{...shop,role:'admin'});
  await visit('/login',401,{...shop,catalog:'manager'});
  await visit('/login',401,{...shop,catalog:'breeder'});
  await visit('/login',401,{...shop,phone:'shadow.manager'});
  const applicant=clients.get('applicant'),manager=clients.get('manager');
  const invite='/application?kind=owner';
  assert.match((await visit(invite,200)).body,/name="resume" value="\/application\?kind=owner"/);
  assert.equal((await visit(invite,303,null,manager.cookie)).to,'/account');
  const loginInvite=await visit('/login',303,{...secrets.get('applicant'),resume:invite});
  assert.equal(loginInvite.to,invite);
  const formInvite=(await visit(invite,200,null,loginInvite.cookie)).body;
  assert.match(formInvite,/<input(?=[^>]*name="kind")(?=[^>]*value="owner")(?=[^>]*type="radio")(?=[^>]*required)[^>]*checked/i);
  assert.match(formInvite,/<div class="[^"]*\bcab-kennel\b[^"]*">[^]*?<input[^>]*name="kennel"/);
  assert.match(formInvite,/<input[^>]*name="breeds"/);
  await visit('/application',303,{token:applicant.token,action:'submit',kind:'owner',pet:'dog',city:'Казань',breeds:'Колли'},applicant.cookie);
  const inbox=await visit('/applications',200,null,manager.cookie);
  assert.match(inbox.body,/Колли/);
  const id=inbox.body.match(/name="id" value="([^"]+)"/)[1];
  await visit('/applications',403,{action:'approve',id,token:applicant.token},manager.cookie);
  await visit('/applications',303,{token:inbox.token,action:'approve',id},manager.cookie);
  await visit('/applications',409,{token:inbox.token,action:'reject',id},manager.cookie);
  assert.match((await visit('/application',200,null,applicant.cookie)).body,/Одобрена/);
  await visit('/catalog',403,null,applicant.cookie);
  const current=()=>store.profiles.get('manager').version;
  const replace=issue('manager',current());
  const newPass=issuedPassword((await visit('/roles',200,replace,root.cookie)).body);
  await visit('/roles',409,replace,root.cookie);
  await visit('/orders/17',403,null,manager.cookie);
  await visit('/login',401,secrets.get('manager'));
  const updated={phone:'shadow.manager',password:newPass};
  const again=await visit('/login',303,updated);
  await visit('/orders/17',200,null,again.cookie);
  await visit('/roles',303,{...issue('manager',current()),action:'revoke'},root.cookie);
  await visit('/orders/17',403,null,again.cookie);
  await visit('/login',401,updated);
  epoch='2';
  for(const role of ['admin','lead','owner','breeder','applicant'])
    assert.equal((await visit('/account',303,null,clients.get(role).cookie)).to,'/');
  await visit('/login',401,secrets.get('lead'));
  assert.equal(store.trials().length,0);
});
test('Проверка выпуска не публикует данные клиентов и не сохраняет покупки',async t=>{
  const ctx=fixture(t);
  const checkout=require('../v2Checkout.cts').checkout();
  t.after(()=>checkout.close());
  const flags=await require('../roleChecks.cts').check({...ctx,checkout});
  assert.deepEqual(Object.keys(flags).sort(),[...roles.names,...roles.names.map(role=>role+'Account'),
    'previewRoles','previewCustomer','previewExit','ownerCities','breederCities','ownerCart','breederCart',
    'roleLogin','managerDefaults','leadDefaults','archivePhone','orderDetail','ownerProfile','breederProfile','ownerPurchase','breederPurchase','ownerSupply','breederSupply','applicationReview','isolated','singleRole','revocation'].sort());
  for(const [key,v] of Object.entries(flags))assert.equal(v,true,key);
  for(const role of roles.names)assert.equal(ctx.store.profiles.get(role),null);
  for(const role of roles.names.filter(roles.shopper))assert.equal(ctx.store.profiles.get('cart/personal/'+role),null);
  assert.deepEqual(ctx.store.status().count,1);
  assert.equal(ctx.store.trials().length,0);
});

test('Проверка кабинетов разделяет свои заказы и заказы коллег, включая отсутствие назначений',async t=>{
  const ctx=fixture(t),{store}=ctx;
  const checkout=require('../v2Checkout.cts').checkout();
  t.after(()=>checkout.close());
  const base=store.get('17'),buyer={...base.related.buyer,role:'breeder',verified:[]};
  const managers=[{id:10,name:'Сотрудник'},{id:11,name:'Коллега'}];
  store.page(managers.map(({id},n)=>({id:String(17+n),events:[],related:{buyer},
    order:{...base.order,id:17+n,onec_manager_id:id,created_at:new Date(2026,11,10+n).toISOString()}})));
  store.publish({count:2,readOnly:true,source:'test'},new Date().toISOString());
  for(const group of [managers,[]]){
    const index=require('../history.cts').compile({customers:[buyer],contacts:[],managers:group,
      orders:[],owners:new Map()},store);
    assert.equal(index.visible.length,2);
    const flags=await require('../roleChecks.cts').check({...ctx,checkout,index});
    for(const role of ['manager','lead','admin'])assert.equal(flags[role+'Account'],true,role);
  }
  assert.equal(store.trials().length,0);
});

test('Проверка ролей учитывает XML, склад и действующий тариф для товара под обеспечение',async t=>{
  const ctx=fixture(t,true);
  const {desk,snapshot,store}=ctx;
  const checkout=require('../v2Checkout.cts').checkout();
  t.after(()=>checkout.close());
  const terms=require('../deskTerms.mts');
  const settings=terms.config({paymentOptionsVersion:3,payments:['online'],courier_price:250,free_from:5000});
  assert.equal(require('../catalogSearch.cts').search(snapshot,'owner',{}).xml,true);
  const options=await desk.options(),checked=[];
  desk.terms={settings:async()=>settings,quote:async()=>({quote:{price:250,dates:[]}}),
    validate:async(b,goods,entry)=>{
      checked.push([b.method,b.expected_delivery,b.payment]);
      return terms.terms({settings},b,goods,entry);
    }};
  for(const pickup of [[],[{point:'Варшавка',city:'Москва',address:'Пример, 7'}]]){
    desk.options=async()=>({...options,pickup});
    const flags=await require('../roleChecks.cts').check({...ctx,checkout});
    assert.deepEqual(Object.keys(flags).filter(k=>!flags[k]),[]);
    assert.equal(store.trials().length,0);
  }
  assert.deepEqual(checked,[
    ['courier','250','online'],['courier','250','online'],
    ['pickup','0','online'],['pickup','0','online']
  ]);
});
