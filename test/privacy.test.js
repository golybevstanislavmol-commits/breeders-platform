const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { randomBytes, createHmac, createHash } = require('node:crypto');
const { MemoryStore } = require('express-session');
const { startLocal } = require('../scripts/local-test');
const { originGuard } = require('../src/http/origin');

test('Локальные формы работают без заголовков, чужие сайты и null не допускаются', () => {
  const guard = originGuard({ NODE_ENV: 'test' });
  const req = headers => guard({
    method: 'POST', path: '/app/cart', protocol: 'http',
    get: key => key === 'Host' ? 'localhost:3000' : headers[key],
  }, { status: code => ({ send: () => code }) }, () => 200);
  assert.equal(req({}), 200);
  assert.equal(req({ Origin: 'http://localhost:3000' }), 200);
  assert.equal(req({ Origin: 'http://localhost:3001' }), 403);
  assert.equal(req({ Origin: 'null', Referer: 'http://localhost:3000/' }), 403);
  assert.equal(req({ Referer: 'https://other.invalid/app/cart' }), 403);
});

test('Изоляция кабинета и поддоменов питомников за HTTPS-прокси', async t => {
  const { db, close, adminPhone, password } = await startLocal();
  // Тот же одноразовый PostgreSQL, отдельный HTTP-сервер без фоновых задач.
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.pathname = '/' + db.database;
  const main = 'www.club.invalid', kennel = 'dogs.club.invalid';
  const origin = 'https://' + main;
  const env = process.env;
  process.env = {
    NODE_ENV: 'production', SESSION_SECRET: randomBytes(32).toString('hex'),
    DATABASE_URL: url.href, PUBLIC_URL: origin, KENNEL_DOMAIN: 'club.invalid',
    COOKIE_DOMAIN: '.club.invalid',
  };
  let server, pool;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (pool) await pool.end();
    process.env = env;
    await close();
  });
  pool = require('../src/db').pool;
  const app = require('../src/app').createApp({ store: new MemoryStore() });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  function request(path, headers = {}, form) {
    const json = headers['content-type'] === 'application/json';
    const body = form && (json ? JSON.stringify(form) : new URLSearchParams(form).toString());
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: server.address().port, path, method: form ? 'POST' : 'GET',
        headers: { host: main, 'x-forwarded-proto': 'https',
          ...(form && { 'content-type': 'application/x-www-form-urlencoded' }), ...headers },
      }, async res => {
        let text = '';
        res.setEncoding('utf8');
        for await (const chunk of res) text += chunk;
        resolve({ status: res.statusCode, headers: res.headers, text });
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  await t.test('Проверка источника, поддоменов, Telegram и канонического адреса', async () => {
    const alias = await request('/app?q=1', { host: 'club.invalid' });
    assert.equal(alias.headers.location, origin + '/app?q=1');
    assert.equal((await request('/health', { host: 'internal.up.railway.app' })).status, 200);
    for (const headers of [{}, { origin: 'null' }, { origin: 'http://' + main },
      { origin: 'https://' + kennel, 'x-forwarded-host': kennel }, { origin: 'https://other.invalid' },
      { origin, host: 'club.invalid' }, { origin, 'sec-fetch-site': 'same-site' }]) {
      assert.equal((await request('/logout', headers, {})).status, 403);
    }
    assert.equal((await request('/logout', { origin }, {})).status, 302);
    assert.equal((await request('/logout', { referer: origin + '/app' }, {})).status, 302);
    assert.equal((await request('/app/telegram/link', { referer: 'https://' + kennel })).status, 403);
    assert.equal((await request('/tg/auth', { origin }, {})).status, 401);
    assert.equal((await request('/tg/auth', { origin: 'https://' + kennel }, {})).status, 403);
    // Вебхук проходит до обработчика, где отклоняется отсутствие секрета.
    assert.equal((await request('/tg/hook/invalid', {}, {})).status, 404);
    assert.equal((await request('/tg/hook/invalid/extra', {}, {})).status, 403);
  });
  await t.test('Mini App получает защищённую cookie, пустой вебхук принимается только с секретом', async () => {
    const bot = randomBytes(32).toString('hex');
    process.env.TELEGRAM_BOT_TOKEN = bot;
    try {
      const json = { 'content-type': 'application/json' };
      const hook = createHash('sha256').update('tg:' + bot).digest('hex').slice(0, 32);
      assert.equal((await request('/tg/hook/' + hook, json, {})).status, 404);
      assert.equal((await request('/tg/hook/' + hook,
        { ...json, 'x-telegram-bot-api-secret-token': hook }, {})).status, 200);
      const payload = new URLSearchParams({
        auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 12345 }),
      });
      const key = createHmac('sha256', 'WebAppData').update(bot).digest();
      const raw = [...payload].map(([k, v]) => k + '=' + v).join('\n');
      payload.set('hash', createHmac('sha256', key).update(raw).digest('hex'));
      const r = await request('/tg/auth', { ...json, origin, 'sec-fetch-site': 'same-origin' },
        { initData: payload.toString() });
      assert.equal(r.status, 200);
      assert.equal(JSON.parse(r.text).go, '/login');
      const set = r.headers['set-cookie'][0];
      assert.match(set, /^__Host-club=/);
      assert.match(set, /; Secure/);
      assert.match(set, /; SameSite=None/);
      assert.doesNotMatch(set, /Domain=/i);
    } finally { delete process.env.TELEGRAM_BOT_TOKEN; }
  });
  const login = await request('/login');
  const token = login.text.match(/name="token" value="([^"]+)"/)[1];
  const signedIn = await request('/login', {
    origin, cookie: login.headers['set-cookie'][0].split(';')[0],
  }, { phone: adminPhone, password, token });
  assert.equal(signedIn.headers.location, '/admin');
  const set = signedIn.headers['set-cookie'][0];
  assert.match(set, /^__Host-club=/);
  assert.match(set, /; Secure/);
  assert.match(set, /; HttpOnly/);
  assert.match(set, /; SameSite=Lax/);
  assert.doesNotMatch(set, /Domain=/i);
  const cookie = set.split(';')[0];
  const one = async (q, args) => (await db.query(q, args)).rows[0];
  const uid = (await one('SELECT id FROM users WHERE is_admin')).id;
  const k = (await one("INSERT INTO kennel_sites (user_id,title,slug,cover_key) VALUES($1,'Питомник','dogs','cover') RETURNING id", [uid])).id;
  const a = (await one("INSERT INTO animals(user_id,kennel_id,name) VALUES($1,$2,'ТестЛада') RETURNING id", [uid,k])).id;
  const l = (await one(`INSERT INTO site_litters(user_id,kennel_id,dam_id,dam_name,sire_name)
    VALUES($1,$2,$3,'ТестЛада2','ТестБарс') RETURNING id`, [uid,k,a])).id;
  const o = (await one('INSERT INTO offspring(user_id,kennel_id,litter_id) VALUES($1,$2,$3) RETURNING id', [uid,k,l])).id;
  await db.query(`INSERT INTO photos(user_id,kennel_id,key,album,animal_id,litter_id,offspring_id,data,thumb)
    VALUES ($1,$2,'album','Прогулка',NULL,NULL,NULL,'image','small'),
           ($1,$2,'cover','_cover',NULL,NULL,NULL,'image','small'),
           ($1,$2,'prevCover','_cover',NULL,NULL,NULL,'image','small'),
           ($1,$2,'animal',NULL,$3,NULL,NULL,'image','small'),
           ($1,$2,'litter',NULL,NULL,$4,NULL,'image','small'),
           ($1,$2,'kid',NULL,NULL,NULL,$5,'image','small')`, [uid,k,a,l,o]);
  await t.test('Предпросмотр на основном домене, фото закрыты даже по прямой ссылке', async () => {
    const preview = await request('/k/dogs?preview=1', { cookie });
    assert.match(preview.text, /Черновик/);
    assert.match(preview.headers['cache-control'], /no-store/);
    assert.equal((await request('/k/dogs/a/' + a, { cookie })).status, 200);
    assert.equal((await request('/', { host: kennel, cookie })).status, 404);
    for (const url of ['/p/album.webp', '/p/animal-t.webp', '/p/kid.webp']) {
      const owner = await request(url, { cookie });
      assert.equal(owner.status, 200);
      assert.match(owner.headers['cache-control'], /no-store/);
      assert.equal((await request(url)).status, 404);
      assert.equal((await request(url, { host: kennel, cookie })).status, 404);
    }
  });
  await t.test('Публикация, видимость карточек и снятие с публикации', async () => {
    await db.query('UPDATE kennel_sites SET published=true WHERE id=$1', [k]);
    assert.equal((await request('/', { host: kennel })).status, 200);
    assert.equal((await request('/apply', { host: kennel, origin }, {})).status, 403);
    assert.equal((await request('/apply', { host: kennel, origin: 'https://' + kennel }, {})).status, 200);
    assert.equal((await request('/p/prevCover.webp')).status, 404);
    assert.equal((await request('/p/cover.webp', { host: 'another.club.invalid' })).status, 404);
    for (const name of ['album', 'cover', 'animal', 'litter', 'kid']) {
      const image = await request('/p/' + name + '.webp', { host: kennel });
      assert.equal(image.text, 'image');
      assert.match(image.headers['cache-control'], /must-revalidate/);
      assert.equal((await request('/p/' + name + '-t.webp')).text, 'small');
    }
    assert.match((await request('/l/' + l, { host: kennel })).text, /ТестЛада/);
    await db.query('UPDATE animals SET is_public=false WHERE id=$1', [a]);
    const litter = await request('/l/' + l, { host: kennel });
    assert.doesNotMatch(litter.text, /ТестЛада/);
    assert.match(litter.text, /ТестБарс/);
    assert.equal((await request('/p/animal-t.webp')).status, 404);
    assert.equal((await request('/p/animal-t.webp', { cookie })).status, 200);
    await db.query('UPDATE offspring SET is_public=false WHERE id=$1', [o]);
    assert.equal((await request('/p/kid.webp')).status, 404);
    await db.query('UPDATE offspring SET is_public=true WHERE id=$1', [o]);
    await db.query('UPDATE site_litters SET is_public=false WHERE id=$1', [l]);
    assert.equal((await request('/p/litter.webp')).status, 404);
    assert.equal((await request('/p/kid.webp')).status, 404);
    const etag = (await request('/p/album.webp')).headers.etag;
    await db.query('UPDATE kennel_sites SET published=false WHERE id=$1', [k]);
    assert.equal((await request('/p/album.webp', { 'if-none-match': etag })).status, 404);
  });
});
