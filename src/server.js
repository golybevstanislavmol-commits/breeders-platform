const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');

const { pool, migrate } = require('./db');
const { RULES, balance, award, onOrderDelivered, loyalty, maxRedeem, promotionsFor, listTiers } = require('./points');
const V = require('./views');
const { raw, html } = require('./html');
const S = require('./shopViews');
const CO = require('./checkout');
const C = require('./catalog');
const A = require('./adminViews');
const FEED = require('./feed');
const SEARCH = require('./search');
const { notifyManagers } = require('./notify');
const TGA = require('./tgapp');
const ONEC = require('./onec/probe');
const KLATZ = require('./onec/klatz');
const ONECProducts = require('./onec/products');

const app = express();
const PROD = process.env.NODE_ENV === 'production';
app.set('trust proxy', 1);
// Один основной адрес (PUBLIC_URL, сейчас https://www.ligalap.ru): второй вариант домена (с www или без)
// и технический *.up.railway.app отправляем туда же. Вебхук Telegram и POST-запросы не трогаем.
app.use((req, res, next) => {
  let main;
  try { main = new URL(process.env.PUBLIC_URL || '').host.toLowerCase(); } catch { return next(); }
  const host = String(req.get('host') || '').toLowerCase();
  if (!main || host === main || !['GET', 'HEAD'].includes(req.method) || req.path.startsWith('/tg/hook/')) return next();
  const alias = main.startsWith('www.') ? host === main.slice(4) : host === 'www.' + main; // ligalap.ru ⇄ www.ligalap.ru
  if (alias || host.endsWith('.up.railway.app')) return res.redirect(301, `https://${main}${req.originalUrl}`);
  next();
});
app.use(require('./site').subdomainRouter);
app.use(express.urlencoded({ extended: false }));
app.use((req, res, next) => { if (!req.body) req.body = {}; next(); }); // пустой POST без формы — не падать
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(session({
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false, saveUninitialized: false,
  cookie: { maxAge: 30 * 864e5, httpOnly: true, sameSite: 'lax', secure: PROD, domain: process.env.COOKIE_DOMAIN || undefined },
}));
app.use(TGA.originGuard);

// --- helpers -------------------------------------------------------------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function normPhone(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return d.length >= 11 && d.length <= 15 ? '+' + d : null;
}
const clean = (s, max = 300) => { const t = String(s || '').trim().slice(0, max); return t || null; };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const toInt = (s) => { const n = parseInt(s, 10); return Number.isFinite(n) ? n : null; };
const isUrl = (s) => { try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };

function flash(req, type, text) { req.session.flash = { type, text }; }

function page(req, res, title, body, opts = {}) {
  const f = req.session.flash; delete req.session.flash;
  res.send(String(V.layout({ title, user: req.user, flash: f, body, path: req.path, tg: !!req.session.tg, ...opts })));
}

async function inTx(fn) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const r = await fn(client); await client.query('COMMIT'); return r; }
  catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
}

app.use(wrap(async (req, res, next) => {
  if (req.session.uid) {
    const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [req.session.uid]);
    req.user = rows[0];
    if (!req.user) delete req.session.uid;
    else {
      const c = (await pool.query(
        `SELECT (SELECT COALESCE(sum(qty),0) FROM cart_items WHERE user_id=$1)::int AS cart,
                (SELECT count(*) FROM inquiries WHERE user_id=$1 AND status='new')::int AS inq`, [req.user.id])).rows[0];
      req.user.cart_count = c.cart;
      req.user.new_inquiries = c.inq;
    }
  }
  next();
}));
// Страницы кабинета не кэшируем: после «Назад» браузер должен показать актуальную корзину и баланс.
const auth = (req, res, next) => {
  if (!req.user) return res.redirect('/login');
  res.set('Cache-Control', 'no-store');
  next();
};
const admin = (req, res, next) => { if (!(req.user && req.user.is_admin)) return res.status(403).send('Нет доступа'); res.set('Cache-Control', 'no-store'); next(); };

// --- public --------------------------------------------------------------
app.get('/', wrap(async (req, res) => req.user ? res.redirect('/app') : page(req, res, null, V.landing({ tiers: await listTiers(pool) }), { bare: true })));
app.get('/rules', wrap(async (req, res) => page(req, res, 'Правила', V.rulesPage({ tiers: await listTiers(pool) }))));
app.get('/health', (req, res) => res.send('ok'));
// Описание приложения для установки на рабочий стол телефона (PWA).
app.get('/manifest.webmanifest', (req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('application/manifest+json').send(JSON.stringify(V.manifest()));
});

app.get('/login', (req, res) => page(req, res, 'Вход', V.authForm({ mode: 'login' })));
app.post('/login', wrap(async (req, res) => {
  const phone = normPhone(req.body.phone);
  const { rows } = await pool.query('SELECT * FROM users WHERE phone=$1', [phone]);
  if (!rows[0] || !(await bcrypt.compare(String(req.body.password || ''), rows[0].password_hash))) {
    flash(req, 'error', 'Неверный телефон или пароль');
    return res.redirect('/login');
  }
  // вход из Telegram: запоминаем этот Telegram, чтобы дальше входить без пароля
  const { tg, tgId, tgPending, tgTo } = req.session;
  req.session.regenerate(async (err) => {
    if (err) throw err;
    req.session.uid = rows[0].id;
    if(rows[0].role==='manager')req.session.staffEpoch=rows[0].staff_epoch;
    if (tg) TGA.markTg(req, tgId);
    if (tgPending) await TGA.linkLogin(rows[0].id, tgPending).catch(e => console.error('tg link', e.message));
    const to = tgTo === '/admin' && !rows[0].is_admin ? '/app' : tgTo;
    res.redirect(rows[0].role==='manager'&&!rows[0].is_admin?'/manager':to || (rows[0].is_admin ? '/admin' : '/app'));
  });
}));
// Выход из кабинета в Telegram отвязывает вход: при следующем открытии спросим телефон и пароль.
app.post('/logout', wrap(async (req, res) => {
  const fromTg = req.session.tg;
  if (fromTg && req.user) await pool.query('UPDATE users SET tg_user_id=NULL, tg_auto=false WHERE id=$1', [req.user.id]);
  req.session.destroy(() => res.redirect(fromTg ? '/tg' : '/'));
}));

app.get('/register', (req, res) => {
  if (req.user) return res.redirect('/app');
  const ref = clean(req.query.ref, 20);
  if (ref) req.session.ref = ref;
  const src = clean(req.query.src || req.query.utm_source, 60);
  if (src) req.session.src = src;
  page(req, res, 'Регистрация', V.authForm({ mode: 'register', ref: ref || req.session.ref, values: { src: src || req.session.src } }));
});

app.post('/register', wrap(async (req, res) => {
  const b = req.body;
  const phone = normPhone(b.phone);
  const name = clean(b.name, 100);
  const password = String(b.password || '');
  const fail = (msg) => {
    flash(req, 'error', msg);
    return page(req, res, 'Регистрация', V.authForm({ mode: 'register', ref: b.ref, values: b }));
  };
  if (!name) return fail('Укажите имя');
  if (!phone) return fail('Проверьте номер телефона');
  const email = clean(b.email, 200);
  if (email && !EMAIL_RE.test(email)) return fail('Проверьте адрес почты');
  if (password.length < 6) return fail('Пароль должен быть не короче 6 символов');
  if (!b.consent) return fail('Нужно согласие на обработку персональных данных');
  const exists = await pool.query('SELECT 1 FROM users WHERE phone=$1', [phone]);
  if (exists.rowCount) return fail('Этот телефон уже зарегистрирован — войдите');

  const refCode = clean(b.ref, 20);
  const referrer = refCode ? (await pool.query('SELECT id FROM users WHERE referral_code=$1', [refCode.toUpperCase()])).rows[0] : null;
  const f = {
    city: clean(b.city, 100), kennel: clean(b.kennel, 150), breeds: clean(b.breeds, 200),
    social_tg: clean(b.social_tg), social_vk: clean(b.social_vk), social_inst: clean(b.social_inst), social_other: clean(b.social_other),
    followers: toInt(b.followers),
  };
  const hash = await bcrypt.hash(password, 10);
  const source = clean(b.src, 60) || (referrer ? 'referral' : null);

  const uid = await inTx(async (db) => {
    let code, row;
    for (let i = 0; i < 5 && !row; i++) {
      code = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 7);
      const r = await db.query(
        `INSERT INTO users (phone,password_hash,name,city,kennel,breeds,social_tg,social_vk,social_inst,social_other,followers,referral_code,referred_by,source,email)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (referral_code) DO NOTHING RETURNING id`,
        [phone, hash, name, f.city, f.kennel, f.breeds, f.social_tg, f.social_vk, f.social_inst, f.social_other, f.followers,
         code, referrer ? referrer.id : null, source, email ? email.toLowerCase() : null]);
      row = r.rows[0];
    }
    const id = row.id;
    if (referrer) await award(db, { userId: id, amount: RULES.referralWelcome, reason: 'referral_welcome', refType: 'user', refId: referrer.id });
    return id;
  });
  delete req.session.ref; delete req.session.src;
  req.session.uid = uid;
  if (req.session.tgPending) { await TGA.linkLogin(uid, req.session.tgPending); delete req.session.tgPending; }
  flash(req, 'ok', 'Добро пожаловать! Ваш кабинет готов.');
  res.redirect('/app');
}));

const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
function inviteLink(req) {
  const base = baseUrl(req);
  return `${base}/register?ref=${req.user.referral_code}`;
}

// --- сайт питомника -------------------------------------------------------
require('./photos').photoRoutes(app);
require('./telegram').telegramRoutes(app, { wrap, auth, flash });
TGA.tgAppRoutes(app, { wrap });
require('./site')(app, { wrap, auth, page, flash, clean, toInt, normPhone, EMAIL_RE, isUrl, base: baseUrl });

// --- cabinet -------------------------------------------------------------
require('./phones').routes(app,{auth,wrap,page,flash,normPhone,pool,inTx});
app.get('/app/profile', auth, (req, res) => page(req, res, 'Профиль', V.profilePage({ user: req.user })));

