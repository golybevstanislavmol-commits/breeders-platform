'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {openStore}=require('../store.cts');
const {validate}=require('../server.cts');
const {web}=require('../http.cts');
const secret=()=>randomBytes(32).toString('base64url');
const {ownerAccess}=require('../access.mts');
const bcrypt=require('bcryptjs');
function makeOwner(password){
  const account={id:'1',epoch:'0',hash:bcrypt.hashSync(password,4)};
  const access=ownerAccess({SHADOW_SOURCE_URL:'test',SHADOW_PHONE:'70000000000'},
    async (_url,phone,opts)=>phone!=='+70000000000'?null:
      {id:account.id,epoch:account.epoch,...(opts.includeHash?{hash:account.hash}:{})});
  return {access,account};
}
const setup=()=>({
  RAILWAY_PROJECT_NAME:'ligalap-v2-test',RAILWAY_ENVIRONMENT_NAME:'staging',RAILWAY_SERVICE_NAME:'ll-shadow',
  RAILWAY_GIT_BRANCH:'integration/ll-v2',RAILWAY_VOLUME_MOUNT_PATH:'/data',SHADOW_MODE:'training',
  SHADOW_PHONE:'70000000000',SHADOW_PASSWORD:secret(),SHADOW_KEY:secret(),SHADOW_SOURCE_URL:'postgresql://test:example@postgres.railway.internal:5432/railway'
});
test('Сервис не принимает обычную конфигурацию сайта или публичный домен',()=>{
  const env=setup();
  assert.equal(validate(env),'/data/training.sqlite');
  const domain='ll-shadow-staging.up.railway.app';
  assert.equal(validate({...env,RAILWAY_PUBLIC_DOMAIN:domain,SHADOW_PUBLIC_HOST:domain}),'/data/training.sqlite');
  assert.throws(()=>validate({...env,RAILWAY_PUBLIC_DOMAIN:domain,SHADOW_PUBLIC_HOST:'bad.invalid'}));
  for(const opt of [{DATABASE_URL:'wrong'},{ONEC_PASSWORD:'wrong'},{SBER_TEST:'x'},{ADMIN_PHONE:'x'},
    {RAILWAY_PUBLIC_DOMAIN:'example.invalid'},{SHADOW_ONEC_USER:'x'},{RAILWAY_SERVICE_NAME:'web'},
    {SHADOW_MODE:'mirror'},{RAILWAY_GIT_BRANCH:'other'},{RAILWAY_VOLUME_MOUNT_PATH:''},
    {SHADOW_KEY:env.SHADOW_PASSWORD},{RAILWAY_PROJECT_NAME:'breeders-platform'}])assert.throws(()=>validate({...env,...opt}));
  const adjacent={...env,SHADOW_PASSWORD:undefined,SHADOW_PUBLIC_HOST:domain,RAILWAY_PUBLIC_DOMAIN:domain,RAILWAY_PROJECT_NAME:'breeders-platform',RAILWAY_ENVIRONMENT_NAME:'production',SHADOW_MODE:'mirror'};
  assert.equal(validate(adjacent),'/data/mirror.sqlite');
  assert.throws(()=>validate({...adjacent,SHADOW_SOURCE_URL:'postgres://u:p@external.example.com/db'}));
  assert.throws(()=>validate({...env,SHADOW_SOURCE_URL:undefined,SHADOW_MODE:'mirror'}));
  assert.throws(()=>validate({...adjacent,SHADOW_PASSWORD:secret()}));
  assert.throws(()=>validate({...adjacent,SHADOW_SOURCE_URL:undefined}));
  assert.throws(()=>validate({...adjacent,SHADOW_PHONE:'bad'}));
});
async function run(t){
  let now=Date.now();
  const password=secret(),store=openStore(':memory:',secret());
  const item={id:'1',order:{id:1,status:'confirmed',items:[],address:'ул. Тестовая',total:'1.00'},events:[],
    related:{buyer:{name:'Скрытый заказ',phone:'+70000000001'}}};
  store.page([item]);store.publish({count:1,source:'example',readOnly:true},new Date().toISOString());
  const {access,account}=makeOwner(password);
  const srv=web({store,training:true,access,clock:()=>now,status:()=>({...store.status(),training:true,source:'ready',onec:'waiting'})});
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  t.after(()=>{srv.close();srv.closeAllConnections();store.close()});
  const url='http://127.0.0.1:'+srv.address().port;
  let cookie;
  async function call(path,body,code,origin=url){
    const res=await fetch(url+path,{headers:{origin,...(cookie?{cookie}:{})},redirect:'manual',
      ...(body?{method:'POST',body:new URLSearchParams(body)}:{})});
    const html=await res.text();
    assert.equal(res.status,code,path);
    assert.match(res.headers.get('cache-control'),path==='/deskPhone.js'?/private, no-cache/:/no-store/);
    assert.match(res.headers.get('content-security-policy'),/default-src 'none'/);
    if(html.includes('data-phone=')){
      const nonce=html.match(/<script src="\/deskPhone\.js\?v=\d+" nonce="([\w-]+)" defer(?:="")?><\/script>/)?.[1];
      assert.ok(nonce&&nonce.length>=32);
      const policy=res.headers.get('content-security-policy');
      assert.ok(policy.includes("script-src 'nonce-"+nonce+"'"));
      assert.doesNotMatch(policy,/unsafe-inline|unsafe-eval|connect-src/);
    }
    if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
    return html;
  }
  return {url,call,store,password,account,expire:()=>{now+=31*60000}};
}
test('Готовность V2 ждёт локальные данные, последующий отказ 1С не отключает каталог',async t=>{
  const store=openStore(':memory:',secret());
  let snapshot,matched=false;
  const srv=web({store,access:makeOwner('x').access,catalog:()=>snapshot,
    status:()=>({independent:true,readOnly:matched,matched})});
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  t.after(()=>{srv.close();srv.closeAllConnections();store.close()});
  const code=async path=>(await fetch('http://127.0.0.1:'+srv.address().port+path)).status;
  assert.equal(await code('/live'),200);
  assert.equal(await code('/health'),503);
  matched=true;
  assert.equal(await code('/health'),503);
  snapshot={readOnly:true};
  assert.equal(await code('/health'),200);
  matched=false;
  snapshot.stale=true;
  assert.equal(await code('/health'),200);
});

