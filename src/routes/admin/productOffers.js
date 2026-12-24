const { auth, wrap } = require('../../http/access');
const { pool } = require('../../db');
const { isLead } = require('../../department');
const { page, flash } = require('../../http/pages');
const { counts } = require('../../http/admin');
const { tabs } = require('../../adminViews');
const { stores } = require('../../cities');
const warehouseLabel = require('../../warehouseLabel');
const { html, rub } = require('../../html');
const images = require('../../catalogImages');
const compressCatalog = require('compression')({ level: 4 });

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date());
const fmt = date => date.split('-').reverse().join('.');
const idOk = id => Number.isInteger(id) && id > 0 && id <= 2147483647;
const money = value => Number.isFinite(value) && value > 0 && value <= 10000000 && Math.round(value * 100) / 100 === value;
const dateOk = date => typeof date === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
const uniqueList = (values, valid) => Array.isArray(values) && values.length <= 5000 &&
  values.every(valid) && new Set(values).size === values.length;

function access(req, res, next) {
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  if (!req.user?.is_admin && !isLead(req.user)) return res.status(403).send('Нет доступа');
  if (isLead(req.user) && req.session.staffEpoch !== req.user.staff_epoch) return res.sendStatus(403);
  next();
}

// Собираем правило заново. Прайс, остатки, название подарка, статистику и версию клиент не задаёт.
async function validate(input) {
  if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 120 ||
      /[\x00-\x1f]/.test(input.title)) return { error: 'Укажите название до 120 символов.' };
  if (!dateOk(input.start) || !dateOk(input.end) || input.start > input.end) {
    return { error: 'Укажите даты. Окончание должно быть не раньше начала.' };
  }
  const { mode, ids, brands, exclude, channel, warehouse, first, tier, group, repeat, buy, bonus, gift, pct, min, fixed, scope } = input;
  if (!['pct', 'min', 'one', 'two', 'gift', 'fixed'].includes(mode) || typeof input.enabled !== 'boolean' ||
      !['all', 'shop', 'desk'].includes(channel) || typeof first !== 'boolean' ||
      (warehouse !== null && (!stores.includes(warehouse) || channel !== 'desk'))) {
    return { error: 'Проверьте вид акции, склад и канал продаж.' };
  }
  if (tier !== null && (!idOk(tier) || !(await pool.query('SELECT 1 FROM loyalty_tiers WHERE id=$1', [tier])).rowCount)) {
    return { error: 'Выберите существующий уровень лояльности.' };
  }
  if (!uniqueList(ids, idOk) || !uniqueList(exclude, idOk) ||
      !uniqueList(brands, b => typeof b === 'string' && b.trim() && !b.includes('\0')) || !(ids.length || brands.length)) {
    return { error: 'Выберите товары или бренды для акции.' };
  }
  const rule = { mode, ids, brands, exclude, channel, warehouse, first, tier };
  if (mode === 'pct' || mode === 'min') {
    if (!idOk(pct) || pct > 99) return { error: 'Укажите целую скидку от 1 до 99%.' };
    rule.pct = pct;
    if (mode === 'min') {
      if (!money(min) || !['cart', 'items'].includes(scope)) return { error: 'Проверьте порог и состав суммы.' };
      Object.assign(rule, { min, scope });
    }
  } else if (mode === 'fixed') {
    if (!money(fixed)) return { error: 'Укажите цену от 0,01 до 10 000 000 ₽ с точностью до копейки.' };
    rule.fixed = fixed;
  } else {
    if (typeof repeat !== 'boolean') return { error: 'Уточните, повторяется ли акция.' };
    rule.repeat = repeat;
    if (mode === 'gift') {
      if (!idOk(gift) || !idOk(buy) || buy > 99 || !idOk(bonus) || bonus > 99) {
        return { error: 'Выберите подарок и укажите количество от 1 до 99.' };
      }
      Object.assign(rule, { gift, buy, bonus });
    } else {
      if (!['sku', 'mix'].includes(group)) return { error: 'Укажите, можно ли смешивать товары.' };
      rule.group = group;
    }
  }
  const { rows } = await pool.query(`SELECT id, brand, in_stock, stock, store_stock, active AND price>0 AS available FROM products
    WHERE id=ANY($1::int[]) OR (active AND price>0 AND brand=ANY($2::text[]))`,
  [[...ids, ...exclude, ...(rule.gift ? [rule.gift] : [])], brands]);
  const available = rows.filter(p => p.available);
  const current = new Map(available.map(p => [p.id, p]));
  const giftProduct = current.get(rule.gift);
  const stockLimit = warehouse && giftProduct?.store_stock ? Number(giftProduct.store_stock[warehouse] || 0) : giftProduct?.stock;
  if (rule.gift && (!giftProduct?.in_stock || (stockLimit != null && stockLimit < bonus))) return { error: 'Подарка нет в наличии. Выберите другой товар.' };
  const blocked = new Set(exclude);
  const existing = new Set(rows.map(p => p.id));
  const activeBrands = new Set(available.map(p => p.brand));
  if (ids.some(id => !current.has(id) || id === rule.gift || blocked.has(id)) ||
      brands.some(b => !activeBrands.has(b)) || exclude.some(id => !existing.has(id))) {
    return { error: 'Товары изменились. Проверьте выбор товаров, бренды и исключения.' };
  }
  if (giftProduct && brands.includes(giftProduct.brand)) {
    blocked.add(rule.gift);
    rule.exclude = [...blocked];
  }
  const selected = new Set(ids);
  if (!available.some(p => !blocked.has(p.id) && (selected.has(p.id) || brands.includes(p.brand)))) {
    return { error: 'После исключений не осталось товаров для акции.' };
  }
  return { rule };
}

