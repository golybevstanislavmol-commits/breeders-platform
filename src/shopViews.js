const {storeStock}=require("./cities");
// Магазин внутри клуба: каталог с поиском и фильтрами, карточка товара, корзина, история заказов.
const { html, raw, rub, pts } = require('./html');
const { RULES, fmtPct, orderPoints } = require('./points');
const { PETS, CATEGORIES, SORTS, FILTERS, FILTER_KEYS, filterConfig, orderValues, fmtWeight, fmtVolume, packSize } = require('./catalog');
const { ICON, plural } = require('./views');

// Loading shared checkout formatters must not start the image processor.
const imageUrl = (src, width) => require('./catalogImages').url(src, width);
const title = (p) => `${p.brand} ${p.name}`;
const productUrl = (p) => `/app/product/${p.id}`;
const NO_IMG = html`<span class="no-img">${ICON.cart}</span>`;
const pic = (src, alt, cls = '') => (src ? html`<img src="${imageUrl(src,970)}" data-original="${src}" alt="${alt}" loading="lazy" class="${cls}">` : NO_IMG);

// Кнопка «В корзину» / счётчик. Работает и без JavaScript (обычная форма), а shop.js делает это без перезагрузки.
const MAX_QTY = 999; // Лимит одной позиции в корзине. Остатки показываем только для справки.
function buy(p, qty, big = false) {
  return html`<form method="post" action="/app/cart" class="buy ${big ? 'big' : ''}" data-pid="${p.id}" data-max="${MAX_QTY}">
    <input type="hidden" name="product_id" value="${p.id}">
    ${qty ? html`<input type="hidden" name="set" value="1">
      <div class="stepper"><button name="qty" value="${qty - 1}" aria-label="Меньше">−</button><span>${qty}</span><button name="qty" value="${qty + 1}" aria-label="Больше" ${qty >= MAX_QTY ? html`disabled title="До ${MAX_QTY} шт. на позицию"` : ''}>+</button></div>`
    : big ? html`<div class="qty-pick"><button type="button" data-d="-1" aria-label="Меньше">−</button><input name="qty" type="number" min="1" max="${MAX_QTY}" value="1" inputmode="numeric" aria-label="Количество"><button type="button" data-d="1" aria-label="Больше">+</button></div>
      <button class="btn-add">Добавить в корзину</button>`
    : html`<button name="qty" value="1" class="btn-add">В корзину</button>`}
  </form>`;
}

// Карточка с несколькими фасовками: переключатель сверху, под каждую фасовку — своя цена и кнопка.
// Сколько баллов вернётся с товара при уровне участника: «+110 баллов · 4%».
const earnLine = (price, earn) => earn && earn.pct > 0
  ? html`<div class="earn" title="${earn.first ? 'Первый заказ' : `Уровень «${earn.tier}»`}: ${fmtPct(earn.pct)}% баллами">+${pts(orderPoints(price, earn.pct))} ${plural(orderPoints(price, earn.pct), 'балл', 'балла', 'баллов')} · ${fmtPct(earn.pct)}%</div>` : '';

const smallPhoto = src => src.replace(/\.970\.(jpe?g|png|webp)$/i,'.400.$1');
function photoSet(src) {
  const full = imageUrl(src,970);
  if (full !== src) return [160,360,500,800,970].map(w => `${w === 970 ? full : imageUrl(src,w)} ${w}w`).join(', ');
  const small = smallPhoto(src);
  return small !== src ? `${small} 400w, ${src} 970w` : '';
}

