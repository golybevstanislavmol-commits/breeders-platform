const { html, rub } = require('./html');
const utPayment = require('./utPaymentView');
const { ORDER_STATUS } = require('./views');
const { amount,unknownFee } = require('./deskView');
const warehouse = require('./warehouseLabel');
const products = require('./orderProducts');
const lineView = require('./orderLineView');

const base = '/manager/orders/archive';
const roles = {primary:'Основной',additional:'Дополнительный',delivery:'Получатель',service:'Служебный',separate:'Другой клиент'};
function money(value,currency) {
  if (value==null || value==='') return '—';
  return /руб|rub/i.test(currency) ? rub(value) : Number(value).toLocaleString('ru-RU')+' '+currency;
}

function lines(o,links) {
  const price = n => money(n,o.currency);
  return html`<section class="ds-box ds-pane ds-archive-lines">
    <h2>Состав заказа · ${o.items.length}</h2>
    ${o.items.map(i=>html`<div class="ds-item">
      <div class="ds-pair">
        <div>${products.title(i,links.get(i))}
          <small>${[i.sku && 'Арт. '+i.sku,i.code && 'Код '+i.code,warehouse(i.warehouse)].filter(Boolean).join(' · ')}</small>
        </div>
        <div>${i.cancelled && html`<span class="ds-warn">Отменено</span> `}<b>${price(i.amount)}</b></div>
      </div>
      <small>Количество · ${i.qty??'—'}${i.pack!=null && ' · Упаковок '+i.pack} · Цена ${price(i.price)}</small>
      ${!i.cancelled && i.supplyMode && lineView.badges([{mode:i.supplyMode,packs:i.pack}])}
      ${i.vatTotal!=null && html`<small>Сумма с НДС · ${price(i.vatTotal)}</small>`}
      ${(Number(i.manual)||Number(i.auto)) ? html`<small>Скидка вручную · ${price(i.manual||0)} · Автоматическая · ${price(i.auto||0)}</small>` : ''}
    </div>`)}
    <div class="ds-pair ds-total">Сумма документа <b>${price(o.total)}</b></div>
  </section>`;
}

function detail(o,links) {
  const d=o.data;
  const fields=[['Адрес доставки',d.address],['Условия доставки',d.delivery],['Комментарий',d.note],['Дополнительно',d.extra]];
  return html`<div class="ds-grid">
    <section class="ds-box ds-summary">
      <div><h1>Заказ 1С № ${o.num}</h1><small>${o.stamp} МСК · Только просмотр</small></div>
      <div>${[o.status,o.posted?'Проведён':'Не проведён'].filter(Boolean).join(' · ')}
        ${d.warehouse && html`<small>Склад · ${warehouse(d.warehouse)}</small>`}</div>
      ${utPayment.render(o,{archive:true,detail:true})}
      <div><h2>${o.name||d.name||'Контакты заказа'}</h2>
        ${d.name && o.name && d.name!==o.name && html`<p>В заказе · ${d.name}</p>`}
        ${[...new Set([o.kennel,d.kennel].filter(Boolean))].map(k=>html`<p>${k}</p>`)}
      </div>
      ${o.stopped && html`<b class="ds-warn">Не связываться</b>`}
      <div>${o.phones.length ? o.phones.map(phone=>{
        const role=roles[o.roles?.[phone]] || (d.service?.includes(phone)?'Служебный':'');
        return html`<p>${phone}${role && ' · '+role}</p>`;
      }) : 'В документе нет телефонов'}</div>
      ${fields.filter(([,v])=>v).map(([label,v])=>html`<div><b>${label}</b><p>${v}</p></div>`)}
    </section>
    ${lines(o,links)}
  </div>`;
}

function href(q,page=1,shop=false,id) {
  const params=new URLSearchParams();
  if (shop && !id) params.set('source','shop');
  if (q) params.set('q',q);
  if (page>1) params.set('page',page);
  return base+(id?'/'+(shop?'s':'')+id:'')+(params.size?'?'+params:'');
}

function index({rows,q,page,more,shop}) {
  return html`<div class="ds-head"><h1>Архив заказов</h1></div>
    <nav class="ds-filters ds-team" aria-label="Источник заказов">
      <a href="${href(q)}" aria-current="${shop?'false':'page'}">1С</a>
      <a href="${href(q,1,true)}" aria-current="${shop?'page':'false'}">Магазин</a>
    </nav>
    <form class="ds-search ds-archive-search" method="get" action="${base}" autocomplete="off">
      ${shop&&html`<input type="hidden" name="source" value="shop">`}
      <input type="search" name="q" value="${q}" maxlength="100" placeholder="Номер, имя, телефон или адрес" aria-label="Поиск в архиве">
      <button class="ds-btn">Найти</button>
      ${q && html`<a href="${href('',1,shop)}">Сбросить</a>`}
    </form>
    ${rows.length ? html`<section class="ds-orders">
      <div class="ds-line ds-labels"><span>Заказ · МСК</span><span>Покупатель</span><span>${shop?'Документ 1С':'Склад'}</span><span>Статус</span><span>Сумма</span></div>
      ${rows.map(o=>html`<a class="ds-line ds-row" id="archive-${o.id}" href="${href(q,page,shop,o.id)}">
        <div><b>№ ${o.num} →</b><small>${o.stamp}</small></div>
        <div class="ds-person"><b>${o.name||o.kennel||'Имя не указано'}</b>
          ${o.stopped && html`<small class="ds-warn">Не связываться</small>`}
          ${[...new Set([...o.phones,o.details?.buyer?.phone,o.details?.phone].filter(Boolean))].map(n=>html`<small>${n}</small>`)}
        </div>
        <div class="ds-delivery">${shop ? o.remote_number&&'1С № '+o.remote_number : warehouse(o.warehouse)}</div>
        <div class="ds-badge">${shop ? ORDER_STATUS[o.status] : o.status}${!shop && html`<small>${o.posted?'Проведён':'Не проведён'}</small>`}
          ${utPayment.render(o,{archive:!shop})}</div>
        <div class="ds-price"><b>${shop ? amount(o) : money(o.total,o.currency)}</b>
          ${shop && unknownFee(o) && html`<small>Без доставки</small>`}</div>
      </a>`)}
    </section>`:html`<div class="ds-box ds-empty">Заказов в этой выборке нет</div>`}
    ${(page>1||more) && html`<nav class="ds-pages">
      ${page>1 && html`<a href="${href(q,page-1,shop)}">← Новее</a>`}
      <span>Страница ${page}</span>
      ${more && html`<a href="${href(q,page+1,shop)}">Старше →</a>`}
    </nav>`}`;
}
module.exports={base,href,index,detail};