app.post('/app/profile', auth, wrap(async (req, res) => {
  const b = req.body;
  const name = clean(b.name, 100);
  const email = clean(b.email, 200);
  const bad = !name ? 'Укажите имя' : email && !EMAIL_RE.test(email) ? 'Проверьте адрес почты' : null;
  if (bad) {
    flash(req, 'error', bad);
    return page(req, res, 'Профиль', V.profilePage({ user: req.user, values: { ...b, phone: req.user.phone } }));
  }
  const followers = toInt(b.followers);
  await pool.query(
    `UPDATE users SET name=$2, city=$3, kennel=$4, breeds=$5, address=$6,
       social_tg=$7, social_vk=$8, social_inst=$9, social_other=$10, followers=$11, email=$12 WHERE id=$1`,
    [req.user.id, name, clean(b.city, 100), clean(b.kennel, 150), clean(b.breeds, 200), clean(b.address, 500),
     clean(b.social_tg), clean(b.social_vk), clean(b.social_inst), clean(b.social_other),
     followers != null && followers >= 0 ? followers : null, email ? email.toLowerCase() : null]);
  flash(req, 'ok', 'Профиль сохранён');
  res.redirect('/app/profile');
}));

app.post('/app/password', auth, wrap(async (req, res) => {
  const { current, password, password2 } = req.body;
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  let err = null;
  if (!(await bcrypt.compare(String(current || ''), rows[0].password_hash))) err = 'Текущий пароль указан неверно';
  else if (String(password || '').length < 6) err = 'Новый пароль должен быть не короче 6 символов';
  else if (password !== password2) err = 'Новые пароли не совпадают';
  if (err) { flash(req, 'error', err); return res.redirect('/app/profile'); }
  await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [req.user.id, await bcrypt.hash(String(password), 10)]);
  flash(req, 'ok', 'Пароль изменён');
  res.redirect('/app/profile');
}));

app.get('/app', auth, wrap(async (req, res) => {
  const id = req.user.id;
  const q = async (sql) => (await pool.query(sql, [id])).rows[0].n;
  const loy = await loyalty(pool, req.user);
  page(req, res, 'Кабинет', V.dashboard({
    user: req.user, balance: await balance(pool, id), loy, promos: await promotionsFor(pool, id, loy.tier.id),
    orders: await q('SELECT count(*)::int n FROM orders WHERE user_id=$1'),
    litters: await q('SELECT count(*)::int n FROM litters WHERE user_id=$1'),
    reviews: await q('SELECT count(*)::int n FROM reviews WHERE user_id=$1'),
    invited: await q('SELECT count(*)::int n FROM users WHERE referred_by=$1'),
    recent: (await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC LIMIT 3', [id])).rows,
    link: inviteLink(req), qr: await QRCode.toDataURL(inviteLink(req), { width: 300, margin: 1 }),
  }));
}));

// --- Магазин --------------------------------------------------------------
const SOLD_SQL = `SELECT (i->>'product_id')::int AS id, sum((i->>'qty')::int)::int AS n
  FROM orders o, jsonb_array_elements(o.items) i WHERE o.status <> 'cancelled' GROUP BY 1`;

// Каталог магазина держим в памяти: тысячи товаров не читаем из базы на каждый запрос.
// Сбрасываем после выгрузки и правок в админке; продажи (сортировка «популярные») обновляются раз в минуту.
const CATALOG_TTL = 60 * 1000;
let catalog = null, catalogLoading = null, catalogGen = 0;
function invalidateCatalog() { catalog = null; catalogGen++; }
FEED.onChange(invalidateCatalog);
FEED.onChange(() => SEARCH.reindex().catch(e => console.error('search index', e.message)));
async function loadCatalog() {
  if (catalog && Date.now() - catalog.at < CATALOG_TTL) return catalog;
  if (catalogLoading) return catalogLoading;
  const gen = catalogGen;
  catalogLoading = (async () => {
    const [products, sold] = await Promise.all([
      pool.query('SELECT * FROM products WHERE active AND price>0 ORDER BY sort, id'), // закончившиеся тоже показываем — в конце, затемнёнными
      pool.query(SOLD_SQL),
    ]);
    const n = new Map(sold.rows.map(r => [r.id, r.n]));
    const all = products.rows.map(p => { const x = { ...p, sold: n.get(p.id) || 0 }; x.facets = C.facetsOf(x); return x; });
    const fresh = { at: Date.now(), all, byId: new Map(all.map(p => [p.id, p])), stops: C.weightStops(all) };
    if (gen === catalogGen) catalog = fresh;
    return fresh;
  })();
  try { return await catalogLoading; } finally { catalogLoading = null; }
}
async function shopProducts() { return (await loadCatalog()).all; }
// Процент баллов, который вернётся с покупки: по уровню, а до первого доставленного заказа — не меньше приветственного.
async function earnFor(user) {
  const { tier, stats } = await loyalty(pool, user);
  const first = stats.orders === 0;
  return { pct: first ? Math.max(RULES.firstOrderPercent, tier.order_pct) : tier.order_pct, tier: tier.name, first };
}
async function cartMap(userId) {
  const { rows } = await pool.query(`SELECT c.product_id, c.qty FROM cart_items c JOIN products p ON p.id=c.product_id
    WHERE c.user_id=$1 AND p.active AND p.in_stock`, [userId]); // в счётчике — только то, что можно заказать
  return new Map(rows.map(r => [r.product_id, r.qty]));
}

// Карточки отдаём порциями: ?p=N — показать первые N порций (ссылка «Показать ещё» работает и без JS),
// ?part=1 — только N-я порция в JSON, её дописывает shop.js.
const SHOP_PAGE = 36;
// Текст поиска → ранги товаров из полнотекстового поиска; если база не ответила — простой поиск по словам.
async function withRank(f) {
  if (!f.q) return f;
  try { const rank = await SEARCH.match(f.q); return rank ? { ...f, rank } : f; } catch (e) { console.error('search', e.message); return f; }
}
async function runShop(all, f) {
  const fr = await withRank(f);
  const { list, facets } = C.filterProducts(all, fr);
  return { cards: C.groupVariants(list, all), facets };
}
const ARR_FILTERS = ['brand', 'category', 'pet', 'age', 'taste'];
// Умный поиск: понимаем запрос, подставляем фильтры (их видно плашками и можно снять), остаток ищем по тексту.
// Если с фильтрами ничего не нашлось — ищем просто по тексту (с исправленными опечатками).
async function smartSearch(all, f) {
  const parsed = SEARCH.parseQuery(f.q, all);
  const pf = parsed.filters;
  const merged = { ...f, q: parsed.rest, sort: 'relevance' };
  for (const k of ARR_FILTERS) if (pf[k]) merged[k] = [...new Set([...(f[k] || []), ...pf[k]])];
  for (const k of ['wmin', 'wmax', 'pmin', 'pmax']) if (pf[k]) merged[k] = pf[k];
  if (!parsed.rest) merged.sort = f.sort === 'relevance' ? 'popular' : f.sort;
  const same = !Object.keys(pf).length && parsed.rest === SEARCH.norm(f.q).trim().replace(/\s+/g, ' ');
  if (same) return null;
  if ((await runShop(all, merged)).cards.length) return { f: merged, fix: parsed.notes.length > 0 };
  if ((await runShop(all, f)).cards.length) return null; // как написано — находится, оставляем
  const plain = { ...f, q: parsed.corrected };
  if (plain.q && plain.q !== SEARCH.norm(f.q).trim() && (await runShop(all, plain)).cards.length) return { f: plain, fix: true };
  return null;
}
app.get('/app/shop', auth, wrap(async (req, res) => {
  const f = C.parseFilters(req.query);
  const { all, stops } = await loadCatalog();
  if (f.q && !req.query.qs && !req.query.part) {
    const s = await smartSearch(all, f);
    if (s) {
      const url = S.queryWithout(s.f);
      return res.redirect(url + (url.includes('?') ? '&' : '?') + new URLSearchParams({ qs: f.q, s: '1', ...(s.fix ? { fix: '1' } : {}) }));
    }
  }
  const { cards, facets } = await runShop(all, f);
  if (req.query.s && !req.query.part) SEARCH.log(f.qs || f.q, cards.length, req.user.id); // журнал: только отправленные из строки поиска
  const pages = Math.max(1, Math.min(Math.ceil(cards.length / SHOP_PAGE) || 1, toInt(req.query.p) || 1));
  const shown = pages * SHOP_PAGE;
  const more = cards.length > shown ? { href: S.queryWithout({ ...f, p: pages + 1 }), left: cards.length - shown } : null;
  const [cart, earn] = await Promise.all([cartMap(req.user.id), earnFor(req.user)]);
  if (req.query.part) {
    return res.json({ html: String(S.cardsHtml(cards.slice(shown - SHOP_PAGE, shown), cart, earn)), more: more && String(S.moreButton(more)),
      url: S.queryWithout({ ...f, p: pages > 1 ? pages : undefined }) });
  }
  page(req, res, 'Магазин', S.shopPage({ list: cards.slice(0, shown), total: cards.length,
    outOfStock: cards.reduce((n, p) => n + (p.in_stock === false ? 1 : 0), 0), more, facets, f, cart, earn,
    filters: C.filterConfig(await FEED.getSetting('shop_filters')), stops }), { wide: true });
}));

// Сколько карточек покажет фильтр — для кнопки «Показать N товаров» в мобильных фильтрах.
// Подсказки под строкой поиска: что поняли из запроса, бренды и типы, частые запросы, первые товары.
app.get('/app/shop/suggest', auth, wrap(async (req, res) => {
  const q = String(req.query.q || '').slice(0, 100).trim();
  if (q.length < 2) return res.json({ items: [] });
  const all = await shopProducts();
  const base = C.parseFilters({ q });
  const smart = await smartSearch(all, base);
  const f = smart ? smart.f : base;
  const { cards } = await runShop(all, f);
  const parsed = SEARCH.parseQuery(q, all);
  const href = (o) => S.queryWithout(o);
  const items = [];
  // исправленный запрос
  if (parsed.notes.length && parsed.corrected && parsed.corrected !== SEARCH.norm(q).trim()) {
    items.push({ type: 'fix', label: parsed.corrected, href: '/app/shop?' + new URLSearchParams({ q: parsed.corrected, s: '1' }) });
  }
  // что поняли: «Сухой корм · KLATZ! · Для котят» — переход сразу с фильтрами
  if (smart) {
    const parts = [];
    for (const k of ['category', 'brand', 'pet', 'age', 'taste']) for (const v of f[k] || []) parts.push(C.FILTERS[k].name ? C.FILTERS[k].name(v) : v);
    if (f.wmin) parts.push(f.wmin === f.wmax ? C.fmtWeight(f.wmin) : `от ${C.fmtWeight(f.wmin)}`);
    if (f.pmax) parts.push(`до ${f.pmax} ₽`);
    const onlyText = !parts.length;
    if (f.q) parts.push(`«${f.q}»`);
    if (parts.length && !(onlyText && items.length)) { // «корм» после «Возможно, вы искали: корм» — лишний повтор
      const u = href(f);
      items.push({ type: 'smart', label: parts.join(' · '), count: cards.length, href: u + (u.includes('?') ? '&' : '?') + new URLSearchParams({ qs: q, s: '1' }) });
    }
  }
  // бренды и типы товаров, которые начинаются с введённого
  const words = SEARCH.norm(q).split(/[^a-zа-я0-9]+/).filter(w => w.length >= 2);
  const last = words[words.length - 1] || '';
  const lex = SEARCH.lexicon(all);
  const seenBrand = new Set(f.brand || []);
  for (const [alias, brand] of lex.brands) {
    if (seenBrand.has(brand) || !last || !alias.split(' ').some(a => a.startsWith(last))) continue;
    seenBrand.add(brand);
    if (seenBrand.size > 4) break;
    items.push({ type: 'brand', label: brand, hint: 'бренд', count: all.filter(p => p.brand === brand).length, href: href({ ...C.parseFilters({}), brand: [brand] }) });
  }
  for (const [k, label] of Object.entries(C.CATEGORIES)) {
    if ((f.category || []).includes(k) || !last || !SEARCH.norm(label).split(' ').some(w => w.startsWith(last))) continue;
    const n = all.filter(p => p.facets.category === k).length;
    if (n) items.push({ type: 'category', label, hint: 'тип товара', count: n, href: href({ ...C.parseFilters({}), category: [k] }) });
  }
  // вкус и возраст: «инд» → «С индейкой»
  if (last.length >= 3) {
    for (const [k, hint] of [['taste', 'вкус'], ['age', 'возраст']]) {
      for (const v of lex.values[k]) {
        if ((f[k] || []).includes(v) || !SEARCH.norm(v).split(' ').some(w => w.length >= 3 && w.startsWith(last))) continue;
        const n = all.filter(p => C.FILTERS[k].of(p.facets).includes(v)).length;
        if (n && items.filter(i => i.type === k).length < 3) items.push({ type: k, label: v, hint, count: n, href: href({ ...C.parseFilters({}), [k]: [v] }) });
      }
    }
  }
  // частые запросы покупателей, которые начинаются так же и что-то находят
  const pop = (await pool.query(`SELECT lower(q) AS q, count(*)::int AS n FROM search_log
    WHERE found > 0 AND lower(q) LIKE $1 AND lower(q) <> $2 AND created_at > now() - interval '90 days'
    GROUP BY 1 ORDER BY n DESC LIMIT 8`, [SEARCH.norm(q).replace(/[\\%_]/g, (c) => '\\' + c) + '%', SEARCH.norm(q)])).rows;
  for (const r of pop) {
    if (SEARCH.parseQuery(r.q, all).notes.length) continue; // с опечаткой или не в той раскладке — не подсказываем
    if (items.filter(i => i.type === 'query').length >= 3) break;
    items.push({ type: 'query', label: r.q, href: '/app/shop?' + new URLSearchParams({ q: r.q, s: '1' }) });
  }
  // товары
  const products = cards.slice(0, 6).map(p => ({ type: 'product', label: `${p.brand} ${p.name}`, pack: p.variants ? p.variants.map(v => v.pack).filter(Boolean).join(' / ') : p.pack,
    price: p.variants ? Math.min(...p.variants.map(v => v.price)) : p.price, from: !!p.variants, image: p.image || '', out: p.in_stock === false, href: `/app/product/${p.id}` }));
  const allHref = smart ? items.find(i => i.type === 'smart')?.href : '/app/shop?' + new URLSearchParams({ q, s: '1' });
  res.json({ items, products, total: cards.length, allHref });
}));

app.get('/app/shop/count', auth, wrap(async (req, res) => {
  const all = await shopProducts();
  const n = (await runShop(all, C.parseFilters(req.query))).cards.length;
  res.json({ n, label: `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'товар' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'товара' : 'товаров'}` });
}));

app.get('/app/product/:id', auth, wrap(async (req, res) => {
  const { all, byId } = await loadCatalog();
  // сам товар — свежий из базы (цена и остаток точные), продажи и прочее — из кэша каталога
  const row = (await pool.query('SELECT * FROM products WHERE id=$1 AND active AND price>0', [toInt(req.params.id)])).rows[0];
  const p = row && { sold: 0, ...byId.get(row.id), ...row };
  if (p) p.facets = C.facetsOf(p);
  if (!p) return res.status(404).send(String(V.layout({ title: 'Товар не найден', user: req.user,
    body: S.notFound(), path: '/app/shop' })));
  const fp = p.facets;
  const variants = p.variant_group ? all.filter(x => x.variant_group === p.variant_group).sort(C.byPack) : [];
  const related = all.filter(x => x.id !== p.id && x.in_stock && x.facets.pet === fp.pet && (!p.variant_group || x.variant_group !== p.variant_group))
    .sort((a, b) => (b.facets.category === fp.category) - (a.facets.category === fp.category) || b.sold - a.sold)
    .slice(0, 4);
  page(req, res, `${p.brand} ${p.name}`, S.productPage({ p, facets: fp, related: C.groupVariants(related, all).slice(0, 4), variants, cart: await cartMap(req.user.id), earn: await earnFor(req.user) }), { wide: true });
}));

// Добавить в корзину (qty прибавляется) или задать количество (set=1). Отвечает JSON на fetch-запрос.
app.post('/app/cart', auth, wrap(async (req, res) => {
  const pid = toInt(req.body.product_id);
  const prod = pid && (await pool.query('SELECT stock FROM products WHERE id=$1 AND active AND in_stock', [pid])).rows[0];
  const ok = !!prod;
  const max = Math.min(999, prod && prod.stock != null ? prod.stock : 999); // не больше остатка на складе
  const qty = Math.min(Math.max(toInt(req.body.qty) || 0, 0), max);
  let capped = (toInt(req.body.qty) || 0) > max;
  if (req.body.set && !(toInt(req.body.qty) > 0)) {
    // удалить можно и закончившийся товар
    await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user.id, pid]);
  } else if (ok) {
    if (req.body.set) {
      if (qty) await pool.query(`INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1,$2,$3)
        ON CONFLICT (user_id, product_id) DO UPDATE SET qty=EXCLUDED.qty`, [req.user.id, pid, qty]);
      else await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user.id, pid]);
    } else if (qty) {
      const r = await pool.query(`INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1,$2,$3)
        ON CONFLICT (user_id, product_id) DO UPDATE SET qty=LEAST(cart_items.qty + EXCLUDED.qty, $4), selected=true
        RETURNING qty, (xmax <> 0) AS upd`, [req.user.id, pid, qty, max]);
      if (r.rows[0] && r.rows[0].qty >= max && r.rows[0].upd) capped = true;
    }
  }
  if (req.get('Accept') === 'application/json') {
    const c = await cartMap(req.user.id);
    return res.json({ ok: !!ok, qty: c.get(pid) || 0, max, capped, count: [...c.values()].reduce((a, b) => a + b, 0) });
  }
  if (!ok && !(req.body.set && !(toInt(req.body.qty) > 0))) flash(req, 'error', 'Товар недоступен');
  else if (capped) flash(req, 'error', `На складе только ${max} шт. — больше добавить нельзя`);
  let back = '/app/cart';
  try { const u = new URL(req.get('Referer')); if (u.host === req.get('host')) back = u.pathname + u.search; } catch { /* нет Referer */ }
  res.redirect(back);
}));

