// Магазин внутри клуба: каталог с поиском и фильтрами, карточка товара, корзина, история заказов.
const { html, raw, rub, pts, date } = require('./html');
const { RULES, maxRedeem, fmtPct } = require('./points');
const { PETS, CATEGORIES, SORTS, FILTERS, FILTER_KEYS, filterConfig, orderValues, fmtWeight } = require('./catalog');
const { badge, ORDER_STATUS, ICON, plural } = require('./views');

const title = (p) => `${p.brand} ${p.name}`;
const productUrl = (p) => `/app/product/${p.id}`;
const NO_IMG = html`<span class="no-img">${ICON.cart}</span>`;
const pic = (src, alt, cls = '') => (src ? html`<img src="${src}" alt="${alt}" loading="lazy" class="${cls}">` : NO_IMG);

// Кнопка «В корзину» / счётчик. Работает и без JavaScript (обычная форма), а shop.js делает это без перезагрузки.
const maxQty = (p) => Math.min(999, p.stock != null ? p.stock : 999);
function buy(p, qty, big = false) {
  const max = maxQty(p);
  if (p.in_stock === false) return html`<span class="no-stock ${big ? 'big' : ''}">Нет в наличии</span>`;
  return html`<form method="post" action="/app/cart" class="buy ${big ? 'big' : ''}" data-pid="${p.id}" data-max="${max}">
    <input type="hidden" name="product_id" value="${p.id}">
    ${qty ? html`<input type="hidden" name="set" value="1">
      <div class="stepper"><button name="qty" value="${qty - 1}" aria-label="Меньше">−</button><span>${qty}</span><button name="qty" value="${qty + 1}" aria-label="Больше" ${qty >= max ? raw('disabled title="Больше нет на складе"') : ''}>+</button></div>`
    : big ? html`<div class="qty-pick"><button type="button" data-d="-1" aria-label="Меньше">−</button><input name="qty" type="number" min="1" max="${max}" value="1" inputmode="numeric" aria-label="Количество"><button type="button" data-d="1" aria-label="Больше">+</button></div>
      <button class="btn-add">Добавить в корзину</button>`
    : html`<button name="qty" value="1" class="btn-add">В корзину</button>`}
  </form>`;
}

// Карточка с несколькими фасовками: переключатель сверху, под каждую фасовку — своя цена и кнопка.
// Сколько баллов вернётся с товара при уровне участника: «+110 баллов · 4%».
const earnLine = (price, earn) => earn && earn.pct > 0
  ? html`<div class="earn" title="${earn.first ? 'Первый заказ' : `Уровень «${earn.tier}»`}: ${fmtPct(earn.pct)}% баллами">+${pts(Math.floor(price * earn.pct / 100))} ${plural(Math.floor(price * earn.pct / 100), 'балл', 'балла', 'баллов')} · ${fmtPct(earn.pct)}%</div>` : '';

function variantCard(p, cart, earn) {
  const vs = p.variants;
  return html`<article class="pcard has-vars ${p.in_stock === false ? 'out' : ''}">
    <a href="${productUrl(p)}" class="pcard-img">${pic(p.image, title(p))}</a>
    <div class="pcard-body">
      <a href="${productUrl(p)}" class="pcard-name">${title(p)}</a>
      <div class="vars" role="group" aria-label="Фасовка">${vs.map(v => html`<button type="button" class="var ${v.id === p.id ? 'on' : ''} ${v.in_stock === false ? 'out' : ''}"
        data-vid="${v.id}" data-href="${productUrl(v)}" data-img="${v.image || ''}" aria-pressed="${v.id === p.id ? 'true' : 'false'}">${v.pack || '—'}</button>`)}</div>
      ${vs.map(v => html`<div class="var-pane" data-vid="${v.id}" ${v.id === p.id ? '' : raw('hidden')}>
        <div class="pcard-meta">${v.sku ? html`<span>Арт. ${v.sku}</span>` : ''}</div>
        ${v.in_stock === false ? '' : earnLine(v.price, earn)}
        <div class="pcard-buy ${v.in_stock === false ? 'out' : ''}"><b class="price">${rub(v.price)}</b>${buy(v, cart.get(v.id) || 0)}</div></div>`)}
    </div>
  </article>`;
}

