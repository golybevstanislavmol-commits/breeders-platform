'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../notificationContact.mts');

function liveOptions() {
  const identity = { id: '17', role: 'applicant', live: true, epoch: 'v1' };
  return { profiles: new Map(), session: { identity, profile: {} }, current: () => true };
}

test('Поздний ответ о почте не заменяет новый адрес, сохранённый после одобрения анкеты', async () => {
  const options = liveOptions();
  const importEmail = Promise.withResolvers();
  const pending = open({ ...options, liveAccess: { email: () => importEmail.promise } });
  const identity = { ...options.session.identity, role: 'owner' };
  const owner = await open({ ...options, session: { identity, profile: {} } });
  assert.equal(owner.set('new@example.invalid'), true);
  const saved = owner.revision();
  importEmail.resolve('old@example.invalid');
  const applicant = await pending;
  assert.equal(applicant.get(), 'new@example.invalid');
  assert.equal(applicant.revision(), saved);
  assert.equal(options.profiles.size, 1);
  assert.equal(options.profiles.get('notifications/live/17').email_verified_at, null);
  assert.equal(owner.set('latest@example.invalid', saved), true);
  assert.equal(applicant.set('stale@example.invalid', saved), false);
  assert.equal(owner.get(), 'latest@example.invalid');
});

test('Контакт не сохраняется при завершении сессии во время чтения почты', async () => {
  const options = liveOptions();
  const importEmail = Promise.withResolvers();
  let active = true;
  const pending = open({ ...options, current: () => active, liveAccess: { email: () => importEmail.promise } });
  active = false;
  importEmail.resolve('old@example.invalid');
  const contact = await pending;
  assert.equal(contact.get(), '');
  assert.equal(contact.set('stale@example.invalid'), false);
  assert.equal(options.profiles.size, 0);
});

test('При просмотре клиента и временной смене роли контакт остаётся только в этом сеансе', async () => {
  const identity = { id: 'shadow.owner', role: 'owner' };
  const options = { personalKey: 'personal/owner', personalVersion: 'v1', profiles: new Map(), current: () => true };
  const active = await open({ ...options, session: { identity, profile: {} } });
  active.set('real@example.invalid');
  for (const mode of [
    { identity, customer: { role: 'owner', subject: 'buyer', stamp: 'trial' } },
    { identity: { ...identity, temporary: true } }
  ]) {
    const session = { ...mode, profile: {} };
    const contact = await open({ ...options, session });
    assert.equal(contact.get(), '');
    assert.equal(contact.set('trial@example.invalid'), true);
    assert.equal((await open({ ...options, session })).get(), 'trial@example.invalid');
    assert.equal((await open({ ...options, session: { ...mode, profile: {} } })).get(), '');
    assert.equal(active.get(), 'real@example.invalid');
    assert.equal(options.profiles.size, 1);
  }
});