// Отметить товары для заказа: один (product_id) или все (all=1).
app.post('/app/cart/select', auth, wrap(async (req, res) => {
  const on = req.body.on === '1' || req.body.on === 'true';
  if (req.body.all) await pool.query('UPDATE cart_items SET selected=$2 WHERE user_id=$1', [req.user.id, on]);
  else await pool.query('UPDATE cart_items SET selected=$3 WHERE user_id=$1 AND product_id=$2', [req.user.id, toInt(req.body.product_id), on]);
  if (req.get('Accept') === 'application/json') return res.json({ ok: true });
  res.redirect('/app/cart');
}));
// Удалить отмеченные (или out=1 — все закончившиеся).
app.post('/app/cart/remove', auth, wrap(async (req, res) => {
  if (req.body.out) await pool.query(`DELETE FROM cart_items c USING products p WHERE c.user_id=$1 AND p.id=c.product_id AND NOT (p.active AND p.in_stock)`, [req.user.id]);
  else await pool.query(`DELETE FROM cart_items c USING products p WHERE c.user_id=$1 AND p.id=c.product_id AND c.selected AND p.active AND p.in_stock`, [req.user.id]);
  res.redirect('/app/cart');
}));

async function cartRows(userId) {
  const { rows } = await pool.query(
    `SELECT p.*, c.qty, c.selected FROM cart_items c JOIN products p ON p.id=c.product_id
     WHERE c.user_id=$1 ORDER BY c.added_at, p.id`, [userId]);
  return { items: rows.filter(p => p.active && p.in_stock), out: rows.filter(p => !(p.active && p.in_stock)) };
}
// Адресная книга: последние использованные сверху. При первом обращении переносим адреса
// из прошлых заказов и профиля (одной строкой — их можно поправить кнопкой «Изменить»).
async function addressBook(user) {
  if (!user.addr_seeded) {
    await inTx(async (db) => {
      const u = (await db.query('SELECT addr_seeded FROM users WHERE id=$1 FOR UPDATE', [user.id])).rows[0];
      if (u.addr_seeded) return;
      const { rows } = await db.query(
        `SELECT address FROM orders WHERE user_id=$1 AND coalesce(details->>'method','courier')='courier'
         GROUP BY address ORDER BY max(id) ASC LIMIT 5`, [user.id]);
      const list = rows.map(r => r.address);
      if (user.address && !list.includes(user.address)) list.unshift(user.address);
      for (const [i, addr] of list.entries()) {
        await db.query(`INSERT INTO user_addresses (user_id, street, used_at) VALUES ($1,$2, now() - make_interval(mins => $3))`, [user.id, addr, list.length - i]);
      }
      await db.query('UPDATE users SET addr_seeded=true WHERE id=$1', [user.id]);
    });
    user.addr_seeded = true;
  }
  return (await pool.query('SELECT * FROM user_addresses WHERE user_id=$1 ORDER BY used_at DESC, id DESC LIMIT 10', [user.id])).rows;
}
const ADDR_COLS = ['city', 'street', 'flat', 'entrance', 'floor', 'intercom', 'note', 'label'];
async function saveAddress(db, userId, op) {
  if (!op) return;
  if (op.type === 'use') return db.query('UPDATE user_addresses SET used_at=now() WHERE id=$1 AND user_id=$2', [op.id, userId]);
  const vals = ADDR_COLS.map(k => op.a[k] || '');
  if (op.type === 'update') {
    return db.query(`UPDATE user_addresses SET ${ADDR_COLS.map((k, i) => `${k}=$${i + 3}`).join(', ')}, used_at=now() WHERE id=$1 AND user_id=$2`, [op.id, userId, ...vals]);
  }
  // новый адрес: если такой уже есть в книге — обновим его, а не задвоим
  const same = (await db.query(`SELECT id FROM user_addresses WHERE user_id=$1 AND ${ADDR_COLS.slice(0, 6).map((k, i) => `lower(${k})=lower($${i + 2})`).join(' AND ')}`, [userId, ...vals.slice(0, 6)])).rows[0];
  if (same) return db.query("UPDATE user_addresses SET note=$3, label=coalesce(nullif($4,''), label), used_at=now() WHERE id=$1 AND user_id=$2", [same.id, userId, op.a.note || '', op.a.label || '']);
  return db.query(`INSERT INTO user_addresses (user_id, ${ADDR_COLS.join(', ')}) VALUES ($1, ${ADDR_COLS.map((k, i) => `$${i + 2}`).join(', ')})`, [userId, ...vals]);
}
app.post('/app/addresses/delete', auth, wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM user_addresses WHERE id=$1 AND user_id=$2', [toInt(req.body.addr_del), req.user.id]);
  if (r.rowCount) flash(req, 'ok', 'Адрес удалён');
  res.redirect('/app/checkout');
}));
const checkoutConfig = async () => CO.config(await FEED.getSetting('checkout'));

