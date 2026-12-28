'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const config = require('../src/config');
const { createApp } = require('../src/app');

const settings = {
  LL_MODE: 'preview', RAILWAY_ENVIRONMENT_NAME: 'staging', RAILWAY_PROJECT_NAME: 'ligalap-v2-test',
  RAILWAY_SERVICE_NAME: 'll-preview', RAILWAY_GIT_BRANCH: 'integration/ll-v2',
  DATABASE_URL: 'postgresql://postgres:fixture@postgres.railway.internal:5432/railway',
  PUBLIC_URL: 'https://ll-preview.railway.internal', RAILWAY_PRIVATE_DOMAIN:'ll-preview.railway.internal',
  SESSION_SECRET: 's'.repeat(40), LL_PREVIEW_PASSWORD: 'p'.repeat(36)
};

test('ISO-01 stand fails closed before loading DB or jobs', () => {
  for (const key of ['LL_MODE','SESSION_SECRET','LL_PREVIEW_PASSWORD','DATABASE_URL','RAILWAY_PROJECT_NAME',
    'RAILWAY_ENVIRONMENT_NAME','RAILWAY_GIT_BRANCH','ONEC_USER','SBER_PROD_PASSWORD','SMSC_LOGIN',
    'CATALOG_FEED_URL','CATALOG_S3_ENDPOINT','TELEGRAM_BOT_TOKEN','SMTP_URL','YANDEX_MAPS_KEY',
    'ADMIN_PHONE','KENNEL_DOMAIN','PGHOST','PUBLIC_URL']) {
    assert.throws(()=>config.preparePreview({...settings,[key]:'unexpected'}),/LL_PREVIEW_CONFIG/,key);
  }
  for (const url of ['postgres://db.external.invalid/db',settings.DATABASE_URL+'?host=outside.invalid',
      settings.DATABASE_URL.replace(':5432',':9999'),settings.DATABASE_URL.replace('postgres.railway.internal','postgres.railway.internal.invalid')]) {
    assert.throws(()=>config.preparePreview({...settings,DATABASE_URL:url}), /LL_PREVIEW_CONFIG/);
  }
  const p=spawnSync(process.execPath,['src/server.js','--preview'],{
    encoding:'utf8',env:{...settings,ONEC_ODATA_URL:'https://private.invalid'},timeout:4000
  });
  assert.equal(p.status,1);
  assert.match(p.stderr,/LL_PREVIEW_CONFIG/);
  assert.doesNotMatch(p.stderr,/private.invalid|fixture/);
});

test('ISO-01 never schedules external work or sends even manual requests', async () => {
  const { sandbox } = require('../src/services/v2/iso');
  assert.deepEqual(await sandbox({}, {mode:'preview',adapter:'live'}),{allowed:false});
  assert.deepEqual(await sandbox({}, {mode:'preview',adapter:'fake'}),{allowed:true});
  const p=spawnSync(process.execPath,['-e',`
    const assert=require('node:assert/strict');
    require('./src/config').preparePreview(process.env);
    assert.equal(require('./src/jobs').startJobs(),false);
    assert.throws(()=>require('node:net').connect(443,'outside.invalid'),/LL_PREVIEW_NETWORK/);
    assert.throws(()=>require('node:https').request('https://outside.invalid'),/LL_PREVIEW_NETWORK/);
    Promise.all([
      assert.rejects(fetch('https://outside.invalid'),/LL_PREVIEW_NETWORK/),
      assert.rejects(require('./src/phones').sendMessage('+70000000000','test'),/LL_PREVIEW_NETWORK/)
    ]).catch(e=>{console.error(e);process.exitCode=1});
  `],{env:settings,encoding:'utf8',timeout:6000});
  assert.equal(p.status,0,p.stderr);
});

test('ISO-01 password covers static files, callbacks and user pages before session; health is public', async t => {
  const old=process.env;
  process.env={...old,...settings};
  delete process.env.PUBLIC_URL; // loopback origin for the local HTTP fixture
  t.after(()=>{process.env=old;});
  const session=require('express-session');
  const app=createApp({store:new session.MemoryStore()});
  const server=app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const get=(path,auth,method='GET')=>fetch(base+path,{method,redirect:'manual',headers:auth?{
    Authorization:'Basic '+Buffer.from('test:'+auth).toString('base64')}:{}});
  for (const [path,method] of [['/style.css'],['/p/46'],['/tg/hook/1','POST'],['/health','POST'],['/']]) {
    const r=await get(path,'wrong',method);
    assert.equal(r.status,401,path);
    assert.equal(r.headers.get('set-cookie'),null);
    assert.match(r.headers.get('www-authenticate'),/Basic/);
  }
  assert.equal((await get('/health')).status,200);
  const ok=await get('/style.css',settings.LL_PREVIEW_PASSWORD);
  assert.equal(ok.status,200);
  assert.match(ok.headers.get('content-security-policy'),/connect-src 'self'/);
  assert.match(ok.headers.get('x-robots-tag'),/noindex/);
  assert.equal(ok.headers.get('referrer-policy'),'same-origin');
  assert.match(String(require('../src/views').layout({body:'test',bare:true})),/Тестовый стенд/);
});

test('ISO-04 only authorised users see an active posted address', async () => {
  const { addressPolicy }=require('../src/services/v2/iso');
  const ctx={mayViewAddresses:true};
  assert.equal((await addressPolicy(ctx,{status:'Отменен',posted:true})).visible,false);
  assert.equal((await addressPolicy(ctx,{status:'Закрыт',posted:true})).visible,true);
  assert.equal((await addressPolicy({},{status:'Закрыт',posted:true})).visible,false);
  assert.equal((await addressPolicy(ctx,{status:'Закрыт',posted:false})).visible,false);
});

