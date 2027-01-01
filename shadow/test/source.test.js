'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { scan, sourceId } = require('../source.cts');

const example = 'postgresql://reader:sample%40pw@test.invalid:5432/orders';
test('Ключ источника зависит от адреса и базы, а не от смены пароля', () => {
  const key = sourceId(example);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, sourceId('postgres://other:next@TEST.invalid/orders?sslmode=verify-full'));
  for (const changed of [example + '2', example.replace('5432','5433'), example.replace('test.', 'alt.')])
    assert.notEqual(sourceId(changed), key);
});

test('Некорректные адреса и параметры драйвера отвергаются до подключения', async t => {
  const connect = t.mock.method(Client.prototype, 'connect', () => { throw Error('unexpected'); });
  for (const url of [undefined, 'bad', example.replace('postgresql','http'), 'postgres://test.invalid/orders',
    'postgres://x@host/order', 'postgres://x:y@host/', 'postgres://x:y@host:0/db', example + '/another',
    example + '#options', example + '?host=127.0.0.1', example + '?sslmode=disable',
    example + '?options=-c%20default_transaction_read_only%3Doff', example + '?sslcert=file',
    example + '?sslmode=verify-full&sslmode=require', example + '?sslmode=no-verify',
    example + '%2Fdb', example + '\n', 'postgres://user:%00@db.local/postgres']) {
    await assert.rejects(scan(url, assert.fail), { message: 'source_config' });
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('Внешний PostgreSQL требует проверенный TLS. Драйвер получает только явно разобранные поля', async t => {
  const calls = [];
  t.mock.method(Client.prototype, 'connect', function () {
    calls.push(this.connectionParameters);
    throw new Error('sample@pw private');
  });
  t.mock.method(Client.prototype, 'end', async () => {});
  for (const url of [example, example + '?sslmode=require',
    example.replace('test.invalid','db.railway.internal.bad.invalid'),
    example.replace('test.invalid','postgres.railway.internal')]) {
    await assert.rejects(scan(url, assert.fail), { message:'source_read' });
  }
  for (const pg of calls) {
    assert.equal(pg.password, 'sample@pw');
    assert.equal(pg.database,'orders');
    assert.match(pg.options,/default_transaction_read_only=on/);
    if (pg.host === 'postgres.railway.internal') assert.equal(pg.ssl,false);
    else assert.equal(pg.ssl.rejectUnauthorized,true);
  }
  assert.equal(calls.length,4);
});

test('При отключённом READ ONLY скан завершается до чтения данных', async t => {
  const calls = [];
  t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'end', async () => {});
  t.mock.method(Client.prototype, 'query', async function (sql) {
    calls.push(sql);
    return {rows:[{ro:'off',isolation:'repeatable read'}]};
  });
  await assert.rejects(scan(example, assert.fail), {message:'source_mode'});
  assert.equal(calls.length,2);
  assert.match(calls[0], /REPEATABLE READ READ ONLY$/);
});

// Integration tests run only against a disposable database on local loopback.
// No source or Railway URL is used to set up test data.
if (process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL) {
  test('Проход по всем заказам и журналам в согласованном снимке старой базы, без записи', async t => {
    const u = new URL(process.env.TEST_DATABASE_URL);
    assert.ok(u.protocol === 'postgres:' && u.hostname === '127.0.0.1' && u.pathname === '/postgres' &&
      !u.search && !u.hash && u.password && u.username, 'Local PostgreSQL only');
    const database = 'ligalap_shadow_test_' + randomBytes(10).toString('hex');
    const config = { host:'127.0.0.1', user:decodeURIComponent(u.username), password:decodeURIComponent(u.password),
      port:Number(u.port || 5432), ssl:false };
    const setup = new Client({...config, database:'postgres'});
    await setup.connect();
    t.after(async () => { await setup.end(); });
    await setup.query(`CREATE DATABASE ${database}`);
    const db = new Client({...config, database});
    await db.connect();
    // Keep cleanup together so it never runs after the admin connection closes.
    try {
      u.pathname = '/' + database;
      const url = u.href;
      const queries = [];
      const query = Client.prototype.query;
      t.mock.method(Client.prototype, 'query', function (sql, ...args) {
        if (this !== setup && this !== db) queries.push(sql);
        return query.call(this, sql, ...args);
      });
      await assert.rejects(scan(url, assert.fail), {message:'source_schema'});
      const schema = name => readFileSync(join(__dirname,'../../src/db',name+'.sql'),'utf8');
      await db.query(schema('accounts-and-orders') + schema('order-history'));
      const empty = await scan(url, assert.fail);
      assert.deepEqual(empty, {readOnly:true, source:sourceId(url), count:0});
      await db.query(`
        INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000000010','Анна','private','private');
        INSERT INTO orders(user_id,items,address,total,manager_note,status)
          SELECT 1,'[{"name":"Товар","qty":1,"price":500.45,"token":"private"}]'::jsonb,
           'Новая, 2','500.45','Доставка /pay#private','new' FROM generate_series(1,205);
        INSERT INTO order_events(order_id,actor,actor_name,status,note,changes)
          SELECT 100,1,'Сотрудник','new','№' || n,
          '[{"label":"Покупатель","from":"Аня","to":"Анна","secret":"private"}]'::jsonb
          FROM generate_series(1,204) n;
        INSERT INTO order_events(order_id,actor,status) VALUES (101,1,'new'),(205,1,'new');
      `);
      const minimal = [];
      await scan(url, page => minimal.push(...page));
      assert.equal(minimal.length,205);
      assert.equal(minimal[99].events.length,204);
      assert.equal(minimal[100].events[0].id,'205');
      assert.equal(minimal[0].related.ut,null);
      assert.deepEqual(minimal[0].related.points,[]);
      await db.query(schema('club') + schema('storefront') + schema('onec-exchange'));
      await db.query(schema('promotions')+`
        CREATE TABLE verified_phones(uid int, main boolean);
        CREATE TABLE archive_groups(reviewed_at timestamptz,roles jsonb);
        INSERT INTO verified_phones VALUES (1,true),(1,false);
        INSERT INTO archive_groups VALUES (now(),'{"secret":"additional"}'),(NULL,'{"secret":"additional"}');
        INSERT INTO product_offers(title,rule,starts_on,ends_on) VALUES ('Private','{"mode":"gift"}',current_date,current_date);
      `);
      const audit={};
      await db.query(`INSERT INTO products(brand,name,price,sku,onec_units) VALUES('B','C',700,'K-11',6);
        UPDATE orders SET items= jsonb_set(items,'{0,product_id}','1') WHERE id=1`);
      await scan(url,()=>{},{audit});
      assert.deepEqual(audit.fields.scenarios.C03,{extra:1,reviewed:1});
      assert.equal(audit.fields.scenarios.S10.gifts,1);
      assert.equal(audit.fields.scenarios.E11.addresses,0);
      assert.equal(audit.fields.scenarios.C08.requests,0);
      assert.doesNotMatch(JSON.stringify(audit.fields.scenarios),/secret|Private/);
      assert.equal(audit.control.orders,205);
      assert.equal(audit.control.open,205);
      assert.equal(audit.control.live,0);
      assert.ok(Number.isFinite(audit.control.at));
      assert.equal(audit.control.gross,205*50045);
      assert.equal(audit.catalog.get(1).sku,'K-11');
      assert.equal(audit.catalog.get(1).onec_units,6);
      const ref='11111111-1111-4111-8111-111111111111';
      const invoice='22222222-2222-4222-8222-222222222222';
      await db.query(`
        UPDATE orders SET details='{"name":"Олег","phone":"+79000000011","for_other":true,
          "buyer":{"name":"Анна","phone":"+79000000010","password":"private"},
          "payment":"online","form_url":"https://private","checkout_key":"private"}' WHERE id=205;
        INSERT INTO ut_orders(order_id,state,job) VALUES
          (205,'synced','{"ref":"${ref}","number":"ABC","version":"V1","remote":"Принят",
          "invoice":{"ref":"${invoice}","number":"B1","secret":"private"},"token":"private"}');
        INSERT INTO ut_payment_snapshots(ref,state,total,paid,due,checked_at,next_check)
          VALUES ('${ref}','partial',50045,5000,45045,now(),now());
        INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,
          actor,created_at,expires_at,form_url,ut_ref,bank_state)
          VALUES ('private',205,'AB/1',1,50045,1,now(),now()+interval '1 day','https://private','${ref}','paid');
        INSERT INTO order_payment_sms(code,actor,recipient,phone_hash,accepted)
          VALUES ('private',1,'buyer','private',true),('private',1,'recipient','private',NULL);
        INSERT INTO points(user_id,amount,reason,ref_type,ref_id)
          VALUES (1,300,'order','order',205),(1,400,'other','litter',205);
      `);
      const sms={};
      await scan(url,()=>{},{audit:sms});
      assert.deepEqual(sms.sms.get('205'),{attempts:2,accepted:1,uncertain:1,other:true});
      assert.doesNotMatch(JSON.stringify([...sms.sms]),/private|hash|code/);
      const captured = [], sizes = [];
      const result = await scan(url, async page => {
        if (!captured.length) {
          // Only this test connection changes the synthetic source, mid-scan.
          await db.query(`UPDATE orders SET status='shipped' WHERE id=205;
            INSERT INTO order_events(order_id,actor,status) VALUES (205,1,'shipped');
            UPDATE order_payment_links SET bank_state='refunded' WHERE order_id=205;
            UPDATE ut_payment_snapshots SET next_check=now()-interval '16 minutes';
            DELETE FROM points WHERE ref_type='order' AND ref_id=205`);
        }
        captured.push(...page);
        sizes.push(page.length);
      });
      assert.equal(result.readOnly,true);
      assert.equal(result.count,205);
      assert.deepEqual(sizes, [100,100,5]);
      assert.deepEqual(captured.map(r => r.id),Array.from({length:205},(_,i)=>String(i+1)));
      assert.doesNotMatch(JSON.stringify(captured),/private/);
      const {order,events,related} = captured.at(-1);
      assert.equal(order.status,'new');
      assert.equal(order.total,'500.45');
      assert.equal(order.details.buyer.name,'Анна');
      assert.equal(order.details.phone,'+79000000011');
      assert.equal(order.items[0].price,500.45);
      assert.equal(order.address,'Новая, 2');
      assert.equal(related.buyer.phone,'+79000000010');
      assert.equal(events.length,1);
      assert.equal(captured[99].events[203].changes[0].to,'Анна');
      assert.equal(related.ut.ref,ref);
      assert.equal(related.ut.invoice_ref,invoice);
      assert.equal(related.ut_payment.due,'45045');
      assert.equal(related.ut_payment.stale,false);
      assert.equal(related.ut_payment.checked_at,undefined);
      assert.equal(related.payments[0].bank_state,'paid');
      assert.equal(related.points.length,1);
      assert.equal(related.points[0].amount,300);
      const next = [];
      await scan(url,page => next.push(...page));
      assert.equal(next.at(-1).order.status,'shipped');
      assert.equal(next.at(-1).events.length,2);
      assert.equal(next.at(-1).related.payments[0].bank_state,'refunded');
      assert.equal(next.at(-1).related.ut_payment.stale,true);
      assert.equal(next.at(-1).related.points.length,0);
      await db.query(`
        CREATE TABLE ord_events (id bigserial,order_id int,actor int,revision int,event text,snapshot jsonb,created_at timestamptz);
        CREATE TABLE v2_events (id bigserial,order_id int,kind text,event_key text,created_at timestamptz);
        CREATE TABLE pay_attempts(id serial,order_id int,revision int,merchant_number text,amount bigint,status text,ticket text);
        INSERT INTO ord_events(order_id,actor,revision,event,snapshot,created_at)
          VALUES(205,1,2,'edited','{"ignored":"private"}',now());
        INSERT INTO v2_events(order_id,kind,event_key,created_at) VALUES(205,'paid','private',now());
        INSERT INTO pay_attempts(order_id,revision,merchant_number,amount,status,ticket)
          VALUES(205,2,'LL205/1',45045,'paid','private');
        UPDATE orders SET details='{"version":2,"buyer_phone":"+79000000015","recipientName":"Ирина",
          "recipientPhone":"+79000000016","recipientOther":true,"feeCents":500,"kind":"breeder","applied":[8,9]}',
          items='[{"id":17,"name":"Товар","price":500.45,"unit":50045,"cash":44545,"qty":1}]' WHERE id=205;
      `);
      const v2 = [];
      await scan(url, page => v2.push(...page));
      assert.doesNotMatch(JSON.stringify(v2),/private/);
      const sample = v2.at(-1);
      assert.equal(sample.order.details.version,2);
      assert.equal(sample.order.details.buyer_phone,'+79000000015');
      assert.equal(sample.order.details.recipientName,'Ирина');
      assert.equal(sample.order.details.recipientPhone,'+79000000016');
      assert.equal(sample.order.details.feeCents,500);
      assert.deepEqual(sample.order.details.applied,[8,9]);
      assert.equal(sample.order.items[0].price,500.45);
      assert.equal(sample.order.items[0].unit,50045);
      assert.equal(sample.order.items[0].cash,44545);
      assert.equal(sample.events.at(-2).note,'edited');
      assert.equal(sample.events.at(-1).note,'paid');
      assert.equal(sample.related.payments.at(-1).amount_kopecks,'45045');
      await assert.rejects(scan(url, () => { throw Error('storage failed'); }), /storage failed/);
      for (const sql of queries) {
        assert.match(sql.trim(), /^(?:BEGIN |SELECT |DECLARE |FETCH |ROLLBACK$)/);
        assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|GRANT|CREATE|TRUNCATE|LOCK|MERGE|COPY|ALTER|DROP|CALL|EXECUTE|password_hash|form_url|checkout_key)\b/i);
      }
    } finally {
      await db.end();
      await setup.query(`DROP DATABASE ${database}`);
    }
  });
}
