const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');

const path = '/admin/sms';
const original = 'Кот Матрос. Код {code}. Никому не сообщайте.';
const templates = {
  register: 'Регистрация. Введите {code}. Не передавайте код.',
  recover: 'Восстановление пароля. Код {code}.',
  archive: 'Архив заказов. Код {code}.',
};

function browser(base) {
  let cookie = '';
  return async (url, data) => {
    const response = await fetch(base + url, {
      method: data ? 'POST' : 'GET', redirect: 'manual', headers: { cookie, origin: base },
      body: data && new URLSearchParams(data),
    });
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
    return { status: response.status, location: response.headers.get('location'),
      cache: response.headers.get('cache-control'), html: await response.text() };
  };
}

async function form(client) {
  const page = await client(path);
  assert.equal(page.status, 200);
  assert.match(page.cache, /no-store/);
  const fields = Object.fromEntries([...page.html.matchAll(/<textarea\b[^>]*name="(register|recover|archive)"[^>]*>([\s\S]*?)<\/textarea>/g)]
    .map(([, key, value]) => [key, value.trim()]));
  const token = page.html.match(/name="token" value="([^"]+)"/)?.[1];
  const revision = page.html.match(/name="revision" value="([^"]*)"/)?.[1];
  assert.ok(token);
  assert.notEqual(revision, undefined);
  return { fields, html: page.html, hidden: { token, revision } };
}

test('Администратор управляет тремя шаблонами СМС без подключения отправителя', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  async function login(phone, location) {
    const client = browser(base);
    assert.equal((await client('/login', { phone, password })).location, location);
    return client;
  }
  async function stored() {
    const { rows } = await db.query("SELECT value FROM settings WHERE key='sms_templates'");
    return rows.length ? JSON.parse(rows[0].value) : null;
  }

  const admin = await login(adminPhone, '/admin');
  const second = await login(adminPhone, '/admin');
  const initial = await stored();

  await t.test('По умолчанию видны тексты для каждого сценария и пример кода', async () => {
    const { fields, html } = await form(admin);
    assert.deepEqual(fields, { register: original, recover: original, archive: original });
    assert.match(html, /123456/);
    assert.deepEqual(await stored(), initial);
  });

  await t.test('Гость, заводчик и менеджер не могут прочитать или изменить тексты', async () => {
    await db.query(`INSERT INTO users (phone, name, password_hash, referral_code, role)
      SELECT v.phone, 'Тест', u.password_hash, v.code, v.role
      FROM users u CROSS JOIN (VALUES ('+79000000011','SMS11','breeder'),('+79000000012','SMS12','manager')) v(phone,code,role)
      WHERE u.is_admin`);
    const breeder = await login('+79000000011', '/app');
    const manager = await login('+79000000012', '/manager/orders');
    const { hidden } = await form(admin);
    for (const client of [browser(base), breeder, manager]) {
      const denied = await client(path);
      assert.equal(denied.status, 403);
      assert.ok(!denied.html.includes(original));
      assert.equal((await client(path, { ...hidden, ...templates })).status, 403);
    }
    assert.deepEqual(await stored(), initial);
  });

  await t.test('Для сохранения нужен токен текущего сеанса администратора', async () => {
    const { hidden } = await form(admin);
    await form(second);
    assert.equal((await admin(path, { ...templates, revision: hidden.revision })).status, 403);
    assert.equal((await second(path, { ...hidden, ...templates })).status, 403);
    assert.deepEqual(await stored(), initial);
  });

  await t.test('Сохранение меняет все три шаблона, устаревшая форма не перезаписывает правки', async () => {
    const first = await form(admin), stale = await form(second);
    const result = await admin(path, { ...first.hidden, ...templates });
    assert.equal(result.status, 303);
    assert.equal(result.location, path);
    assert.deepEqual(await stored(), templates);
    const page = await form(admin);
    assert.deepEqual(page.fields, templates);
    assert.notEqual(page.hidden.revision, first.hidden.revision);
    const conflict = await second(path, { ...stale.hidden, ...templates, register: 'Другой код {code}' });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await stored(), templates);
  });

  await t.test('Невалидный текст хотя бы одного поля отменяет сохранение всей формы', async () => {
    for (const [field, text] of [
      ['register', ''], ['recover', '   '], ['archive', 'Код не указан'],
      ['register', '{code} и ещё {code}'], ['recover', '{code} для {name}'],
      ['archive', '{{code}}'], ['register', '{code} {'], ['recover', '{code} }'],
      ['archive', 'Я'.repeat(195) + '{code}'],
    ]) {
      const { hidden } = await form(admin);
      const bad = { ...hidden, register: 'Новый {code}', recover: 'Другой {code}', archive: 'Третий {code}', [field]: text };
      assert.equal((await admin(path, bad)).status, 400, field + ' / ' + text);
      assert.deepEqual(await stored(), templates);
    }
  });

  await t.test('Разрешены 200 символов. HTML сохраняется как текст и экранируется в форме и примере', async () => {
    const { hidden } = await form(admin);
    const marker = '</textarea><b>Метка</b>';
    const edited = { ...templates, register: 'Я'.repeat(194) + '{code}', archive: marker + ' & {code}' };
    assert.equal((await admin(path, { ...hidden, ...edited })).status, 303);
    assert.deepEqual(await stored(), edited);
    const page = await form(second);
    assert.equal(page.fields.register, edited.register);
    assert.equal(page.fields.archive, '&lt;/textarea&gt;&lt;b&gt;Метка&lt;/b&gt; &amp; {code}');
    assert.doesNotMatch(page.html, /<b>Метка<\/b>/);
  });

  await t.test('При одновременном сохранении одной версии проходит только одна запись', async () => {
    const a = await form(admin), b = await form(second);
    const left = { ...templates, recover: 'Первая версия {code}' };
    const right = { ...templates, archive: 'Вторая версия {code}' };
    const [x, y] = await Promise.all([
      admin(path, { ...a.hidden, ...left }),
      second(path, { ...b.hidden, ...right }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [303, 409]);
    assert.deepEqual(await stored(), x.status === 303 ? left : right);
  });
});
