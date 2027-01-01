'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {mkdtempSync,readFileSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {request}=require('node:http');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const roles=require('../roles.mts');

const day=86400000;
const secret=()=>randomBytes(32).toString('base64url');

// Reopen the same volume with a new web process and the same public origin.
// Only loopback HTTP is used. Accounts and the clock are local fixtures.
async function fixture(t,desk){
  const dir=mkdtempSync(join(tmpdir(),'ll-session-')),file=join(dir,'mirror.sqlite');
  const key=secret(),password=secret(),publicHost='shadow.example.invalid';
  const owner={id:'1',epoch:'2'},access={
    login:async(name,pw)=>name==='root'&&pw===password?{...owner}:null,
    current:async u=>u.id===owner.id&&u.epoch===owner.epoch
  };
  const liveAccess={
    isOwner:name=>name==='root',
    login:async(id,pw)=>pw===password&&/^\d+$/.test(id)?
      {live:true,id,role:'manager',epoch:'1',staffEpoch:'1',version:'rev-'+id}:null,
    current:async u=>u.version==='rev-'+u.id
  };
  let server,store,now=Date.now();
  async function close(){
    if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    store?.close();
    server=store=null;
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})});
  async function restart(){
    await close();
    store=openStore(file,key);
    server=web({store,publicHost,access,liveAccess,desk,clock:()=>now,status:store.status});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  }
  await restart();
  async function visit(path,status,session,fields){
    const headers={host:publicHost,origin:'https://'+publicHost,'x-forwarded-proto':'https',
      cookie:session?.cookie||'','content-type':'application/x-www-form-urlencoded'};
    const res=await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:server.address().port,path,headers,
        method:fields?'POST':'GET',agent:false},resolve);
      req.on('error',reject);
      req.end(fields?new URLSearchParams(fields).toString():undefined);
    });
    let body='';
    for await(const chunk of res.setEncoding('utf8'))body+=chunk;
    assert.equal(res.statusCode,status,path);
    const setCookie=res.headers['set-cookie']?.[0];
    return {body,setCookie,cookie:setCookie?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1],to:res.headers.location};
  }
  const login=(phone='root')=>visit('/login',303,null,{phone,password});
  return {login,visit,restart,owner,access,advance:ms=>{now+=ms},file,password};
}

test('Активность продлевает сеанс на 90 дней. Срок сохраняется на диске и истекает при бездействии',async t=>{
  const {login,visit,restart,advance,file,password}=await fixture(t);
  const first=await login('25');
  assert.match(first.setCookie,/^__Host-ll_shadow=.*HttpOnly; SameSite=Strict; Max-Age=7776000; Secure$/);
  const page=await visit('/account',200,first);
  assert.ok(page.token);
  advance(day+1);
  const active=await visit('/account',200,page);
  assert.match(active.setCookie,/Max-Age=7776000; Secure/);
  await restart();
  const disk=readFileSync(file);
  for(const value of [password,active.cookie.split('=')[1],page.token])assert.equal(disk.includes(value),false);
  advance(89*day);
  const continued=await visit('/account',200,active);
  assert.equal(continued.token,page.token);
  await visit('/roles',403,continued);
  advance(89*day);
  assert.equal((await visit('/style.css',200,continued)).setCookie,undefined);
  assert.equal((await visit('/logout',403,continued,{token:'stale'})).setCookie,undefined);
  advance(day+1);
  await restart();
  await visit('/account',403,continued);
});

test('Выход сохраняется после перезапуска и не затрагивает второй браузер',async t=>{
  const {login,visit,restart}=await fixture(t);
  const first=await visit('/account',200,await login()),second=await login();
  const result=await visit('/logout',303,first,{token:first.token});
  assert.match(result.setCookie,/Max-Age=0/);
  await restart();
  await visit('/account',403,first);
  await visit('/account',200,second);
});

test('Запоздалый запрос другой вкладки не возобновляет сеанс после выхода',async t=>{
  const {login,visit,restart,advance,access}=await fixture(t);
  const user=await visit('/account',200,await login());
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const current=access.current;
  access.current=async u=>{
    access.current=current;
    started.resolve();
    await release.promise;
    return current(u);
  };
  advance(day);
  const late=visit('/account',403,user);
  await Promise.race([started.promise,late.then(()=>assert.fail('Нет проверки полномочий'))]);
  try{await visit('/logout',303,user,{token:user.token})}
  finally{release.resolve()}
  assert.equal((await late).setCookie,undefined);
  await restart();
  await visit('/account',403,user);
});

test('Медленный ответ после проверки прав не заменяет cookie нового входа',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const desk={options(){started.resolve();return release.promise}};
  const {login,visit,advance}=await fixture(t,desk);
  const user=await visit('/account',200,await login('25'));
  advance(day);
  const late=visit('/profile',403,user);
  await Promise.race([started.promise,late.then(()=>assert.fail('Нет запроса настроек'))]);
  try{
    await visit('/logout',303,user,{token:user.token});
    const next=await login('25');
    assert.notEqual(next.cookie,user.cookie);
    await visit('/account',200,next);
  }finally{release.resolve({})}
  assert.equal((await late).setCookie,undefined);
});

test('Вход 51-го пользователя не завершает чужой сеанс',async t=>{
  const {login,visit,restart}=await fixture(t);
  const first=await login('10');
  for(let i=11;i<=60;i++)await login(String(i));
  await visit('/account',200,first);
  await restart();
  await visit('/account',200,first);
});

test('Смена прав администратора отзывает восстановленный сеанс, в том числе в роли покупателя',async t=>{
  const {login,visit,restart,owner}=await fixture(t);
  const admin=await visit('/account',200,await login());
  await visit('/preview',303,admin,{action:'start',role:'owner',token:admin.token});
  owner.epoch='3';
  await restart();
  const result=await visit('/account',303,admin);
  assert.equal(result.to,'/');
  assert.match(result.setCookie,/Max-Age=0/);
  await restart();
  await visit('/account',403,admin);
});

for(const role of ['breeder','owner'])test('«Войти как» сохраняет роль и открытую форму после обновления · '+roles.title(role),async t=>{
  const {login,visit,restart}=await fixture(t);
  const admin=await visit('/account',200,await login());
  await visit('/preview',303,admin,{action:'start',role,token:admin.token});
  const before=await visit('/account',200,admin);
  assert.ok(before.token&&before.token!==admin.token);
  await restart();
  const after=await visit('/account',200,before);
  assert.match(after.body,/ll-preview-bar/);
  assert.ok(after.body.includes(roles.title(role)));
  assert.equal(after.token,before.token);
  await visit('/roles',403,after);
  await visit('/preview',403,after,{action:'exit',token:admin.token});
  await visit('/preview',303,after,{action:'exit',token:before.token});
  await restart();
  const restored=await visit('/account',200,after);
  assert.match(restored.body,/ll-preview-roles/);
  assert.doesNotMatch(restored.body,/ll-preview-bar/);
  assert.notEqual(restored.token,after.token);
  await visit('/roles',200,restored);
});
