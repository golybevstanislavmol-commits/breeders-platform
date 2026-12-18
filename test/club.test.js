const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { RULES } = require('../src/points');

test('Клуб и сайты питомников на изолированной базе PostgreSQL', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  function session() {
    let cookie = '';
    return async (url, data) => {
      const res = await fetch(base + url, {
        redirect: 'manual', headers: { cookie },
        method: data ? 'POST' : 'GET', body: data && new URLSearchParams(data),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return { status: res.status, location: res.headers.get('location'), headers: res.headers, html: await res.text() };
    };
  }
  const form = phone => ({ name: 'Заводчик', phone, password, consent: '1' });
  async function register(phone, fields = {}) {
    const user = session();
    assert.equal((await user('/register', { ...form(phone), ...fields })).location, '/app');
    return user;
  }

  await t.test('Публичные страницы и вход в кабинет из установленного приложения', async () => {
    const guest = session();
    for (const url of ['/', '/rules', '/register', '/login']) assert.equal((await guest(url)).status, 200, url);
    const manifest = await guest('/manifest.webmanifest');
    assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
    const { start_url, shortcuts } = JSON.parse(manifest.html);
    for (const url of [start_url, ...shortcuts.map(x => x.url), '/app/profile', '/app/site']) {
      assert.equal((await guest(url)).location, '/login', url);
    }
    assert.equal((await guest('/app/site/publish', { on: 1 })).location, '/login');
  });

  await t.test('Согласие, нормализация телефона, уникальность и запрет выдачи роли через регистрацию', async () => {
    const guest = session(), phone = '+79000000011';
    const rejected = await guest('/register', { ...form(phone), consent: '' });
    assert.match(rejected.html, /Нужно согласие/);
    assert.equal(await one('SELECT id FROM users WHERE phone=$1', [phone]), undefined);
    const user = await register('8 (900) 000-00-11', { role: 'manager', is_admin: '1' });
    assert.deepEqual(await one('SELECT role, is_admin FROM users WHERE phone=$1', [phone]),
      { role: 'breeder', is_admin: false });
    assert.match((await guest('/register', form('9000000011'))).html, /уже зарегистрирован/);
    assert.equal((await guest('/app')).location, '/login');
    for (const url of ['/manager', '/admin/users']) assert.equal((await user(url)).status, 403, url);
    for (const url of ['/app', '/app/profile', '/app/invite', '/app/points', '/app/litters', '/app/reviews']) {
      const page = await user(url);
      assert.equal(page.status, 200, url);
      assert.match(page.headers.get('cache-control'), /no-store/, url);
    }
  });

  await t.test('Смена пароля, выход и повторный вход', async () => {
    const phone = '+79000000012', user = await register(phone);
    const next = password + 'new';
    const change = current => user('/app/password', { current, password: next, password2: next });
    assert.equal((await change('wrong')).location, '/app/profile');
    assert.match((await user('/app/profile')).html, /Текущий пароль указан неверно/);
    assert.equal((await change(password)).location, '/app/profile');
    assert.equal((await user('/logout', {})).location, '/');
    assert.equal((await user('/app')).location, '/login');
    assert.equal((await user('/login', { phone, password })).location, '/login');
    assert.equal((await user('/app')).location, '/login');
    assert.equal((await user('/login', { phone, password: next })).location, '/app');
    assert.equal((await user('/app')).status, 200);
  });

  await t.test('Приглашение и повторная модерация отзыва не дублируют баллы', async () => {
    const inviter = await register('+79000000013');
    const ref = await one("SELECT id, referral_code FROM users WHERE phone='+79000000013'");
    const user = await register('+79000000014', { name: 'Приглашённый участник', ref: ref.referral_code });
    const member = await one("SELECT id, referred_by FROM users WHERE phone='+79000000014'");
    assert.equal(member.referred_by, ref.id);
    assert.match((await inviter('/app/invite')).html, /Приглашённый участник/);
    const points = async () => (await db.query('SELECT reason, amount FROM points WHERE user_id=$1 ORDER BY id', [member.id])).rows;
    const welcome = { reason: 'referral_welcome', amount: RULES.referralWelcome };
    assert.deepEqual(await points(), [welcome]);
    const review = { kind: 'text', url: 'https://example.invalid/review' };
    assert.equal((await user('/app/reviews', review)).location, '/app/reviews');
    await user('/app/reviews', review);
    const reviews = (await db.query('SELECT id FROM reviews WHERE user_id=$1', [member.id])).rows;
    assert.equal(reviews.length, 1);
    const url = '/admin/reviews/' + reviews[0].id;
    assert.equal((await user(url, { action: 'accept' })).status, 403);
    assert.deepEqual(await points(), [welcome]);
    const admin = session();
    assert.equal((await admin('/login', { phone: adminPhone, password })).location, '/admin');
    for (const action of ['accept', 'accept', 'reopen']) {
      assert.equal((await admin(url, { action })).status, 302);
      assert.deepEqual(await points(), action === 'accept' ? [welcome, { reason: 'review', amount: RULES.reviewText }] : [welcome]);
    }
  });

  await t.test('Публикация питомника, скрытые животные и доступ к заявкам только у владельца', async () => {
    const owner = await register('+79000000015'), other = await register('+79000000016'), guest = session();
    const site = '/app/site', home = '/k/club-first';
    await owner(site, { title: 'Питомник А', slug: 'club-first' });
    await other(site, { title: 'Питомник Б', slug: 'club-second' });
    const kennel = await one("SELECT id FROM kennel_sites WHERE slug='club-first'");
    const visible = await owner(site + '/animals', { name: 'Лада', is_public: '1' });
    const hidden = await owner(site + '/animals', { name: 'Снежинка' });
    assert.equal((await owner(site + '/publish', { on: '1' })).location, site);
    const card = post => home + '/a/' + post.location.split('/').pop();
    const page = await guest(home);
    assert.equal(page.status, 200);
    assert.match(page.html, /Лада/);
    assert.doesNotMatch(page.html, /Снежинка/);
    assert.equal((await guest(card(visible))).status, 200);
    assert.equal((await guest(card(hidden))).status, 404);
    await other(site + '/switch', { kennel: kennel.id });
    assert.equal((await other(hidden.location)).location, site + '/animals');
    await other(hidden.location, { delete: '1' });
    assert.equal((await owner(hidden.location)).status, 200);

    const apply = home + '/apply', inbox = site + '/inquiries';
    const data = { name: 'ГостьАнкеты', email: 'guest@example.invalid' };
    const application = await guest(apply);
    assert.equal(application.status, 200);
    assert.match(application.headers.get('cache-control'), /no-store/);
    const invalid = await guest(apply, data);
    assert.match(invalid.html, /Нужно согласие/);
    assert.match(invalid.headers.get('cache-control'), /no-store/);
    assert.equal(await one('SELECT id FROM inquiries WHERE kennel_id=$1', [kennel.id]), undefined);
    assert.equal((await guest(apply, { ...data, consent: '1' })).location, apply + '?sent=1');
    const inquiry = await one('SELECT id FROM inquiries WHERE kennel_id=$1', [kennel.id]);
    assert.match((await owner(inbox)).html, /ГостьАнкеты/);
    assert.doesNotMatch((await other(inbox)).html, /ГостьАнкеты/);
    await other(inbox + '/' + inquiry.id, { action: 'rejected' });
    assert.equal((await one('SELECT status FROM inquiries WHERE id=$1', [inquiry.id])).status, 'new');
    await owner(site + '/publish', { on: '0' });
    for (const url of [home, apply, card(visible)]) assert.equal((await guest(url)).status, 404, url);
  });

  await t.test('Повтор календарного события и изоляция двух питомников одного владельца', async () => {
    const owner = await register('+79000000017');
    const site = '/app/site', calendar = site + '/calendar';
    await owner(site, { title: 'Первый', slug: 'calendar-first' });
    const first = await one("SELECT id FROM kennel_sites WHERE slug='calendar-first'");
    const now = Date.now(), after = days => new Date(now + days * 86400000).toISOString().slice(0, 10);
    const event = { type: 'vaccine', title: 'ВакцинацияЛады', date: after(10), repeat_days: '14' };
    assert.equal((await owner(calendar, event)).location, calendar);
    const load = async () => (await db.query(
      "SELECT id, done, to_char(date,'YYYY-MM-DD') AS day FROM events WHERE kennel_id=$1 ORDER BY id", [first.id])).rows;
    const [original] = await load();
    const url = calendar + '/' + original.id;
    await owner(site, { title: 'Второй', slug: 'calendar-second' });
    assert.doesNotMatch((await owner(calendar)).html, /ВакцинацияЛады/);
    await owner(url, { action: 'delete' });
    assert.deepEqual(await load(), [original]);
    await owner(site + '/switch', { kennel: first.id });
    assert.match((await owner(calendar)).html, /ВакцинацияЛады/);
    await owner(url, { action: 'done' });
    await owner(url, { action: 'done' });
    assert.deepEqual((await load()).map(x => [x.day, x.done]), [[after(10), true], [after(24), false]]);
    assert.match((await owner(calendar + '/done')).html, /ВакцинацияЛады/);
  });
});