function tileImage(src, p, index, mode) {
  if (!src) return NO_IMG;
  const cover = imageUrl(index ? smallPhoto(src) : p.image || src, 500);
  const set = photoSet(src);
  const first = !index && mode === 'first';
  // В старых вкладках скрипт умеет сам подставлять src только для слайдов.
  const attr = first || (!index && mode === 'native') ? '' : 'data-photo-';
  return html`<img ${attr}src="${cover}" data-original="${src}"
    ${set ? html`${attr}srcset="${set}" sizes="${first ? '' : 'auto, '}(max-width:600px) 76vw, 260px"` : ''}
    alt="${title(p)}" ${first ? html`loading="eager" fetchpriority="high"` : html`loading="lazy"`} decoding="async" draggable="false">
    ${!index && mode === 'near' ? html`<noscript><img src="${cover}" alt="${title(p)}" loading="lazy"></noscript>` : ''}`;
}

function photos(p, mode) {
  const sources = [...new Set((p.images || []).filter(Boolean))];
  if (!sources.length) sources.push(p.image);
  const multi = sources.length > 1;
  return html`<div class="tile-photos">
    <div class="photo-strip">${sources.map((src,i) => html`<a href="${productUrl(p)}" class="pcard-img" aria-label="${title(p)} · фото ${i+1} из ${sources.length}">
      ${tileImage(src,p,i,mode)}</a>`)}</div>
    ${multi ? html`<div class="tile-dots" role="group" aria-label="Фотографии товара">
      ${sources.map((_,i)=>html`<button type="button" aria-label="Показать фото ${i+1}" aria-pressed="${i===0?'true':'false'}"></button>`)}
    </div>` : ''}
  </div>`;
}

const packLabel = v => v.pack || (v.sku ? 'Арт. ' + v.sku : '№ ' + v.id);

function tilePrice(p) {
  const dryFood = (p.category || p.facets?.category) === 'dry' && /корм/i.test(p.name);
  const grams = dryFood && /^\d+(?:[.,]\d+)?\s*(?:кг|г)$/i.test(p.pack) ? packSize(p.pack) : 0;
  return html`<div class="tile-cost"><b class="price">${rub(p.price)}</b>${grams > 0
    ? html`<small>${rub(Math.round(p.price * 100000 / grams) / 100)}/кг</small>` : ''}</div>`;
}

const tileAction = (p,cart) => cart ? buy(p,cart.get(p.id)||0)
  : html`<a href="${productUrl(p)}" aria-label="Подробнее о товаре ${title(p)} ${p.pack}">Подробнее →</a>`;

function tileStock(p, stockById) {
  if (!stockById) return '';
  const row = stockById.get(p.id);
  if (!row?.store_stock || row.sku !== p.sku || row.pack !== p.pack) {
    return html`<small class="muted">Остатки · нет данных</small>`;
  }
  return storeStock(row, { compact: true });
}

function variantCard(p, cart, earn, mode, legacyGallery, stockById) {
  const vs = p.variants;
  return html`<article class="pcard has-vars">
    ${photos(p,mode)}
    <div class="pcard-body">
      <a href="${productUrl(p)}" class="pcard-name"><span class="tile-brand">${p.brand}</span> <span class="tile-name">${p.name}</span></a>
      <div class="vars" role="group" aria-label="Фасовка">${vs.map(v => html`<button type="button" class="var${v.id === p.id ? ' on' : ''}"
        data-brand="${v.brand}" data-name="${v.name}" data-vid="${v.id}" data-href="${productUrl(v)}" aria-pressed="${v.id === p.id ? 'true' : 'false'}">${packLabel(v)}</button>`)}</div>
      ${vs.map(v => html`<div class="var-pane" data-vid="${v.id}" ${v.id === p.id ? '' : raw('hidden')}>
        <template class="pack-photos">${!legacyGallery && v.id === p.id ? '' : photos(v,mode === 'native' ? 'native' : 'manual')}</template>
        <div class="pcard-meta">${v.sku ? html`<span>Арт. ${v.sku}</span>` : ''}</div>
        ${tileStock(v, stockById)}
        ${earnLine(v.price, earn)}
        <div class="pcard-buy">${tilePrice(v)}${tileAction(v,cart)}</div></div>`)}
    </div>
  </article>`;
}