test('ISO-05 paused billing reads both existing attempts only through the simulator', async () => {
  const { switches } = require('../src/services/v2/iso');
  const seen = [];
  const ctx={adapters:{bank:async (url,{body})=>{
    seen.push([new URL(url).pathname.split('/').at(-1),JSON.parse(body).orderNumber]);
    return Response.json({errorCode:'0',orderStatus:0});
  }},pendingNumbers:['TEST-A','TEST-B'],source:'fake'};
  const input={feature:'billing',enabled:false,pending:2};
  const result=await switches(ctx,input);
  assert.equal(result.newCharges,0);
  assert.equal(result.checked,2);
  assert.deepEqual(seen,[['getOrderStatusExtended.do','TEST-A'],['getOrderStatusExtended.do','TEST-B']]);
  await assert.rejects(switches({...ctx,source:'live'},input));
  await assert.rejects(switches({...ctx,adapters:{bank:fetch}},input));
  await assert.rejects(switches(ctx,{...input,enabled:true}));
  assert.equal(seen.length,2);
});

test('ISO-05 preview refuses registration even on a misconfigured manual payment path', async () => {
  const {createOrderGateway}=require('../src/payments/gateway');
  const {enabled}=require('../src/payments/orderBalance');
  const env={...settings,SBER_ORDER_LINKS:'1',SBER_PROD_USERNAME:'test',SBER_PROD_PASSWORD:'fake'};
  const seen=[];
  const bank=createOrderGateway(env,async url=>{
    seen.push(url);
    return Response.json({errorCode:'0',orderStatus:0});
  });
  await assert.rejects(bank.call('register',{amount:100}));
  await assert.rejects(bank.call('decline',{orderNumber:'TEST-A'}));
  assert.equal(seen.length,0);
  assert.equal(enabled(env),false);
});
test('ISO-01 · согласованный публичный домен открывает главную без Basic, роли остаются закрыты', async t=>{
  const host='demo-staging.up.railway.app';
  const old=process.env;
  process.env={...old,...settings,RAILWAY_PUBLIC_DOMAIN:host,LL_PREVIEW_PUBLIC_HOST:host,PUBLIC_URL:'https://'+host};
  t.after(()=>{process.env=old;});
  const session=require('express-session');
  const app=createApp({store:new session.MemoryStore()});
  const server=app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  t.after(()=>server.close());
  const get=(path,hostname=host,proto='https')=>new Promise((resolve,reject)=>{
    require('node:http').get({host:'127.0.0.1',port:server.address().port,path,
      headers:{host:hostname,'x-forwarded-proto':proto}},r=>{
      let body='';
      r.setEncoding('utf8');
      r.on('data',chunk=>{body+=chunk;});
      r.on('end',()=>resolve({code:r.statusCode,headers:r.headers,body}));
    }).on('error',reject);
  });
  const page=await get('/');
  assert.equal(page.code,200);
  assert.match(page.body,/Тестовый стенд/);
  assert.match(page.headers['x-robots-tag'],/noindex/);
  assert.match(page.headers['cache-control'],/no-store/);
  assert.match(page.headers['content-security-policy'],/connect-src 'self'/);
  assert.equal(page.headers['www-authenticate'],undefined);
  assert.equal((await get('/style.css')).code,200);
  assert.equal((await get('/login')).code,200);
  for(const path of ['/app/shop','/manager/crm/clients','/admin/iam-sms','/admin/exchange']){
    const response=await get(path);
    assert.ok([302,303,403].includes(response.code),path+' '+response.code);
    assert.equal(response.headers['www-authenticate'],undefined);
    if(response.code!==403)assert.ok(['/', '/login'].includes(response.headers.location),path);
  }
  assert.equal((await get('/','wrong.up.railway.app')).code,401);
  assert.equal((await get('/',host,'http')).code,401);
  assert.equal((await get('/',settings.RAILWAY_PRIVATE_DOMAIN)).code,401);
  for(const LL_PREVIEW_PUBLIC_HOST of [undefined,'','other.up.railway.app']){
    let challenged=false;
    const middleware=require('../src/http/preview').previewAccess({...process.env,LL_PREVIEW_PUBLIC_HOST});
    const response={set(){return this;},status(n){challenged=n===401;return this;},send(){}};
    middleware({secure:true,path:'/',method:'GET',get:k=>k==='host'?host:undefined},response,()=>assert.fail('closed preview exposed'));
    assert.ok(challenged);
  }
});

test('ISO-02 PAY-02 MSG-05 · тестовая ссылка не ведёт на рабочую оплату',()=>{
 const {url}=require('../src/services/v2/msgContent');
 const host='test-lap.up.railway.app';
 const testSite={...settings,RAILWAY_PUBLIC_DOMAIN:host,LL_PREVIEW_PUBLIC_HOST:host,PUBLIC_URL:'https://'+host};
 assert.equal(url(123,testSite),'https://'+host+'/p/123');
 for(const env of [{},settings,{...testSite,LL_PREVIEW_PUBLIC_HOST:''},
   {...testSite,PUBLIC_URL:'https://outside.invalid'},{...testSite,RAILWAY_PROJECT_NAME:'other'}]){
   assert.equal(url(123,env),'/p/123');
 }
});