test('Состояние источников только у администратора, без текста внешних ошибок',()=>{
  const render=(role,last)=>require('../view.cts').cjm({role,token:'token',status:{training:false},
    stock:{last,fresh:false,at:'2026-12-30T08:05:43Z'},snapshot:{xmlAt:'2026-12-25T11:06:16+03:00',xmlSource:'cache'}});
  assert.match(render('admin','HTTP403'),/30.12.2026, 11:05 МСК[\s\S]+HTTP 403[\s\S]+не подтверждена[\s\S]+сохранённая копия/);
  assert.doesNotMatch(render('lead','HTTP403'),/Источники данных|HTTP 403/);
  assert.doesNotMatch(render('admin','secret-response'),/secret-response/);
});

test('Закрытая карточка, поиск, запрет внешних POST, проба в копии, проверка версии и выход',async t=>{
  const {call,password,store}=await run(t);
  assert.equal(await call('/health',null,200),'ok');
  const publicPage=await call('/',null,200);assert.ok(!publicPage.includes('Скрытый заказ'));
  assert.match(publicPage,/<input(?=[^>]*type="tel")(?=[^>]*name="phone")[^>]*data-phone="number"/);
  assert.match(await call('/deskPhone.js',null,200),/deskPhone\.bind/);
  await call('/state',null,403);await call('/orders/1',null,403);
  await call('/cjm',null,403);await call('/cjm-summary',null,403);
  await call('/login',{password:'incorrect'},401);
  await call('/login',{password,phone:'79999999999'},401);
  await call('/login',{password},403,'https://example.invalid');
  await call('/login',{password,phone:'+7 (000) 000-00-00'},303);
  const summary=JSON.parse(await call('/state',null,200));assert.equal(summary.count,1);
  const list=await call('/',null,200);assert.match(list,/Данные для ознакомления/);
  assert.doesNotMatch(list,/class="new-order"/);
  assert.doesNotMatch(await call('/catalog',null,200),/class="new-order"/);
  for(const path of ['/manager/v2-orders','/manager/orders/new','/admin/desk/new','/manager/v2-orders/create'])
    await call(path,null,404);
  assert.match(await call('/cjm',null,200),/Сверка CJM/);
  await call('/cjm-summary',null,404);
  const token=list.match(/name="token" value="([^"]+)"/)[1];
  assert.match(await call('/search',{token,q:'Скрытый'},200),/Скрытый заказ/);
  assert.match(await call('/search',{token,q:'8 (000) 000‑00‑01'},200),/Найдено · 1/);
  const path='/orders/1';
  const page=await call(path,null,200);
  assert.match(page,/ул. Тестовая/);
  const form={action:'save',revision:'1',status:'cancelled',total:'5,10',note:'<svg>',token};
  await call(path+'/draft',{...form,token:'other'},403);
  await call(path+'/draft',{...form,status:'invalid'},422);
  await call(path+'/draft',{...form,revision:'2'},409);
  await call(path+'/draft',form,303);
  assert.match(await call(path,null,200),/&lt;svg&gt;/);
  assert.equal(store.get(1).order.total,'1.00');assert.equal(store.get(1).draft.total,'5.10');
  await call(path+'/draft',{...form,action:'clear'},303);
  assert.equal(store.get(1).draft,null);assert.equal(store.status().changes,0);
  for(const blocked of ['/admin/exchange','/pay/confirm','/app/checkout','/orders/1/cancel','/manager/v2-notifications'])
    await call(blocked,{token},404);
  await call('/logout',{token},303);await call(path,null,403);
});
test('Истечение сессии и ограничение попыток входа',async t=>{
  const {call,password,expire}=await run(t);
  await call('/login',{password,phone:'+7 (000) 000-00-00'},303);expire();await call('/state',null,403);
  for(let i=0;i<12;i++)await call('/login',{password:'wrong'},401);
  const limited=await call('/login',{phone:'+7 (000) 000-00-00',password},429);
  assert.ok(limited.includes('value="+7 (000) 000-00-00"'));
  assert.ok(!limited.includes(password));
});