app.get('/app/cart', auth, wrap(async (req, res) => {
  const { items, out } = await cartRows(req.user.id);
  const { tier } = await loyalty(pool, req.user);
  page(req, res, 'Корзина', CO.cartPage({ items, out, balance: await balance(pool, req.user.id), tier, earn: await earnFor(req.user) }));
}));

async function renderCheckout(req, res, v = {}, errors = []) {
  const { items } = await cartRows(req.user.id);
  const sel = items.filter(i => i.selected);
  if (!sel.length) {
    flash(req, 'error', items.length ? 'Отметьте товары, которые хотите заказать' : 'Корзина пуста');
    return res.redirect('/app/cart');
  }
  const { tier } = await loyalty(pool, req.user);
  page(req, res, 'Оформление заказа', CO.checkoutPage({ checkoutKey: crypto.randomUUID(), items: sel, balance: await balance(pool, req.user.id), tier, earn: await earnFor(req.user),
    cfg: await checkoutConfig(), saved: await addressBook(req.user), user: req.user, v, errors }));
}
app.get('/app/checkout', auth, wrap((req, res) => renderCheckout(req, res)));

app.get('/app/orders', auth, wrap(async (req, res) => {
  const orders = (await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
  page(req, res, 'Мои заказы', CO.ordersPage({ orders }));
}));
app.get('/app/orders/:id', auth, wrap(async (req, res, next) => {
  const o = (await pool.query('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [toInt(req.params.id), req.user.id])).rows[0];
  if (!o) return next();
  const products = (await pool.query('SELECT id, image, active, in_stock FROM products WHERE id = ANY($1::int[])', [o.items.map(i => i.product_id)])).rows;
  page(req, res, `Заказ №${o.id}`, CO.orderPage({ o, products, isNew: req.query.new === '1' && o.status === 'new' }));
}));
// Повторить заказ: всё, что есть в наличии, — в корзину (сверх остатка не добавляем).
app.post('/app/orders/:id/repeat', auth, wrap(async (req, res) => {
  const o = (await pool.query('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [toInt(req.params.id), req.user.id])).rows[0];
  if (!o) return res.redirect('/app/orders');
  let added = 0;
  for (const i of o.items) {
    const p = (await pool.query('SELECT stock FROM products WHERE id=$1 AND active AND in_stock', [i.product_id])).rows[0];
    if (!p) continue;
    const max = Math.min(999, p.stock != null ? p.stock : 999);
    await pool.query(`INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1,$2,$3)
      ON CONFLICT (user_id, product_id) DO UPDATE SET qty=LEAST(GREATEST(cart_items.qty, EXCLUDED.qty), $3), selected=true`, [req.user.id, i.product_id, Math.min(i.qty, max)]);
    added++;
  }
  flash(req, added ? 'ok' : 'error', added ? (added < o.items.length ? `Добавили в корзину ${added} из ${o.items.length} — остальных нет в наличии` : 'Товары из заказа в корзине') : 'Товаров из этого заказа сейчас нет в наличии');
  res.redirect('/app/cart');
}));
app.get('/app/order', auth, (req, res) => res.redirect('/app/checkout'));

app.post('/app/order', auth, wrap(async (req, res) => {
  const cfg = await checkoutConfig();
  const { errors, details, addrOp, comment } = CO.parseCheckout(req.body, cfg, req.user, await addressBook(req.user));
  // Старые формы без ключа тоже проходят через блокировку и повторное чтение корзины.
  const key = req.body.checkout_key;
  if (key != null && (typeof key !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key))) {
    return res.redirect('/app/checkout');
  }
  const result = await inTx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [req.user.id]);
    if (key) {
      const previous = await db.query('SELECT id FROM orders WHERE user_id=$1 AND checkout_key=$2', [req.user.id, key]);
      if (previous.rowCount) return { previousId: previous.rows[0].id };
    }
    const { rows: cart } = await db.query(
      `SELECT p.*, c.qty FROM cart_items c JOIN products p ON p.id=c.product_id
       WHERE c.user_id=$1 AND c.selected AND p.active AND p.in_stock ORDER BY c.added_at, p.id FOR UPDATE OF c,p`, [req.user.id]);
    const items = cart.map(p => ({ product_id: p.id, name: `${p.brand} — ${p.name}${p.pack ? ' (' + p.pack + ')' : ''}`, qty: p.qty, price: p.price }));
    if (!items.length) return { cartError: 'Корзина пуста' };
    if (errors.length) return { invalid: true };
    // Остатки могли измениться после обновления выгрузки — не даём заказать больше, чем есть.
    const short = cart.filter(p => p.stock != null && p.qty > p.stock);
    if (short.length) {
      for (const p of short) await db.query('UPDATE cart_items SET qty=$3 WHERE user_id=$1 AND product_id=$2', [req.user.id, p.id, Math.max(p.stock, 1)]);
      return { cartError: `Остатки изменились: ${short.map(p => `${p.brand} ${p.name} — ${p.stock} шт.`).join('; ')}. Мы поправили количество, проверьте корзину.` };
    }
    const total = require('./money').totalFor(items);
    if (req.body.expected_goods != null && Number(req.body.expected_goods) !== require("./money").cents(total)) return { cartError: "Стоимость товаров изменилась. Проверьте корзину." };
    details.delivery_price = CO.deliveryPrice(cfg, details.method, total);
    // переключатель «Списать баллы»: без него баллы не списываем (старая форма присылала только points)
    const wantPts = req.body.use_points || (req.body.points != null && req.body.method == null) ? toInt(req.body.points) || 0 : 0;

    const bal = await balance(db, req.user.id);
    const { tier } = await loyalty(db, req.user);
    const used = Math.max(0, Math.min(wantPts, bal, maxRedeem(total, tier)));
    const { rows } = await db.query(
      `INSERT INTO orders (user_id, items, address, comment, total, points_used, details, checkout_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user.id, JSON.stringify(items), details.address, comment, total, used, JSON.stringify(details), key || null]);
    if (used) await award(db, { userId: req.user.id, amount: -used, reason: 'redeem', refType: 'order', refId: rows[0].id, comment: `Заказ №${rows[0].id}` });
    // из корзины убираем только заказанное, неотмеченные товары остаются
    await db.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id = ANY($2::int[])', [req.user.id, items.map(i => i.product_id)]);
    // первый указанный адрес запоминаем в профиле, чтобы не вводить его снова
    if (details.method === 'courier') await db.query('UPDATE users SET address=$2 WHERE id=$1 AND address IS NULL', [req.user.id, details.address]);
    await saveAddress(db, req.user.id, addrOp);
    return { order: rows[0], items, total };
  });
  if (result.previousId) return res.redirect(`/app/orders/${result.previousId}?new=1`);
  if (result.invalid) return renderCheckout(req, res, req.body, errors);
  if (result.cartError) {
    flash(req, 'error', result.cartError);
    return res.redirect('/app/cart');
  }
  const { order, items, total } = result;
  notifyManagers(`Новый заказ №${order.id} от ${req.user.name} (${req.user.phone}), ${req.user.city || ''}\n` +
    items.map(i => `${i.name} × ${i.qty}`).join('\n') + `\nСумма ${total} ₽, баллами ${order.points_used}\n` + CO.detailsText(order) +
    (comment ? `\nКомментарий: ${comment}` : ''));
  res.redirect(`/app/orders/${order.id}?new=1`);
}));

app.get('/app/litters', auth, wrap(async (req, res) => {
  const litters = (await pool.query('SELECT * FROM litters WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
  page(req, res, 'Помёты', V.littersPage({ litters, user: req.user }));
}));
app.post('/app/litters', auth, wrap(async (req, res) => {
  const breed = clean(req.body.breed, 100), birth = clean(req.body.birth_date, 10), puppies = toInt(req.body.puppies);
  if (!breed || !/^\d{4}-\d{2}-\d{2}$/.test(birth || '') || !puppies || puppies < 1 || puppies > 30) {
    flash(req, 'error', 'Проверьте породу, дату рождения и количество щенков');
    return res.redirect('/app/litters');
  }
  const handover = /^\d{4}-\d{2}-\d{2}$/.test(req.body.handover_date || '') ? req.body.handover_date : null;
  await pool.query('INSERT INTO litters (user_id, breed, birth_date, puppies, handover_date) VALUES ($1,$2,$3,$4,$5)',
    [req.user.id, breed, birth, puppies, handover]);
  notifyManagers(`Новый помёт: ${req.user.name}, ${breed}, ${puppies} щенков`);
  flash(req, 'ok', 'Помёт отправлен на проверку. После подтверждения наборы приедут с ближайшим заказом.');
  res.redirect('/app/litters');
}));

app.get('/app/reviews', auth, wrap(async (req, res) => {
  const reviews = (await pool.query('SELECT * FROM reviews WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
  // В списке — товары из заказов участника (из тысяч позиций выбирать неудобно); без заказов — популярные.
  let products = (await pool.query(`SELECT p.id, p.brand, p.name, p.pack FROM products p
    WHERE p.active AND p.id IN (SELECT (i->>'product_id')::int FROM orders o, jsonb_array_elements(o.items) i WHERE o.user_id=$1)
    ORDER BY p.brand, p.name`, [req.user.id])).rows;
  if (!products.length) products = [...(await shopProducts())].sort((x, y) => y.sold - x.sold).slice(0, 30);
  page(req, res, 'Отзывы', V.reviewsPage({ reviews, products }));
}));
app.post('/app/reviews', auth, wrap(async (req, res) => {
  const url = clean(req.body.url, 500);
  if (!url || !isUrl(url)) { flash(req, 'error', 'Нужна ссылка на публикацию (https://…)'); return res.redirect('/app/reviews'); }
  const dup = await pool.query('SELECT 1 FROM reviews WHERE url=$1', [url]);
  if (dup.rowCount) { flash(req, 'error', 'Эта ссылка уже отправлялась'); return res.redirect('/app/reviews'); }
  const kind = req.body.kind === 'text' ? 'text' : 'video';
  await pool.query('INSERT INTO reviews (user_id, product_id, network, url, kind) VALUES ($1,$2,$3,$4,$5)',
    [req.user.id, toInt(req.body.product_id), clean(req.body.network, 30) || 'Другое', url, kind]);
  notifyManagers(`Новый отзыв на проверку от ${req.user.name}: ${url}`);
  flash(req, 'ok', 'Отзыв отправлен на проверку.');
  res.redirect('/app/reviews');
}));

app.get('/app/invite', auth, wrap(async (req, res) => {
  const link = inviteLink(req);
  const qr = await QRCode.toDataURL(link, { width: 400, margin: 1 });
  const invited = (await pool.query(
    `SELECT u.name, u.kennel, u.created_at,
       EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='delivered') AS has_order
     FROM users u WHERE referred_by=$1 ORDER BY u.id DESC`, [req.user.id])).rows;
  page(req, res, 'Пригласить', V.invitePage({ link, qr, invited }));
}));

app.get('/app/points', auth, wrap(async (req, res) => {
  const history = (await pool.query('SELECT * FROM points WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
  const loy = await loyalty(pool, req.user);
  page(req, res, 'Баллы', V.pointsPage({ balance: await balance(pool, req.user.id), history, loy,
    promos: await promotionsFor(pool, req.user.id, loy.tier.id) }));
}));

// --- admin ---------------------------------------------------------------
async function counts() {
  const { rows } = await pool.query(`SELECT
    (SELECT count(*) FROM orders WHERE status='new')::int AS orders,
    (SELECT count(*) FROM reviews WHERE status='pending')::int AS reviews,
    (SELECT count(*) FROM litters WHERE status='pending')::int AS litters`);
  return rows[0];
}
const adminPage = (req, res, title, body) => page(req, res, title, raw(String(V.tgCard(req.user, { compact: true })) + String(body)), { wide: true });

app.get('/admin', admin, (req, res) => res.redirect('/admin/orders'));

// Обращения к 1С только по адресу и с авторизацией из окружения сервера.
require('./onec/directory').register({app,pool,admin,wrap,flash,
  render:async(req,res,content)=>adminPage(req,res,'База заводчиков',
    html`${A.tabs('breeders',await counts())}<div class="archive">${content}</div>`)});
const staff=require('./manager');
staff.register({app,pool,admin,auth,wrap,flash,page,inTx});
require('./analyticsViews').register({app,pool,admin,wrap,flash,inTx,
  render:async(req,res,content)=>adminPage(req,res,'Аналитика',
    html`${A.tabs('analytics',await counts())}${content}`)});
const utOrders=require('./onec/exchangeAdmin');
utOrders.register({app,pool,admin,wrap,flash,inTx,render:async(req,res,body)=>
  adminPage(req,res,'Обмен заказами с 1С',html`${A.tabs('onec',await counts())}<p><a href="/admin/onec/orders">Журнал обмена</a></p>${body}`)});
const simulator=require('./onec/simulator');
app.get(simulator.base,admin,wrap(async(req,res)=>{
  res.set('Referrer-Policy','no-referrer');
  res.set('X-Frame-Options','DENY');
  const rawId=req.query.id;
  if(rawId!==undefined&&(typeof rawId!=='string'||!/^[1-9]\d{0,9}$/.test(rawId)||+rawId>2147483647))return res.status(400).send('Проверьте номер заказа');
  const id=rawId?Number(rawId):null;
  const s=await simulator.load(pool,id);
  if(id&&!s)return res.status(404).send('Заказ не найден');
  const recent=(await pool.query('SELECT id,created_at,total FROM orders ORDER BY id DESC LIMIT 50')).rows;
  if(s&&!recent.some(r=>r.id===s.o.id))recent.unshift(s.o);
  adminPage(req,res,'Симулятор заказа 1С',html`${A.tabs('onec',await counts())}${simulator.view(s,recent)}`);
}));
app.get('/admin/onec', admin, wrap(async (req, res) => {
  adminPage(req, res, '1С', A.onec(await counts()));
}));
app.get('/admin/onec/offers', admin, wrap(async (req,res)=>{
  res.set('Cache-Control','private, no-store');
  const data=await FEED.getSetting('onec_offers');
  adminPage(req,res,'Скидки и акции 1С',A.offers(await counts(),JSON.parse(data),req.query));
}));
app.get('/admin/onec/klatz/table', admin, wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const [data, totals] = await Promise.all([require('./onec/table').load(pool), counts()]);
  adminPage(req, res, 'Сверка KLATZ', A.klatzTable(totals, ...data, req.query));
}));
app.get('/admin/onec/klatz', admin, wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  adminPage(req, res, 'KLATZ!', A.klatz(await counts(), await KLATZ.snapshot(pool), req.query.scope, q));
}));
app.get('/admin/onec/klatz-audit.json', admin, wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const audit = await FEED.getSetting('klatz_audit');
  if (!audit) return res.sendStatus(404);
  res.attachment('klatz-audit.json').json(JSON.parse(audit));
}));
app.get('/admin/onec/klatz.csv', admin, wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const report = await KLATZ.snapshot(pool);
  if (!report) return res.sendStatus(404);
  res.attachment('klatz.csv').type('text/csv').send(KLATZ.csv(report.items));
}));
app.post('/admin/onec/products', admin, wrap(async (req, res) => {
  const sample = req.body.scope === 'sku' ? await ONECProducts.bySku(pool) : await ONECProducts.preview(pool);
  adminPage(req, res, 'Товары 1С', A.onec(await counts(), null, sample));
}));
app.post('/admin/onec/check', admin, wrap(async (req, res) => {
  const report = await ONEC.check();
  if (report.ok && req.body.download === '1') {
    return res.attachment('onec-schema.json').json(report);
  }
  adminPage(req, res, '1С', A.onec(await counts(), report));
}));

app.get('/admin/orders', admin, wrap(async (req, res) => {
  const status = V.ORDER_STATUS[req.query.status] ? req.query.status : null;
  const list = (await pool.query(
    `SELECT o.*, u.name, u.phone, u.city,
       (SELECT sum(puppies) FROM litters l WHERE l.order_id=o.id)::int AS litters
     FROM orders o JOIN users u ON u.id=o.user_id
     WHERE ($1::text IS NULL OR o.status=$1) ORDER BY o.id DESC LIMIT 300`, [status])).rows;
  adminPage(req, res, 'Заказы', A.orders({ list, counts: await counts(), status }));
}));

app.post('/admin/orders/:id', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id);
  const status = V.ORDER_STATUS[req.body.status] ? req.body.status : null;
  let exchangeMessage;
  await inTx(async (db) => {
    const { rows } = await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
    const o = rows[0];
    if (!o || ['delivered', 'cancelled'].includes(o.status)) return;
    const total = Math.max(require('./money').money(req.body.total) || +o.total, o.points_used, 0.01);
    const newStatus = status || o.status;
    const link=(await db.query('SELECT state FROM ut_orders WHERE order_id=$1 FOR UPDATE',[id])).rows[0];
    if(link){
      if(!utOrders.enabled()||link.state!=='synced'||total!==o.total||!(o.status==='shipped'?['shipped','delivered']:['confirmed','shipped','delivered','cancelled']).includes(newStatus)){
        exchangeMessage='Проверьте обмен с 1С. Состав и сумму меняйте через раздел обмена.';
        return;
      }
      if(newStatus==='cancelled'){
        if(o.status!=='confirmed'){exchangeMessage='Отмена после отгрузки требует проверки';return}
        try{await utOrders.cancel(db,o,req.user.id);exchangeMessage='Отмена в очереди. Баллы вернутся после подтверждения из 1С.'}
        catch(e){if(!(e instanceof require('./onec/exchange').Stop))throw e;exchangeMessage=e.message}
        return;
      }
    }
    const upd = await db.query(
      'UPDATE orders SET status=$2, total=$3, manager_note=$4, updated_at=now() WHERE id=$1 RETURNING *',
      [id, newStatus, total, clean(req.body.manager_note, 500)]);
    if(!link&&o.status==='new'&&newStatus==='confirmed')await utOrders.automatic(db,upd.rows[0],req.user.id);
    if (newStatus === 'delivered') await onOrderDelivered(db, upd.rows[0]);
    if (newStatus === 'cancelled' && o.points_used) {
      await award(db, { userId: o.user_id, amount: o.points_used, reason: 'refund', refType: 'order', refId: o.id, comment: `Заказ №${o.id}` });
    }
  });
  if(exchangeMessage){
    flash(req, 'info',exchangeMessage);
    return res.redirect('/admin/onec/orders/'+id);
  }
  flash(req, 'ok', `Заказ №${id} обновлён`);
  res.redirect(req.get('Referer') || '/admin');
}));

app.get('/admin/checkout', admin, wrap(async (req, res) => {
  adminPage(req, res, 'Доставка и оплата', CO.adminSettings({ cfg: await checkoutConfig() }));
}));
app.post('/admin/checkout', admin, wrap(async (req, res) => {
  await FEED.setSetting('checkout', JSON.stringify(CO.configFromForm(req.body)));
  flash(req, 'ok', 'Настройки оформления сохранены');
  res.redirect('/admin/checkout');
}));

app.get('/admin/reviews', admin, wrap(async (req, res) => {
  const status = V.REVIEW_STATUS[req.query.status] ? req.query.status : null;
  const list = (await pool.query(
    `SELECT r.*, u.name, u.kennel, p.brand || ' ' || p.name AS product
     FROM reviews r JOIN users u ON u.id=r.user_id LEFT JOIN products p ON p.id=r.product_id
     WHERE ($1::text IS NULL OR r.status=$1) ORDER BY (r.status='pending') DESC, r.id DESC LIMIT 300`, [status])).rows;
  adminPage(req, res, 'Отзывы', A.reviews({ list, counts: await counts(), status }));
}));

app.post('/admin/reviews/:id', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id);
  await inTx(async (db) => {
    const r = (await db.query('SELECT * FROM reviews WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!r) return;
    if (req.body.action === 'reopen') {
      // Отменить решение: вернуть отзыв на проверку и снять начисленные за него баллы.
      if (r.status === 'pending') return;
      await db.query(`DELETE FROM points WHERE reason='review' AND ref_type='review' AND ref_id=$1`, [id]);
      await db.query(`UPDATE reviews SET status='pending', reject_reason=NULL, reviewed_at=NULL WHERE id=$1`, [id]);
      return;
    }
    if (r.status !== 'pending') return;
    if (req.body.action === 'accept') {
      await db.query(`UPDATE reviews SET status='accepted', erid=$2, reviewed_at=now() WHERE id=$1`, [id, clean(req.body.erid, 100)]);
      await award(db, {
        userId: r.user_id, amount: r.kind === 'video' ? RULES.reviewVideo : RULES.reviewText,
        reason: 'review', refType: 'review', refId: id, comment: r.url, createdBy: req.user.id,
      });
    } else if (req.body.action === 'reject') {
      await db.query(`UPDATE reviews SET status='rejected', reject_reason=$2, reviewed_at=now() WHERE id=$1`, [id, clean(req.body.reason, 300)]);
    }
  });
  res.redirect(req.get('Referer') || '/admin');
}));

app.get('/admin/litters', admin, wrap(async (req, res) => {
  const status = V.LITTER_STATUS[req.query.status] ? req.query.status : null;
  const list = (await pool.query(
    `SELECT l.*, u.name, u.kennel FROM litters l JOIN users u ON u.id=l.user_id
     WHERE ($1::text IS NULL OR l.status=$1) ORDER BY (l.status='pending') DESC, l.id DESC LIMIT 300`, [status])).rows;
  adminPage(req, res, 'Помёты', A.litters({ list, counts: await counts(), status }));
}));

app.post('/admin/litters/:id', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id);
  const a = req.body.action;
  if (a === 'confirm') await pool.query(`UPDATE litters SET status='confirmed' WHERE id=$1 AND status='pending'`, [id]);
  if (a === 'reject') await pool.query(`UPDATE litters SET status='rejected', note=$2 WHERE id=$1 AND status='pending'`, [id, clean(req.body.note, 300)]);
  if (a === 'attach') {
    const orderId = toInt(req.body.order_id);
    const ok = orderId && (await pool.query(
      'SELECT 1 FROM orders o JOIN litters l ON l.user_id=o.user_id WHERE o.id=$1 AND l.id=$2', [orderId, id])).rowCount;
    if (!ok) flash(req, 'error', 'Заказ не найден или принадлежит другому заводчику');
    else await pool.query('UPDATE litters SET order_id=$2 WHERE id=$1', [id, orderId]);
  }
  res.redirect(req.get('Referer') || '/admin');
}));

app.get('/admin/users', admin, wrap(async (req, res) => {
  const q = clean(req.query.q, 100);
  const list = (await pool.query(
    `SELECT u.*, r.name AS referrer,
       (SELECT COALESCE(sum(amount),0) FROM points p WHERE p.user_id=u.id)::int AS balance,
       (SELECT count(*) FROM orders o WHERE o.user_id=u.id)::int AS orders
     FROM users u LEFT JOIN users r ON r.id=u.referred_by
     WHERE $1::text IS NULL OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%' OR u.kennel ILIKE '%'||$1||'%' OR u.city ILIKE '%'||$1||'%'
     ORDER BY u.id DESC LIMIT 500`, [q])).rows;
  adminPage(req, res, 'Пользователи', A.users({ list, counts: await counts(), q }));
}));

app.get('/admin/users/:id', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id);
  const u = (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
  if (!u) return res.status(404).send('Не найден');
  const history = (await pool.query(
    'SELECT p.*, a.name AS admin FROM points p LEFT JOIN users a ON a.id=p.created_by WHERE p.user_id=$1 ORDER BY p.id DESC', [id])).rows;
  const sites = (await pool.query('SELECT id, slug, title, published FROM kennel_sites WHERE user_id=$1 ORDER BY id', [id])).rows;
  adminPage(req, res, u.name, A.user({ u, staffPanel:html`${await staff.rolePanel(pool,req,u)}${!u.is_admin&&u.role==='breeder'?await staff.assignment(pool,'u'+u.id,staff.token(req)):''}`, balance: await balance(pool, id), history, counts: await counts(), sites, loy: await loyalty(pool, u) }));
}));

app.post('/admin/users/:id/points', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id), amount = toInt(req.body.amount), comment = clean(req.body.comment, 300);
  if (!amount || !comment) flash(req, 'error', 'Нужны сумма и комментарий');
  else {
    await award(pool, { userId: id, amount, reason: 'manual', comment, createdBy: req.user.id });
    flash(req, 'ok', 'Операция проведена');
  }
  res.redirect(`/admin/users/${id}`);
}));

app.post('/admin/users/:id/tier', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id), tid = toInt(req.body.tier_id) || null;
  await pool.query('UPDATE users SET tier_id=(SELECT id FROM loyalty_tiers WHERE id=$2) WHERE id=$1', [id, tid]);
  flash(req, 'ok', tid ? 'Уровень закреплён' : 'Уровень снова считается автоматически');
  res.redirect(`/admin/users/${id}`);
}));

// --- Лояльность: уровни и акции -------------------------------------------
app.get('/admin/loyalty', admin, wrap(async (req, res) => {
  const promos = (await pool.query(
    `SELECT p.*, u.name AS user_name, u.phone AS user_phone FROM promotions p LEFT JOIN users u ON u.id=p.user_id
     ORDER BY p.active DESC, p.id DESC LIMIT 200`)).rows;
  const tierCounts = (await pool.query('SELECT tier_id, count(*)::int n FROM users WHERE tier_id IS NOT NULL GROUP BY 1')).rows;
  adminPage(req, res, 'Лояльность', A.loyalty({ tiers: await listTiers(pool), promos, counts: await counts(), tierCounts }));
}));

const num = (v, min, max) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min; };
function tierFields(b) {
  return [clean(b.name, 60), Math.round(num(b.sort, -1000, 1000)), Math.round(num(b.min_orders, 0, 1e6)), Math.round(num(b.min_turnover, 0, 1e9)),
    Math.round(num(b.min_referrals, 0, 1e6)), Math.round(num(b.min_profile, 0, 100)), Math.round(num(b.order_pct, 0, 100) * 100) / 100,
    Math.round(num(b.max_redeem_pct, 0, 100)), clean(b.perks, 300)];
}
app.post('/admin/loyalty/tiers', admin, wrap(async (req, res) => {
  const f = tierFields(req.body);
  if (!f[0]) flash(req, 'error', 'Укажите название уровня');
  else {
    await pool.query(`INSERT INTO loyalty_tiers (name, sort, min_orders, min_turnover, min_referrals, min_profile, order_pct, max_redeem_pct, perks)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, f);
    flash(req, 'ok', `Уровень «${f[0]}» добавлен`);
  }
  res.redirect('/admin/loyalty');
}));
app.post('/admin/loyalty/tiers/:id', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id);
  if (req.body.delete) {
    const n = (await pool.query('SELECT count(*)::int n FROM loyalty_tiers')).rows[0].n;
    if (n <= 1) flash(req, 'error', 'Нужен хотя бы один уровень');
    else { await pool.query('DELETE FROM loyalty_tiers WHERE id=$1', [id]); flash(req, 'ok', 'Уровень удалён'); }
    return res.redirect('/admin/loyalty');
  }
  const f = tierFields(req.body);
  if (!f[0]) flash(req, 'error', 'Укажите название уровня');
  else {
    await pool.query(`UPDATE loyalty_tiers SET name=$2, sort=$3, min_orders=$4, min_turnover=$5, min_referrals=$6, min_profile=$7,
      order_pct=$8, max_redeem_pct=$9, perks=$10 WHERE id=$1`, [id, ...f]);
    flash(req, 'ok', `Уровень «${f[0]}» сохранён`);
  }
  res.redirect('/admin/loyalty');
}));

