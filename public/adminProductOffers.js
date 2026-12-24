(() => {
'use strict';
const paths={
  left:'M20 12H4m7-7-7 7 7 7',right:'M4 12h16m-7-7 7 7-7 7',reset:'M3 11a9 9 0 1 1 2.6 7.4 M3 4v7h7',
  pct:'M5 19 19 5 M8.6 6.5a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 1 1 5.2 0M20.6 17.5a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 1 1 5.2 0',
  one:'M2 8h7v12H2zM15 8h7v12h-7zM10 11h4m-2-2v4M4 5h3m10 0h3',
  two:'M2 8h5v12H2zM9.5 8h5v12h-5zM17 8h5v12h-5zM3.5 5h2m5.5 0h2m5.5 0h2',
  min:'M3 8h18v12H3zM3 8V6L17 3v5M21 12h-6v4h6M17 14h.2',
  gift:'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8C11 1 4 2 6 6Q7 8 12 8C13 1 20 2 18 6Q17 8 12 8',
  fixed:'M3 3h9L22 13 13 22 3 12zM9 7.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  check:'M4 12l5 5L20 6', close:'M6 6l12 12M6 18 18 6',cart:'M2 4h3l3 12h11l3-9H6M10 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0M19 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  prod:'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5 16.5 9.5',
  doc:'M5 2h10l4 4v16H5zM9 11h6m-6 4h6M14 2v5h5',plus:'M5 12h14M12 5v14',eye:'M2 12Q12 -3 22 12Q12 27 2 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
};
const ico=k=>'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"><path d="'+paths[k]+'"/></svg>';

const root = document.getElementById('offerEditor');
if (!root) return;
const $ = id => root.querySelector('#' + id);
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const { current, others, stores, tiers, today } = JSON.parse(root.dataset.init);
const rule = {
  mode: 'two', ids: [], brands: [], exclude: [], pct: 20, min: 10000, scope: 'items', fixed: 1490,
  group: 'sku', repeat: true, buy: 2, bonus: 1, gift: null, tier: null, warehouse: null, channel: 'all',
  first: false, title: '', enabled: true, start: today, end: new Date(Date.parse(today) + 6 * 86400000).toISOString().slice(0, 10),
  ...current
};
const modes = { pct: 'Скидка %', one: '1 + 1', two: '2 + 1', min: 'От суммы', gift: 'Подарок', fixed: 'Своя цена' };
const channels = [['all', 'Сайт и менеджеры'], ['shop', 'Сайт'], ['desk', 'Менеджеры']];
const engine = window.ProductOffers;
const dialog = $('offerDialog');
const rub = price => Number(price).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
const date = s => s ? s.split('-').reverse().join('.') : '—';
const img = p => /^(\/catalog-img\/|https:\/\/trade\.kotmatros\.ru\/)/i.test(p.image)
  ? `<img loading="lazy" src="${esc(p.image)}" alt="">` : `<span class="placeholder">${ico('prod')}</span>`;
const productName = p => [p.brand, p.name, p.pack].filter(Boolean).join(' · ');
const qty = new Map();
let products, byId, brands, active, matches = [], view = 'prod', compare = true, picker;
let day = rule.start <= today && rule.end >= today ? today : rule.start;
const heading = r => ({
  pct: '−' + r.pct + '%', min: '−' + r.pct + '% от ' + rub(r.min), gift: 'Подарок за покупку', fixed: rub(r.fixed) + ' за шт.',
  one: '1 + 1', two: '2 + 1'
})[r.mode];
const autoTitle = () => (heading(rule) + ' · ' + (rule.brands.length === 1 && !rule.ids.length ? rule.brands[0]
  : matches.length === 1 ? productName(matches[0]) : 'Товаров в акции · ' + matches.length)).slice(0, 120);

function withGift(r) {
  const gift = r.mode === 'gift' && byId.get(r.gift);
  if (!gift) return r;
  const stockLimit = rule.warehouse && gift.store_stock ? Number(gift.store_stock[rule.warehouse] || 0) : gift.stock;
  return { ...r, giftProduct: { ...gift, stockLimit } };
}

function error() {
  const integer = value => Number.isInteger(value) && value >= 1 && value <= 99;
  const money = value => value > 0 && value <= 10000000 && Math.round(value * 100) / 100 === value;
  if (!rule.start || !rule.end || rule.start > rule.end) return 'Проверьте начало и окончание акции.';
  if (['pct', 'min'].includes(rule.mode) && !integer(rule.pct)) return 'Скидка должна быть целым числом от 1 до 99%.';
  if (rule.mode === 'min' && !money(rule.min)) return 'Укажите сумму от 0,01 до 10 000 000 ₽ с точностью до копейки.';
  if (rule.mode === 'fixed' && !money(rule.fixed)) return 'Укажите цену от 0,01 до 10 000 000 ₽ с точностью до копейки.';
  if (rule.mode === 'gift') {
    if (!integer(rule.buy) || !integer(rule.bonus)) return 'Укажите количество от 1 до 99 шт.';
    const gift = withGift(rule).giftProduct;
    if (!gift?.in_stock || (gift.stockLimit != null && gift.stockLimit < rule.bonus)) return 'Выберите подарок в наличии.';
  }
  if (!matches.length) return 'Выберите товары акции.';
  if (rule.ids.some(id => !byId.has(id)) || rule.brands.some(brand => !brands.includes(brand))) return 'Часть товаров недоступна. Обновите выбор.';
  if (rule.tier && !tiers.some(t => t.id === rule.tier)) return 'Уровень лояльности удалён. Выберите другой.';
  return '';
}

function field(key, label, unit = '') {
  const price = unit === '₽';
  return `<label class="field">${label}<input type="number" inputmode="${price ? 'decimal' : 'numeric'}" min="${price ? 0.01 : 1}"
    max="${price ? 10000000 : 99}" step="${price ? 0.01 : 1}" class="unitInput" data-k="${key}" value="${esc(rule[key])}">
    <span class="unit">${unit}</span></label>`;
}
function select(key, label, choices) {
  return `<label class="field">${label}<select data-k="${key}">${choices.map(([value, text]) =>
    `<option value="${esc(value)}" ${value === rule[key] ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
}
function check(key, label) {
  return `<label class="check"><input type="checkbox" data-k="${key}" ${rule[key] ? 'checked' : ''}>${label}</label>`;
}
function limits() {
  $('limits').innerHTML = `<div class="fields">${select('tier', 'Уровень', [[null, 'Все уровни'], ...tiers.map(t => [t.id, t.name])])}
    ${select('channel', 'Канал продаж', channels)}</div><div class="fields single">
    ${select('warehouse', 'Склад', [[null, 'Все склады'], ...stores])}</div>${check('first', 'Только первый заказ')}`;
}
function controls() {
  $('modes').innerHTML = Object.entries(modes).map(([key, label]) =>
    `<button class="mode ${key === rule.mode ? 'on' : ''}" aria-pressed="${key === rule.mode}" data-do="mode" data-key="${key}">
      ${ico(key)}${label}${key === rule.mode ? '<span class="tick">' + ico('check') + '</span>' : ''}</button>`).join('');
  const repeat = check('repeat', 'Повторять за каждый полный набор');
  const gift = byId.get(rule.gift);
  const discount = field('pct', 'Размер скидки', '%');
  const pack = `<div class="fields single">${select('group', 'Состав набора', [['sku', 'Один артикул'], ['mix', 'Можно смешивать артикулы']])}</div>${repeat}`;
  $('inputs').innerHTML = ({
    pct: discount, fixed: field('fixed', 'Цена за упаковку', '₽'),
    min: `<div class="fields">${field('min', 'Порог от', '₽')}${discount}</div><div class="fields single">
      ${select('scope', 'Что входит в сумму', [['items', 'Товары акции'], ['cart', 'Вся корзина']])}</div>`,
    one: pack, two: pack,
    gift: `<div class="fields">${field('buy', 'Купить', 'шт.')}${field('bonus', 'Получить в подарок', 'шт.')}</div>
      <button class="choice mt" data-do="gift">${gift ? img(gift) + '<span class="info"><b>' + esc(productName(gift)) + '</b></span>' : ''}
      <span class="link">${gift ? 'Заменить' : '+ Выбрать подарок'}</span></button>${repeat}`
  })[rule.mode];
}
function recalculateSelection() {
  matches = products.filter(p => engine.applies(rule, p));
  if (!matches.some(p => p.id === active)) {
    active = matches[0]?.id;
    qty.clear();
    if (active) qty.set(active, rule.mode === 'two' ? 3 : rule.mode === 'one' ? 2 : rule.mode === 'gift' && rule.buy > 0 && rule.buy <= 99 ? rule.buy : 1);
  }
  const description = [...rule.brands, rule.ids.length && 'Отдельных товаров · ' + rule.ids.length,
    rule.exclude.length && 'Исключено · ' + rule.exclude.length].filter(Boolean).join(' · ');
  $('chooseProducts').hidden = !matches.length;
  $('chosen').innerHTML = matches.length ? `<div class="values row"><div><b>Товаров · ${matches.length}</b><small>${esc(description)}</small></div>
    <div class="stack">${matches.slice(0, 3).map(img).join('')}</div></div>`
    : '<button class="soft mt fill" data-do="pick">+ Бренды и отдельные товары</button>';
}
function render() {
  $('title').placeholder = autoTitle();
  $('help').textContent = engine.describe(withGift(rule)) + (
    rule.mode === 'min' ? '. Порог проверяется до скидок и списания баллов, без доставки.' :
    rule.mode === 'gift' ? '. Сам подарок исключается из условий покупки.' : '.');
  for (const key of ['start', 'end', 'day']) $(key + 'Label').textContent = date($(key).value);
  $('period').textContent = 'Включительно по московскому времени' + (rule.end < today ? '. Этот период уже закончился.' : '.');
  $('errors').textContent = rule.ids.length || rule.brands.length ? error() : '';
  preview();
}

function step(id) {
  return `<div class="step sm">
    <button data-do="minus" data-id="${id}" aria-label="Уменьшить количество">−</button>
    <input class="cartQty" type="number" inputmode="numeric" min="0" max="999" aria-label="Количество в проверочной корзине" data-qty="${id}" value="${qty.get(id) || 0}">
    <button data-do="plus" data-id="${id}" aria-label="Увеличить количество">+</button></div>`;
}
const validOn = r => r.start <= day && day <= r.end;
function competitors() {
  return others.filter(o => validOn(o) && (!o.first || rule.first) && (!o.tier || o.tier === rule.tier) &&
    (!o.warehouse || o.warehouse === rule.warehouse) && (o.channel === 'all' || o.channel === (rule.channel === 'all' ? 'shop' : rule.channel)))
    .map(withGift).filter(o => o.mode !== 'gift' || (o.giftProduct?.in_stock &&
      (o.giftProduct.stockLimit == null || o.giftProduct.stockLimit >= o.bonus)));
}

// При делении с остатком УТ получает две цены с разницей в одну копейку.
function documentPrices(p) {
  const amount = Math.round((p.offerTotal ?? p.price * p.qty) * 100);
  const lower = Math.floor(amount / p.qty), extra = amount % p.qty;
  const lines = [extra && extra + ' × ' + rub((lower + 1) / 100), (p.qty - extra) + ' × ' + rub(lower / 100)];
  return lines.filter(Boolean).join(' + ');
}

function preview() {
  $('views').innerHTML = [['prod', 'Товар'], ['cart', 'Корзина'], ['doc', '1С']].map(([key, text]) =>
    `<button class="${view === key ? 'on' : ''}" aria-pressed="${view === key}" data-do="view" data-key="${key}">${ico(key)}${text}</button>`).join('');
  const issue = error();
  if (issue || !day) {
    $('preview').innerHTML = `<p class="note">${esc(issue || 'Укажите дату проверки.')}</p>`;
    $('footNote').textContent = 'Проверочная корзина не создаёт заказы.';
    return;
  }
  const draft = withGift({ ...rule, id: rule.id || Number.MAX_SAFE_INTEGER, enabled: true, title: rule.title || autoTitle() });
  const cart = Array.from(qty, ([id, count]) => ({ ...byId.get(id), qty: count }));
  const rivals = competitors().filter(o => cart.some(p => engine.applies(o, p)) || engine.applies(o, byId.get(active)));
  const rules = [...(validOn(draft) ? [draft] : []), ...(compare ? rivals : [])];
  const result = engine.calculate(cart, rules);
  const { offer, total, saving, subtotal, items } = result;
  const winner = offer?.id === draft.id;
  const text = !validOn(draft) ? 'На эту дату акция не действует.' :
    winner ? 'Акция применена' : offer ? 'Выбрана другая акция' : 'Условия акции пока не выполнены.';
  const summary = `<div class="summary"><div class="row"><span>По прайсу</span><b>${rub(subtotal)}</b></div>
    <div class="row green"><span>Выгода</span><b>−${rub(saving)}</b></div>
    <div class="row total"><span>К оплате</span><b>${rub(total)}</b></div></div>`;
  const status = `<div class="note mt"><b>${text}</b>${offer ? '<br>' + esc(offer.title) : ''}
    ${offer?.freeQty ? ' · бесплатно ' + offer.freeQty + ' шт.' : ''}${offer?.giftQty ? ' · в подарок ' + offer.giftQty + ' шт.' : ''}</div>`;
  const product = byId.get(active);
  let html;
  if (view === 'prod') {
    html = `<div class="prod"><div class="pic">${img(product)}</div>
      <div><p class="copy">${esc(product.brand)} · ${esc(product.sku)}</p>
      <h3>${esc(product.name)} ${esc(product.pack)}</h3><b class="amount">${rub(product.price)}</b>
      <div><button class="link mt" data-do="product">Другой товар →</button></div></div></div>
      <h3 class="subhead">Акции на товар</h3>
      <div class="offers">${rules.filter(r => engine.applies(r, product)).map(r =>
        `<div class="offer ${offer?.id === r.id ? 'applied' : ''}"><span class="ico">${ico(r.mode)}</span>
          <div class="desc"><div class="row"><b>${esc(r.title)}</b></div>
          <small>${esc(engine.describe(r))}</small><small>До ${date(r.end)} включительно</small></div></div>`).join('') ||
          '<p class="offerHint">На выбранную дату нет акций.</p>'}</div>
      <div class="buy">${step(product.id)}<button class="primary" data-do="view" data-key="cart">Проверить корзину</button></div>${status}`;
  } else if (view === 'cart') {
    html = `<div class="row"><h3>Проверочная корзина</h3><button class="mini" data-do="add">${ico('plus')} Добавить</button></div>
      ${items.map(p => `<div class="line">${img(p)}<div class="info"><b>${esc(productName(p))}</b>
        <small>${esc(p.sku)} · ${rub(p.offerPrice ?? p.price)} × ${p.qty} шт.</small>
        ${p.offerGift ? '<small class="green">Из них в подарок · ' + p.offerGiftQty + ' шт.</small>' : ''}</div>
        <div class="right"><b>${rub(p.offerTotal ?? p.price * p.qty)}</b>
        ${qty.has(p.id) ? '<div>' + step(p.id) + '</div>' : ''}</div></div>`).join('') || '<p class="offerHint">Добавьте товары для проверки.</p>'}
      ${summary}${status}`;
  } else {
    html = `<h3>Состав заказа для 1С</h3>
      <p class="offerHint">Предварительно, до списания баллов. Выгода за набор или подарок распределяется по товарам акции.</p>
      ${items.map(p => `<div class="line"><div class="info"><b>${esc(p.sku || p.name)} · ${p.qty} шт.</b>
        <small>${esc(productName(p))}</small><small>${documentPrices(p)}</small>${p.offerGift ? '<small>Подарочных · ' + p.offerGiftQty + ' шт.</small>' : ''}</div>
        <div class="right"><b>${rub(p.offerTotal ?? p.price * p.qty)}</b></div></div>`).join('')}
      ${summary}${status}`;
  }
  const conflicts = rivals.map(r => {
    const other = engine.calculate(cart, [r]);
    return `<div class="row mt"><span>${esc(r.title)}</span><b>${other.offer ? rub(other.total) : 'Нет выгоды'}</b></div>`;
  }).join('');
  $('preview').innerHTML = html + (conflicts ? `<label class="check"><input type="checkbox" id="compare" ${compare ? 'checked' : ''}>
    Сравнить с другими акциями · ${rivals.length}</label>${compare ? conflicts : ''}` : '');
  $('footNote').textContent = (rule.enabled ? '' : 'Пример после включения. ') +
    (rule.channel === 'desk' ? 'Заказ менеджера. ' : 'Заказ с сайта. ') +
    'Проверяем одну самую выгодную акцию. Заказ и документы 1С не создаются.';
}

function modal(title, body) {
  $('inside').innerHTML = `<div class="row"><h2 id="dialogTitle">${esc(title)}</h2>
    <button class="iconBtn" data-do="close" aria-label="Закрыть">${ico('close')}</button></div>${body}`;
  if (!dialog.open) dialog.showModal();
  $('inside').scrollTop = 0;
}
function openPicker(type) {
  picker = { type, ids: new Set(rule.ids.filter(id => byId.has(id))), brands: new Set(rule.brands.filter(b => brands.includes(b))),
    exclude: new Set(rule.exclude), count: 40 };
  const multiple = type === 'pick';
  modal(({ pick: 'Товары акции', gift: 'Выберите подарок', add: 'Добавить в корзину', product: 'Товар для проверки' })[type],
    `<input type="search" class="mt" id="searchOffer" placeholder="Название, артикул или штрихкод" aria-label="Найти товар">
    <div class="fields single"><select id="brand" aria-label="Фильтр по бренду"><option value="">Все бренды</option>
      ${brands.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('')}</select></div>
    ${multiple ? `<div id="brandTags" class="tags"></div><p class="offerHint">Целый бренд включает будущие товары. Снимите галочку у отдельного товара, чтобы исключить его.</p>
      <div class="row mt"><label class="flex"><input id="selectedOnly" type="checkbox">Только выбранные</label>
      <button class="link" data-do="clear">Сбросить</button></div>` : ''}
    <div class="results mt" id="results"></div>
    ${multiple ? '<button class="primary fill mt" data-do="apply" id="apply"></button>' : ''}`);
  listChoices();
}
function selected(p) {
  return (picker.ids.has(p.id) || picker.brands.has(p.brand)) && !picker.exclude.has(p.id) &&
    !(rule.mode === 'gift' && rule.gift === p.id);
}
function listChoices(more = false) {
  const multiple = picker.type === 'pick';
  const brand = $('brand').value;
  const query = $('searchOffer').value.toLocaleLowerCase('ru').trim().split(/\s+/);
  const source = picker.type === 'product' ? matches : products;
  const list = source.filter(p => (!brand || p.brand === brand) &&
    (picker.type !== 'gift' || (p.in_stock && (rule.warehouse && p.store_stock ?
      Number(p.store_stock[rule.warehouse] || 0) : p.stock ?? 999) >= (rule.bonus || 1))) && (!multiple || !$('selectedOnly').checked || selected(p)) &&
    query.every(q => p.search.includes(q)));
  if (!more) {
    $('results').scrollTop = 0;
    picker.count = 40;
  }
  if (multiple) {
    const group = brand || list[0]?.brand;
    const show = [...new Set([group, ...picker.brands].filter(Boolean))];
    $('brandTags').innerHTML = show.map(b => `<button class="${picker.brands.has(b) ? 'on' : ''}" data-do="brand"
      aria-pressed="${picker.brands.has(b)}" data-key="${esc(b)}">${picker.brands.has(b) ? '✓' : '+'} Весь бренд ${esc(b)}</button>`).join('');
    $('apply').textContent = 'Применить · ' + products.filter(selected).length;
  }
  $('results').innerHTML = list.slice(0, picker.count).map(p => {
    const block = multiple && rule.mode === 'gift' && p.id === rule.gift;
    const info = `${img(p)}<span class="info"><b>${esc(productName(p))}</b><small>${esc(p.sku)}${block ? ' · Подарок' : !p.in_stock ? ' · Нет в наличии' : ''}</small></span><strong>${rub(p.price)}</strong>`;
    return multiple ? `<label class="choice"><input type="checkbox" data-item="${p.id}" ${selected(p) ? 'checked' : ''} ${block ? 'disabled' : ''}>${info}</label>`
      : `<button class="choice" data-do="select" data-id="${p.id}">${info}</button>`;
  }).join('') || '<p class="offerHint">Товаров не найдено.</p>';
  if (list.length > picker.count) $('results').insertAdjacentHTML('beforeend',
    `<button class="soft fill mt" data-do="more">Показать ещё · осталось ${list.length - picker.count}</button>`);
}

function review() {
  if (error()) {
    modal('Проверьте настройки', `<p class="error">${esc(error())}</p>
      <button class="primary fill mt" data-do="fix">Вернуться к настройкам</button>`);
    return;
  }
  const period = date(rule.start) + ' — ' + date(rule.end) + ' · МСК';
  const audience = [channels.find(([k]) => k === rule.channel)[1], stores.find(([k]) => k === rule.warehouse)?.[1],
    tiers.find(t => t.id === rule.tier)?.name, rule.first && 'Только первый заказ'].filter(Boolean).join(' · ');
  const description = [...rule.brands, rule.ids.length && 'Отдельных товаров · ' + rule.ids.length,
    rule.exclude.length && 'Исключений · ' + rule.exclude.length].filter(Boolean).join(' · ');
  modal('Проверить и сохранить', `<div class="callout mt"><p><b>${esc(rule.title || autoTitle())}</b></p>
    <p>${esc(engine.describe(withGift(rule)))}</p>
    <p>Товаров · ${matches.length}<small>${esc(description)}</small></p>
    <p>${esc(period)}</p><p>${esc(audience)}</p></div>
    <p class="offerHint">${!rule.enabled ? 'Акция сохранится на паузе.' : rule.end < today ? 'Период уже закончился.' :
      rule.start > today ? 'Акция начнётся автоматически в указанную дату.' : 'Акция начнёт действовать сразу после сохранения.'}
      Заказы, созданные ранее, не изменятся.</p>
    <p class="error" role="alert" id="saveError"></p>
    <button id="persist" class="primary fill mt" data-do="persist">${rule.enabled ? 'Сохранить акцию' : 'Сохранить на паузе'}</button>
    <button class="ghost fill mt" data-do="close">Вернуться к настройкам</button>`);
}
let saving = false;
async function persist() {
  if (saving) return;
  saving = true;
  dialog.querySelectorAll('button').forEach(button => { button.disabled = true; });
  try {
    const response = await fetch('/manager/offers', { method: 'POST', body: new URLSearchParams({
      rule: JSON.stringify({ ...rule, title: rule.title || autoTitle() })
    }) });
    const result = await response.json();
    if (response.ok && result.id) return location.assign('/manager/offers');
    $('saveError').textContent = result.error || 'Проверьте настройки акции.';
  } catch {
    $('saveError').textContent = 'Не удалось проверить сохранение. Сверьте список акций перед повторной попыткой.';
  }
  saving = false;
  dialog.querySelectorAll('button').forEach(button => { button.disabled = false; });
}
function focusPreview(on) {
  root.classList.toggle('focus', on);
  $('toggle').textContent = on ? 'К настройкам' : 'Проверить';
  window.scrollTo(0, 0);
}
function setQty(id, value) {
  if (value <= 0) qty.delete(id);
  else if (qty.size < 100 || qty.has(id)) qty.set(id, Math.min(999, Math.floor(value)));
  preview();
}
function applyPicker() {
  rule.brands = [...picker.brands];
  rule.ids = [...picker.ids].filter(id => !picker.brands.has(byId.get(id).brand));
  rule.exclude = [...picker.exclude].filter(id => !byId.has(id) || picker.brands.has(byId.get(id).brand));
  dialog.close();
  recalculateSelection();
  render();
}
dialog.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
root.addEventListener('click', e => {
  const button = e.target.closest('button[data-do]');
  if (!button || saving) return;
  const { do: action, key } = button.dataset;
  const id = Number(button.dataset.id);
  switch (action) {
    case 'close': return dialog.close();
    case 'mode':
      rule.mode = key;
      controls();
      recalculateSelection();
      return render();
    case 'view': view = key; return preview();
    case 'toggle': return focusPreview(!root.classList.contains('focus'));
    case 'save': return review();
    case 'fix': dialog.close(); return focusPreview(false);
    case 'persist': return persist();
    case 'pick': case 'add': case 'product': case 'gift': return openPicker(action);
    case 'minus': return setQty(id, (qty.get(id) || 0) - 1);
    case 'plus': return setQty(id, (qty.get(id) || 0) + 1);
    case 'select':
      dialog.close();
      if (picker.type === 'gift') {
        rule.gift = id;
        rule.ids = rule.ids.filter(item => item !== id);
        controls();
        recalculateSelection();
        return render();
      }
      if (picker.type === 'add') return setQty(id, (qty.get(id) || 0) + 1);
      active = id;
      return preview();
    case 'brand':
      if (picker.brands.has(key)) picker.brands.delete(key);
      else picker.brands.add(key);
      for (const p of products) if (p.brand === key) {
        picker.ids.delete(p.id);
        picker.exclude.delete(p.id);
      }
      return listChoices();
    case 'more': picker.count += 40; return listChoices(true);
    case 'apply': return applyPicker();
    case 'clear':
      picker.brands.clear();
      picker.ids.clear();
      picker.exclude.clear();
      $('selectedOnly').checked = false;
      return listChoices();
  }
});
root.addEventListener('input', e => {
  const target = e.target;
  if (target.id === 'searchOffer') return listChoices();
  if (target.id === 'title') rule.title = target.value.trim();
  else if (target.type === 'number' && target.dataset.k) rule[target.dataset.k] = Number(target.value);
  else return;
  render();
});
root.addEventListener('change', e => {
  const t = e.target;
  const key = t.dataset.k;
  if (t.hasAttribute('data-qty')) return setQty(Number(t.dataset.qty), Number(t.value));
  if (t.id === 'brand' || t.id === 'selectedOnly') return listChoices();
  if (t.dataset.item) {
    const id = Number(t.dataset.item);
    const brandSelected = picker.brands.has(byId.get(id).brand);
    picker.ids.delete(id);
    picker.exclude.delete(id);
    if (t.checked && !brandSelected) picker.ids.add(id);
    if (!t.checked && brandSelected) picker.exclude.add(id);
    return listChoices(true);
  }
  if (t.id === 'compare') compare = t.checked;
  else if (t.id === 'enabled') rule.enabled = t.checked;
  else if (t.id === 'day') day = t.value;
  else if (t.id === 'start' || t.id === 'end') {
    rule[t.id] = t.value;
    if (!validOn(rule)) day = $('day').value = rule.start;
  } else if (key && t.type !== 'number') {
    rule[key] = t.type === 'checkbox' ? t.checked : key === 'tier' ? Number(t.value) || null : t.value || null;
    if (key === 'warehouse' && rule.warehouse) rule.channel = 'desk';
    if (key === 'channel' && rule.channel !== 'desk') rule.warehouse = null;
    if (key === 'channel' || key === 'warehouse') limits();
  } else return;
  render();
});
async function init() {
  const response = await fetch('/manager/offers/catalog');
  if (!response.ok || !engine) throw new Error('catalog');
  products = await response.json();
  products.forEach(p => { p.search = [productName(p), p.sku, p.barcode].join(' ').toLocaleLowerCase('ru'); });
  byId = new Map(products.map(p => [p.id, p]));
  brands = [...new Set(products.map(p => p.brand).filter(Boolean))];
  $('title').value = rule.title;
  $('start').value = rule.start;
  $('end').value = rule.end;
  $('day').value = day;
  $('enabled').checked = rule.enabled;
  $('advanced').open = !!(rule.first || rule.tier || rule.warehouse || rule.channel !== 'all');
  controls();
  limits();
  recalculateSelection();
  render();
  $('loading').hidden = true;
  $('builder').hidden = false;
  root.querySelector('[data-do=save]').disabled = false;
}
init().catch(() => { $('loading').textContent = 'Не удалось открыть редактор. Обновите страницу.'; });
})();