function card(p, cart, earn, { mode = 'near', legacyGallery = false, stockById } = {}) {
  if (p.variants && p.variants.length > 1) return variantCard(p, cart, earn, mode, legacyGallery, stockById);
  return html`<article class="pcard">
    ${photos(p,mode)}
    <div class="pcard-body">
      <a href="${productUrl(p)}" class="pcard-name"><span class="tile-brand">${p.brand}</span> <span class="tile-name">${p.name}</span></a>
      <div class="pcard-meta">${p.pack ? html`<span class="pack">${p.pack}</span>` : ''}${p.sku ? html`<span>Арт. ${p.sku}</span>` : ''}</div>
      ${tileStock(p, stockById)}
      ${earnLine(p.price, earn)}
      <div class="pcard-buy">${tilePrice(p)}${tileAction(p,cart)}</div>
    </div>
  </article>`;
}

// Группа фильтра: список с флажками или плашки, со счётчиками. Лишнее — под «Ещё N».
function facetGroup(cfg, map, selected, f = {}, stops = []) {
  const def = FILTERS[cfg.key];
  if (cfg.view === 'slider' && def.size) return weightSlider(def.label, stops, f);
  const label = (v) => (def.name ? def.name(v) : v);
  let values = orderValues(cfg.key, [...map.keys()], map, cfg);
  if (cfg.hideEmpty) values = values.filter(v => map.get(v) || selected.includes(v));
  if (values.length < 2 && !selected.length) return '';
  const item = (v) => { const n = map.get(v) || 0; const on = selected.includes(v); const off = !n && !on;
    return cfg.view === 'chips'
      ? html`<label class="fchip ${on ? 'on' : ''} ${off ? 'off' : ''}"><input type="checkbox" name="${cfg.key}" value="${v}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}><span>${label(v)}</span><em>${n}</em></label>`
      : html`<label class="check ${off ? 'off' : ''}"><input type="checkbox" name="${cfg.key}" value="${v}" ${on ? 'checked' : ''} ${off ? 'disabled' : ''}><span>${label(v)}</span><em>${n}</em></label>`; };
  const limit = cfg.limit > 0 ? cfg.limit : Infinity;
  const head = values.slice(0, limit), rest = values.slice(limit);
  const wrap = (items) => cfg.view === 'chips' ? html`<div class="fchips">${items.map(item)}</div>` : items.map(item);
  return html`<div class="fgroup" role="group" aria-label="${def.label}"><div class="fgroup-t">${def.label}</div>
    ${cfg.key === 'brand' ? html`<input class="brand-search" type="search" placeholder="Поиск по брендам" aria-label="Поиск по брендам" autocomplete="off" hidden>
      <div class="brand-empty muted small" role="status" hidden>Бренд не найден</div>` : ''}
    ${wrap(head)}
    ${rest.length ? html`<details class="fmore" ${rest.some(v => selected.includes(v)) ? raw('open') : ''}><summary>Ещё ${rest.length}</summary>${wrap(rest)}</details>` : ''}
  </div>`;
}