const dateOrNull = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
app.post('/admin/loyalty/promos', admin, wrap(async (req, res) => {
  const b = req.body, title = clean(b.title, 150);
  const tierIds = [].concat(b.tier_ids || []).map(toInt).filter(Boolean);
  let userId = null;
  if (b.phone) {
    const phone = normPhone(b.phone);
    userId = phone && (await pool.query('SELECT id FROM users WHERE phone=$1', [phone])).rows[0]?.id;
    if (!userId) { flash(req, 'error', 'Участник с таким телефоном не найден'); return res.redirect('/admin/loyalty'); }
  }
  if (!title) { flash(req, 'error', 'Укажите заголовок акции'); return res.redirect('/admin/loyalty'); }
  await pool.query(`INSERT INTO promotions (title, body, tier_ids, user_id, starts_on, ends_on) VALUES ($1,$2,$3,$4,$5,$6)`,
    [title, clean(b.body, 2000), userId ? [] : tierIds, userId, dateOrNull(b.starts_on), dateOrNull(b.ends_on)]);
  flash(req, 'ok', 'Акция добавлена');
  res.redirect('/admin/loyalty');
}));
app.post('/admin/loyalty/promos/:id', admin, wrap(async (req, res) => {
  const id = toInt(req.params.id);
  if (req.body.delete) await pool.query('DELETE FROM promotions WHERE id=$1', [id]);
  else await pool.query('UPDATE promotions SET active=NOT active WHERE id=$1', [id]);
  res.redirect('/admin/loyalty');
}));

