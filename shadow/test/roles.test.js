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
  const desk={options:async()=>({pickup:[],warehouses:[{id:'Москва',name:'Москва'}],managers:[{name:'Тест',value:'1:0'}]})};
  const status={...store.status(),owner:true,readOnly:true,training:false,matched:true};
  return {store,desk,snapshot,status};
}
test('Ссылки на семь кабинетов требуют входа. Права на каждую операцию проверяются на сервере',async t=>{
  const {store,desk,snapshot,status}=fixture(t);
  let valid=true;
  const server=web({store,desk,catalog:()=>snapshot,status:()=>status,
    access:{login:async(_phone,pwd)=>pwd==='correct'?{id:5}:null,current:async()=>valid}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const visit=async(path,code,b,credential=cookie)=>{
    const res=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie:credential},
      ...(b&&{method:'POST',body:new URLSearchParams(b)})});
    assert.equal(res.status,code,path);
    if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
    const body=await res.text();
    return {body,token:body.match(/name="token" value="([^"]+)"/)?.[1],to:res.headers.get('location')};
  };
  const links=(await visit('/roles',200)).body;
  assert.doesNotMatch(links,/Private buyer/);
  await visit('/roles/constructor',404);
  await visit('/login',400,{password:'correct',role:'constructor'});
  await visit('/login',401,{password:'wrong',role:'manager'});
  const alias=await visit('/manager/orders/new?team=1',200);
  assert.match(alias.body,/name="role" value="manager"/);
  for(const role of ['admin','lead','manager','owner','breeder','both','applicant']){
    cookie='';
    assert.ok(links.includes('/roles/'+role));
    const login=await visit('/roles/'+role,200);
    assert.ok(!login.token&&login.body.includes('name="role" value="'+role+'"'));
    assert.doesNotMatch(login.body,/Private buyer/);
    const result=await visit('/login',303,{password:'correct',role});
    assert.equal(result.to,roles.home(role));
    const {body,token}=await visit(result.to,200);
    assert.ok(token);
    if(role==='manager')assert.ok(body.includes('id="df-picker-open"')&&!body.includes('Выберите клиента'));
    if(role==='applicant')assert.match(body,/action="\/application"/);
    if(role==='lead')assert.match(body,/Заказы отдела/);
    if(roles.shopper(role))assert.match(body,/action="\/cart\/add"/);
    if(!roles.staff(role)){
      await visit('/applications',403);
      await visit('/applications',403,{token,action:'approve',id:'1'});
      assert.doesNotMatch(body,/Private buyer|\/cjm|\/manager\/v2-orders/);
      for(const path of ['/orders/17','/manager/orders/new?team=1','/manager/v2-orders','/manager/v2-orders/products'])
        await visit(path,403);
      for(const path of ['/search','/manager/v2-orders/clients','/manager/v2-orders/addresses','/manager/v2-orders/new'])
        await visit(path,403,{token});
    }else{
      const order=await visit('/orders/17',200);
      assert.match(order.body,/Private buyer/);
      if(role!=='admin')assert.doesNotMatch(order.body,/PRIVATE|\/draft|\/cjm/);
    }
    if(role==='owner'||role==='breeder')await visit('/catalog?kind='+(role==='owner'?'breeder':'owner'),403);
    if(!['lead','admin'].includes(role))await visit('/team',403);
    if(role!=='admin'){
      await visit('/cjm',403);
      await visit('/state',403);
      await visit('/orders/17/draft',403,{token});
    }
    await visit('/roles',403,{role:'admin'});
    await visit('/roles',400,{token,role:'unknown'});
  }
  const app=await visit('/application',200);
  await visit('/application',303,{token:app.token,action:'submit',kind:'owner',pet:'dog',city:'Казань',breeds:'Колли'});
  const old=cookie,confirm=await visit('/roles/manager',200);
  assert.ok(confirm.token);
  await visit('/manager/v2-orders',403);
  await visit('/roles',303,{token:confirm.token,role:'manager'});
  assert.notEqual(cookie,old);
  const inbox=await visit('/applications',200);
  assert.match(inbox.body,/Колли/);
  const id=inbox.body.match(/name="id" value="([^"]+)"/)[1];
  await visit('/applications',403,{action:'approve',id});
  await visit('/applications',303,{token:inbox.token,action:'approve',id});
  await visit('/applications',409,{token:inbox.token,action:'reject',id});
  await visit('/roles',303,{token:inbox.token,role:'applicant'});
  const decided=await visit('/application',200);
  assert.match(decided.body,/Одобрена/);
  await visit('/roles',303,{token:decided.token,role:'manager'});
  await visit('/orders/17',403,null,old);
  await visit('/roles',403,{token:confirm.token,role:'admin'});
  valid=false;
  assert.equal((await visit('/orders/17',303)).to,'/');
  assert.equal(store.trials().length,0);
});
test('Проверка выпуска не публикует данные клиентов и не сохраняет покупки',async t=>{
  const ctx=fixture(t);
  const checkout=require('../v2Checkout').checkout();
  t.after(()=>checkout.close());
  const flags=await require('../roleChecks').check({...ctx,checkout});
  assert.deepEqual(Object.keys(flags).sort(),[...roles.names,'ownerPurchase','breederPurchase','applicationReview','isolated'].sort());
  for(const [key,v] of Object.entries(flags))assert.equal(v,true,key);
  assert.deepEqual(ctx.store.status().count,1);
  assert.equal(ctx.store.trials().length,0);
});