// Ползунок «от — до» по общему весу упаковки; ступени — реальные фасовки каталога.
function weightSlider(label, stops, f) {
  if (stops.length < 2) return '';
  const idx = (g, end) => { if (!g) return end ? stops.length - 1 : 0;
    const i = stops.findIndex(s => s >= g); return end ? (stops[i] === g ? i : Math.max(0, (i < 0 ? stops.length : i) - 1)) : (i < 0 ? stops.length - 1 : i); };
  const lo = idx(f.wmin, false), hi = Math.max(lo, idx(f.wmax, true));
  return html`<div class="fgroup wslider" role="group" aria-label="${label}" data-stops="${stops.join(',')}"><div class="fgroup-t">${label}</div>
    <div class="ws-val"><span class="ws-lo">${fmtWeight(stops[lo])}</span> — <span class="ws-hi">${fmtWeight(stops[hi])}</span></div>
    <div class="ws-track"><div class="ws-fill"></div>
      <input type="range" class="ws-a" min="0" max="${stops.length - 1}" step="1" value="${lo}" aria-label="Вес от">
      <input type="range" class="ws-b" min="0" max="${stops.length - 1}" step="1" value="${hi}" aria-label="Вес до"></div>
    <div class="ws-ends muted small"><span>${fmtWeight(stops[0])}</span><span>${fmtWeight(stops[stops.length - 1])}</span></div>
    <input type="hidden" name="wmin" value="${f.wmin ? stops[lo] : ''}" ${f.wmin ? '' : raw('disabled')}>
    <input type="hidden" name="wmax" value="${f.wmax ? stops[hi] : ''}" ${f.wmax ? '' : raw('disabled')}>
  </div>`;
}

function queryWithout(f, key, value) {
  const q = new URLSearchParams();
  if (f.q && key !== 'q') q.set('q', f.q);
  for (const k of Object.keys(f.filterDefs || FILTERS)) for (const v of f[k] || []) if (!(k === key && v === value)) q.append(k, v);
  if (key !== 'vml' && f.vml) q.set('vml', f.vml);
  if (key !== 'w') { if (f.wmin) q.set('wmin', f.wmin); if (f.wmax) q.set('wmax', f.wmax); }
  const hasQ = f.q && key !== 'q';
  if (f.sort && f.sort !== (hasQ ? 'relevance' : 'popular')) q.set('sort', f.sort);
  if (key !== 'price') { if (f.pmin) q.set('pmin', f.pmin); if (f.pmax) q.set('pmax', f.pmax); }
  if (f.p > 1) q.set('p', f.p);
  const s = q.toString();
  return '/app/shop' + (s ? '?' + s : '');
}

// Порция карточек и кнопка «Показать ещё» — для первой загрузки и для подгрузки из shop.js.
function cardsHtml(list, cart, earn, {legacyGallery = false, append = false, lazyCovers = true, stockById} = {}) {
  const first = append ? -1 : list.findIndex(p => p.image || p.images?.some(Boolean));
  return html`${list.map((p, index) => {
    const mode = !lazyCovers ? 'native' : append ? 'manual' : index === first ? 'first' : 'near';
    return card(p, cart, earn, { mode, legacyGallery, stockById });
  })}`;
}
const moreButton = (more) => html`<div class="more-wrap"><a class="btn ghost more-btn" href="${more.href}" data-more>Показать ещё <span class="muted">· осталось ${more.left}</span></a></div>`;

function searchForm(query = '') {
  return html`
    <form class="search" method="get" action="/app/shop" role="search">
      <input type="search" name="q" value="${query}" placeholder="Поиск: корм для щенков, говядина, 15 кг, артикул…" aria-label="Поиск по товарам"
        autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sugg">
      <div class="sugg" id="sugg" role="listbox" aria-label="Подсказки" hidden></div>
      <input type="hidden" name="s" value="1">
      <button class="btn-cta-s">Найти</button>
    </form>`;
}

function withSearch(body) {
  return html`<div class="shop-head">${searchForm()}</div>${body}`;
}

