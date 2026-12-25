const pickup = require('./pickup');
const pickupView = require('./pickupView');
// Корзина и оформление заказа «как на маркетплейсах»: выбор товаров галочками, отдельный шаг оформления
// (способ получения, сохранённые адреса, дата и время, получатель, оплата, баллы), страница «Заказ оформлен».
const { html, raw, rub, pts, date } = require('./html');
const { maxRedeem, fmtPct, orderPoints } = require('./points');
const { badge, ORDER_STATUS, plural } = require('./views');
const { orderStatus, deliveryLabel } = require('./orderStatus');
const { pic, title, productUrl, buy } = require('./shopViews');
const { cents, lineCents, totalFor } = require('./money');
const offers = require('./productOffers');
const shopOffers = require('../public/shopOffers');

const { PAYMENTS, checkoutPayments, paymentNote, onecForms, paymentForms } = require('./paymentMethods');
const CONTACTS = { call: 'Позвонить', telegram: 'Telegram', whatsapp: 'WhatsApp' };
const METHODS = { courier: 'Курьером', pickup: 'Самовывоз' };

// Настройки оформления (админка → Заказы → «Доставка и оплата»), хранятся в settings.checkout.
const DEFAULTS = {
  courier: true,
  courier_price: null, // пустой тариф означает бесплатную доставку
  free_from: null, // бесплатная доставка от суммы
  courier_note: '', // подсказка под адресом (задаётся в админке)
  pickup: false,
  pickup_points: [], // ключи открытых пунктов в порядке выбора
  slots: ['9:00–14:00', '14:00–18:00', '18:00–22:00'],
  days: 7,
  payments: checkoutPayments,
};
const paymentOptionsVersion = 3;
const availablePayments = values => checkoutPayments.filter(key => Array.isArray(values) && values.includes(key));
const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : null; };
function config(stored) {
  let c = {};
  try { c = stored ? JSON.parse(stored) : {}; } catch { c = {}; }
  const cfg = { ...DEFAULTS, ...c };
  cfg.courier_price = num(cfg.courier_price);
  cfg.free_from = num(cfg.free_from);
  cfg.pickup_points = (Array.isArray(cfg.pickup_points) ? cfg.pickup_points : []).map(s => String(s).trim()).filter(Boolean);
  pickup.configure(cfg);
  cfg.slots = (Array.isArray(cfg.slots) ? cfg.slots : []).map(s => String(s).trim()).filter(Boolean);
  // Новое меню действует сразу, в том числе до первого сохранения настроек.
  const enabled = c?.paymentOptionsVersion === paymentOptionsVersion ? availablePayments(cfg.payments) : [];
  cfg.payments = enabled.length ? enabled : [...checkoutPayments];
  cfg.onecPaymentForms = paymentForms(c?.onecPaymentForms);
  cfg.days = Math.min(Math.max(num(cfg.days) || 0, 0), 14);
  if (!cfg.pickup_points.length) cfg.pickup = false;
  if (!cfg.pickup) cfg.courier = true; // хотя бы один способ получения должен быть
  return cfg;
}
// Настройки из формы админки.
function configFromForm(b, current = {}, errors = []) {
  const lines = (s) => String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(0, 30);
  const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  return {
    courier: !!b.courier, courier_price: num(b.courier_price), free_from: num(b.free_from),
    courier_note: String(b.courier_note || '').trim().slice(0, 300),
    slots: lines(b.slots).map(s => s.slice(0, 40)), days: num(b.days) ?? DEFAULTS.days,
    paymentOptionsVersion,
    payments: availablePayments(arr(b.payments)),
    onecPaymentForms: paymentForms(current.onecPaymentForms, b, errors),
  };
}

function deliveryPrice(cfg, method, goods) {
  if (method === 'pickup') return 0;
  if (cfg.free_from != null && goods >= cfg.free_from) return 0;
  return cfg.courier_price ?? 0;
}
const priceText = (p) => (p === 0 ? 'Бесплатно' : p == null ? 'Рассчитает менеджер' : rub(p));

