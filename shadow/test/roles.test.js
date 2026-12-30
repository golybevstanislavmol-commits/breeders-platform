'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {web}=require('../http');
const {openStore}=require('../store');
const {build}=require('../catalog');
const roles=require('../roles');

function fixture(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  store.page([{id:'17',order:{id:17,user_id:42,total:1,status:'new',items:[],details:{},manager_note:'PRIVATE'},
    related:{buyer:{id:42,name:'Private buyer',phone:'+70000000007',email:'PRIVATE'}},events:[]}]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const snapshot=build({expected:1,source:'test',readOnly:true,rows:[{id:4,sku:'ABC',name:'Тест',pack:'1 кг',brand:'Тест',
    cents:11000,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}]},'test',Date.now());
  const desk={options:async()=>({pickup:[],warehouses:[{id:'Москва',name:'Москва'}],managers:[{name:'Тест',id:1,revision:0,value:'1:0'}]})};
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
  for(const destination of ['/','/login','/profile','/catalog','/manager/v2-orders','/manager/orders/new?team=1']){
    const {body}=await visit(destination,200);
    assert.match(body,/name="phone" data-phone="login"/);
    assert.match(body,/<script src="\/deskPhone\.js" nonce="[\w-]+" defer><\/script>/);
    assert.doesNotMatch(body,/Private buyer/);
  }
  assert.doesNotMatch(links,/Private buyer|\/roles\/both|Две роли|Заводчик и владелец/);
  for(const role of roles.names){
    assert.ok(links.includes('/roles/'+role));
    const login=await visit('/roles/'+role,200);
    assert.ok(!login.token&&login.body.includes('name="role" value="'+role+'"'));
    if(role!=='admin')assert.ok(login.body.includes('value="shadow.'+role+'"'));
    if(role==='admin')assert.match(login.body,/type="tel" name="phone" data-phone="number"/);
    else {
      assert.match(login.body,/name="phone" value="shadow\.[a-z]+" readonly/);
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
      const password=result.body.match(/<label>Пароль<input value="([\w-]{43})"/)?.[1];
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
    assert.ok(account.includes('data-home="'+role+'"'));
    assert.match(account,/class="ll-top-menu"/);
    assert.match(account,/class="ll-nav"/);
    const fragment=async(path,mode,status)=>{
      const result=await fetch(origin+path,{headers:{origin,cookie:auth.cookie,'x-ll-desktop':mode}});
      assert.equal(result.status,status);
      return result.text();
    };
    if(role==='applicant'){
      for(const mode of ['list','mobile'])await fragment('/catalog',mode,403);
      await check('/catalog?basic=1',403);
    }
    else {
      const shell=(await check('/catalog',200)).body;
      assert.match(shell,/src="\/desktopCatalogClient.js" nonce="/);
      assert.match(shell,/id="catalog-loading"/);
      assert.doesNotMatch(shell,/catalog-card|dc-card|<img\b|action="\/cart\/add"/);
      const mobile=await fragment('/catalog?q=ABC','mobile',200);
      assert.match(mobile,/data-dc-fragment="mobile"/);
      assert.match(mobile,/class="catalog-card"/);
      assert.doesNotMatch(mobile,/desktopCatalogClient|dc-card|<header/);
      assert.equal(mobile.includes('action="/cart/add"'),roles.shopper(role));
      const grid=await fragment('/catalog?q=ABC','list',200);
      assert.match(grid,/data-dc-fragment="list"/);
      assert.match(grid,/data-product="4"/);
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
    if(role==='lead')assert.match(body,/Заказы отдела/);
    if(roles.shopper(role)){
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
    assert.match((await visit(into.to,200,null,into.cookie)).body,/id="catalog-loading"/);
    assert.ok((await visit(into.to+'?basic=1',200,null,into.cookie)).body.includes('data-kind="'+kind+'"'));
    const saved=await visit('/profile',200,null,into.cookie);
    assert.equal(saved.body.includes('Только владелец'),kind==='owner');
  }
  await visit('/login',401,{...secrets.get('applicant'),catalog:'auto'});
  await visit('/login',401,{...shop,role:'admin'});
  await visit('/login',401,{...shop,catalog:'manager'});
  await visit('/login',401,{...shop,catalog:'breeder'});
  await visit('/login',401,{...shop,phone:'shadow.manager'});
  const applicant=clients.get('applicant'),manager=clients.get('manager');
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
  const newPass=(await visit('/roles',200,replace,root.cookie)).body.match(/<label>Пароль<input value="([\w-]{43})"/)[1];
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
  const empty=Object.fromEntries(require('../../src/cities').stores.map(name=>[name,0]));
  ctx.desk.availability=()=>({stocks:new Map([[4,empty]])});
  const checkout=require('../v2Checkout').checkout();
  t.after(()=>checkout.close());
  const flags=await require('../roleChecks').check({...ctx,checkout});
  assert.deepEqual(Object.keys(flags).sort(),[...roles.names,...roles.names.map(role=>role+'Account'),
    'previewRoles','previewCustomer','previewExit',
    'managerDefaults','leadDefaults','archivePhone','orderDetail','ownerProfile','breederProfile','ownerPurchase','breederPurchase','ownerSupply','breederSupply','applicationReview','isolated','singleRole','revocation'].sort());
  for(const [key,v] of Object.entries(flags))assert.equal(v,true,key);
  for(const role of roles.names)assert.equal(ctx.store.profiles.get(role),null);
  assert.deepEqual(ctx.store.status().count,1);
  assert.equal(ctx.store.trials().length,0);
});