function shopPage({ list, total = list.length, more = null, facets, f, cart, earn, filters = filterConfig(), stops = [], stockById }) {
  const chips = [
    ...(f.q ? [['q', f.q, `«${f.q}»`]] : []),
    ...FILTER_KEYS.flatMap(k => f[k].map(v => [k, v, FILTERS[k].name ? FILTERS[k].name(v) : v])),
    ...(f.pmin || f.pmax ? [['price', '', f.pmin && f.pmax ? `${rub(f.pmin)} — ${rub(f.pmax)}` : f.pmin ? `от ${rub(f.pmin)}` : `до ${rub(f.pmax)}`]] : []),
    ...(f.vml ? [['vml', '', fmtVolume(f.vml)]] : []),
    ...(f.wmin || f.wmax ? [['w', '', f.wmin && f.wmin === f.wmax ? fmtWeight(f.wmin) : f.wmin && f.wmax ? `${fmtWeight(f.wmin)} — ${fmtWeight(f.wmax)}` : f.wmin ? `от ${fmtWeight(f.wmin)}` : `до ${fmtWeight(f.wmax)}`]] : []),
  ];
  const filterCount = chips.filter(c => c[0] !== 'q').length;
  return html`
  <div class="shop-head">
    <h1 class="h1">${cart?'Магазин':'Каталог'}</h1>
    ${searchForm(f.qs || f.q)}
  </div>
  <div class="shop">
    <aside class="sfilters" id="sfilters" aria-label="Фильтры">
      <div class="sf-head"><span>Фильтры</span><button type="button" class="sf-close" aria-label="Закрыть фильтры">×</button></div>
      <form id="ff" method="get" action="/app/shop" class="filters-form">
        ${f.q ? html`<input type="hidden" name="q" value="${f.q}">` : ''}
        ${f.vml ? html`<input type="hidden" name="vml" value="${f.vml}">` : ''}
        ${f.pmin ? html`<input type="hidden" name="pmin" value="${f.pmin}">` : ''}${f.pmax ? html`<input type="hidden" name="pmax" value="${f.pmax}">` : ''}
        ${filters.filter(c => c.enabled).map(c => facetGroup(c, facets[c.key], f[c.key], f, stops))}
        <noscript><button class="btn small">Показать</button></noscript>
        ${chips.length ? html`<a href="/app/shop" class="reset">Сбросить фильтры</a>` : ''}
      </form>
      <div class="sf-foot">
        <a href="${!['popular', 'relevance'].includes(f.sort) ? '/app/shop?sort=' + f.sort : '/app/shop'}" class="btn ghost sf-reset">Сбросить</a>
        <button form="ff" class="btn sf-apply">Показать ${total} ${plural(total, 'товар', 'товара', 'товаров')}</button>
      </div>
    </aside>
    <section class="shop-main">
      ${f.qs && f.qs !== f.q ? html`<p class="q-note">Искали «${f.qs}»${f.fix ? ' — исправили опечатку' : ''}${filterCount ? '. Подобрали фильтры — лишние можно снять.' : '.'}
        <a href="/app/shop?${new URLSearchParams({ q: f.qs, qs: f.qs })}">Искать только по словам</a></p>` : ''}
      <div class="toolbar">
        <button type="button" class="f-open" aria-controls="sfilters">Фильтры${filterCount ? html` <b>${filterCount}</b>` : ''}</button>
        <span class="found">${total} ${plural(total, 'товар', 'товара', 'товаров')}</span>
        <div class="chips">${chips.map(([k, v, label]) => html`<a class="chip-x" href="${queryWithout(f, k, v)}">${label} <span aria-label="убрать">×</span></a>`)}</div>
        <label class="sort">Сортировка
          <select name="sort" form="ff">${Object.entries(SORTS).filter(([k]) => k !== 'relevance' || f.q).map(([k, v]) => html`<option value="${k}" ${f.sort === k ? 'selected' : ''}>${v}</option>`)}</select>
        </label>
      </div>
      ${list.length ? html`<button class="photo-size" type="button" aria-pressed="false" hidden>Крупные фото</button><div class="pgrid large-photos" id="pgrid">${cardsHtml(list, cart, earn, { stockById })}</div>${more ? moreButton(more) : ''}` : html`
      <div class="empty"><b>Ничего не нашлось</b><p>Попробуйте другой запрос или уберите часть фильтров.</p><a href="/app/shop" class="btn-cta-s">Показать все товары</a></div>`}
    </section>
  </div>`;
}