const columns = `id, title, rule, starts_on::text AS start, ends_on::text AS "end", enabled, version`;
const unpack = ({ rule, ...meta }) => ({ ...rule, ...meta });

function library(rows) {
  const day = today();
  return html`<div class="ao"><div class="library">
    <div class="pageTitle row"><h1>Акции на товары</h1><a href="/manager/offers/new" class="primary">+ Создать акцию</a></div>
    <div class="stacked">
    ${!rows.length && html`<section class="card"><h2>Пока нет акций</h2>
      <p class="offerHint">Выберите вид скидки, добавьте бренд или отдельные товары и проверьте расчёт на примере корзины.</p></section>`}
    ${rows.map(o => {
      const ended = o.end < day, pending = o.start > day;
      const state = ended ? 'Завершена' : !o.enabled ? 'На паузе' : pending ? 'Запланирована' : 'Действует';
      const r = o.rule;
      const label = { pct: '−' + r.pct + '%', min: '−' + r.pct + '% от ' + rub(r.min), gift: 'Подарок', fixed: rub(r.fixed), one: '1 + 1', two: '2 + 1' }[r.mode];
      return html`<article class="card offerEntry">
        <div class="row"><h2><a href="/manager/offers/${o.id}">${o.title}</a></h2>
          <span class="pill ${ended || !o.enabled ? 'grey' : pending ? '' : 'green'}">${state}</span></div>
        <div class="tags dateRange"><b class="pill">${label}</b> ${fmt(o.start)} — ${fmt(o.end)} · МСК</div>
        <p class="offerHint">${[...r.brands, r.ids.length && 'Артикулов · ' + r.ids.length, r.exclude.length && 'Исключений · ' + r.exclude.length,
          { all: 'Сайт и менеджеры', shop: 'Сайт', desk: 'Менеджеры' }[r.channel], warehouseLabel(r.warehouse),
          r.first && 'Первый заказ', o.tier_name].filter(Boolean).join(' · ')}</p>
        <div class="statRow"><div>Заказов<strong>${o.n || 0}</strong></div><div>Сумма заказов<strong>${rub(o.amount)}</strong></div>
          <div>Выгода клиентов<strong>${rub(o.savings)}</strong></div></div>
        <div class="actions mt">
          <a class="soft tiny" href="/manager/offers/${o.id}">Изменить</a>
          <a class="ghost tiny" href="/manager/offers/${o.id}?copy=1">Копировать</a>
          ${!ended && html`<form method="post" action="/manager/offers/${o.id}/state">
            <input type="hidden" name="version" value="${o.version}">
            <button class="ghost tiny" name="enabled" value="${o.enabled ? 0 : 1}">${o.enabled ? 'Поставить на паузу' : 'Возобновить'}</button></form>`}
        </div>
      </article>`;
    })}
    </div>
    <p class="offerHint">Статистика за все версии акции без отменённых заказов. Если подходят несколько акций, применяется одна с наибольшей выгодой на всю корзину.</p>
  </div></div>`;
}

