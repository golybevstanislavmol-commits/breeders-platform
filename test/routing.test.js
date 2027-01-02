'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {gateway} = require('../routing.cts');
const main = 'www.ligalap.ru';
const ip = '203.0.113.8';
process.env.PUBLIC_URL = 'https://' + main;
process.env.NODE_ENV = 'production';

async function listen(t,server) {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  return server.address().port;
}
async function setup(t,mode,remote,legacy) {
  const upstream = await listen(t,remote);
  const dial = (options,reply)=>{
    assert.equal(options.hostname,'ll-shadow.railway.internal');
    assert.equal(options.port,8080);
    return http.request({...options,hostname:'127.0.0.1',port:upstream},reply);
  };
  const port = await listen(t,gateway(mode,dial,legacy));
  return (path,headers={},body,method=body===undefined?'GET':'POST')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port,method,path,headers:{
      host:main,'x-forwarded-proto':'https','x-real-ip':ip,
      'content-type':'application/x-www-form-urlencoded',origin:'https://'+main,...headers
    }},res=>{
      let result='';
      res.setEncoding('utf8');
      res.on('data',chunk=>result+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:result}));
    });
    req.on('error',reject);
    req.end(body);
  });
}

test('maintenance · только старые публичные ссылки, их файлы, колбэк и проверка сервиса',async t=>{
  assert.throws(()=>gateway(''),/V2_ROUTING/);
  const call=await setup(t,'maintenance',http.createServer(()=>assert.fail('upstream')));
  assert.equal((await call('/health',{host:'healthcheck.railway.app'})).status,200);
  for(const path of ['/login','/catalog','/v2/pay/abc','/admin/payments','/style.css?v=999','/catalog-img/a/160.webp']){
    assert.equal((await call(path)).status,503,path);
  }
  assert.equal((await call('/checkout',{},'action=create')).status,503);
  assert.equal((await call('/pay',{host:'rose.ligalap.ru'})).status,503);
  for (const path of ['/pay','/pay/result?orderId=x']) {
    const page=await call(path);
    assert.equal(page.status,200,path);
    assert.match(page.body,/action="\/pay\/open"/);
    assert.equal(page.headers['set-cookie'],undefined);
    for(const [,url] of page.body.matchAll(/(?:src|href)="(\/[^"]+)"/g))
      assert.equal((await call(url)).status,200,url);
  }
  assert.match((await call('/paymentItems.js?v=1')).body,/pay-items/);
  assert.equal((await call('/p/1/items',{origin:'https://rose.ligalap.ru'},'digits=0000')).status,403);
  assert.equal((await call('/api/sber/orders/aa.'+'b'.repeat(43),{origin:'https://bank.invalid'},'')).status,404);
});
test('live · допустимы только проверенные домены, служебные пути и подмена заголовков закрыты',async t=>{
  const received=[];
  const call=await setup(t,'live',http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    received.push({headers:req.headers,url:req.url,body});
    res.setHeader('set-cookie',['__Host-ll_v2=session; Secure; Path=/','__Host-club=bad; Secure']);
    res.setHeader('X-Private','blocked');
    res.end('V2');
  }),(req,res)=>res.end('legacy'));
  for(const host of ['ll-shadow.railway.internal:8080','localhost','www.ligalap.ru.example','extra.rose.ligalap.ru','evil.invalid'])
    assert.equal((await call('/login',{host})).status,403);
  for(const fields of [{'x-forwarded-host':'evil.invalid'},{'x-forwarded-proto':'http'},{'x-real-ip':'bad'}])
    assert.equal((await call('/login',fields)).status,403);
  for(const path of ['/ready','/cjm-summary','/cjm-evidence','/catalog-summary'])
    assert.equal((await call(path)).status,403);
  assert.equal((await call('//external.com')).status,400);
  assert.equal((await call('/p/42')).body,'legacy');
  assert.equal((await call('/api/sber/orders/aa.'+'b'.repeat(43),{},'')).body,'legacy');
  assert.equal(received.length,0);
  const result=await call('/v2/pay/abc?x=1',{'x-forwarded-for':'198.51.100.1','x-catalog-check':'private',
    'authorization':'Bearer bad','cookie':'__Host-club=bad; __Host-ll_v2=good','x-ll-cart':'update'},'a=1');
  assert.equal(result.body,'V2');
  assert.equal(result.headers['x-private'],undefined);
  assert.deepEqual(result.headers['set-cookie'],['__Host-ll_v2=session; Secure; Path=/']);
  const [{headers:h,url,body}]=received;
  assert.equal(body,'a=1'); assert.equal(url,'/v2/pay/abc?x=1');
  assert.equal(h.host,main); assert.equal(h['x-forwarded-host'],main);
  assert.equal(h['x-real-ip'],ip); assert.equal(h['x-forwarded-for'],ip);
  assert.equal(h['x-ll-cart'],'update'); assert.equal(h['x-forwarded-proto'],'https');
  assert.equal(h.authorization,undefined); assert.equal(h['x-catalog-check'],undefined);
  assert.equal(h.cookie,'__Host-ll_v2=good');
  const thumb='/payment-photo/8306504722cc23ba0dffdc29da29a1db.webp';
  assert.equal((await call(thumb)).body,'V2');
  assert.equal(received.at(-1).url,thumb);
  for (const host of ['ligalap.ru','rose.ligalap.ru']) {
    const res=await call('/pay',{host,cookie:'__Host-ll_v2=bad'});
    assert.equal(res.body,'V2');assert.equal(res.headers['set-cookie'],undefined);
    assert.equal(received.at(-1).headers.host,host);assert.equal(received.at(-1).headers.cookie,undefined);
  }
});
test('live · потеря ответа после POST не повторяет заказ',async t=>{
  let count=0;
  const call=await setup(t,'live',http.createServer(req=>{ count++;req.socket.destroy(); }));
  assert.equal((await call('/v2/orders',{},'save=1')).status,502);
  assert.equal(count,1);
});
test('Действующий подписанный колбэк и платёж по номеру используют только прежние обработчики',async t=>{
  const payments=require('../src/payments/orderLinks');
  let preview;
  t.mock.method(payments,'service',()=>({
    async preview(id){ preview=id;return null; }
  }));
  const db=require('../src/db').pool;
  const writes=[];
  t.mock.method(db,'query',async(sql,args)=>{writes.push({sql,args});return {rows:[]}});
  const call=await setup(t,'live',http.createServer(()=>assert.fail('upstream')));
  assert.equal((await call('/p/123')).status,404);
  assert.equal(preview,'123');
  const secret=process.env.SESSION_SECRET;
  process.env.SESSION_SECRET='test-only-callback';
  t.after(()=>{if(secret===undefined) delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret});
  const data=require('../src/payments/sberRegistration').registration({
    code:'a'.repeat(22),bank_number:'123',amount_kopecks:100,expires_at:new Date(Date.now()+900000)
  });
  const path=new URL(data.dynamicCallbackUrl).pathname;
  assert.equal((await call(path,{host:'other.ligalap.ru'},'')).status,404);
  assert.equal(writes.length,0);
  assert.equal((await call(path+'?operation=deposited',{origin:'https://bank.invalid'},'')).status,200);
  assert.equal(writes.length,1);
  assert.match(writes[0].sql,/UPDATE order_payment_links SET next_check=now/);
  assert.deepEqual(writes[0].args,['123']);
});