// Описание: строки с «• » превращаем в список, остальные — в абзацы.
function descriptionHtml(text) {
  const blocks = [];
  for (const line of String(text || '').split('\n').map(s => s.trim()).filter(Boolean)) {
    if (line.startsWith('• ')) {
      const last = blocks[blocks.length - 1];
      if (last && last.list) last.items.push(line.slice(2)); else blocks.push({ list: true, items: [line.slice(2)] });
    } else blocks.push({ text: line });
  }
  return blocks.map(b => (b.list ? html`<ul>${b.items.map(i => html`<li>${i}</li>`)}</ul>` : html`<p>${b.text}</p>`));
}

const HIDDEN_FEATURES = ['GTIN'];
// Длинные характеристики показываем отдельными блоками — когда они появятся в выгрузке.
const SECTIONS = [
  [/состав|ингредиент/i, 'Состав'],
  [/анализ|пищевая ценность|питательн|энергетическ/i, 'Пищевая ценность'],
  [/кормлени|норм[аы] /i, 'Рекомендации по кормлению'],
];
const sectionOf = ([n, v]) => { const s = SECTIONS.find(([re]) => re.test(n)); return s ? s[1] : (String(v).length > 160 ? n : null); };
const kg = (w) => `${String(Number(w)).replace('.', ',')} кг`;

function productOffers(p, rules) {
  if (!rules.length) return '';
  const offers = require('./productOffers');
  return html`<link rel="stylesheet" href="/shopOffers.css?v=1">
    <section class="shop-offers" aria-label="Действующие акции">
      <h2>${ICON.gift} Действующие акции</h2>
      ${rules.map(r => {
        const until = new Date(r.end).toLocaleDateString('ru-RU', { day:'numeric', month:'long', year:'numeric', timeZone:'UTC' });
        const direct = ['pct','fixed'].includes(r.mode) && offers.calculate([{...p,qty:1}], [r]);
        return html`<article>
          <strong>${r.title}</strong>
          ${offers.describe(r)}
          ${direct?.offer && html`<span class="shop-unit">${rub(direct.total)} за шт.</span>`}
          <time datetime="${r.end}">До ${until} включительно</time>
        </article>`;
      })}
      <footer>В корзине автоматически применится одна самая выгодная акция.</footer>
    </section>`;
}