// Передать сайт питомника (со всем содержимым) другому пользователю.
app.post('/admin/users/:id/transfer-site', admin, wrap(async (req, res) => {
  const from = toInt(req.params.id), kid = toInt(req.body.kennel_id), phone = normPhone(req.body.to_phone);
  const to = phone && (await pool.query('SELECT id, name FROM users WHERE phone=$1', [phone])).rows[0];
  let err = !to ? 'Пользователь с таким телефоном не найден' : to.id === from ? 'Это тот же пользователь' : null;
  if (!err && !(await pool.query('SELECT 1 FROM kennel_sites WHERE id=$1 AND user_id=$2', [kid, from])).rowCount) err = 'Питомник не найден';
  if (!err && (await pool.query('SELECT count(*)::int n FROM kennel_sites WHERE user_id=$1', [to.id])).rows[0].n >= 10) err = `У ${to.name} уже максимум питомников`;
  if (err) { flash(req, 'error', err); return res.redirect(`/admin/users/${from}`); }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE kennel_sites SET user_id=$2 WHERE id=$1', [kid, to.id]);
    for (const t of ['animals', 'site_litters', 'offspring', 'photos', 'inquiries', 'events']) {
      await c.query(`UPDATE ${t} SET user_id=$2 WHERE kennel_id=$1`, [kid, to.id]);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  flash(req, 'ok', `Питомник передан: ${to.name}`);
  res.redirect(`/admin/users/${to.id}`);
}));

// Каталог в админке: поиск, отбор и страницы по 50 — товаров тысячи.
const ADMIN_PRODUCTS_PAGE = 50;
const PRODUCT_SHOW = {
  all: ['Все', 'true'],
  active: ['В магазине', 'active'],
  hidden: ['Скрытые', 'NOT active'],
  out: ['Нет в наличии', 'active AND NOT in_stock'],
  manual: ['Добавлены вручную', 'external_id IS NULL'],
};
const likeArg = (w) => '%' + w.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
function productsQuery(q) {
  const show = PRODUCT_SHOW[q.show] ? q.show : 'all';
  const text = clean(q.q, 100);
  const where = [PRODUCT_SHOW[show][1]], args = [];
  if (text) {
    for (const w of text.toLowerCase().split(/\s+/).slice(0, 6)) {
      args.push(likeArg(w));
      where.push(`lower(concat_ws(' ', brand, name, pack, sku, external_id, barcode)) LIKE $${args.length}`);
    }
  }
  return { show, text, where: where.join(' AND '), args };
}
app.get('/admin/products', admin, wrap(async (req, res) => {
  const { show, text, where, args } = productsQuery(req.query);
  const total = (await pool.query(`SELECT count(*)::int AS n FROM products WHERE ${where}`, args)).rows[0].n;
  const pages = Math.max(1, Math.ceil(total / ADMIN_PRODUCTS_PAGE));
  const pageNo = Math.min(pages, Math.max(1, toInt(req.query.page) || 1));
  const list = (await pool.query(`SELECT * FROM products WHERE ${where} ORDER BY sort, id LIMIT ${ADMIN_PRODUCTS_PAGE} OFFSET ${(pageNo - 1) * ADMIN_PRODUCTS_PAGE}`, args)).rows;
  const tally = (await pool.query(`SELECT ${Object.entries(PRODUCT_SHOW).map(([k, [, w]]) => `count(*) FILTER (WHERE ${w})::int AS ${k}`).join(', ')} FROM products`)).rows[0];
  adminPage(req, res, 'Каталог', A.products({ list, total, pageNo, pages, show, text, shows: PRODUCT_SHOW, tally,
    back: req.originalUrl, counts: await counts(), feed: await FEED.feedStatus() }));
}));
const backTo = (b) => (typeof b === 'string' && /^\/admin\/products(\?|$)/.test(b) ? b : '/admin/products');
// --- Поиск: синонимы, журнал запросов, индекс ---
app.get('/admin/products/search', admin, wrap(async (req, res) => {
  const days = 30;
  const [top, empty, st, syn] = await Promise.all([
    pool.query(`SELECT lower(q) AS q, count(*)::int AS n, round(avg(found))::int AS found, max(created_at) AS last
      FROM search_log WHERE created_at > now() - interval '${days} days' GROUP BY 1 ORDER BY n DESC, last DESC LIMIT 30`),
    pool.query(`SELECT lower(q) AS q, count(*)::int AS n, max(created_at) AS last
      FROM search_log WHERE found = 0 AND created_at > now() - interval '${days} days' GROUP BY 1 ORDER BY n DESC, last DESC LIMIT 50`),
    SEARCH.status(),
    SEARCH.synonyms(),
  ]);
  adminPage(req, res, 'Поиск', A.searchAdmin({ top: top.rows, empty: empty.rows, status: st, synonyms: syn.text, days, counts: await counts() }));
}));
app.post('/admin/products/search', admin, wrap(async (req, res) => {
  if (req.body.action === 'reindex') {
    const n = await SEARCH.reindex();
    flash(req, 'ok', `Поисковый индекс пересобран: ${n} товаров`);
  } else if (req.body.action === 'synonyms') {
    const text = String(req.body.synonyms || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 500).join('\n').slice(0, 20000);
    await FEED.setSetting('search_synonyms', text);
    flash(req, 'ok', 'Синонимы сохранены');
  }
  res.redirect('/admin/products/search');
}));

// --- Фильтры магазина: порядок, вид, сортировка значений ---
app.get('/admin/products/filters', admin, wrap(async (req, res) => {
  const all = await shopProducts();
  const { facets } = C.filterProducts(all, C.parseFilters({}));
  adminPage(req, res, 'Фильтры', A.filters({ config: C.filterConfig(await FEED.getSetting('shop_filters')), facets, counts: await counts() }));
}));
app.post('/admin/products/filters', admin, wrap(async (req, res) => {
  if (req.body.action === 'reset') {
    await pool.query("DELETE FROM settings WHERE key='shop_filters'");
    flash(req, 'ok', 'Вернули настройки по умолчанию');
    return res.redirect('/admin/products/filters');
  }
  const b = req.body;
  const keys = [].concat(b.key || []).filter(k => C.FILTERS[k]);
  const config = keys.map(k => ({
    key: k,
    enabled: !!b['enabled_' + k],
    view: ['chips', 'slider'].includes(b['view_' + k]) && (b['view_' + k] !== 'slider' || C.FILTERS[k].size) ? b['view_' + k] : 'list',
    order: C.VALUE_ORDERS[b['order_' + k]] ? b['order_' + k] : 'auto',
    limit: Math.max(0, Math.min(100, toInt(b['limit_' + k]) || 0)),
    hideEmpty: !!b['hide_' + k],
    manual: String(b['manual_' + k] || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 300),
  }));
  await FEED.setSetting('shop_filters', JSON.stringify(config));
  flash(req, 'ok', 'Фильтры сохранены');
  res.redirect('/admin/products/filters');
}));
// --- Фасовки: объединение одинаковых товаров разного веса в одну карточку ---
app.get('/admin/products/variants', admin, wrap(async (req, res) => {
  const list = (await pool.query('SELECT id, brand, name, pack, price, sku, active, in_stock, variant_group FROM products ORDER BY brand, name, id')).rows;
  const groups = new Map();
  for (const p of list) if (p.variant_group) { if (!groups.has(p.variant_group)) groups.set(p.variant_group, []); groups.get(p.variant_group).push(p); }
  // Товаров тысячи: один поиск сужает все три списка, без поиска — первые 20 подсказок и групп.
  const q = clean(req.query.q, 100);
  const words = q ? q.toLowerCase().split(/\s+/) : [];
  const hit = (p) => words.every(w => `${p.brand} ${p.name} ${p.pack || ''} ${p.sku || ''}`.toLowerCase().includes(w));
  const allGroups = [...groups.values()].map(g => g.sort(C.byPack));
  const allSugg = C.suggestGroups(list.filter(p => p.active));
  const cut = (arr, n) => ({ items: arr.slice(0, n), more: Math.max(0, arr.length - n) });
  const sugg = cut(words.length ? allSugg.filter(g => g.some(hit)) : allSugg, 20);
  const grp = cut(words.length ? allGroups.filter(g => g.some(hit)) : allGroups, 20);
  const pick = cut(words.length ? list.filter(hit) : [], 100);
  adminPage(req, res, 'Фасовки', A.variants({ q, list: pick.items, more: pick.more,
    groups: grp.items, groupsMore: grp.more, groupsTotal: allGroups.length, groupedIds: new Set([...groups.keys()].flatMap(k => groups.get(k).map(p => p.id))),
    suggestions: sugg.items, suggMore: sugg.more, suggTotal: allSugg.length, counts: await counts() }));
}));
app.post('/admin/products/variants', admin, wrap(async (req, res) => {
  const ids = [...new Set([].concat(req.body.ids || []).map(toInt).filter(Boolean))];
  if (req.body.action === 'merge_all') {
    // все подсказки «похоже на один товар» разом
    const list = (await pool.query('SELECT id, brand, name, pack, price, active, variant_group FROM products WHERE active')).rows;
    const sugg = C.suggestGroups(list);
    await inTx(async (db) => {
      for (const g of sugg) {
        const gids = g.map(p => p.id);
        const { rows } = await db.query(`SELECT id FROM products WHERE id = ANY($1::int[])
          OR variant_group IN (SELECT variant_group FROM products WHERE id = ANY($1::int[]) AND variant_group IS NOT NULL)`, [gids]);
        const all = rows.map(r => r.id);
        await db.query('UPDATE products SET variant_group=$2 WHERE id = ANY($1::int[])', [all, Math.min(...all)]);
      }
    });
    flash(req, 'ok', `Объединено карточек: ${sugg.length}`);
  } else if (req.body.action === 'merge') {
    if (ids.length < 2) flash(req, 'error', 'Отметьте хотя бы два товара');
    else {
      // если кто-то уже в группах — сливаем эти группы целиком в одну
      await inTx(async (db) => {
        const { rows } = await db.query(`SELECT id FROM products WHERE id = ANY($1::int[])
          OR variant_group IN (SELECT variant_group FROM products WHERE id = ANY($1::int[]) AND variant_group IS NOT NULL)`, [ids]);
        const all = rows.map(r => r.id);
        await db.query('UPDATE products SET variant_group=$2 WHERE id = ANY($1::int[])', [all, Math.min(...all)]);
      });
      flash(req, 'ok', 'Товары объединены в одну карточку');
    }
  } else if (req.body.action === 'split') {
    const g = toInt(req.body.group);
    if (g) await pool.query('UPDATE products SET variant_group=NULL WHERE variant_group=$1', [g]);
    flash(req, 'ok', 'Группа разъединена — товары снова отдельными карточками');
  } else if (req.body.action === 'remove') {
    const id = ids[0];
    const r = (await pool.query('UPDATE products SET variant_group=NULL WHERE id=$1 RETURNING (SELECT variant_group FROM products WHERE id=$1) AS g', [id])).rows[0];
    // одна фасовка без пары — уже не группа
    if (r && r.g) await pool.query(`UPDATE products SET variant_group=NULL WHERE variant_group=$1 AND (SELECT count(*) FROM products WHERE variant_group=$1) < 2`, [r.g]);
    flash(req, 'ok', 'Товар убран из группы');
  }
  invalidateCatalog();
  res.redirect('/admin/products/variants');
}));

// Выгрузка каталога: сохранить ссылку и/или загрузить сейчас.
app.post('/admin/products/feed', admin, wrap(async (req, res) => {
  const url = String(req.body.feed_url || '').trim().slice(0, 1000);
  if (url && !FEED.validUrl(url)) { flash(req, 'error', 'Ссылка должна начинаться с http:// или https://'); return res.redirect('/admin/products'); }
  if (url !== await FEED.feedUrl()) await FEED.setFeedUrl(url);
  if (!url) { flash(req, 'ok', 'Выгрузка отключена: каталог больше не обновляется автоматически'); return res.redirect('/admin/products'); }
  const r = await FEED.importFeed({ url });
  if (r.ok) flash(req, 'ok', `Каталог обновлён: ${r.total} товаров в выгрузке, новых ${r.added}, обновлено ${r.updated}${r.hidden ? `, снято с наличия ${r.hidden}` : ''}`);
  else flash(req, 'error', `Не удалось загрузить выгрузку: ${r.error}`);
  res.redirect('/admin/products');
}));
function productFields(b) {
  return [clean(b.brand, 60), clean(b.name, 200), clean(b.pack, 60), require('./money').money(b.price), toInt(b.sort) || 0, !!b.active, !!b.in_stock];
}
app.post('/admin/products', admin, wrap(async (req, res) => {
  const f = productFields(req.body);
  if (!f[0] || !f[1] || !f[3]) flash(req, 'error', 'Заполните бренд, название и цену');
  else await pool.query('INSERT INTO products (brand,name,pack,price,sort,active,in_stock) VALUES ($1,$2,$3,$4,$5,$6,$7)', f);
  invalidateCatalog();
  SEARCH.reindexMissing().catch(e => console.error('search index', e.message));
  res.redirect(backTo(req.body.back));
}));
app.post('/admin/products/:id', admin, wrap(async (req, res) => {
  const f = productFields(req.body);
  if (!f[0] || !f[1]) flash(req, 'error', 'Заполните бренд и название');
  else await pool.query('UPDATE products SET brand=$2,name=$3,pack=$4,price=CASE WHEN external_id IS NULL THEN $5 ELSE price END,sort=$6,active=$7,in_stock=CASE WHEN external_id IS NULL THEN $8 ELSE in_stock END WHERE id=$1 AND (external_id IS NOT NULL OR $5>0)', [toInt(req.params.id), ...f]);
  invalidateCatalog();
  SEARCH.reindex([toInt(req.params.id)]).catch(e => console.error('search index', e.message));
  res.redirect(backTo(req.body.back));
}));

app.get('/admin/export', admin, wrap(async (req, res) => adminPage(req, res, 'Выгрузка', A.exportPage({ counts: await counts() }))));

function csv(res, name, rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    let s = v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // защита от формул в Excel
    return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const cols = rows[0] ? Object.keys(rows[0]) : [];
  const body = [cols.join(';'), ...rows.map(r => cols.map(c => cell(r[c])).join(';'))].join('\r\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.send('﻿' + body);
}
app.get('/admin/export/users.csv', admin, wrap(async (req, res) => csv(res, 'users.csv', (await pool.query(
  `SELECT u.id, u.name, u.phone, u.email, u.city, u.kennel, u.breeds, u.social_tg, u.social_vk, u.social_inst, u.social_other, u.followers,
     u.source, u.referred_by, u.created_at, (SELECT COALESCE(sum(amount),0) FROM points p WHERE p.user_id=u.id)::int AS balance
   FROM users u ORDER BY u.id`)).rows)));
app.get('/admin/export/orders.csv', admin, wrap(async (req, res) => csv(res, 'orders.csv', (await pool.query(
  `SELECT o.id, o.created_at, u.name, u.phone, o.items, o.address, o.total, o.points_used, o.status, o.comment, o.manager_note
   FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id`)).rows)));
app.get('/admin/export/points.csv', admin, wrap(async (req, res) => csv(res, 'points.csv', (await pool.query(
  `SELECT p.id, p.created_at, u.name, u.phone, p.amount, p.reason, p.ref_type, p.ref_id, p.comment
   FROM points p JOIN users u ON u.id=p.user_id ORDER BY p.id`)).rows)));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Ошибка сервера. Попробуйте ещё раз.');
});

