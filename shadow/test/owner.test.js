'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { readOwner, scan } = require('../source.cts');

const phone = '+79000000010';
const offline = 'postgres://reader:dummy@test.invalid/legacy';

test('Разрешён только один полный номер. Ошибки подключения скрыты', async t => {
  const connect = t.mock.method(Client.prototype, 'connect', async () => {
    throw Error('dummy ' + phone);
  });
  t.mock.method(Client.prototype, 'end', async () => {});
  for (const invalid of [null, '', phone.slice(1), [phone], phone+' ', phone+'\n', phone+'9', phone+'%', '+19000000010']) {
    assert.equal(await readOwner(offline, invalid, { includeHash: true }), null);
  }
  assert.equal(connect.mock.callCount(), 0);
  await assert.rejects(readOwner(offline, phone), {message:'source_read'});
  assert.equal(connect.mock.callCount(), 1);
});

test('Если режим чтения не подтверждён, запрос администратора не выполняется', async t => {
  t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'end', async () => {});
  const query = t.mock.method(Client.prototype, 'query', async () =>
    ({rows:[{ro:'off', isolation:'repeatable read'}]}));
  await assert.rejects(readOwner(offline,phone,{includeHash:true}), {message:'source_mode'});
  assert.equal(query.mock.callCount(),2);
  assert.doesNotMatch(query.mock.calls.map(c => c.arguments[0]).join(' '), /users|password_hash/);
});

if (process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL) {
  test('Доступ отзывается на старой и новой схемах. Только при входе читается хеш указанного администратора', async t => {
    const u = new URL(process.env.TEST_DATABASE_URL);
    assert.ok(u.protocol === 'postgres:' && u.hostname === '127.0.0.1' && u.pathname === '/postgres' &&
      !u.search && !u.hash && u.password && u.username, 'Local PostgreSQL only');
    const name = 'ligalap_owner_test_' + randomBytes(10).toString('hex');
    const settings = {host:'127.0.0.1', port:Number(u.port || 5432), user:decodeURIComponent(u.username),
      password:decodeURIComponent(u.password), ssl:false};
    const admin = new Client({...settings, database:'postgres'});
    await admin.connect();
    t.after(() => admin.end());
    await admin.query('CREATE DATABASE ' + name);
    const db = new Client({...settings, database:name});
    try {
      await db.connect();
      u.pathname = '/' + name;
      const url = u.href;
      const migrate = file => db.query(readFileSync(join(__dirname, '../../src/db', file + '.sql'), 'utf8'));
      for (const file of ['accounts-and-orders', 'order-history', 'telegram']) await migrate(file);
      await db.query(`INSERT INTO users(phone, name, is_admin, role, desk_guest, password_hash, referral_code)
        VALUES ($1,'Учебный администратор',true,'admin',false,'first-check','A'),
        ('+79000000011','Второй',true,'admin',false,'other-check','B'),
        ('+79000000012','Сотрудник',false,'manager',false,'not-owner','C'),
        ('+79000000013','Гость',true,'admin',true,'guest','D'),
        ('+79000000014','Отключён',true,'staff_disabled',false,'disabled','E')`,[phone]);
      assert.equal(await readOwner(url,phone),null); // no revocation epoch
      await migrate('access-security');
      const query = Client.prototype.query, calls = [];
      t.mock.method(Client.prototype,'query',function(sql,...args) {
        if (this !== db && this !== admin) calls.push([sql, args[0]]);
        return query.call(this,sql,...args);
      });
      const owner = {id:'1',epoch:'0'};
      assert.deepEqual(await readOwner(url,phone),owner);
      assert.deepEqual(await readOwner(url,phone,{includeHash:'true'}),owner);
      const lookups = calls.filter(([sql]) => sql.includes('FROM public.users'));
      assert.equal(lookups.length,2);
      for (const [sql, params] of lookups) {
        assert.deepEqual(params,[phone]);
        assert.doesNotMatch(sql.split(/FROM public.users/i)[0], /password_hash|\*/);
      }
      assert.deepEqual(await readOwner(url,phone,{includeHash:true}), {...owner,hash:'first-check'});
      for (const other of ['+79000000012','+79000000013','+79000000014','+79000000015'])
        assert.equal(await readOwner(url,other,{includeHash:true}),null);
      await db.query("UPDATE users SET password_hash='second-check' WHERE id=1");
      assert.deepEqual(await readOwner(url,phone),{id:'1',epoch:'1'});
      assert.deepEqual(await readOwner(url,phone,{includeHash:true}),{id:'1',epoch:'1',hash:'second-check'});
      await db.query('UPDATE users SET is_admin=false WHERE id=1');
      assert.equal(await readOwner(url,phone),null);
      await db.query('ALTER TABLE users ADD COLUMN home_closed_at timestamptz');
      await db.query('UPDATE users SET is_admin=true,home_closed_at=now() WHERE id=1');
      assert.equal(await readOwner(url,phone,{includeHash:true}),null);
      await db.query('UPDATE users SET home_closed_at=NULL WHERE id=1');
      assert.deepEqual(await readOwner(url,phone),{id:'1',epoch:'3'});
      for (const blocked of ['!', '', '   ', '\t']) {
        await db.query('UPDATE users SET password_hash=$1 WHERE id=1',[blocked]);
        assert.equal(await readOwner(url,phone),null);
        assert.equal(await readOwner(url,phone,{includeHash:true}),null);
      }
      for (const [sql] of calls) {
        assert.match(sql.trim(), /^(?:BEGIN |SELECT |ROLLBACK$)/);
        assert.ok(!sql.includes(phone));
      }
      assert.equal(calls.at(-1)[0],'ROLLBACK');
      await db.query(`INSERT INTO orders (user_id,items,address,total) VALUES (3,'[]','Тестовый адрес',100)`);
      const rows = [];
      await scan(url,page => rows.push(...page));
      assert.equal(rows.length,1);
      assert.doesNotMatch(JSON.stringify(rows),/Учебный администратор|second-check|other-check|not-owner|password_hash|access_epoch/);
    } finally {
      await db.end();
      await admin.query('DROP DATABASE ' + name);
    }
  });
}
