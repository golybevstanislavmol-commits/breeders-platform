const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer, get } = require('node:http');
const { once } = require('node:events');
const { createGateway } = require('../src/payments/gateway');
const { send } = require('../src/phones');
const { startContext, contract } = require('./v2Context');

const input = { clock: '2026-11-20', source: 'fake' };

test('ISO-02 · отдельные БД, клиенты, часы и журнал отправок для каждого прогона', async () => {
  const phone = '+79000000042';
  const customers = async ctx => (await ctx.tx.query('SELECT phone FROM users WHERE NOT is_admin')).rows;
  const ctx = await startContext(input);
  let database;
  try {
    assert.equal(ctx.clock.now().toISOString(), '2026-11-20T00:00:00.000Z');
    database = (await ctx.tx.query('SELECT current_database() AS name')).rows[0].name;
    assert.deepEqual(await customers(ctx), []);
    const result = await fetch(ctx.base + '/register', {
      method: 'POST', redirect: 'manual',
      body: new URLSearchParams({ phone, password: 'test-only-password', name: 'Тест', consent: 'on' }),
    });
    assert.equal(result.headers.get('location'), '/app');
    assert.deepEqual(await customers(ctx), [{ phone }]);

    ctx.clock.advance(5000);
    assert.throws(() => ctx.clock.advance(-1), /clock/);
    assert.equal(await send(phone, '123456', 'register', ctx.adapters.sms, ctx.tx), true);
    assert.deepEqual(ctx.requests, [{
      adapter: 'sms', method: 'POST', host: 'smsc.ru', at: '2026-11-20T00:00:05.000Z',
    }]);
    ctx.emit({ kind: 'registered', aggregateId: 1 });
    assert.deepEqual(ctx.events, [{ kind: 'registered', aggregateId: 1 }]);
    assert.deepStrictEqual((await contract(ctx, { clock: '2026-11-20', source: 'fake' })).liveCalls, 0);
  } finally {
    await ctx.close();
  }

  const next = await startContext({ ...input, replies: { bank: { errorCode: '0', orderStatus: 2 } } });
  try {
    assert.notEqual((await next.tx.query('SELECT current_database() AS name')).rows[0].name, database);
    assert.equal((await next.tx.query('SELECT FROM pg_database WHERE datname=$1', [database])).rowCount, 0);
    assert.deepEqual(await customers(next), []);
    assert.equal(next.clock.now().toISOString(), '2026-11-20T00:00:00.000Z');
    assert.deepEqual(next.requests, []);
    assert.deepEqual(next.events, []);
    assert.notEqual(next.commandId, ctx.commandId);
    const bank = createGateway({ SBER_TEST_USERNAME: 'fake', SBER_TEST_PASSWORD: 'fake' }, next.adapters.bank);
    const status = await bank.call('getOrderStatusExtended', { orderNumber: 'test-only' });
    assert.equal(status.orderStatus, 2);
    assert.deepEqual(next.requests, [{
      adapter: 'bank', method: 'POST', host: 'ecomtest.sberbank.ru', at: '2026-11-20T00:00:00.000Z',
    }]);
    next.pendingNumbers=['TEST-A','TEST-B'];
    const result=await require('../src/services/v2/iso').switches(next,{feature:'billing',enabled:false,pending:2});
    assert.deepEqual(result,{checked:2,newCharges:0});
    assert.equal(next.requests.length,3);
    assert.equal((await contract(next, input)).liveCalls, 0);
  } finally {
    await next.close();
  }
});

test('ISO-02 · вызов в обход имитатора учитывается, проверка только на loopback', async t => {
  const ctx = await startContext(input);
  t.after(ctx.close);
  const other = createServer((req, res) => res.end('test'));
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const outside = 'http://127.0.0.1:' + other.address().port;
  await (await fetch(outside)).text();
  assert.equal((await contract(ctx, input)).liveCalls, 1);
  const [response] = await once(get(outside), 'response');
  response.resume();
  assert.equal((await contract(ctx, input)).liveCalls, 2);
  await assert.rejects(contract(ctx, { ...input, source: 'live' }), /fake/);
  await assert.rejects(contract(ctx, { ...input, clock: '2026-11-21' }), /clock/);
});

test('ISO-02 · отказ до запуска при внешнем источнике или ошибочной дате', async () => {
  await assert.rejects(startContext({ ...input, source: 'live' }).then(ctx => ctx.close()), /fake/);
  await assert.rejects(startContext({ ...input, clock: '2026-02-30' }).then(ctx => ctx.close()), /clock/);
});

test('ISO-02 · ручной импорт из дочернего сервера останавливается до сети и учитывается', async t => {
  const ctx = await startContext(input);
  t.after(ctx.close);
  let received=0;
  const outside=createServer((req,res)=>{ received++; res.writeHead(404); res.end(); });
  outside.listen(0,'127.0.0.1');
  await once(outside,'listening');
  t.after(()=>outside.close());
  const login=await fetch(ctx.base+'/login',{method:'POST',redirect:'manual',
    body:new URLSearchParams({phone:ctx.adminPhone,password:ctx.password})});
  assert.equal(login.headers.get('location'),'/admin');
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const result=await fetch(ctx.base+'/admin/products/feed',{method:'POST',redirect:'manual',
    headers:{cookie,origin:ctx.base},
    body:new URLSearchParams({feed_url:'http://127.0.0.1:'+outside.address().port+'/dummy.xml'})});
  assert.equal(result.headers.get('location'),'/admin/products');
  assert.equal(received,0);
  assert.ok((await contract(ctx,input)).liveCalls>0);
});