test('Публичный адрес разрешает только HTTPS, форму своего домена и защищённую сессию',async t=>{
  const domain='ll-shadow-staging.up.railway.app',password=secret(),phone='70000000000';
  const store=openStore(':memory:',secret());
  const srv=web({store,status:()=>({count:0,training:true}),access:makeOwner(password).access,training:true,publicHost:domain});
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  t.after(()=>{srv.close();srv.closeAllConnections();store.close()});
  const call=(options={})=>new Promise((resolve,reject)=>{
    const request=require('node:http').request({hostname:'127.0.0.1',port:srv.address().port,
      method:'POST',path:'/login',headers:{host:domain,'x-forwarded-proto':'https',origin:'https://'+domain,
        'content-type':'application/x-www-form-urlencoded',...options}},res=>{
          res.resume();res.once('end',()=>resolve(res));
        });
    request.on('error',reject);request.end(new URLSearchParams({phone,password}).toString());
  });
  assert.equal((await call({host:'other.example.invalid'})).statusCode,403);
  assert.equal((await call({'x-forwarded-proto':'http'})).statusCode,403);
  assert.equal((await call({origin:'null'})).statusCode,403);
  assert.equal((await call({origin:'https://other.example.invalid'})).statusCode,403);
  const result=await call();
  assert.equal(result.statusCode,303);
  assert.match(result.headers['set-cookie'][0],/^__Host-ll_shadow=.*HttpOnly; SameSite=Strict;.*; Secure$/);
  assert.equal(result.headers['referrer-policy'],'same-origin');
});
test('Смена пароля на сайте немедленно отзывает доступ к карточкам и локальным изменениям',async t=>{
  const {call,password,account}=await run(t),phone='8 (000) 000-00-00';
  await call('/login',{phone,password},303);
  const token=(await call('/',null,200)).match(/name="token" value="([^"]+)"/)[1];
  const changed=secret();
  account.epoch='1';account.hash=bcrypt.hashSync(changed,4);
  await call('/orders/1/draft',{token,action:'save',revision:1,total:'7',status:'delivered',note:''},303);
  await call('/orders/1',null,403);await call('/login',{phone,password},401);
  await call('/login',{phone,password:changed},303);
  assert.doesNotMatch(await call('/orders/1',null,200),/Сохранённые изменения/);
  account.epoch='2';await call('/state',null,303);await call('/state',null,403);
});
test('Сводка готовности доступна только на внутреннем адресе без клиентских данных',async t=>{
  const domain='ll-shadow-production.up.railway.app';
  const srv=web({store:{},status:()=>({source:'ready',count:15,owner:true,matched:true,readOnly:true,syncedAt:'2026-12-29T00:00:00Z',linked:1,failed:0,utAt:'2026-12-29T00:00:00Z',onec:'ready'}),
    access:makeOwner(secret()).access,publicHost:domain});
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  t.after(()=>{srv.close();srv.closeAllConnections()});
  const get=headers=>new Promise((resolve,reject)=>{
    require('node:http').get({hostname:'127.0.0.1',port:srv.address().port,path:'/ready',headers},res=>{
      let body='';res.on('data',b=>body+=b);res.once('end',()=>resolve([res.statusCode,body]));
    }).once('error',reject);
  });
  assert.deepEqual(await get({host:domain,'x-forwarded-proto':'https'}),[403,'']);
  const host='ll-shadow.railway.internal:8080';
  assert.deepEqual(await get({host,'x-forwarded-host':domain}),[403,'']);
  const [code,body]=await get({host});
  assert.equal(code,200);assert.ok(JSON.parse(body).complete);
  assert.doesNotMatch(body,/phone|pass|count|name|hash|epoch|token/i);
});

