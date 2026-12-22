const test = require('node:test');
const assert = require('node:assert/strict');
const {once,EventEmitter} = require('node:events');
const {X509Certificate} = require('node:crypto');
const https = require('node:https');
const tls = require('node:tls');
const {Readable} = require('node:stream');
const {withCertificate,russianRootFingerprint} = require('../src/payments/bankTransport');
const express = require('express');
const T = require('../src/payments/tbank');
const {callback} = require('../src/payments/routes');

// Контрольный пример https://developer.tbank.ru/eacq/intro/developer/notification
const env = {TBANK_TEST_TERMINAL_KEY:'1234567890DEMO', TBANK_TEST_PASSWORD:'11111111111'};
const notification = {
  TerminalKey:'1234567890DEMO', OrderId:'000000', Success:true, Status:'AUTHORIZED',
  PaymentId:'0000000', ErrorCode:'0', Amount:'1111', CardId:'000000', Pan:'200000******0000',
  ExpDate:'1111', RebillId:'000000',
  Token:'1c0964277d0213349243065a0d5b838b8e90d2d25f740d0f2767836e710e80c8',
};

test('Подпись из примера Т-Банка, только простые поля верхнего уровня',()=>{
  assert.equal(T.token(notification,env.TBANK_TEST_PASSWORD),notification.Token);
  assert.ok(T.verified({...notification,DATA:{a:1},Receipt:{Items:[]}},env));
  for (const patch of [{Amount:1112},{Success:false},{Token:'xyz'},{Password:'fake'},{TerminalKey:'ABC'}])
    assert.equal(T.verified({...notification,...patch},env),false);
  assert.equal(T.verified(notification,{}),false);
  assert.equal(T.paymentId(9007199254740992),null);
  assert.equal(T.paymentId('9007199254740992'),'9007199254740992');
});

test('Только DEMO, одностадийная оплата и чтение статуса. Пароль не уходит в банк',async()=>{
  const requests=[];
  const send=async(url,opts)=>{
    requests.push(url);
    assert.equal(opts.method,'POST');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers['Content-Type'],'application/json');
    const data=JSON.parse(opts.body);
    assert.equal(data.TerminalKey,env.TBANK_TEST_TERMINAL_KEY);
    assert.equal(data.Token,T.token(data,env.TBANK_TEST_PASSWORD));
    assert.ok(!opts.body.includes(env.TBANK_TEST_PASSWORD));
    assert.ok(!Object.hasOwn(data,'Password'));
    return Response.json({Success:true});
  };
  const init={PayType:'O',Amount:1000,OrderId:'LLT01',DATA:{OperationInitiatorType:'0'}};
  for (const change of [{TBANK_TEST_TERMINAL_KEY:'1234567890'},{TBANK_TEST_PASSWORD:''},{TBANK_TEST_TERMINAL_KEY:''}])
    await assert.rejects(T.gateway({...env,...change},send).call('Init',init));
  const bank=T.gateway(env,send);
  for (const patch of [{PayType:'T'},{CustomerKey:'id'},{Recurrent:'Y'},{Receipt:{}}])
    await assert.rejects(bank.call('Init',{...init,...patch}));
  for (const op of ['Cancel','Confirm','Charge','FinishAuthorize']) await assert.rejects(bank.call(op,{}));
  assert.equal(requests.length,0);
  await bank.call('Init',init);
  await bank.call('GetState',{PaymentId:'123'});
  await bank.call('CheckOrder',{OrderId:'LLT01'});
  assert.deepEqual(requests,['Init','GetState','CheckOrder'].map(p=>'https://securepay.tinkoff.ru/v2/'+p));
});