// --- start ---------------------------------------------------------------
async function ensureAdmin() {
  const phone = normPhone(process.env.ADMIN_PHONE);
  const password = process.env.ADMIN_PASSWORD;
  if (!phone || !password) return;
  const hash = await bcrypt.hash(password, 10);
  await pool.query(
    `INSERT INTO users (phone, password_hash, name, is_admin, role, referral_code)
     VALUES ($1,$2,'Администратор',true,'admin',$3)
     ON CONFLICT (phone) DO UPDATE SET password_hash=EXCLUDED.password_hash, is_admin=true`,
    [phone, hash, 'ADM' + crypto.randomBytes(3).toString('hex').toUpperCase()]);
}

(async () => {
  await migrate();
  await ensureAdmin();
  const port = process.env.PORT || 3000;
  app.listen(port, process.env.NODE_ENV === 'test' ? '127.0.0.1' : undefined, () => console.log(`Listening on ${port}`));
  utOrders.start(pool,inTx);
  simulator.run(pool).catch(()=>console.error('ut-simulator2 unavailable'));
  FEED.startFeedSchedule();
  pool.query("SELECT external_id,variant_group,active AND price>0 AS visible FROM products WHERE external_id ~ '^[0-9]+
  require('./analytics').start(pool);
  require('./onec/archive').startup(pool).catch(() => console.error('archive-import unavailable'));
  require('./onec/frequency').run(pool).catch(() => console.error('archive-frequency-v1 unavailable'));
  require('./onec/value').run(pool).catch(() => console.error('archive-value-v1 unavailable'));
  require('./onec/audit').startup(pool).catch(() => console.error('kaudit failed'));
  require('./onec/orderStudy').run(pool).catch(()=>console.error('order-study-2 failed'));
  require('./onec/settingsStudy').run(pool).catch(()=>console.error('ut-config3 failed'));
  require('./onec/table').verify(pool).catch(() => console.error('klatz-table-check failed'));
  KLATZ.startup(pool).catch(() => console.error('onec-klatz failed'));
  ONECProducts.startup(pool).catch(() => console.error('onec-products-v1 failed'));
  ONEC.startup(pool).catch(() => console.error('onec-schema failed to run'));
  SEARCH.reindex().then(n => console.log(`search index: ${n} products`)).catch(e => console.error('search index', e.message));
  require('./telegram').start().catch(e => console.error('telegram start', e.message));
})().catch((e) => { console.error(e); process.exit(1); });
 ORDER BY id").then(({rows})=>{
   for(let i=0;i<rows.length;i+=75)console.log('packs612',i,rows.slice(i,i+75).map(r=>r.external_id+':'+(r.variant_group||0)+':'+Number(r.visible)).join(','));
  }).catch(()=>console.log('packs612 failed'));
  require('./analytics').start(pool);
  require('./onec/archive').startup(pool).catch(() => console.error('archive-import unavailable'));
  require('./onec/frequency').run(pool).catch(() => console.error('archive-frequency-v1 unavailable'));
  require('./onec/value').run(pool).catch(() => console.error('archive-value-v1 unavailable'));
  require('./onec/audit').startup(pool).catch(() => console.error('kaudit failed'));
  require('./onec/orderStudy').run(pool).catch(()=>console.error('order-study-2 failed'));
  require('./onec/settingsStudy').run(pool).catch(()=>console.error('ut-config3 failed'));
  require('./onec/table').verify(pool).catch(() => console.error('klatz-table-check failed'));
  KLATZ.startup(pool).catch(() => console.error('onec-klatz failed'));
  ONECProducts.startup(pool).catch(() => console.error('onec-products-v1 failed'));
  ONEC.startup(pool).catch(() => console.error('onec-schema failed to run'));
  SEARCH.reindex().then(n => console.log(`search index: ${n} products`)).catch(e => console.error('search index', e.message));
  require('./telegram').start().catch(e => console.error('telegram start', e.message));
})().catch((e) => { console.error(e); process.exit(1); });
