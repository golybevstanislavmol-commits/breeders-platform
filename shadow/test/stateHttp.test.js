'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {setImmediate}=require('node:timers/promises');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');

const login=['/login',{phone:'70000000000',password:'test'}];
async function setup(t,options={}){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const access={login:async()=>({id:'1',epoch:'0'}),current:async()=>true};
  const server=web({store,access,status:()=>store.status(),...options});
  const responses=[];
  server.prependListener('request',(_,res)=>responses.push(res));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,fields,cookie=''){
    const res=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie},
      ...(fields&&{method:'POST',body:new URLSearchParams(fields)})});
    return {status:res.status,body:await res.text(),cookie:res.headers.get('set-cookie'),to:res.headers.get('location')};
  }
  // Observe the actual ServerResponse before releasing the commit. No timing
  // assumption about how long the client takes to see the headers.
  async function hold(...requests){
    const reached=Promise.withResolvers(),commit=Promise.withResolvers();
    const start=responses.length;
    let remaining=requests.length;
    store.drain=()=>{
      if(--remaining===0)reached.resolve();
      return commit.promise;
    };
    const calls=requests.map(args=>visit(...args));
    assert.equal(await Promise.race([reached.promise,...calls]),undefined,'response bypassed persistence');
    await setImmediate();
    for(const res of responses.slice(start))assert.equal(res.headersSent,false);
    return error=>{
      if(error)commit.reject(error);
      else commit.resolve();
      return Promise.all(calls);
    };
  }
  return {store,visit,hold,origin};
}

function unavailable(response){
  assert.equal(response.status,503);
  assert.equal(response.to,null);
  assert.equal(response.cookie,null);
  assert.doesNotMatch(response.body,/private failure|<form/i);
}

test('Вход и выход отправляют перенаправление и cookie только после сохранения сеанса',async t=>{
  const {store,hold}=await setup(t);
  const accept=await hold(login);
  const [opened]=await accept();
  assert.equal(opened.status,303);
  assert.equal(opened.to,'/account');
  assert.match(opened.cookie,/^ll_shadow=[\w-]+;.*HttpOnly/);
  const cookie=opened.cookie.split(';')[0],sid=cookie.split('=')[1];
  const {token}=store.sessions.load(sid,Date.now());
  const logout=await hold(['/logout',{token},cookie]);
  const [closed]=await logout();
  assert.equal(closed.status,303);
  assert.equal(closed.to,'/');
  assert.match(closed.cookie,/^ll_shadow=;.*Max-Age=0/);
  assert.equal(store.sessions.load(sid,Date.now()),null);
});

test('Сбой общей записи отменяет и редирект входа, и ожидающий ответ страницы',async t=>{
  const {hold}=await setup(t);
  const finish=await hold(login,['/login']);
  for(const response of await finish(Error('private failure')))unavailable(response);
});

test('Сбой записи выхода не отправляет заголовки успешного выхода',async t=>{
  const {store,visit,hold}=await setup(t);
  const {cookie:header}=await visit(...login);
  const cookie=header.split(';')[0],{token}=store.sessions.load(cookie.split('=')[1],Date.now());
  const finish=await hold(['/logout',{token},cookie]);
  const [response]=await finish(Error('private failure'));
  unavailable(response);
});

test('Недоступное хранилище возвращает 503 до запроса и при потере связи во время входа',async t=>{
  const {store,visit}=await setup(t);
  let online=false,calls=0;
  store.available=()=>online;
  store.drain=()=>{calls++;online=false;throw Error('V2_STATE_OFFLINE')};
  unavailable(await visit(...login));
  assert.equal(calls,0);
  online=true;
  unavailable(await visit(...login));
  assert.equal(calls,1);
});

test('Сбой записи профиля не отменяет ответ о принятом заказе V2, пробный заказ требует сохранения',async t=>{
  const buyer={id:15,role:'breeder',epoch:4};
  const index={users:new Map([[buyer.id,buyer]])};
  const {store,hold,origin}=await setup(t,{
    liveAccess:{login:async()=>null,current:async()=>true},orders:{},desk:{},
    history:{current:()=>index},catalog:()=>({stale:false})
  });
  function request(role,path){
    const sid=randomBytes(32).toString('base64url'),token=randomUUID();
    const identity={id:role==='manager'?'3':'15',role,live:true,version:'one',epoch:'4',staffEpoch:'0',
      ...(role==='breeder'&&{customerId:buyer.id})};
    // A short remaining lifetime forces a renewal. A failed write must strip
    // the new cookie even when the receipt itself can still be delivered.
    store.sessions.save(sid,{identity,role,origin,token,expires:Date.now()+600000});
    return [path,{token},'ll_shadow='+sid];
  }
  const receipt='/v2/orders/'+randomUUID();
  let shopUrl=receipt,deskUrl=receipt;
  t.mock.method(require('../shop.cts'),'handle',async({redirect})=>redirect(shopUrl));
  t.mock.method(require('../desk.cts'),'submit',async()=>({url:deskUrl}));
  const submit=()=>hold(request('breeder','/checkout'),request('manager','/manager/v2-orders/new'));
  const committed=await submit();
  const [shop,desk]=await committed(Error('private failure'));
  assert.equal(shop.status,303);
  assert.equal(shop.to,receipt);
  assert.equal(shop.cookie,null);
  assert.equal(desk.status,200);
  assert.deepEqual(JSON.parse(desk.body),{url:receipt});
  assert.equal(desk.cookie,null);
  assert.equal(desk.to,null);
  shopUrl='/purchases?order=q'+randomUUID();
  deskUrl='/manager/v2-orders/'+randomUUID();
  const local=await submit();
  for(const response of await local(Error('private failure')))unavailable(response);
});