function editor(config) {
  return html`<div class="ao" id="offerEditor" data-init="${JSON.stringify(config)}">
    <div class="crumb"><a class="link" href="/manager/offers">← Все акции</a></div>
    <div class="pageTitle row"><div class="flex title"><h1 id="name">${config.current?.id ? 'Изменить акцию' : 'Новая акция'}</h1>
      <span class="pill grey status" id="state">${config.current?.id ? 'Редактирование' : 'Черновик'}</span></div>
      <div class="wideOnly"><button class="primary" data-do="save" disabled>Проверить и сохранить</button></div></div>
    <div id="loading" class="note" role="status">Загружаем товары…</div>
    <div id="builder" hidden>
      <div class="grid">
        <div class="card editor">
          <section><div class="flex"><span class="num">1</span><h2>Вид акции</h2></div>
            <div id="modes" class="modes"></div><div id="inputs"></div><p class="offerHint" id="help"></p>
          </section>
          <section><div class="row"><div class="flex"><span class="num">2</span><h2>Товары акции</h2></div>
            <button class="link" data-do="pick" id="chooseProducts">Изменить</button></div><div id="chosen"></div></section>
          <section><div class="flex"><span class="num">3</span><h2>Срок и условия</h2></div>
            <div class="fields">
              <label class="field">Начало<span class="dateslot"><input type="date" id="start"><span aria-hidden="true" id="startLabel"></span></span></label>
              <label class="field">Окончание<span class="dateslot"><input type="date" id="end"><span aria-hidden="true" id="endLabel"></span></span></label>
            </div>
            <div class="offerHint" id="period"></div>
            <details id="advanced"><summary>Покупатели, склад и канал продаж</summary><div id="limits"></div>
              <p class="offerHint">Проверка покажет пример для покупателя, который подходит под эти условия. Для конкретного склада доступны только заказы менеджеров.</p></details>
            <label class="field mt">Название акции<input id="title" maxlength="120" autocomplete="off"></label>
            <label class="check"><input id="enabled" type="checkbox">Включить на указанный срок</label>
            <div id="errors" class="error" role="alert"></div>
          </section>
        </div>
        <aside class="card view">
          <div class="offerToolbar"><div class="switch" id="views"></div>
            <div class="row previewDate"><label for="day">Дата проверки · МСК</label>
              <span class="dateslot"><input type="date" id="day"><span aria-hidden="true" id="dayLabel"></span></span></div></div>
          <div class="preview" id="preview"></div><div class="footNote" id="footNote"></div>
        </aside>
      </div>
      <div class="mobileActions"><button class="soft" data-do="toggle" id="toggle">Проверить</button><button class="primary" data-do="save">Сохранить</button></div>
    </div>
    <dialog id="offerDialog" aria-labelledby="dialogTitle"><div class="inside" id="inside"></div></dialog>
  </div>
  <script src="/productOffers.js?v=1" defer></script>
  <script src="/adminProductOffers.js?v=1" defer></script>`;
}

async function render(req, res, body) {
  const nav = req.user.is_admin ? tabs('loyalty', await counts()) : html`<a href="/manager/orders">← Заказы магазина</a>`;
  page(req, res, 'Акции на товары', html`<link rel="stylesheet" href="/adminProductOffers.css?v=1">${nav}${body}`,
    { wide: true, ...(req.user.is_admin && { path: '/admin/loyalty' }) });
}