function productPage({ p, facets, related, cart, variants = [], earn, stockById, rules = [] }) {
  const imgs = (p.images && p.images.length ? p.images : [p.image]).filter(Boolean);
  const sets = imgs.map(photoSet);
  const qty = cart?.get(p.id) || 0;
  const all = (p.features || []).filter(([n]) => !HIDDEN_FEATURES.includes(n));
  const sections = all.filter(sectionOf).map(f => [sectionOf(f), f[1]]);
  const feats = [...all.filter(f => !sectionOf(f)),
    ...(p.weight ? [['Вес с упаковкой', kg(p.weight)]] : []), ...(p.barcode ? [['Штрихкод', p.barcode]] : [])];
  return html`
  <nav class="crumbs"><a href="/app/shop">Магазин</a>
    ${facets.pet ? html`<span>/</span><a href="/app/shop?pet=${facets.pet}">${PETS[facets.pet]}</a>` : ''}
    ${facets.category ? html`<span>/</span><a href="/app/shop?${facets.pet ? `pet=${facets.pet}&` : ''}category=${facets.category}">${CATEGORIES[facets.category]}</a>` : ''}
  </nav>
  <div class="product">
    <div class="gallery">
      <div class="g-main">${imgs.length ? html`<img class="g-big" src="${imageUrl(imgs[0],970)}" data-original="${imgs[0]}"
        ${sets[0] ? html`srcset="${sets[0]}"` : ''} sizes="(max-width:900px) calc(100vw - 86px), (max-width:1400px) calc(51vw - 74px), 645px"
        alt="${title(p)}" loading="eager" fetchpriority="high" decoding="async">` : NO_IMG}</div>
      ${imgs.length > 1 ? html`<div class="g-thumbs">${imgs.map((src, i) => html`
        <button type="button" class="${i === 0 ? 'on' : ''}" data-src="${imageUrl(src,970)}" data-srcset="${sets[i]}" data-original="${src}" aria-label="Фото ${i + 1}"><img src="${imageUrl(src,160)}" data-original="${src}" alt="" loading="lazy"></button>`)}</div>` : ''}
    </div>
    <div class="p-info">
      <h1 class="p-title">${title(p)}</h1>
      <div class="p-meta">${p.sku ? html`<span>Артикул ${p.sku}</span>` : ''}</div>
      ${variants.length > 1 ? html`<div class="p-vars"><span>Фасовка</span><div>${variants.map(v => v.id === p.id
        ? html`<b class="var on" aria-current="true">${packLabel(v)}<small>${rub(v.price)}</small></b>`
        : html`<a class="var" href="${productUrl(v)}">${packLabel(v)}<small>${rub(v.price)}</small></a>`)}</div></div>`
      : p.pack ? html`<div class="p-pack"><span>Фасовка</span><b>${p.pack}</b></div>` : ''}
      <div class="p-buy">
        <div class="p-price">${rub(p.price)}</div>
        ${storeStock(p)}
        ${cart && html`${buy(p, qty, true)}
        <a href="/app/cart" class="to-cart ${qty ? '' : 'hide'}">Перейти в корзину →</a>`}
      </div>
      ${productOffers(p, rules)}
      ${cart && html`<ul class="p-perks">
        <li>${ICON.gift}<span>${rules.length && earn ? html`Вернём <b>${fmtPct(earn.pct)}%</b> баллами от стоимости товаров после скидок и списания баллов. <a href="/app/points">Как повысить</a>` : earn ? html`Вернём <b>${pts(orderPoints(p.price, earn.pct))} ${plural(orderPoints(p.price, earn.pct), 'балл', 'балла', 'баллов')}</b> — ${fmtPct(earn.pct)}% ${earn.first ? 'за первый заказ' : html`на вашем уровне «${earn.tier}»`}. <a href="/app/points">Как повысить</a>` : `Вернём ${RULES.firstOrderPercent}% баллами с первого заказа, дальше — по вашему уровню в клубе`}</span></li>
        <li>${ICON.cart}<span>Оплачивайте баллами часть заказа: 1 балл = 1 ₽, доля растёт с уровнем</span></li>
      </ul>`}
    </div>
  </div>
  <div class="p-details">
    ${p.description ? html`<section class="panel"><h2 class="h3">Описание</h2><div class="p-desc">${descriptionHtml(p.description)}</div></section>` : ''}
    ${sections.map(([t, v]) => html`<section class="panel"><h2 class="h3">${t}</h2><div class="p-desc">${descriptionHtml(v)}</div></section>`)}
    ${feats.length ? html`<section class="panel"><h2 class="h3">Характеристики</h2>
      <dl class="feats">${feats.map(([n, v]) => html`<div><dt>${n}</dt><dd>${v}</dd></div>`)}</dl></section>` : ''}
  </div>
  ${related.length ? html`<h2 class="h2 rel-title">Похожие товары</h2><div class="pgrid four">${related.map(r => card(r.facets ? r : { ...r, facets: require('./catalog').facetsOf(r) }, cart, earn, { stockById }))}</div>` : ''}`;
}

function notFound() {
  return html`<div class="empty"><b>Товар не найден</b><p>Возможно, его сняли с продажи.</p><a href="/app/shop" class="btn-cta-s">В магазин</a></div>`;
}

module.exports = { descriptionHtml, shopPage, withSearch, productPage, notFound, queryWithout, cardsHtml, moreButton, pic, title, productUrl, buy };
