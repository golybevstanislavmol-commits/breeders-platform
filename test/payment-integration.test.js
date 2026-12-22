const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { startLocal } = require('../scripts/local-test');
const { service } = require('../src/payments/service');
const { hookToken, Invalid } = require('../src/payments/model');

const root = '/admin/payments';
const fields = { price:'2127.04',delivery:'350',points:'100' };
const amount = 237704;
const env = { SESSION_SECRET:'test', PUBLIC_URL:'https://ligalap.example', SBER_TEST_USERNAME:'test',
  SBER_TEST_PASSWORD:'test', SMSC_LOGIN:'fake', SMSC_PASSWORD:'fake' };

test('Стенд Сбера доступен только администратору и не меняет заказы, клуб, очередь или клиентов', async t => {
  const { db, close, base, adminPhone, password } = await startLocal();
  t.after(close);
  const { rows:[manager] } = await db.query(`INSERT INTO users (phone,name,password_hash,referral_code,role)
    SELECT '+79000000012','Менеджер',password_hash,'PAY12','manager'
    FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`);
  const realData = async () => (await db.query(`SELECT
    (SELECT count(*) FROM orders) AS orders,(SELECT count(*) FROM users) AS users,
    (SELECT count(*) FROM points) AS points,(SELECT count(*) FROM ut_orders) AS ut`)).rows[0];
  const before = await realData();
  let cookie = '';
  async function http(path,body,origin = base) {
    const r = await fetch(base + path,{redirect:'manual',headers:{cookie,origin},
      method:body?'POST':'GET',body:body && new URLSearchParams(body)});
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return { status:r.status, to:r.headers.get('location'), text:await r.text() };
  }
  assert.equal((await http(root)).status,403);
  assert.equal((await http(root + '/new',fields)).status,403);
  assert.equal((await http('/login',{phone:adminPhone,password})).to,'/admin');
  const form = await http(root);
  assert.equal(form.status,200);
  assert.match(form.text,/Т-Банк/);
  assert.doesNotMatch(form.text,/action="\/admin\/payments\/new"/);
  const {rows:[{token}]}=await db.query(`SELECT sess->>'paymentToken' AS token FROM "session"
    WHERE sess->>'paymentToken' IS NOT NULL LIMIT 1`);
  const data = {...fields,token,nonce:randomUUID()};
  assert.equal((await http(root + '/new',fields)).status,403);
  assert.equal((await http(root + '/new',data,'https://wrong.example')).status,403);
  assert.equal((await http(root + '/new',data)).status,410);
  assert.equal((await db.query('SELECT FROM sber_test_bills')).rowCount,0);
  const legacy=service({db,env,tx:fn=>fn(db)});
  const actor=(await db.query('SELECT id FROM users WHERE is_admin LIMIT 1')).rows[0].id;
  const old=await legacy.create(actor,data);
  assert.equal((await legacy.create(actor,data)).id,old.id);
  const page=root+'/'+old.id;
  assert.ok((await http(root+'?bank=sber')).text.includes(page));
  assert.equal((await http(page + '/pay')).to,page);
  for (const action of ['issue','start','sms','retry','approve']) {
    assert.equal((await http(page+'/'+action,{token,version:1})).status,410);
  }
  assert.equal((await db.query('SELECT state FROM sber_test_bills')).rows[0].state,'draft');
  cookie = '';
  assert.equal((await http(page+'/pay')).status,403);

  // Несколько соединений для проверки блокировок и одновременных POST.
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.pathname = '/' + db.database;
  const pool = new Pool({connectionString:url.href});
  const tx = async fn => {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const r=await fn(client); await client.query('COMMIT'); return r; }
    catch(e){await client.query('ROLLBACK');throw e;}
    finally {client.release();}
  };
  const calls = [], messages = [];
  let answer;
  const gateway = {async call(op,body) {
    calls.push({op,body});
    if (op === 'register') {
      const orderId=randomUUID();
      return {orderId,formUrl:'https://ecomtest.sberbank.ru/pp/pay_ru?orderId='+orderId};
    }
    if (op === 'getOrderStatusExtended') return answer;
    if (op === 'getReceiptStatus') return {orderId:body.orderId,receipts:[
      {receiptId:randomUUID(),receiptStatus:3,receiptType:'sell'}]};
    return {errorCode:'0'};
  }};
  const app = service({db:pool,tx,env,gateway,send:async (...args) => {messages.push(args);return true;}});
  const user = {id:(await db.query('SELECT id FROM users WHERE is_admin LIMIT 1')).rows[0].id,phone:'+79000000011'};
  const act = (b,action,other={}) => app.execute(b.id,user,action,{...other,version:String(b.version)});
  const issue = async () => (await act(await app.create(user.id,{...fields,nonce:randomUUID()}),'issue')).bill;
  const bank = (b,status,bonus=0) => ({
    orderId:b.order_id,orderNumber:b.number,amount,currency:'643',orderStatus:status,errorCode:'0',actionCode:0,
    ...([2,4].includes(status) ? {
      paymentAmountInfo:{paymentState:status===2?'DEPOSITED':'REFUNDED',depositedAmount:amount-bonus,refundedAmount:status===4?amount-bonus:0},
      loyaltyOperations:bonus?[{serviceName:'sbrf_spasibo',depositedAmount:bonus,refundedAmount:status===4?bonus:0}]:[]
    } : {}),
  });
  try {
    let b = await issue();
    await assert.rejects(act(b,'sms',{checked:'1'}),Invalid);
    await db.query('INSERT INTO verified_phones(uid,phone) VALUES($1,$2)',[user.id,user.phone]);
    await assert.rejects(act(b,'sms'),Invalid);
    b = (await act(b,'sms',{checked:'1',phone:'+79000000022'})).bill;
    await assert.rejects(act(b,'sms',{checked:'1'}),Invalid);
    assert.equal(messages.length,1);
    assert.equal(messages[0][0],user.phone);
    assert.ok(messages[0][1].includes(env.PUBLIC_URL+root+'/'+b.id+'/pay'));
    const starts = await Promise.allSettled([act(b,'start'),act(b,'start')]);
    assert.equal(starts.filter(s=>s.status==='fulfilled').length,1);
    b = starts.find(s=>s.status==='fulfilled').value.bill;
    assert.equal((await act(b,'start')).redirect,b.form_url);
    assert.equal(calls.length,1);
    assert.equal(calls[0].body.orderBundle.total,amount);
    const notify = {operation:'deposited',status:1,mdOrder:b.order_id,orderNumber:b.number};
    await app.notify('invalid',notify);
    assert.equal((await app.detail(b.id)).bill.state,'pending');
    await app.notify(hookToken(b.number,env.SESSION_SECRET),notify);
    assert.equal((await app.detail(b.id)).bill.state,'pending');
    answer=bank(b,2,50000);
    await app.tick();
    b=(await app.detail(b.id)).bill;
    assert.equal(b.state,'paid');
    assert.equal(b.bonus,50000);
    const n=calls.length;
    await assert.rejects(act(b,'cancel'),Invalid);
    b=(await act(b,'cancel',{reason:'Проверка отмены'})).bill;
    assert.equal(b.state,'refund_review');
    assert.equal(b.restored,0);
    assert.equal(calls.length,n);
    await t.test('Менеджер не видит платежи и не может подтвердить возврат даже через прямой запрос', async () => {
      assert.equal((await http('/login',{phone:manager.phone,password})).to,'/manager/orders');
      assert.equal((await http(root)).status,403);
      assert.equal((await http(root+'/'+b.id)).status,403);
      for (const operation of ['reverse','refund']) {
        const body = {operation,version:String(b.version),checked:'1',token};
        assert.equal((await http(root+'/'+b.id+'/approve',body)).status,403);
        await assert.rejects(app.execute(b.id,{...manager,is_admin:true},'approve',body),/только администратор/);
      }
      const current = (await app.detail(b.id)).bill;
      assert.equal(current.state,'refund_review');
      assert.equal(current.approved_by,null);
      assert.equal(current.version,b.version);
      assert.equal(current.restored,0);
      assert.equal(calls.length,n);
    });
    await assert.rejects(act(b,'approve',{operation:'refund'}),Invalid);
    await assert.rejects(act(b,'approve',{operation:'autoRefund',checked:'1'}),Invalid);
    const approve = () => act(b,'approve',{operation:'refund',checked:'1',amount:0});
    const approvals = await Promise.allSettled([approve(),approve()]);
    assert.equal(approvals.filter(s=>s.status==='fulfilled').length,1);
    assert.equal(calls.filter(c=>c.op==='autoRefund').length,1);
    assert.equal(calls.at(-1).body.compositeAmount,amount);
    b=(await app.detail(b.id)).bill;
    assert.equal(b.restored,0);
    assert.equal(b.approved_by,user.id);
    assert.equal(b.state,'refund_pending');
    answer=bank(b,4,50000);
    b=(await act(b,'sync')).bill;
    assert.equal(b.state,'refunded');
    assert.equal(b.restored,100);
    await assert.rejects(approve(),Invalid);
    assert.equal((await act(b,'sync')).bill.restored,100);

    b=(await act(await issue(),'start')).bill;
    answer=bank(b,2);
    b=(await act(b,'sync')).bill;
    await assert.rejects(act(b,'finish'),Invalid);
    b=(await act(b,'receipts')).bill;
    b=(await act(b,'finish')).bill;
    assert.equal(calls.at(-1).op,'doReceipt');
    await assert.rejects(act(b,'finish'),Invalid);
    assert.equal(calls.filter(c=>c.op==='doReceipt').length,1);

    b=(await act(await issue(),'start')).bill;
    answer=bank(b,2);
    b=(await act(b,'sync')).bill;
    b=(await act(b,'cancel',{reason:'Проверяем возврат доставки'})).bill;
    await assert.rejects(act(b,'approve',{operation:'reverse',checked:'1',part:'delivery'}),Invalid);
    b=(await act(b,'approve',{operation:'refund',checked:'1',part:'delivery'})).bill;
    const delivery = calls.at(-1).body;
    assert.equal(delivery.amount,35000);
    assert.equal(delivery.orderBundle.total,35000);
    assert.equal(delivery.orderBundle.cartItems.items[0].positionId,'2');
    answer=bank(b,4);
    answer.paymentAmountInfo.refundedAmount=35000;
    b=(await act(b,'sync')).bill;
    assert.equal(b.state,'partial');
    assert.equal(b.refunded,35000);
    assert.equal(b.restored,0);
    assert.equal(b.error,null);
    await assert.rejects(act(b,'approve',{operation:'refund',checked:'1'}),Invalid);

    b=(await act(await issue(),'start')).bill;
    answer=bank(b,6);
    b=(await act(b,'sync')).bill;
    const later=(await act(b,'retry')).bill;
    assert.equal(b.group_id,later.group_id);
    b=(await app.detail(b.id)).bill;
    answer=bank(b,2);
    assert.equal((await act(b,'sync')).bill.state,'refund_review');
    await assert.rejects(act(later,'start'),Invalid);
    assert.equal((await app.detail(later.id)).bill.cancelled,true);
    assert.deepEqual(await realData(),before);
  } finally { await pool.end(); }
});