function card(p, cart, earn) {
  if (p.variants && p.variants.length > 1) return variantCard(p, cart, earn);
  return html`<article class="pcard ${p.in_stock === false ? 'out' : ''}">
    <a href="${productUrl(p)}" class="pcard-img">${pic(p.image, title(p))}</a>
    <div class="pcard-body">
      <a href="${productUrl(p)}" class="pcard-name">${title(p)}</a>
      <div class="pcard-meta">${p.pack ? html`<span class="pack">${p.pack}</span>` : ''}${p.sku ? html`<span>Арт. ${p.sku}</span>` : ''}</div>
      ${p.in_stock === false ? '' : earnLine(p.price, earn)}
      <div class="pcard-buy"><b class="price">${rub(p.price)}</b>${buy(p, cart.get(p.id) || 0)}</div>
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
  for (const k of FILTER_KEYS) for (const v of f[k] || []) if (!(k === key && v === value)) q.append(k, v);
  if (key !== 'w') { if (f.wmin) q.set('wmin', f.wmin); if (f.wmax) q.set('wmax', f.wmax); }
  const hasQ = f.q && key !== 'q';
  if (f.sort && f.sort !== (hasQ ? 'relevance' : 'popular')) q.set('sort', f.sort);
  if (key !== 'price') { if (f.pmin) q.set('pmin', f.pmin); if (f.pmax) q.set('pmax', f.pmax); }
  if (f.p > 1) q.set('p', f.p);
  const s = q.toString();
  return '/app/shop' + (s ? '?' + s : '');
}

// Порция карточек и кнопка «Показать ещё» — для первой загрузки и для подгрузки из shop.js.
const cardsHtml = (list, cart, earn) => html`${list.map(p => card(p, cart, earn))}`;
const moreButton = (more) => html`<div class="more-wrap"><a class="btn ghost more-btn" href="${more.href}" data-more>Показать ещё <span class="muted">· осталось ${more.left}</span></a></div>`;

function shopPage({ list, total = list.length, outOfStock = 0, more = null, facets, f, cart, earn, filters = filterConfig(), stops = [] }) {
  const chips = [
    ...(f.q ? [['q', f.q, `«${f.q}»`]] : []),
    ...FILTER_KEYS.flatMap(k => f[k].map(v => [k, v, FILTERS[k].name ? FILTERS[k].name(v) : v])),
    ...(f.pmin || f.pmax ? [['price', '', f.pmin && f.pmax ? `${rub(f.pmin)} — ${rub(f.pmax)}` : f.pmin ? `от ${rub(f.pmin)}` : `до ${rub(f.pmax)}`]] : []),
    ...(f.wmin || f.wmax ? [['w', '', f.wmin && f.wmin === f.wmax ? fmtWeight(f.wmin) : f.wmin && f.wmax ? `${fmtWeight(f.wmin)} — ${fmtWeight(f.wmax)}` : f.wmin ? `от ${fmtWeight(f.wmin)}` : `до ${fmtWeight(f.wmax)}`]] : []),
  ];
  const filterCount = chips.filter(c => c[0] !== 'q').length;
  return html`
  <div class="shop-head">
    <h1 class="h1">Магазин</h1>
    <form class="search" method="get" action="/app/shop" role="search">
      <input type="search" name="q" value="${f.qs || f.q}" placeholder="Поиск: корм для щенков, говядина, 15 кг, артикул…" aria-label="Поиск по товарам"
        autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sugg">
      <div class="sugg" id="sugg" role="listbox" aria-label="Подсказки" hidden></div>
      <input type="hidden" name="s" value="1">
      <button class="btn-cta-s">Найти</button>
    </form>
  </div>
  <div class="shop">
    <aside class="sfilters" id="sfilters" aria-label="Фильтры">
      <div class="sf-head"><span>Фильтры</span><button type="button" class="sf-close" aria-label="Закрыть фильтры">×</button></div>
      <form id="ff" method="get" action="/app/shop" class="filters-form">
        ${f.q ? html`<input type="hidden" name="q" value="${f.q}">` : ''}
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
        <span class="found">${total} ${plural(total, 'товар', 'товара', 'товаров')}${outOfStock ? html`<span class="muted"> · нет в наличии: ${outOfStock}</span>` : ''}</span>
        <div class="chips">${chips.map(([k, v, label]) => html`<a class="chip-x" href="${queryWithout(f, k, v)}">${label} <span aria-label="убрать">×</span></a>`)}</div>
        <label class="sort">Сортировка
          <select name="sort" form="ff">${Object.entries(SORTS).filter(([k]) => k !== 'relevance' || f.q).map(([k, v]) => html`<option value="${k}" ${f.sort === k ? 'selected' : ''}>${v}</option>`)}</select>
        </label>
      </div>
      ${list.length ? html`<div class="pgrid" id="pgrid">${cardsHtml(list, cart, earn)}</div>${more ? moreButton(more) : ''}` : html`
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
const stockText = (p) => p.stock == null ? null : p.stock <= 10 ? `Осталось ${p.stock} шт.` : `В наличии ${pts(p.stock)} шт.`;
const kg = (w) => `${String(Number(w)).replace('.', ',')} кг`;

function productPage({ p, facets, related, cart, variants = [], earn }) {
  const imgs = (p.images && p.images.length ? p.images : [p.image]).filter(Boolean);
  const qty = cart.get(p.id) || 0;
  const all = (p.features || []).filter(([n]) => !HIDDEN_FEATURES.includes(n));
  const sections = all.filter(sectionOf).map(f => [sectionOf(f), f[1]]);
  const feats = [...all.filter(f => !sectionOf(f)),
    ...(p.weight ? [['Вес с упаковкой', kg(p.weight)]] : []), ...(p.barcode ? [['Штрихкод', p.barcode]] : [])];
  return html`
  <nav class="crumbs"><a href="/app/shop">Магазин</a>
    ${facets.pet ? html`<span>/</span><a href="/app/shop?pet=${facets.pet}">${PETS[facets.pet]}</a>` : ''}
    ${facets.category ? html`<span>/</span><a href="/app/shop?${facets.pet ? `pet=${facets.pet}&` : ''}category=${facets.category}">${CATEGORIES[facets.category]}</a>` : ''}
  </nav>
  <div class="product ${p.in_stock === false ? 'out' : ''}">
    <div class="gallery">
      <div class="g-main">${pic(imgs[0], title(p), 'g-big')}</div>
      ${imgs.length > 1 ? html`<div class="g-thumbs">${imgs.map((src, i) => html`
        <button type="button" class="${i === 0 ? 'on' : ''}" data-src="${src}" aria-label="Фото ${i + 1}"><img src="${src}" alt="" loading="lazy"></button>`)}</div>` : ''}
    </div>
    <div class="p-info">
      <h1 class="p-title">${title(p)}</h1>
      <div class="p-meta">${p.sku ? html`<span>Артикул ${p.sku}</span>` : ''}</div>
      ${variants.length > 1 ? html`<div class="p-vars"><span>Фасовка</span><div>${variants.map(v => v.id === p.id
        ? html`<b class="var on" aria-current="true">${v.pack || '—'}<small>${rub(v.price)}</small></b>`
        : html`<a class="var ${v.in_stock === false ? 'out' : ''}" href="${productUrl(v)}">${v.pack || '—'}<small>${rub(v.price)}</small></a>`)}</div></div>`
      : p.pack ? html`<div class="p-pack"><span>Фасовка</span><b>${p.pack}</b></div>` : ''}
      <div class="p-buy">
        <div class="p-price">${rub(p.price)}</div>
        ${p.in_stock !== false && stockText(p) ? html`<div class="p-stock ${p.stock <= 10 ? 'low' : ''}">${stockText(p)}</div>` : ''}
        ${buy(p, qty, true)}
        <a href="/app/cart" class="to-cart ${qty ? '' : 'hide'}">Перейти в корзину →</a>
      </div>
      <ul class="p-perks">
        <li>${ICON.gift}<span>${earn ? html`Вернём <b>${pts(Math.floor(p.price * earn.pct / 100))} ${plural(Math.floor(p.price * earn.pct / 100), 'балл', 'балла', 'баллов')}</b> — ${fmtPct(earn.pct)}% ${earn.first ? 'за первый заказ' : html`на вашем уровне «${earn.tier}»`}. <a href="/app/points">Как повысить</a>` : `Вернём ${RULES.firstOrderPercent}% баллами с первого заказа, дальше — по вашему уровню в клубе`}</span></li>
        <li>${ICON.cart}<span>Оплачивайте баллами часть заказа: 1 балл = 1 ₽, доля растёт с уровнем</span></li>
      </ul>
    </div>
  </div>
  <div class="p-details">
    ${p.description ? html`<section class="panel"><h2 class="h3">Описание</h2><div class="p-desc">${descriptionHtml(p.description)}</div></section>` : ''}
    ${sections.map(([t, v]) => html`<section class="panel"><h2 class="h3">${t}</h2><div class="p-desc">${descriptionHtml(v)}</div></section>`)}
    ${feats.length ? html`<section class="panel"><h2 class="h3">Характеристики</h2>
      <dl class="feats">${feats.map(([n, v]) => html`<div><dt>${n}</dt><dd>${v}</dd></div>`)}</dl></section>` : ''}
  </div>
  ${related.length ? html`<h2 class="h2 rel-title">Похожие товары</h2><div class="pgrid four">${related.map(r => card({ ...r, facets: require('./catalog').facetsOf(r) }, cart, earn))}</div>` : ''}`;
}

function cartPage({ items, balance, user, tier }) {
  if (!items.length) {
    return html`<h1 class="h1">Корзина</h1>
    <div class="empty"><b>В корзине пока пусто</b><p>Загляните в магазин — там корм, консервы и лакомства по специальным ценам.</p>
      <a href="/app/shop" class="btn-cta-s">Перейти в магазин</a></div>`;
  }
  const total = items.reduce((s, i) => s + i.qty * i.price, 0);
  const count = items.reduce((s, i) => s + i.qty, 0);
  const maxPts = Math.min(balance, maxRedeem(total, tier));
  return html`<h1 class="h1">Корзина</h1>
  <div class="cart">
    <div class="cart-list panel">
      ${items.map(p => html`<div class="cart-row" data-pid="${p.id}" data-price="${p.price}">
        <a href="${productUrl(p)}" class="c-img">${pic(p.image, title(p))}</a>
        <div class="c-name"><a href="${productUrl(p)}">${title(p)}</a><span class="muted">${p.pack || ''}${p.sku ? ` · Арт. ${p.sku}` : ''}</span>
          <span class="muted">${rub(p.price)} за шт.</span></div>
        ${buy(p, p.qty)}
        <b class="c-sum">${rub(p.qty * p.price)}</b>
        <form method="post" action="/app/cart" class="c-del"><input type="hidden" name="product_id" value="${p.id}"><input type="hidden" name="set" value="1">
          <button name="qty" value="0" class="link" aria-label="Удалить">Удалить</button></form>
      </div>`)}
    </div>
    <form method="post" action="/app/order" class="cart-sum panel form" id="checkout" data-total="${total}" data-balance="${balance}" data-redeem="${tier.max_redeem_pct}">
      <h2 class="h3">Оформление</h2>
      <div class="sum-line"><span>Товары, <span id="itemsCount">${count}</span> шт.</span><b id="itemsTotal">${rub(total)}</b></div>
      <label>Списать баллы <span class="muted">· на балансе ${pts(balance)} · уровень «${tier.name}»: до ${tier.max_redeem_pct}% заказа</span>
        <div class="pts-row"><input type="number" name="points" inputmode="numeric" min="0" max="${maxPts}" value="0" id="pointsInput">
          <button type="button" class="btn small ghost ${maxPts ? '' : 'hide'}" id="allPts">Все <span>${pts(maxPts)}</span></button></div></label>
      <div class="sum-line total"><span>К оплате</span><b id="pay">${rub(total)}</b></div>
      <label>Адрес доставки*<textarea name="address" required rows="2" autocomplete="street-address" placeholder="${user.city ? user.city + ', ' : ''}улица, дом">${user.address || ''}</textarea></label>
      <label>Комментарий<textarea name="comment" rows="2" placeholder="Удобное время, наборы «Мой малыш» и т. п."></textarea></label>
      <button class="btn-cta">Оформить заказ</button>
      <p class="muted small">Менеджер подтвердит состав, доставку и сумму. Баллы резервируются сразу и вернутся, если заказ отменят.
        После доставки начислим ${fmtPct(tier.order_pct)}% баллами по вашему уровню (первый заказ — не меньше ${RULES.firstOrderPercent}%).</p>
    </form>
  </div>`;
}

function ordersPage({ orders }) {
  return html`<div class="page-head"><h1 class="h1">Мои заказы</h1><a href="/app/shop" class="btn-cta">В магазин <span aria-hidden="true">→</span></a></div>
  ${orders.length ? html`<div class="scroll"><table class="t cards"><tr><th>№</th><th>Дата</th><th>Состав</th><th class="r">Сумма</th><th class="r">Баллами</th><th>Статус</th></tr>
  ${orders.map(o => html`<tr><td data-label="Заказ"><b>№ ${o.id}</b></td><td data-label="Дата">${date(o.created_at)}</td>
    <td class="c-main">${o.items.map(i => html`${i.name} × ${i.qty}<br>`)}${o.manager_note ? html`<span class="muted">${o.manager_note}</span>` : ''}</td>
    <td class="r" data-label="Сумма">${rub(o.total)}</td><td class="r" data-label="Баллами">${pts(o.points_used)}</td><td data-label="Статус">${badge(o.status, ORDER_STATUS)}</td></tr>`)}
  </table></div>` : html`<div class="empty"><b>Заказов пока нет</b><p>Соберите первый заказ в магазине.</p><a href="/app/shop" class="btn-cta-s">Перейти в магазин</a></div>`}`;
}

function notFound() {
  return html`<div class="empty"><b>Товар не найден</b><p>Возможно, его сняли с продажи.</p><a href="/app/shop" class="btn-cta-s">В магазин</a></div>`;
}

module.exports = { shopPage, productPage, cartPage, ordersPage, notFound, queryWithout, cardsHtml, moreButton };
