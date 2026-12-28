const { html, rub, pts } = require('./html');
const { title, productUrl } = require('./shopViews');
const { ICON } = require('./views');
const { lineCents } = require('./money');
const C = require('./catalog');

const group = iam => iam.kind === 'breeder' ? 'Для питомника' : 'Для себя';
function frame(iam, cart, body) {
  const { kind, status, revision, epoch } = iam;
  return html`<link rel="stylesheet" href="/iamShop.css">
    <section class="iam-shop" data-context="${iam.context}" data-kind="${kind}" data-status="${status}" data-revision="${revision}" data-epoch="${epoch}">
      <div class="iam-tools">
        <a href="/app/shop">Каталог</a><strong>${group(iam)}</strong>
        ${status === 'approved' && html`<span>Баллы · ${pts(cart.points)}</span>`}
        <a href="/app/cart">${cart.count && status === 'approved' ? 'Проверить корзину' : 'Корзина'} · <span data-count>${cart.count}</span></a>
      </div>
      ${body}
    </section>
    <script src="/iamShop.js" defer></script>`;
}

function filters(iam,f,facets) {
  const approved = iam.status === 'approved';
  const active = C.FILTER_KEYS.some(k => f[k].length) || f.wmin || f.wmax || f.vml || f.pmin || f.pmax;
  const ranges = [['wmin','Вес от, г'],['wmax','Вес до, г'],['vml','Объём, мл']];
  if (approved) ranges.push(['pmin','Цена от, ₽'],['pmax','Цена до, ₽']);
  const sorts = Object.entries(C.SORTS).filter(([key]) => (approved || !['cheap','expensive'].includes(key)) &&
    (key !== 'relevance' || f.q));
  return html`<h1>Каталог</h1>
    <form action="/app/shop" role="search" class="iam-search">
      <div class="iam-query">
        <input type="search" name="q" list="iam-suggest" autocomplete="off" value="${f.q}" maxlength="100"
          placeholder="Название или артикул" aria-label="Название или артикул">
        <datalist id="iam-suggest"></datalist>
        <button class="btn">Найти</button>
      </div>
      <details ${active ? 'open' : ''}>
        <summary>Фильтры и сортировка</summary>
        <div class="iam-options">
          ${C.filterConfig().map(cfg => {
            const key = cfg.key, def = C.FILTERS[key], counts = facets[key];
            const values = C.orderValues(key,[...counts.keys()],counts,cfg);
            return !!values.length && html`<fieldset><legend>${def.label}</legend>
              ${values.map(v => html`<label><input type="checkbox" name="${key}" value="${v}" ${f[key].includes(v) ? 'checked' : ''}>
                ${def.name?.(v) || v} · ${counts.get(v)}</label>`)}
            </fieldset>`;
          })}
          <label>Порядок<select name="sort">${sorts.map(([k,v]) => html`<option value="${k}" ${f.sort === k ? 'selected' : ''}>${v}</option>`)}</select></label>
          ${ranges.map(([key,label]) => html`<label>${label}<input type="number" step="any" min="0" name="${key}" value="${f[key] || ''}"></label>`)}
        </div>
        <div class="iam-actions"><button class="btn">Применить</button><a href="/app/shop">Сбросить всё</a></div>
      </details>
    </form>`;
}

function version(iam,p) {
  return html`<input type="hidden" name="context" value="${iam.context}">
    <input type="hidden" name="kind" value="${iam.kind}">
    <input type="hidden" name="revision" value="${iam.revision}">
    <input type="hidden" name="epoch" value="${iam.epoch}">
    <input type="hidden" name="product_id" value="${p.id}">`;
}

const available = (iam,p) => p.active && (iam.status !== 'approved' || p.price > 0);
function info(iam,p) {
  return html`<div class="muted">${p.sku && html`Арт. ${p.sku} · `}${p.pack}</div>
    ${!p.active ? 'Товар недоступен' : html`
      <span class="iam-stock">${!p.in_stock ? 'Под заказ' : 'В наличии'}</span>
      ${iam.status === 'approved' && html`<strong class="iam-cost">${p.price ? rub(p.price) : 'Уточнить цену'}</strong>`}`}`;
}

