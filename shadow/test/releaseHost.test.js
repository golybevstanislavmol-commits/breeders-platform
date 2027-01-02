'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {validate}=require('../server.cts');
const {productionHost,railwayHost,production,publicHost,paymentLink,releaseBranch}=require('../publicHost.mts');
const {createHints}=require('../addressHints.mts');
const url='postgres://a:b@postgres-gegq.railway.internal/ligalap_v2';
const env={RAILWAY_PROJECT_NAME:'breeders-platform',RAILWAY_ENVIRONMENT_NAME:'production',
  RAILWAY_SERVICE_NAME:'ll-shadow',RAILWAY_GIT_BRANCH:releaseBranch,RAILWAY_VOLUME_MOUNT_PATH:'/data',
  SHADOW_MODE:'mirror',SHADOW_IMPORT:'off',SHADOW_PUBLIC_HOST:railwayHost,RAILWAY_PUBLIC_DOMAIN:railwayHost,
  SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_KEY:randomBytes(32).toString('base64url'),
  V2_SETTINGS:'local',V2_PUBLIC_HOST:productionHost,V2_ORDER_MODE:'prepared'};
test('Рабочий домен допускается только в выделенной версии V2 с независимой базой',()=>{
  assert.equal(validate(env),'/data/mirror.sqlite');
  assert.equal(publicHost(env),'www.ligalap.ru');
  for(const change of [{RAILWAY_GIT_BRANCH:'main'},{RAILWAY_GIT_BRANCH:'integration/ll-v2'},
    {V2_PUBLIC_HOST:'ligalap.ru'},{V2_PUBLIC_HOST:'www.ligalap.ru.bad'},{SHADOW_IMPORT:'once'},
    {SHADOW_MODE:'training'},{V2_SETTINGS:'capture'},{RAILWAY_SERVICE_NAME:'web'}]){
    assert.equal(production({...env,...change}),false);
    assert.throws(()=>validate({...env,...change}));
  }
  const shadow={...env,RAILWAY_GIT_BRANCH:'integration/ll-v2',V2_PUBLIC_HOST:undefined};
  assert.equal(validate(shadow),'/data/mirror.sqlite');
  assert.throws(()=>validate({...shadow,V2_ORDER_MODE:'live'}));
  const link='/v2/pay/'+'a'.repeat(43);
  assert.ok(paymentLink('https://www.ligalap.ru'+link,env));
  for(const host of [railwayHost,'www.ligalap.ru.attacker.invalid','www.ligalap.ru@bad.test','ligalap.ru']){
    assert.equal(paymentLink('https://'+host+link,env),false);
  }
  assert.equal(paymentLink('https://www.ligalap.ru'+link,shadow),false);
});
test('Подсказки адреса в V2 используют разрешённый рабочий Referer',async()=>{
  let sent=false;
  const suggest=createHints({env:{...env,SHADOW_YANDEX_SUGGEST_KEY:'fixture'},request:async(url,options)=>{
    sent=true;
    assert.equal(options.method,'GET');
    assert.equal(options.headers.Referer,'https://www.ligalap.ru/');
    return Response.json({results:[]});
  }});
  await suggest({city:'Москва',street:'Тверская, дом 1'},{session:{},interactive:true});
  assert.equal(sent,true);
});