module.exports = function register(app) {
  app.get('/manager/offers', auth, access, wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT o.*, t.name AS tier_name, s.n, s.amount, s.savings
      FROM (SELECT ${columns} FROM product_offers) o
      LEFT JOIN loyalty_tiers t ON t.id::text=o.rule->>'tier'
      LEFT JOIN (SELECT details->'offer'->>'id' AS offer_id, count(*)::int AS n, sum(total) AS amount,
        sum(CASE WHEN jsonb_typeof(details->'offer'->'saving')='number' THEN (details->'offer'->>'saving')::numeric ELSE 0 END) AS savings
        FROM orders WHERE status<>'cancelled' AND details->'offer'->>'id' IS NOT NULL GROUP BY 1
      ) s ON s.offer_id=o.id::text
      ORDER BY (o."end">=$1) DESC, o.enabled DESC, o.id DESC`, [today()]);
    await render(req, res, library(rows));
  }));

  app.get('/manager/offers/catalog', auth, access, compressCatalog, wrap(async (req, res) => {
    const { rows } = await pool.query(`SELECT id, brand, sku, barcode, name, pack, price, image, in_stock, stock, store_stock
      FROM products WHERE active AND price>0 ORDER BY brand, name, id`);
    res.json(rows.map(p => ({ ...p, image: images.url(p.image, 160) })));
  }));

  app.get('/manager/offers/:id', auth, access, wrap(async (req, res) => {
    const id = req.params.id === 'new' ? null : Number(req.params.id);
    if (id !== null && !idOk(id)) return res.sendStatus(404);
    const { rows } = await pool.query(`SELECT ${columns} FROM product_offers
      WHERE enabled OR id=$1 ORDER BY id`, [id]);
    const source = id && rows.find(r => r.id === id);
    if (id && !source) return res.sendStatus(404);
    const current = source && unpack(source);
    if (current && req.query.copy === '1') {
      current.id = null;
      current.version = null;
      current.title = ('Копия · ' + current.title).slice(0, 120);
      current.enabled = false;
    }
    const tiers = (await pool.query('SELECT id, name FROM loyalty_tiers ORDER BY sort, id')).rows;
    await render(req, res, editor({ today: today(), current, tiers, stores: stores.map(key => [key, warehouseLabel(key)]),
      others: rows.filter(r => r.enabled && r.id !== current?.id).map(unpack) }));
  }));

  app.post('/manager/offers', auth, access, wrap(async (req, res) => {
    let data;
    try { data = JSON.parse(req.body.rule); }
    catch { return res.status(400).json({ error: 'Не удалось прочитать настройки акции.' }); }
    if (data?.id != null && (!idOk(data.id) || !idOk(data.version))) return res.status(400).json({ error: 'Проверьте версию акции.' });
    const { rule, error } = await validate(data);
    if (error) return res.status(400).json({ error });
    const fields = [data.title.trim(), rule, data.start, data.end, data.enabled];
    const { rows } = data.id
      ? await pool.query(`UPDATE product_offers SET title=$1, rule=$2, starts_on=$3, ends_on=$4,
          enabled=$5, version=version+1, updated_at=now() WHERE id=$6 AND version=$7 RETURNING id`, [...fields, data.id, data.version])
      : await pool.query(`INSERT INTO product_offers (title, rule, starts_on, ends_on, enabled, created_by)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [...fields, req.user.id]);
    if (!rows.length) return res.status(409).json({ error: 'Акция уже изменена. Обновите страницу перед правкой.' });
    flash(req, 'ok', 'Акция сохранена');
    res.json({ id: rows[0].id });
  }));

  app.post('/manager/offers/:id/state', auth, access, wrap(async (req, res) => {
    const id = Number(req.params.id), version = Number(req.body.version);
    if (!idOk(id) || !idOk(version) || !['0', '1'].includes(req.body.enabled)) return res.sendStatus(400);
    const enabled = req.body.enabled === '1';
    if (enabled) {
      const { rows } = await pool.query(`SELECT ${columns} FROM product_offers WHERE id=$1 AND version=$2`, [id, version]);
      if (!rows.length) return res.sendStatus(409);
      const { error } = await validate(unpack(rows[0]));
      if (error) {
        flash(req, 'error', error);
        return res.redirect('/manager/offers');
      }
    }
    const result = await pool.query(`UPDATE product_offers SET enabled=$1, version=version+1, updated_at=now()
      WHERE id=$2 AND version=$3 AND enabled<>$1`, [enabled, id, version]);
    if (!result.rowCount) flash(req, 'error', 'Акция уже изменена. Проверьте её состояние.');
    else flash(req, 'ok', enabled ? 'Акция возобновлена' : 'Акция на паузе');
    res.redirect('/manager/offers');
  }));
};
