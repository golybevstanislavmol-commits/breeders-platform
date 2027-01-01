'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { openStore } = require('../store.cts');
const sessions = require('../sessions.mts');
const carts = require('../savedCart.mts');

const origin = 'https://shadow.invalid';
const key = () => randomBytes(32).toString('base64url');

test('Параллельные запросы продлевают сеанс один раз в минуту, новый срок сохраняется после перезапуска', t => {
  const store = openStore(':memory:', key());
  t.after(() => store.close());
  let now = Date.now(), writes = 0;
  const storage = {
    ...store.sessions, save(...args) { writes++; return store.sessions.save(...args); }
  };
  const start = () => sessions.create({ storage, clock: () => now });
  const live = start(), sid = key(), expires = now + live.ttl;
  const identity = { id: '71', role: 'manager', live: true, version: 'v1' };
  live.set(sid, { origin, expires, role: identity.role, identity, profile: {}, token: key() });
  const first = live.resume(sid, origin, now), second = live.resume(sid, origin, now);
  now += 59999;
  assert.equal(live.renew(sid, first), false);
  now++;
  assert.equal(live.renew(sid, first), true);
  assert.equal(live.renew(sid, second), false);
  assert.equal(writes, 2);
  const fresh = start();
  assert.equal(fresh.resume(sid, 'https://other.invalid', now), null);
  assert.equal(fresh.resume(sid, origin, now).expires, expires + 60000);
  assert.equal(fresh.resume(sid, origin, now).token, first.token);
});

test('Отзыв прямого доступа к роли сохраняет отдельный сеанс администратора в режиме «Войти как»', t => {
  const store = openStore(':memory:', key());
  t.after(() => store.close());
  const start = () => sessions.create({ storage: store.sessions, clock: Date.now });
  const live = start(), direct = key(), preview = key(), now = Date.now();
  const identity = { id: 'shadow.manager', role: 'manager', owner: { id: '1', epoch: '1' }, version: 'v1' };
  const base = { origin, expires: now + live.ttl, role: 'manager', identity, token: key(), profile: {} };
  live.set(direct, base);
  live.set(preview, { ...base, token: key(), admin: { ...identity.owner, role: 'admin' } });
  live.revoke(identity.id);
  for (const pool of [live, start()]) {
    assert.equal(pool.resume(direct, origin, now), null);
    assert.equal(pool.resume(preview, origin, now).admin.role, 'admin');
  }
});

test('Повторная очистка купленной корзины после ошибки не удаляет более позднее добавление', () => {
  const personal = 'personal/live/71/owner';
  const session = { role: 'owner', identity: { version: 'v1' }, profile: {} };
  let stored = { kind: 'owner', version: 'v1', revision: randomUUID(), lines: [{ id: 1, qty: 1 }] };
  let writes = 0;
  const attach = carts.create({
    get: () => stored,
    set: () => { writes++; throw Error('profile unavailable'); }
  });
  const first = attach(session, personal);
  session.profile.shop.lines.clear();
  assert.throws(() => first.save({ purchased: true }), /profile unavailable/);
  stored = { ...stored, revision: randomUUID(), lines: [{ id: 2, qty: 28 }] };
  const restored = attach(session, personal);
  assert.equal(restored.orderKey, stored.revision);
  assert.deepEqual([...session.profile.shop.lines.values()], stored.lines);
  assert.equal(writes, 1);
});