test('TLS Т-Банка проверяет имя сервера и отпечаток дополнительного корня только для этого запроса',async t=>{
  const calls=[];
  t.mock.method(https,'request',(url,options,receive)=>{
    const req=new EventEmitter();
    req.end=body=>{
      calls.push({url,options,body});
      const stream=Readable.from([Buffer.from('{"Success":'),Buffer.from('true}')]);
      receive(Object.assign(stream,{statusCode:200}));
    };
    return req;
  });
  const bank=T.gateway(env);
  assert.deepEqual(await bank.call('CheckOrder',{OrderId:'LLT01'}),{Success:true});
  const {url,options,body}=calls[0];
  assert.equal(url,'https://securepay.tinkoff.ru/v2/CheckOrder');
  assert.equal(options.method,'POST');
  assert.equal(options.headers['Content-Type'],'application/json');
  assert.equal(JSON.parse(body).OrderId,'LLT01');
  assert.equal(options.agent,false);
  assert.equal(options.rejectUnauthorized,true);
  assert.equal(options.checkServerIdentity,tls.checkServerIdentity);
  assert.equal(options.minVersion,'TLSv1.2');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options.ca.slice(0,-1),tls.rootCertificates);
  const root=new X509Certificate(options.ca.at(-1));
  assert.ok(root.ca);
  assert.equal(root.fingerprint256,russianRootFingerprint);
  assert.throws(()=>withCertificate(url,options,tls.rootCertificates[0],russianRootFingerprint),{code:'tls'});
  assert.equal(calls.length,1);
});

test('TLS Т-Банка различает сбои без выдачи текста ответа, перехода по редиректу или повтора',async t=>{
  const replies=[
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY','tls'],['ERR_TLS_CERT_ALTNAME_INVALID','tls'],
    ['ETIMEDOUT','timeout'],[302,'http'],[503,'http'],[200,'response'],
  ];
  let cause;
  const request=t.mock.method(https,'request',(_url,_options,receive)=>{
    const req=new EventEmitter();
    req.end=()=>{
      if (typeof cause==='string') return req.emit('error',Object.assign(new Error('private'),{code:cause}));
      const stream=Readable.from([Buffer.from('private')]);
      receive(Object.assign(stream,{statusCode:cause,headers:{location:'https://example.org'}}));
    };
    return req;
  });
  for (const [failure,expected] of replies) {
    cause=failure;
    await assert.rejects(T.gateway(env).call('Init',{PayType:'O',Amount:1000,OrderId:'LLT01'}),err=>{
      assert.equal(err.code,expected);
      assert.doesNotMatch(err.message,/private/);
      assert.equal(err.cause,undefined);
      return true;
    });
  }
  assert.equal(request.mock.callCount(),replies.length);
});

test('Переход только на HTTPS-форму оплаты банка',()=>{
  for (const v of ['https://pay.tbank.ru/new/abc123','https://securepay.tinkoff.ru/rest/Authorize/A_B-2'])
    assert.equal(T.paymentURL(v),v);
  for (const v of ['https://pay.tbank.ru.example/new/pay','http://pay.tbank.ru/new/pay',
    'https://pay.tbank.ru@other.ru/new/pay','https://test@pay.tbank.ru/new/pay',
    'https://pay.tbank.ru/new/','https://pay.tbank.ru/new/a/b','https://pay.tbank.ru/new/abc#bad',
    'https://pay.tbank.ru:444/new/pay','https://pay.tbank.ru/redirect?to=other'])
    assert.equal(T.paymentURL(v),null);
});

test('HTTP-уведомление Т-Банка получает OK только после проверки и принятия',async t=>{
  const app=express();
  const service={ready:true,notify:async body=>T.verified(body,env)};
  callback(app,{ready:false},service);
  const previous=process.env.PUBLIC_URL;
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{
    server.close();
    if (previous===undefined) delete process.env.PUBLIC_URL;
    else process.env.PUBLIC_URL=previous;
  });
  await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  process.env.PUBLIC_URL='https://'+host;
  const post=(body,type='application/json')=>fetch('http://'+host+'/hooks/tbank/test',{
    method:'POST',headers:{'Content-Type':type},body
  });
  for (const response of [
    await post(JSON.stringify(notification)),
    await post(new URLSearchParams(notification),'application/x-www-form-urlencoded')
  ]) {
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^text\/plain/);
    assert.equal(await response.text(),'OK');
  }
  assert.equal((await post(JSON.stringify({...notification,Amount:1112}))).status,400);
  assert.equal((await post('{')).status,400);
  assert.equal((await post('test','text/plain')).status,415);
  service.notify=async()=>{throw new Error('database');};
  assert.equal((await post(JSON.stringify(notification))).status,503);
  process.env.PUBLIC_URL='https://other.example';
  assert.equal((await post(JSON.stringify(notification))).status,404);
});