test('Логотип и значок вкладки доступны до входа, без сторонних источников картинок',async t=>{
  const {url}=await run(t);
  const page=await fetch(url+'/login');
  const policy=page.headers.get('content-security-policy');
  assert.deepEqual(policy.split('; ').filter(s=>s.startsWith('img-src')),["img-src 'self'"]);
  const html=await page.text();
  assert.equal(html.match(/class="ll-brand"/g)?.length,1);
  assert.equal(html.match(/rel="icon"/g)?.length,1);
  for(const [path,type] of [['/brand/ligalap.svg?v=2','image/svg+xml'],['/favicon.ico?v=2','image/x-icon']]){
    assert.ok(html.includes('"'+path+'"'));
    const response=await fetch(url+path);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),type);
    const body=Buffer.from(await response.arrayBuffer());
    if(type==='image/svg+xml'){
      assert.match(body.toString(),/<title>ЛигаЛап<\/title>/);
      assert.doesNotMatch(body.toString(),/<script|<foreignObject|href=/);
    }else{
      assert.equal(body.readUInt32LE(0),65536);
      assert.ok(body.readUInt16LE(4)>=2);
      const fallback=await fetch(url+'/favicon.ico');
      assert.deepEqual(Buffer.from(await fallback.arrayBuffer()),body);
    }
  }
});

test('Статика отмечена версией по содержимому. Личные страницы и старые URL не сохраняются надолго',async t=>{
  const {url}=await run(t);
  const response=await fetch(url+'/');
  const path=(await response.text()).match(/href="(\/style.css\?v=\d+)"/)[1];
  assert.match(response.headers.get('cache-control'),/no-store/);
  const css=await fetch(url+path);
  assert.equal(css.status,200);
  assert.match(css.headers.get('cache-control'),/immutable/);
  assert.equal(css.headers.get('content-encoding'),'gzip');
  assert.equal(css.headers.get('vary'),'Accept-Encoding');
  const tag=css.headers.get('etag');
  const raw=await fetch(url+path,{headers:{'Accept-Encoding':'gzip;q=0, identity','If-None-Match':tag}});
  assert.equal(raw.status,200);
  assert.equal(raw.headers.get('content-encoding'),null);
  assert.notEqual(raw.headers.get('etag'),tag);
  assert.equal(await raw.text(),await css.clone().text());
  assert.equal(path,'/style.css?v='+require('node:crypto').createHash('sha256').update(await css.text()).digest().readUIntBE(0,6));
  assert.equal((await fetch(url+path,{headers:{'If-None-Match':tag}})).status,304);
  for(const old of ['/style.css?v=123','/catalogClient.js']){
    const legacy=await fetch(url+old);
    assert.equal(legacy.status,200);
    assert.match(legacy.headers.get('cache-control'),/no-cache/);
  }
});
