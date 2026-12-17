const { html, rub } = require('../html');
const { keyCounts, text } = require('./products');

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
const fmt = value => Number.isFinite(value) ? number.format(value) : '—';
const key = 'Номенклатура_Key';
function dictionary(rows, extras, field) {
  const names = new Map(rows.filter(r => !r.IsFolder).map(r => [r.Ref_Key, r.Description || r.Ref_Key]));
  for (const r of extras) if (!names.has(r[field])) names.set(r[field], r[field]);
  return [...names].sort((a,b) => a[1].localeCompare(b[1], 'ru'));
}
function sum(rows, field) {
  if (!rows.length || rows.some(r => !text(r[field]) || !Number.isFinite(+r[field]))) return null;
  return rows.reduce((v,r) => v + Number(r[field]), 0);
}
function balances(stock, reserve, id) {
  const a = stock.filter(r => r.Склад_Key === id);
  const b = reserve.filter(r => r.Склад_Key === id);
  return [sum(a,'ВНаличииBalance'), sum(b,'ВРезервеBalance'), sum(a,'КОтгрузкеBalance'), sum(b,'КОтгрузкеBalance')];
}
function period(row) {
  // Даты OData без смещения трактуем как московское время базы.
  return Date.parse(row.Period + (/Z$|[+-]\d\d:\d\d$/.test(row.Period) ? '' : '+03:00'));
}
function priceCell(rows, at) {
  if (!rows.length) return '—';
  const sorted = rows.slice().sort((a,b) => period(b)-period(a));
  const latest = sorted.find(r => period(r) <= at);
  const values = latest ? [...new Set(sorted.filter(r => period(r) === period(latest)).map(r => text(r.Цена)))] : [];
  return html`<details><summary>${values.length === 1 && values[0] ? fmt(+values[0]) : values.length ? 'Проверить' : '—'}</summary>
    ${sorted.map(r => html`<div>${String(r.Period).replace('T',' ')} · ${text(r.Цена)}</div>`)}</details>`;
}