// Даты доставки — по московскому времени, начиная с завтрашнего дня.
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
function dayOptions(cfg, now = new Date()) {
  const msk = new Date(now.getTime() + 3 * 3600e3); // UTC+3 без перехода на летнее время
  const out = [];
  for (let i = 1; i <= cfg.days; i++) {
    const d = new Date(Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate() + i));
    out.push({ value: d.toISOString().slice(0, 10), wd: i === 1 ? 'Завтра' : WD[d.getUTCDay()], day: `${d.getUTCDate()} ${MON[d.getUTCMonth()]}` });
  }
  return out;
}
const dayText = (iso) => {
  if (!iso) return 'Как можно скорее';
  const d = new Date(iso + 'T00:00:00Z');
  return `${WD[d.getUTCDay()]}, ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
const deliveryDay = d => d.delivery && !d.date ? 'По согласованию' : dayText(d.date);
const deliveryCost = d => d.delivery && d.delivery_price == null ? 'По согласованию' : priceText(d.delivery_price);

// Адрес из полей формы одной строкой: «Москва, Ленина 5, кв. 12, подъезд 2, этаж 4, домофон 12К».
const ADDR_FIELDS = [['city', 'Населённый пункт', 80], ['street', 'Улица и дом', 200], ['flat', 'Кв. / офис', 20], ['entrance', 'Подъезд', 10], ['floor', 'Этаж', 10], ['intercom', 'Домофон', 20]];
function composeAddress(a) {
  return [a.city, a.street, a.flat && `кв. ${a.flat}`, a.entrance && `подъезд ${a.entrance}`, a.floor && `этаж ${a.floor}`, a.intercom && `домофон ${a.intercom}`]
    .filter(Boolean).join(', ');
}
const phoneDigits = (s) => String(s || '').replace(/\D/g, '');

// Разбор формы оформления. saved — адресная книга участника (строки user_addresses).
// addrOp — что сделать с книгой: use (адрес как есть), update (адрес исправили), insert (новый адрес).
function parseCheckout(body, cfg, user, saved, {staffOrder=false, staffDates=false} = {}) {
  const missingPhone = value => staffOrder ? !value.trim() : phoneDigits(value).length < 10;
  const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  const errors = [];
  const methods = [cfg.courier && 'courier', cfg.pickup && 'pickup'].filter(Boolean);
  const method = methods.includes(body.method) ? body.method : methods[0];
  if (body.method !== method) errors.push('Выберите доступный способ получения');
  const d = { method };
  let addrOp = null;
  if (method === 'courier') {
    const legacy = str(body.address, 500); // старый вид формы: адрес одной строкой
    const row = body.addr != null && body.addr !== 'new' ? saved.find(r => String(r.id) === String(body.addr)) : null;
    if (body.addr != null && body.addr !== 'new' && !row) errors.push('Проверьте адрес доставки');
    const fromForm = () => {
      const a = {};
      for (const [k, , max] of ADDR_FIELDS) a[k] = str(body[k], max);
      a.note = str(body.addr_note, 300);
      a.label = str(body.addr_label, 40);
      return a;
    };
    if (row && body.addr_edit !== '1') {
      const a = {}; for (const [k] of ADDR_FIELDS) a[k] = row[k] || ''; a.note = row.note || ''; a.label = row.label || '';
      d.addr = a; addrOp = { type: 'use', id: row.id };
    } else if (row) {
      const a = fromForm();
      if (!a.street) errors.push('Укажите улицу и дом или только номер дома, если улицы нет');
      d.addr = a; addrOp = { type: 'update', id: row.id, a };
    } else if (body.addr == null && !body.street && legacy) {
      d.address = legacy;
    } else {
      const a = fromForm();
      if (!a.city) errors.push('Укажите населённый пункт');
      if (!a.street) errors.push('Укажите улицу и дом или только номер дома, если улицы нет');
      d.addr = a; addrOp = { type: 'insert', a };
    }
    if (d.addr) { d.address = composeAddress(d.addr); d.addr_note = d.addr.note || ''; d.addr_label = d.addr.label || ''; }
    if (staffDates) {
      // Право задаёт рабочее место, независимо от того, кто создал заказ.
      const { validDay, moscowDay } = require('./delivery/runs');
      d.date = body.date || '';
      if (d.date && (!validDay(d.date) || d.date < moscowDay())) errors.push('Выберите сегодня или будущую дату доставки');
      d.slot = !cfg.delivery?.enabled && cfg.slots.includes(body.slot) ? body.slot : '';
      if (body.slot && !d.slot) errors.push('Интервал доставки недоступен. Выберите другое время');
    } else if (cfg.delivery?.enabled) {
      // Маршрут, дату и цену проверяет сервис доставки по адресу и сумме всего заказа.
      d.date = body.date || '';
      d.slot = '';
    } else {
      d.date = dayOptions(cfg).some(o => o.value === body.date) ? body.date : '';
      d.slot = cfg.slots.includes(body.slot) ? body.slot : '';
      if (body.date && !d.date) errors.push('Дата доставки недоступна. Выберите другую дату');
      if (body.slot && !d.slot) errors.push('Интервал доставки недоступен. Выберите другое время');
    }
  } else {
    const point = typeof body.point==='string' && /^\d+$/.test(body.point) && pickup.locations(cfg)[body.point];
    if (point) {
      d.point = point.point;
      d.pickup_location = point;
    } else errors.push('Выберите пункт самовывоза');
    d.address = `Самовывоз: ${pickup.describe(d) || '—'}`;
  }
  // Заказ не себе: контакты получателя отдельно, подтверждение — с заказчиком.
  const me = { name: body.name == null ? (user.name || '') : str(body.name, 120), phone: body.phone == null ? (user.phone || '') : str(body.phone, 30) };
  if (!me.name) errors.push('Укажите ваше имя');
  if (missingPhone(me.phone)) errors.push('Укажите ваш телефон');
  if (body.who === 'other') {
    d.for_other = true;
    d.name = str(body.r_name, 120); d.phone = str(body.r_phone, 30);
    d.buyer = me;
    if (!d.name) errors.push('Укажите имя получателя');
    if (missingPhone(d.phone)) errors.push('Укажите телефон получателя');
  } else { d.name = me.name; d.phone = me.phone; }
  d.payment = cfg.payments.includes(body.payment) ? body.payment : cfg.payments[0];
  if (body.payment !== d.payment) errors.push('Выберите доступный способ оплаты');
  // Сохраняем выбор администратора вместе с заказом, до передачи в очередь 1С.
  const form = cfg.onecPaymentForms?.[d.payment];
  if (form) d.onecPaymentForm = form;
  d.contact = CONTACTS[body.contact] ? body.contact : 'call';
  return { errors, details: d, addrOp, comment: str(body.comment, 1000) || null };
}

const methodLine = (d) => (d.method === 'pickup' ? `Самовывоз · ${pickup.describe(d)}` : `Курьером · ${d.address || ''}`);
// Для уведомлений и админки оставляем полную сводку, для комментария 1С — краткую.
function detailsText(o, { forOnec = false } = {}) {
  const d = o.details || {};
  if (!d.method) return o.address;
  const address = methodLine(d);
  const route = d.delivery?.route && [d.delivery.warehouse, d.delivery.route].join(' · ');
  const note = d.addr_note && `Комментарий к адресу: ${d.addr_note}`;
  const when = d.method === 'courier' && `Когда: ${deliveryDay(d)}${d.slot ? ', ' + d.slot : ''}`;
  const recipient = `Получатель: ${d.name}, ${d.phone}${d.for_other ? ' (заказ не себе)' : ''}`;
  const buyer = d.for_other && d.buyer && `Заказчик: ${d.buyer.name}, ${d.buyer.phone}`;
  const payment = `Оплата: ${paymentNote(d.payment)}`;
  const lines = forOnec
    ? [recipient, address, when, note, buyer, payment]
    : [address, route, note, when, recipient, buyer, payment,
       `Связаться: ${CONTACTS[d.contact] || 'Позвонить'}`,
       d.method === 'courier' && `Доставка: ${deliveryCost(d)}`];
  return lines.filter(Boolean).join('\n');
}

const chk = (attrs, label) => html`<label class="cbx"><input type="checkbox" ${raw(attrs)}><span class="cbx-box" aria-hidden="true"></span>${label}</label>`;

// ---------- Корзина ----------
function benefit(offer, items, rules = [], selected = []) {
  if (!offer && !rules.length) return '';
  const hint = offer ? '' : shopOffers.hint(selected, rules);
  const live = rules.length > 0;
  return html`<link rel="stylesheet" href="/shopOffers.css?v=1">
    ${live && html`<script src="/deskRedemption.js?v=3" defer></script>
      <script src="/productOffers.js?v=1" defer></script>
      <script src="/shopOffers.js?v=1" defer></script>`}
    <div class="shop-benefit ${hint ? 'hint' : ''}" aria-live="polite"
      ${live && html`id="cartOffer" data-rules="${JSON.stringify(rules.map(offers.publicRule))}"`}
      ${!offer && !hint ? 'hidden' : ''}>
      <div><b>${offer?.title || hint}</b><strong>${offer && '−' + rub(offer.saving)}</strong></div>
      <small>${offer && shopOffers.gift(offer, items)}</small>
    </div>`;
}

function cartPage({ items, out, balance, tier, earn, rules = [] }) {
  if (!items.length && !out.length) {
    return html`<h1 class="h1">Корзина</h1>
    <div class="empty"><b>В корзине пока пусто</b><p>Загляните в магазин — там корм, консервы и лакомства по специальным ценам.</p>
      <a href="/app/shop" class="btn-cta-s">Перейти в магазин</a></div>`;
  }
  const sel = items.filter(i => i.selected);
  const pricing = offers.calculate(sel, rules);
  const { total, subtotal, offer } = pricing;
  const count = pricing.items.reduce((s, i) => s + i.qty, 0);
  const all = items.length && sel.length === items.length;
  const maxPts = shopOffers.maxPoints(offer, pricing.items, total, Math.min(Math.max(0, balance), maxRedeem(total, tier)));
  const ep = earn ? earn.pct : 0;
  return html`<script src="/loyaltyPoints.js?v=1" defer></script>
  <div class="page-head"><h1 class="h1">Корзина <span class="h1-cnt">${items.reduce((s, i) => s + i.qty, 0) || ''}</span></h1></div>
  <div class="cart">
    <div class="cart-main">
      ${items.length ? html`<div class="cart-list panel">
        <div class="cart-tools">
          ${chk(`id="selAll" ${all ? 'checked' : ''}`, 'Выбрать все')}
          <form method="post" action="/app/cart/remove" id="delSel" class="${sel.length ? '' : 'hide'}"><button class="link danger">Удалить выбранные</button></form>
        </div>
        ${items.map(p => html`<div class="cart-row ${p.selected ? '' : 'off'}" data-pid="${p.id}" data-price="${p.price}" data-brand="${p.brand}">
          <label class="cbx c-chk" title="Заказать этот товар"><input type="checkbox" class="js-sel" value="${p.id}" ${p.selected ? 'checked' : ''} aria-label="Выбрать: ${title(p)}"><span class="cbx-box" aria-hidden="true"></span></label>
          <a href="${productUrl(p)}" class="c-img">${pic(p.image, title(p))}</a>
          <div class="c-name"><a href="${productUrl(p)}">${title(p)}</a><span class="muted">${p.pack || ''}${p.sku ? ` · Арт. ${p.sku}` : ''}</span>
            <span class="muted">${rub(p.price)} за шт.</span></div>
          ${buy(p, p.qty)}
          <b class="c-sum">${rub(p.qty * p.price)}</b>
          <form method="post" action="/app/cart" class="c-del"><input type="hidden" name="product_id" value="${p.id}"><input type="hidden" name="set" value="1">
            <button name="qty" value="0" class="link" aria-label="Удалить">Удалить</button></form>
        </div>`)}
      </div>` : ''}
      ${out.length ? html`<div class="cart-list panel cart-out">
        <div class="cart-tools"><b>Недоступны для заказа · ${out.length}</b>
          <form method="post" action="/app/cart/remove"><input type="hidden" name="out" value="1"><button class="link danger">Удалить недоступные</button></form></div>
        ${out.map(p => html`<div class="cart-row off" data-out="1" data-pid="${p.id}">
          <span class="c-chk"></span>
          <a href="${productUrl(p)}" class="c-img">${pic(p.image, title(p))}</a>
          <div class="c-name"><a href="${productUrl(p)}">${title(p)}</a><span class="muted">${p.pack || ''}</span><span class="no-stock">Снят с продажи</span></div>
          <span></span><span></span>
          <form method="post" action="/app/cart" class="c-del plain"><input type="hidden" name="product_id" value="${p.id}"><input type="hidden" name="set" value="1"><input type="hidden" name="any" value="1">
            <button name="qty" value="0" class="link">Удалить</button></form>
        </div>`)}
      </div>` : ''}
    </div>
    <aside class="cart-sum panel" id="cartSum" data-earn="${ep}" data-balance="${balance}" data-redeem="${tier.max_redeem_pct}">
      <a href="/app/checkout" class="btn-cta js-go ${count ? '' : 'disabled'}" aria-disabled="${count ? 'false' : 'true'}">Перейти к оформлению</a>
      <p class="muted small js-none ${count ? 'hide' : ''}">Отметьте товары, которые хотите заказать</p>
      <div class="sum-line"><span>Товары, <span id="itemsCount">${count}</span> шт.</span><b id="itemsTotal">${rub(subtotal)}</b></div>
      ${benefit(offer, pricing.items, rules, sel)}
      <div class="sum-line total"><span>Итого</span><b id="pay">${rub(total)}</b></div>
      ${ep > 0 ? html`<div class="earn-box"><b>+<span id="earnPts">${pts(orderPoints(total, ep))}</span> баллов</b> вернутся после получения · ${fmtPct(ep)}%${earn.first ? ' за первый заказ' : ` по уровню «${earn.tier}»`}</div>` : ''}
      ${balance > 0 ? html`<p class="muted small">На балансе ${pts(balance)} ${plural(balance, 'балл', 'балла', 'баллов')} · уровень «${tier.name}»: можно списать до ${tier.max_redeem_pct}% заказа (сейчас до <span id="maxPts">${pts(maxPts)}</span>) — на следующем шаге.</p>`
        : html`<p class="muted small">Способ получения, оплату и списание баллов выберете на следующем шаге. Можно оплатить баллами до ${tier.max_redeem_pct}% заказа.</p>`}
    </aside>
  </div>
  <div class="buybar ${count ? '' : 'hide'}" id="buybar">
    <div class="bb-sum"><b id="barTotal">${rub(total)}</b><span class="muted" id="barCount">${count} ${plural(count, 'товар', 'товара', 'товаров')}</span></div>
    <a href="/app/checkout" class="btn-cta">Оформить</a>
  </div>`;
}

// ---------- Оформление ----------
function deliveryAssets(dynamic) {
  return html`<link rel="stylesheet" href="/deliveryCheckout.css?v=2">
    <script defer src="/checkoutAddress.js?v=1"></script>
    ${dynamic && html`<script defer src="/deliveryCheckout.js?v=9"></script>`}`;
}

function deliveryPanel(date = '') {
  return html`<div class="dc" data-delivery-checkout data-initial-date="${/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : ''}">
    <input type="hidden" name="delivery_ticket" value="">
    <div class="dc-status" role="status" aria-live="polite">Чтобы рассчитать доставку, включите JavaScript и укажите адрес.</div>
    <div class="dc-days" role="group" aria-label="Дата доставки"></div>
    <button class="dc-retry" type="button" hidden>Обновить расчёт</button>
  </div>`;
}

function checkoutPage({ checkoutKey, items, offer, balance, tier, earn, cfg, saved, user, v = {}, errors = [] }) {
  const goods = totalFor(items);
  const count = items.reduce((s, i) => s + i.qty, 0);
  const maxPts = shopOffers.maxPoints(offer, items, goods, Math.min(Math.max(0, balance), maxRedeem(goods, tier)));
  const methods = [cfg.courier && 'courier', cfg.pickup && 'pickup'].filter(Boolean);
  const method = methods.includes(v.method) ? v.method : methods[0];
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  const waiting = dynamic && method === 'courier';
  const showFreeFrom = !dynamic && cfg.courier_price > 0 && cfg.free_from > 0;
  const dp = (m) => dynamic && m === 'courier' ? null : deliveryPrice(cfg, m, goods);
  const val = (k, def = '') => (v[k] != null ? v[k] : def);
  const addrPick = v.addr == null && saved.length ? String(saved[0].id)
    : saved.some(r => String(r.id) === String(v.addr)) ? String(v.addr) : 'new';
  const editing = v.addr_edit === '1' && addrPick !== 'new';
  const days = dynamic ? [] : dayOptions(cfg);
  const usePts = v.use_points != null ? !!v.use_points : false;
  const ptsVal = v.points != null ? Math.max(0, Math.min(parseInt(v.points, 10) || 0, maxPts)) : maxPts;
  const ep = earn ? earn.pct : 0;
  const earned = orderPoints(goods, ep, usePts ? ptsVal : 0);
  const radio = (name, value, checked, body, attrs = '') => html`<label class="co-opt"><input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} ${raw(attrs)}><span class="co-opt-body">${body}</span></label>`;
  // номера шагов ставит CSS-счётчик: скрытый шаг (дата при самовывозе) не сбивает нумерацию
  const sec = (h, body, attrs = '') => html`<section class="panel co-sec" ${raw(attrs)}><h2 class="co-h"><span class="co-n" aria-hidden="true"></span>${h}</h2>${body}</section>`;
  return html`<script src="/loyaltyPoints.js?v=1" defer></script>
  ${cfg.courier ? deliveryAssets(dynamic) : ''}<a href="/app/cart" class="back-link">← Вернуться в корзину</a>
  <h1 class="h1">Оформление заказа</h1>
  ${errors.length ? html`<div class="flash error co-err" role="alert"><b>Проверьте данные:</b> ${errors.join('; ')}</div>` : ''}
  <form method="post" action="/app/order" id="co" class="cart co" novalidate
    data-goods="${goods}" data-balance="${balance}" data-max="${maxPts}" data-earn="${ep}">
    <input type="hidden" name="checkout_key" value="${checkoutKey}">
    <input type="hidden" name="expected_goods" value="${cents(goods)}">
    <div class="co-main">
      ${sec('Способ получения', html`
        ${methods.length > 1 ? html`<div class="co-opts two">
          ${methods.map(m => radio('method', m, m === method, html`<b>${METHODS[m]}</b><span class="muted">${dynamic && m === 'courier' ? 'По адресу' : priceText(dp(m))}</span>`, `data-price="${dp(m) == null ? '' : dp(m)}"`))}
        </div>` : html`<b>${METHODS[method]}</b><input type="hidden" name="method" value="${method}" data-price="${dp(method) == null ? '' : dp(method)}">`}
        ${cfg.courier ? html`<div class="co-courier" ${method === 'courier' ? '' : raw('hidden')}>
          ${saved.length ? html`<div class="co-opts addr-list">
            ${saved.map(r => html`<div class="addr-item">
              ${radio('addr', r.id, addrPick === String(r.id), html`${r.label ? html`<b class="addr-label">${r.label}</b>` : ''}<b>${composeAddress(r)}</b>${r.note ? html`<span class="muted">${r.note}</span>` : ''}`)}
              <button type="button" class="addr-edit" data-a="${JSON.stringify({ id: r.id, city: r.city, street: r.street, flat: r.flat, entrance: r.entrance, floor: r.floor, intercom: r.intercom, note: r.note, label: r.label })}">Изменить</button>
            </div>`)}
            ${radio('addr', 'new', addrPick === 'new', html`<b>+ Новый адрес</b>`)}
          </div>` : html`<input type="hidden" name="addr" value="new">`}
          <div class="addr-new" ${addrPick === 'new' || editing ? '' : raw('hidden')}>
            <input type="hidden" name="addr_edit" value="${editing ? '1' : '0'}">
            ${saved.length ? html`<b class="addr-title" id="addrTitle">${editing ? 'Изменить адрес' : 'Новый адрес'}</b>` : ''}
            <label class="a-label"><span>Название адреса <span class="muted">необязательно</span></span><input name="addr_label" value="${val('addr_label')}" maxlength="40" list="addrLabels" placeholder="Дом, Питомник, Работа…">
              <datalist id="addrLabels"><option value="Дом"><option value="Питомник"><option value="Работа"><option value="Дача"></datalist></label>
            <label class="a-city">Населённый пункт${editing ? '' : '*'}<input name="city" value="${val('city', editing ? '' : user.city || '')}" data-def="${user.city || ''}" maxlength="80" placeholder="Город, посёлок или деревня" autocomplete="address-level2"></label>
            <label class="a-street"><span data-street-title>Улица и дом*</span><input name="street" value="${val('street')}" maxlength="200" autocomplete="address-line1" placeholder="Ленина, 5 или просто 22"></label>
            <label>Кв. / офис<input name="flat" value="${val('flat')}" inputmode="numeric"></label>
            <label>Подъезд<input name="entrance" value="${val('entrance')}" inputmode="numeric"></label>
            <label>Этаж<input name="floor" value="${val('floor')}" inputmode="numeric"></label>
            <label>Домофон<input name="intercom" value="${val('intercom')}"></label>
            <label class="a-note">Комментарий к адресу<input name="addr_note" value="${val('addr_note')}" maxlength="300" placeholder="Например: въезд со двора, код калитки 1234, оставить у двери"></label>
            ${saved.length ? html`<div class="addr-act" ${editing ? '' : raw('hidden')}>
              <button type="submit" class="link danger" formaction="/app/addresses/delete" formnovalidate name="addr_del" value="${editing ? v.addr : ''}" id="addrDel">Удалить адрес</button>
              <button type="button" class="link" id="addrCancel">Отменить изменения</button>
            </div>` : ''}
          </div>
          ${cfg.courier_note || showFreeFrom ? html`<p class="muted small">${[cfg.courier_note, showFreeFrom ? `Бесплатная доставка от ${rub(cfg.free_from)}` : ''].filter(Boolean).join(' · ')}</p>` : ''}
        </div>` : ''}
        ${cfg.pickup && pickupView.chooser(cfg,method,v.point,radio)}
      `)}
      ${cfg.courier ? sec('Когда доставить', dynamic ? deliveryPanel(v.date) : html`
        <div class="chips-r">
          ${radio('date', '', !days.some(d => d.value === v.date), html`<b>Как можно скорее</b>`)}
          ${days.map(d => radio('date', d.value, v.date === d.value, html`<b>${d.wd}</b><span>${d.day}</span>`))}
        </div>
        ${cfg.slots.length ? html`<div class="chips-r slots">
          ${radio('slot', '', !cfg.slots.includes(v.slot), html`<b>Любое время</b>`)}
          ${cfg.slots.map(s => radio('slot', s, v.slot === s, html`<b>${s}</b>`))}
        </div>` : ''}
        <p class="muted small">Менеджер подтвердит дату и время при звонке или в сообщении.</p>`, `data-courier="1" ${method === 'courier' ? '' : 'hidden'}`) : ''}
      ${sec('Получатель', html`
        <div class="chips-r who">
          ${radio('who', 'me', v.who !== 'other', html`<b>Я</b>`)}
          ${radio('who', 'other', v.who === 'other', html`<b>Другой человек</b>`)}
        </div>
        <div class="co-grid">
          <label><span class="js-me-l">${v.who === 'other' ? 'Ваше имя*' : 'Имя и фамилия*'}</span><input name="name" value="${val('name', user.name || '')}" autocomplete="name" required></label>
          <label><span class="js-me-l">${v.who === 'other' ? 'Ваш телефон*' : 'Телефон*'}</span><input name="phone" value="${val('phone', user.phone ? '+' + phoneDigits(user.phone) : '')}" type="tel" autocomplete="tel" inputmode="tel" required></label>
        </div>
        <div class="who-other" ${v.who === 'other' ? '' : raw('hidden')}>
          <p class="muted small">Менеджер согласует заказ с вами. Укажите, кто получит товар.</p>
          <div class="co-grid">
            <label>Имя получателя*<input name="r_name" value="${val('r_name')}" autocomplete="off"></label>
            <label>Телефон получателя*<input name="r_phone" value="${val('r_phone')}" type="tel" inputmode="tel" autocomplete="off" placeholder="+7"></label>
          </div>
        </div>
        <div class="co-contact"><span class="muted">Как связаться с вами для подтверждения:</span>
          <div class="chips-r">${Object.entries(CONTACTS).map(([k, l]) => radio('contact', k, (v.contact || 'call') === k, html`<b>${l}</b>`))}</div></div>`)}
      ${sec('Оплата', html`<div class="co-opts">
        ${cfg.payments.map((k, i) => radio('payment', k, cfg.payments.includes(v.payment) ? v.payment === k : i === 0, html`<b>${PAYMENTS[k][0]}</b><span class="muted">${PAYMENTS[k][1]}</span>`))}
      </div>`)}
      ${sec('Комментарий к заказу', html`<textarea name="comment" rows="2" placeholder="Например: позвонить за час, наборы «Мой малыш» положить в заказ">${val('comment')}</textarea>`)}
    </div>
    <aside class="cart-sum panel co-sum">
      <div class="co-items">
        <div class="co-thumbs">${items.slice(0, 5).map(p => html`<span class="co-th" title="${title(p)} × ${p.qty}">${pic(p.image, title(p))}${p.qty > 1 ? html`<i>${p.qty}</i>` : ''}</span>`)}
          ${items.length > 5 ? html`<span class="co-th more">+${items.length - 5}</span>` : ''}</div>
        <a href="/app/cart" class="small">Изменить</a>
      </div>
      ${maxPts > 0 ? html`<div class="co-pts">
        <label class="co-switch"><input type="checkbox" name="use_points" value="1" id="usePts" ${usePts ? 'checked' : ''}><span class="co-tgl" aria-hidden="true"></span>
          <span>Списать баллы<span class="muted">доступно ${pts(maxPts)} из ${pts(balance)} · до ${tier.max_redeem_pct}% заказа</span></span></label>
        <div class="pts-row" id="ptsRow" ${usePts ? '' : raw('hidden')}><input type="number" name="points" inputmode="numeric" min="0" max="${maxPts}" value="${ptsVal}" id="pointsInput" aria-label="Сколько баллов списать" ${usePts ? '' : 'disabled'}>
          <button type="button" class="btn small ghost" id="allPts">Все <span>${pts(maxPts)}</span></button></div>
      </div>` : ''}
      <div class="sum-line"><span>Товары, ${count} шт.</span><b>${rub(offer?.subtotal ?? goods)}</b></div>
      ${benefit(offer, items)}
      <div class="sum-line minus-line" id="ptsLine" ${usePts && ptsVal ? '' : raw('hidden')}><span>Баллами</span><b>−<span id="ptsUsed">${pts(ptsVal)}</span> ₽</b></div>
      <div class="sum-line"><span id="coMethodLabel">${method==='pickup'?'Самовывоз':'Доставка'}</span><b id="dLine">${waiting ? 'По адресу' : priceText(dp(method))}</b></div>
      <div class="sum-line total"><span id="coCaption">${waiting ? 'Без доставки' : 'Итого'}</span><b id="pay">${rub(goods - (usePts ? ptsVal : 0) + (dp(method) || 0))}</b></div>
      ${ep > 0 ? html`<div class="earn-box"><b id="coEarnPts">+${pts(earned)} ${plural(earned,'балл','балла','баллов')}</b> после получения · ${fmtPct(ep)}% от суммы за товары после списания баллов</div>` : ''}
      <button class="btn-cta" id="coSubmit" ${waiting ? 'disabled' : ''}>Подтвердить заказ</button>
      <p class="muted small">Оплата после подтверждения. Менеджер проверит наличие и согласует с вами получение заказа и итоговую сумму.</p>
    </aside>
  </form>
  <div class="buybar" id="buybar">
    <div class="bb-sum"><b id="barTotal">${rub(goods - (usePts ? ptsVal : 0) + (dp(method) || 0))}</b><span class="muted" id="coBarCaption">${waiting ? 'Без доставки' : `${count} ${plural(count, 'товар', 'товара', 'товаров')}`}</span></div>
    <button form="co" class="btn-cta" ${waiting ? 'disabled' : ''}>Подтвердить</button>
  </div>`;
}

// ---------- Заказ: «Заказ оформлен» и подробности ----------
const STEPS = [
  ['Заказ принят', 'Следите за сборкой и отгрузкой в разделе «Мои заказы»'],
  ['Доставка', 'Привезём заказ в согласованное время'],
  ['Баллы', 'После получения рассчитаем баллы за товары с учётом списания'],
];
function orderPage({ o, products, isNew }) {
  const d = o.details || {};
  const delivery = d.method === 'courier' && deliveryLabel(o);
  const steps = d.method==='pickup' ? [STEPS[0],['Самовывоз','Дождитесь сообщения о готовности заказа на складе'],STEPS[2]] : STEPS;
  const goods = totalFor(o.items);
  const byId = new Map(products.map(p => [p.id, p]));
  const canRepeat = o.items.some(i => {
    const p = byId.get(i.product_id);
    return i.qty > (i.offerGiftQty || 0) && p?.active && p.price > 0 && (!i.sku || i.sku === p.sku);
  });
  const pay = o.total - o.points_used + (d.delivery_price || 0);
  const contact = { call: 'позвонит', telegram: 'напишет в Telegram', whatsapp: 'напишет в WhatsApp' }[d.contact] || 'свяжется с вами';
  return html`${isNew ? html`<div class="panel co-done">
      <div class="co-done-ic" aria-hidden="true"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
      <h1 class="h1">Заказ №${o.id} оформлен</h1>
      ${badge(orderStatus(o), ORDER_STATUS)}
      <p>Спасибо! Если нужно будет уточнить детали, менеджер ${contact}${(d.buyer || d).phone ? html` по номеру <b>${(d.buyer || d).phone}</b>` : ''}.</p>
      <ol class="co-steps">${steps.map(([h, t], i) => html`<li class="${i === 0 ? 'on' : ''}"><b>${h}</b><span class="muted">${t}</span></li>`)}</ol>
      <div class="co-done-act"><a href="/app/shop" class="btn-cta">Продолжить покупки</a><a href="/app/orders" class="btn-ghost-s bordered">Мои заказы</a></div>
    </div>`
    : html`<a href="/app/orders" class="back-link">← Мои заказы</a>
    <div class="page-head"><h1 class="h1">Заказ №${o.id}</h1>${badge(orderStatus(o), ORDER_STATUS)}</div>`}
  <div class="cart order-view">
    <div class="cart-list panel">
      ${o.items.map(i => { const p = byId.get(i.product_id); return html`<div class="cart-row o-row">
        <a href="${p ? productUrl(p) : '#'}" class="c-img">${pic(p && p.image, i.name)}</a>
        <div class="c-name">${p ? html`<a href="${productUrl(p)}">${i.name}</a>` : i.name}
          <span class="muted">${i.offerTotal != null ? `${i.qty} шт. · с учётом акции` : `${rub(i.price)} × ${i.qty}`}</span>
          ${i.offerGiftQty > 0 && html`<span class="plus">В подарок · ${i.offerGiftQty} шт.</span>`}</div>
        <b class="c-sum">${rub(lineCents(i)/100)}</b></div>`; })}
    </div>
    <aside class="cart-sum panel o-info">
      ${!isNew ? html`<p class="muted small">Оформлен ${date(o.created_at)}</p>` : ''}
      ${d.method ? html`<dl class="o-dl">
        <dt>${METHODS[d.method]}</dt><dd>${d.method === 'pickup' ? pickupView.summary(d) : d.address}${d.addr_note ? html`<span class="muted o-note">${d.addr_note}</span>` : ''}</dd>
        ${d.method === 'courier' ? html`<dt>Когда</dt><dd>${deliveryDay(d)}${d.slot ? `, ${d.slot}` : ''}</dd>` : ''}
        ${delivery && html`<dt>Доставка</dt><dd>${delivery}</dd>`}
        <dt>Получатель</dt><dd>${d.name}, ${d.phone}</dd>
        ${d.for_other && d.buyer ? html`<dt>Заказчик</dt><dd>${d.buyer.name}, ${d.buyer.phone}</dd>` : ''}
        <dt>Оплата</dt><dd>${(PAYMENTS[d.payment] || [d.payment])[0]}</dd>
      </dl>` : html`<dl class="o-dl"><dt>Адрес</dt><dd>${o.address}</dd></dl>`}
      ${o.comment ? html`<p class="muted small">Комментарий: ${o.comment}</p>` : ''}
      ${o.manager_note ? html`<div class="note-box"><b>Менеджер:</b> ${o.manager_note}</div>` : ''}
      <div class="sum-line"><span>${d.offer ? 'Товары до скидки' : 'Товары'}</span><b>${rub(d.offer?.subtotal ?? goods)}</b></div>
      ${benefit(d.offer, o.items)}
      ${o.total !== goods ? html`<div class="sum-line"><span>После проверки менеджером</span><b>${rub(o.total)}</b></div>` : ''}
      ${o.points_used ? html`<div class="sum-line minus-line"><span>Баллами</span><b>−${pts(o.points_used)} ₽</b></div>` : ''}
      ${d.method === 'courier' ? html`<div class="sum-line"><span>Доставка</span><b>${deliveryCost(d)}</b></div>` : ''}
      <div class="sum-line total"><span>${d.delivery && d.delivery_price == null ? 'Без доставки' : 'Итого'}</span><b>${rub(pay)}</b></div>
      ${canRepeat ? html`<form method="post" action="/app/orders/${o.id}/repeat"><button class="btn-ghost-s bordered wide">Повторить заказ</button></form>` : ''}
    </aside>
  </div>`;
}

function ordersPage({ orders }) {
  return html`<div class="page-head"><h1 class="h1">Мои заказы</h1><a href="/app/shop" class="btn-cta">В магазин <span aria-hidden="true">→</span></a></div>
  ${orders.length ? html`<div class="o-list">${orders.map(o => html`<a href="/app/orders/${o.id}" class="panel o-card">
      <div class="o-top"><b>Заказ №${o.id}</b>${badge(orderStatus(o), ORDER_STATUS)}</div>
      <span class="muted">${date(o.created_at)} · ${o.items.reduce((s, i) => s + i.qty, 0)} ${plural(o.items.reduce((s, i) => s + i.qty, 0), 'товар', 'товара', 'товаров')} · ${rub(o.total)}${o.points_used ? ` · баллами ${pts(o.points_used)}` : ''}</span>
      <span class="o-names">${o.items.slice(0, 3).map(i => i.name).join(', ')}${o.items.length > 3 ? ` и ещё ${o.items.length - 3}` : ''}</span>
      ${o.details?.method==='pickup' && html`<span class="muted">Самовывоз · ${pickup.describe(o.details)}</span>`}
      ${o.manager_note ? html`<span class="muted">${o.manager_note}</span>` : ''}
    </a>`)}</div>`
    : html`<div class="empty"><b>Заказов пока нет</b><p>Соберите первый заказ в магазине.</p><a href="/app/shop" class="btn-cta-s">Перейти в магазин</a></div>`}`;
}

// ---------- Админка: доставка и оплата ----------
function adminSettings({ cfg, token, revision, errors = [] }) {
  return html`<div class="page-head"><h1>Доставка и оплата</h1><a href="/admin/orders" class="btn small ghost">← Заказы</a></div>
  <p class="panel"><a href="/admin/delivery">Логистика · зоны и маршруты →</a><br>
    ${cfg.delivery?.enabled ? 'Стоимость и даты курьерской доставки определяются по маршруту. Общий тариф, интервалы и количество дней ниже не используются.'
      : 'В разделе «Логистика» можно настроить расписания и тарифы по адресам, проверить расчёт и включить его для магазина.'}</p>
  ${errors.length>0 && html`<div role="alert" class="flash error">${errors.map(e=>html`<div>${e}</div>`)}</div>`}
  <form method="post" action="/admin/checkout" class="panel form co-admin">
    <input type="hidden" name="token" value="${token}">
    <input type="hidden" name="revision" value="${revision}">
    ${pickupView.settings(cfg)}
    <h3>Курьер</h3>
    <label class="chk-l"><input type="checkbox" name="courier" value="1" ${cfg.courier ? 'checked' : ''}> Доставка курьером</label>
    <div class="co-grid">
      <label>Стоимость, ₽ <span class="muted">пустое поле или 0 ₽ — бесплатная доставка</span><input name="courier_price" type="number" min="0" value="${cfg.courier_price ?? ''}"></label>
      <label>Бесплатно от суммы, ₽ <span class="muted">пусто — без порога</span><input name="free_from" type="number" min="0" value="${cfg.free_from ?? ''}"></label>
    </div>
    <label>Подсказка под адресом<input name="courier_note" value="${cfg.courier_note}" maxlength="300"></label>
    <div class="co-grid">
      <label>Интервалы времени <span class="muted">по одному в строке</span><textarea name="slots" rows="4">${cfg.slots.join('\n')}</textarea></label>
      <label>Сколько дней показывать для выбора даты <span class="muted">0 — не показывать даты</span><input name="days" type="number" min="0" max="14" value="${cfg.days}"></label>
    </div>
    <h3>Оплата</h3>
    <p class="muted small co-pay-note">Отметьте способы, доступные покупателям и менеджерам. Выбранная форма оплаты попадёт в новые заказы и счета 1С.</p>
    ${checkoutPayments.map(k => html`<div class="co-pay-row">
      <label class="chk-l"><input type="checkbox" name="payments" value="${k}" ${cfg.payments.includes(k) ? 'checked' : ''}>
        <span>${PAYMENTS[k][0]}<small class="muted">${PAYMENTS[k][1]}</small></span>
      </label>
      <label>Форма оплаты в 1С
        <select name="onec_form_${k}" aria-label="Форма оплаты в 1С для способа «${PAYMENTS[k][0]}»">
          ${Object.entries(onecForms).map(([value, label]) => html`<option value="${value}" ${(cfg.onecPaymentForms?.[k] || '') === value && 'selected'}>${label}</option>`)}
        </select>
      </label>
    </div>`)}
    <button class="btn">Сохранить</button>
  </form>`;
}

module.exports = { dayOptions, composeAddress, ADDR_FIELDS, config, configFromForm, deliveryPrice, priceText, parseCheckout, detailsText, dayText, cartPage, checkoutPage, orderPage, ordersPage, adminSettings, PAYMENTS, METHODS, deliveryAssets, deliveryPanel, deliveryDay, deliveryCost };
