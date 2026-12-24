const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { types } = require('../src/money');
const { fields, options } = require('../src/deskFilterFields');
const { deliveryLabel } = require('../src/orderStatus');
const { warehouse } = require('../src/onec/orderRouting');
const { amount } = require('../src/deskView');
const { rub } = require('../src/html');

test('Фильтры используют ключи складов и способов оплаты из оформления заказа',()=>{
  assert.deepEqual(options.wh,{Варшавка:'Москва',Краснодар:'Краснодар',СПБ:'Санкт-Петербург'});
  const { PAYMENTS, METHODS } = require('../src/checkout');
  assert.deepEqual(options.method,METHODS);
  for (const [key,[label]] of Object.entries(PAYMENTS)) assert.equal(options.pay[key],label);
  assert.equal(options.check.unknown,'Оплата не проверена');
});

const connectionString = process.env.TEST_DATABASE_URL;
test('Поля фильтров совпадают с карточкой и очередью заказов', {skip:!connectionString}, async t=>{
  assert.equal(new URL(connectionString).hostname,'127.0.0.1');
  const db = new Client({connectionString,types});
  await db.connect();
  t.after(()=>db.end());
  const columns = Object.entries(fields).map(([key,expr])=>`${expr} AS "${key}"`);
  const sql = `SELECT ${columns.join(',')}
    FROM (VALUES ($1::jsonb,$2::text,$3::text,$4::timestamptz,1000.15::numeric(14,2),100,1))
      o(details,status,delivery_status,created_at,total,points_used,edit_revision)
    CROSS JOIN (VALUES ($5::int,$6::text,$7::bigint,$8::int))
      pc(order_id,state,amount_kopecks,edit_revision)`;
  async function project(details, {status='confirmed',delivery_status,created='2026-12-31T21:00:00Z',bank}={}) {
    const {rows:[row]} = await db.query(sql,[details,status,delivery_status,created,
      bank ? 1 : null,bank?.state,bank?.amount,bank?.revision]);
    assert.equal(options.delivery[row.delivery],deliveryLabel({details,status,delivery_status}));
    assert.equal(rub(row.amount),amount({details,total:1000.15,points_used:100}));
    return row;
  }
  const courier = {method:'courier',date:'2027-01-03',delivery_price:19.95,payment:'online'};
  const route = {warehouse:'Москва',route:'Рейс №1 · Центр',assigned:true};
  const pickup = {method:'pickup',point:'СПБ',payment:'qr'};

  await t.test('Склад документа приоритетнее склада рейса и пункта выдачи',async()=>{
    for (const details of [
      {...courier,delivery:route}, {...courier,delivery:route,orderWarehouse:'Краснодар'},
      {...courier,delivery:{warehouse:'Санкт-Петербург'}}, pickup, {...pickup,orderWarehouse:'Варшавка'},
    ]) assert.equal((await project(details)).wh,warehouse(details));
    assert.equal((await project({...pickup,point:'Москва'})).wh,'Варшавка');
    assert.equal((await project({...pickup,point:'Другой пункт'})).wh,null);
  });

  await t.test('Согласованная дата и маршрут независимы, дата создания определяется по МСК',async()=>{
    assert.deepEqual(await project({...courier,delivery:route}),{
      wh:'Варшавка',route:route.route,method:'courier',delivery:'planned',pay:'online',
      check:'unknown',amount:920.1,day:'2027-01-03',created:'2027-01-01',
    });
    const manual = await project(courier,{created:'2026-12-31T20:59:59Z'});
    assert.equal(manual.day,courier.date);
    assert.equal(manual.route,'__none');
    assert.equal(manual.created,'2026-12-31');
    const pending = await project({...courier,date:'',delivery:{route:''}});
    assert.equal(pending.route,'__none');
    assert.equal(pending.day,null);
    assert.equal(pending.delivery,'undated');
    assert.equal((await project({...pickup,delivery:route})).route,null);
  });

  await t.test('Отмена и получение имеют приоритет над прежним этапом курьера',async()=>{
    for (const details of [courier,pickup]) {
      for (const status of ['shipped','delivered','cancelled']) {
        for (const delivery_status of ['courier','failed']) await project(details,{status,delivery_status});
      }
    }
  });

  await t.test('Состояние банка относится только к текущей редакции и точной сумме в копейках',async()=>{
    const bank = {state:'paid',amount:92010,revision:1};
    for (const state of ['paid','pending','expired','reversed','refunded','partial','review']) {
      assert.equal((await project(courier,{bank:{...bank,state}})).check,state);
    }
    for (const change of [{revision:0},{amount:92009},{state:'other'}]) {
      assert.equal((await project(courier,{bank:{...bank,...change}})).check,'review');
    }
    for (const change of [{payment:'cash'},{payment_review:true}]) {
      assert.equal((await project({...courier,...change},{bank})).check,'review');
    }
    const noFee = {bank:{...bank,amount:90015}};
    assert.equal((await project({...courier,delivery_price:null},noFee)).check,'review');
    assert.equal((await project({...courier,delivery_price:0},noFee)).check,'paid');
    assert.equal((await project({...pickup,payment:'online'},noFee)).check,'paid');
  });
});