function table(report, audit, products, query) {
  const title = html`<h1>KLATZ! · Сверка с 1С</h1><p><a href="/admin/onec/klatz">← Карточки 1С и CSV</a></p>`;
  if (!report || !audit) return html`${title}<p>Нет выгрузки для сверки.</p>`;
  const { items } = report;
  const stock = audit.AccumulationRegister_ТоварыНаСкладах?.data;
  const reserve = audit.AccumulationRegister_ТоварыКОтгрузке?.data;
  const prices = audit.InformationRegister_ЦеныНоменклатуры25?.data;
  const types = audit.Catalog_ВидыЦен?.data, stores = audit.Catalog_Склады?.data;
  if (![stock,reserve,prices,types,stores].every(Array.isArray))
    return html`${title}<p>Выгрузка неполная. Для сверки нужны оба регистра остатков, цены и справочники.</p>`;
  const warehouses = dictionary(stores, [...stock,...reserve], 'Склад_Key');
  const kinds = dictionary(types, prices, 'ВидЦены_Key');
  const codes = keyCounts(items.map(p => p.Артикул));
  const q = typeof query.q === 'string' ? query.q.trim().slice(0,100) : '';
  const store = warehouses.find(([id]) => id === query.store);
  const scope = query.scope;
  const at = Date.parse(audit.at);
  const rows = [];
  for (const p of items) {
    const sku = text(p.Артикул);
    const matches = sku ? products.filter(v => text(v.sku) === sku) : [];
    const conflict = codes.get(sku)>1 || matches.length>1;
    const site = !conflict && matches[0];
    const review = p.review || conflict || !sku;
    const byId = r => r[key] === p.Ref_Key;
    const a = stock.filter(byId), b = reserve.filter(byId), amounts = prices.filter(byId);
    const lines = (store ? [store] : warehouses).map(([id,name]) => [name, balances(a,b,id)])
      .filter(([,values]) => store || values.some(v => v != null));
    if (q && ![sku,p.Description,p.Code,p.НаименованиеПолное,site?.name].some(s => s?.toLowerCase().includes(q.toLowerCase()))) continue;
    if ((scope==='review' && !review) || (scope==='site' && !site) ||
      (scope==='new' && (site || review)) || (scope==='reserve' && !lines.some(([,v])=>v[1]>0)) ||
      (scope==='stock' && !lines.some(([,v])=>v[0]>0))) continue;
    rows.push(html`<article class="kt-row">
      <div><small>Номенклатура 1С</small><strong>${p.Description || p.НаименованиеПолное}</strong>
        <p>Артикул <b>${sku || '—'}</b> · Код ${p.Code || '—'}</p>
        ${+p.ВесЗнаменатель>0 && +p.ВесЧислитель>0 ? html`<p>Вес в единицах 1С · ${fmt(p.ВесЧислитель / p.ВесЗнаменатель)}</p>` : ''}
        ${review ? html`<span class="minus">${p.review || 'Проверить артикул'}</span>` : ''}
        <small>Активная карточка сайта</small>
        ${site ? html`<a href="/app/product/${site.id}">${/^https:\/\/|^\/(?!\/)/.test(site.image) ? html`<img loading="lazy" referrerpolicy="no-referrer" src="${site.image}" alt="">` : ''}
          ${site.name} ${site.pack} · ${rub(site.price)}</a>` : conflict ? 'Неоднозначный артикул' : sku ? 'Нет совпадения' : 'Нет артикула'}
      </div>
      <div><small>Виды цен 1С</small>${kinds.map(([id,name]) => html`<div class="kt-price"><span>${name}</span>
        <b>${priceCell(amounts.filter(r=>r.ВидЦены_Key===id),at)}</b></div>`)}</div>
      <div><small>По складам</small>${!lines.length ? 'Нет записей' : html`<table><thead><tr>
        <th>Склад</th><th>Наличие</th><th>Резерв</th><th>Отгр. 1</th><th>Отгр. 2</th></tr></thead>
        <tbody>${lines.map(([name,values]) => html`<tr><th scope="row">${name}</th>
          ${values.map((v,i)=>html`<td class="${i===1 && v>0 ? 'minus' : ''}">${fmt(v)}</td>`)}</tr>`)}</tbody></table>`}</div>
    </article>`);
  }
  return html`${title}<div class="kt">
    <section class="panel"><b>Снимок 1С · ${new Date(at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</b>
      <p>Сопоставление по уникальному артикулу. Показаны последние цены на дату снимка в единицах 1С. Нажмите на цену для истории. Даты без часового пояса считаются московскими.</p>
      <p>Отгр. 1 — к отгрузке по регистру «Товары на складах». Отгр. 2 — по «Товарам к отгрузке». Прочерк означает отсутствие данных. Без фильтра видны склады с записями.</p>
      <form method="get"><input name="q" type="search" aria-label="Поиск" placeholder="Товар, артикул или код" value="${q}" maxlength="100">
      <select aria-label="Склад" name="store"><option value="">Все склады</option>
      ${warehouses.map(([id,name])=>html`<option value="${id}" ${store?.[0]===id?'selected':''}>${name}</option>`)}</select>
      <select aria-label="Отбор" name="scope">${[['','Все позиции'],['site','Совпал артикул'],['new','Без совпадения'],['review','Проверить'],['stock','Есть остаток'],['reserve','Есть резерв']]
        .map(([id,name])=>html`<option value="${id}" ${scope===id?'selected':''}>${name}</option>`)}</select>
      <button class="btn small">Показать</button><a href="/admin/onec/klatz/table">Сбросить</a></form>
      <b>Показано ${rows.length} из ${items.length} · Видов цен ${kinds.length} · Складов ${warehouses.length}</b>
    </section>${rows}</div>`;
}
async function load(db) {
  const { rows } = await db.query("SELECT key,value FROM settings WHERE key IN ('onec_klatz','klatz_audit')");
  const data = Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)]));
  const products = await db.query('SELECT id, sku, name, pack, price, image FROM products WHERE active');
  return [data.onec_klatz, data.klatz_audit, products.rows];
}

// Однократная проверка отрисовки на сохранённой выгрузке. Только счётчики.
async function verify(db) {
  if (process.env.ONEC_KLATZ_TABLE !== 'check') return;
  const args = await load(db);
  const output = String(table(...args, {}));
  console.log('klatz-table-check', JSON.stringify({
    items: output.split('class="kt-row"').length-1,
    prices: output.split('class="kt-price"').length-1,
    periods: output.split('<summary>').length-1,
    stockRows: output.split('scope="row"').length-1,
    cards: output.split('/app/product/').length-1,
    invalidDates: args[1].InformationRegister_ЦеныНоменклатуры25.data.filter(r=>!Number.isFinite(period(r))).length,
  }));
}
module.exports = { table, balances, priceCell, load, verify };