function packs(p) {
  if (!p.variants || p.variants.length < 2) return '';
  return html`<div class="iam-packs" aria-label="Фасовка">${p.variants.map(v =>
    html`<a href="${productUrl(v)}" ${p.id === v.id ? html`aria-current="true"` : ''}>${v.pack || v.sku || v.id}</a>`)}</div>`;
}

function add(iam,cart,p) {
  if (!available(iam,p)) return '';
  const n = cart.rows.find(r => r.id === p.id)?.qty;
  return html`<form class="iam-add" method="post" action="/app/cart">
    ${version(iam,p)}<input type="number" min="1" max="999" name="qty" inputmode="numeric" value="1" aria-label="Количество">
    <button class="btn">В корзину</button>
    <a href="/app/cart" role="status" ${n ? '' : 'hidden'}>В корзине · <span>${n}</span></a>
  </form>`;
}

function cover(p) {
  const { category, pet } = p.facets;
  return html`<div class="iam-cover" data-pet="${pet}">
    <span>${ICON.bag} ${C.CATEGORIES[category] || 'Товар'}<br><b>${p.brand}</b></span>
    <strong>${p.pack}</strong>
  </div>`;
}

function tiles(iam, cart, list) {
  return html`${list.map(p => html`<article class="iam-tile" id="item-${p.id}">
    <a href="${productUrl(p)}">${cover(p)}<h3>${title(p)}</h3></a>
    ${packs(p)}${info(iam,p)}${add(iam,cart,p)}
  </article>`)}`;
}

// Показываем только поля состава и характеристик, без свободного описания из выгрузки.
function product(iam,cart,p) {
  const features = p.features.filter(([name]) =>
    /^(состав|ингредиенты|пищевая ценность|тип корма|вкус|возраст|назначение|рекомендации по кормлению|нормы кормления)$/i.test(name));
  return html`<article class="iam-product">
    ${cover(p)}<div><h1>${title(p)}</h1>${packs(p)}${info(iam,p)}${add(iam,cart,p)}</div>
    </article>
    ${features.map(([name,value]) => html`<h2>${name}</h2><p>${value}</p>`)}`;
}

function edit(iam,p) {
  return html`<div class="iam-actions">
    <form method="post" action="/app/cart/select">${version(iam,p)}
      <button class="btn small" name="on" value="${p.selected ? '0' : '1'}">${p.selected ? 'Отложить' : 'Вернуть к покупке'}</button>
    </form>
    ${available(iam,p) && html`<form method="post" action="/app/cart">${version(iam,p)}
      <input type="hidden" name="set" value="1">
      <input type="number" name="qty" value="${p.qty}" min="1" max="999" inputmode="numeric" aria-label="Количество">
      <button class="btn small">Обновить</button></form>`}
    <form method="post" action="/app/cart">${version(iam,p)}<input type="hidden" name="set" value="1">
      <button class="link" name="qty" value="0">Удалить</button></form>
  </div>`;
}

function cartPage(iam,cart,review) {
  const items = review ? cart.selected : cart.rows;
  return html`<h1>${review ? 'Проверка корзины' : 'Корзина'}</h1>
    ${!items.length && html`<p>${review ? 'Выберите товары в корзине.' : 'Ваша корзина пока пуста.'}</p>`}
    ${items.map(p => html`<article class="iam-line" id="item-${p.id}">
      <div>${!p.selected && html`<span class="tag">Отложено</span>`}
      <h3>${p.active ? html`<a href="${productUrl(p)}">${title(p)}</a>` : title(p)}</h3>
      ${info(iam,p)}</div>
      <b>${p.qty} шт.${p.active && p.price > 0 && html` · ${rub(lineCents(p)/100)}`}</b>
      ${!review && edit(iam,p)}
    </article>`)}
    ${cart.total != null && html`<h2>Итого за выбранные товары · ${rub(cart.total)}</h2>`}
    ${iam.status === 'approved' && !!cart.selected.length && cart.total == null && html`<p>Отложите недоступные товары для проверки остальных.</p>`}
    ${review && html`<p>Заказ ещё не создан. Отправка заказа на стенде отключена.</p><a href="/app/cart">Изменить корзину</a>`}
    <p class="iam-actions"><a href="/app/shop">В каталог</a>
      ${!review && cart.total != null && html`<a class="btn" href="/app/checkout">Проверить перед оформлением</a>`}</p>`;
}

module.exports = { frame, filters, product, tiles, cartPage };
