const {html,rub}=require('../html');
const money=n=>rub(n/100);

function lockedItems(number) {
  return html`<section class="panel pay-items" id="pay-items">
    <form method="post" action="/p/${number}/items" autocomplete="off">
      <h2><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v2"/>
      </svg>Состав заказа</h2>
      <label for="pay-digits">Введите последние 4 цифры телефона покупателя</label>
      <div class="pay-unlock">
        <input id="pay-digits" name="digits" type="text" inputmode="numeric" pattern="[0-9]{4}"
          maxlength="4" placeholder="••••" required autocomplete="off" aria-describedby="pay-notice">
        <button type="submit">Показать</button>
      </div>
      <p id="pay-notice" role="alert"></p>
    </form>
    <div data-pay-list hidden></div>
  </section><script src="/paymentItems.js?v=2" defer></script>`;
}

function item(i, firstPhoto) {
  const name=String(i.name || 'Товар');
  const pack=name.match(/\s*\((\d+(?:[.,]\d+)?\s*(?:кг|г|мл|л|шт\.?))\)$/i);
  const label=pack ? name.slice(0,pack.index) : name;
  const split=label.indexOf(' — ');
  const brand=split>0 ? label.slice(0,split) : '';
  return html`<li>
    <div class="pay-visual">
      <div class="pay-thumb">
        <svg aria-hidden="true" width="30" height="30" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
          <path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5v4"/>
        </svg>
        ${i.image && html`<img alt="" src="${i.image}" width="80" height="80" loading="${firstPhoto ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer">`}
      </div>
      ${pack && html`<span>${pack[1]}</span>`}
    </div>
    <div class="pay-description">
      ${(brand || i.sku) && html`<div class="pay-meta">${brand && html`<b>${brand}</b>`}
        ${i.sku && html`<span>Арт. ${i.sku}</span>`}</div>`}
      <div>${brand ? label.slice(split+3) : label}</div>
      ${i.gifts>0 ? html`<small>В подарок · ${i.gifts} шт.</small>` :
        i.offer && html`<small>С учётом акции</small>`}
    </div>
    <div class="pay-line"><span>${i.qty} шт.${i.total>0 && i.total%i.qty===0 &&
      html` × ${money(i.total/i.qty)}`}</span><strong>${money(i.total)}</strong></div>
  </li>`;
}

function itemList({items,delivery,points,total}) {
  const firstPhoto=items.findIndex(i=>i.image);
  return html`<div data-pay-result>
    <div class="pay-list-head"><h2 tabindex="-1">Состав заказа</h2>
      <button type="button" data-pay-hide hidden>Скрыть <svg aria-hidden="true" width="16" height="16"
        viewBox="0 0 16 16" fill="none"><path d="m3 10 5-5 5 5" stroke="currentColor" stroke-width="2"
        stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    </div>
    <ul>${items.map((i,index)=>item(i,index===firstPhoto))}</ul>
    <dl class="pay-amounts">
      ${delivery>0 && html`<div><dt>Доставка</dt><dd>${money(delivery)}</dd></div>`}
      ${points>0 && html`<div><dt>Списано баллами</dt><dd>−${money(points)}</dd></div>`}
      <div><dt>Итого за заказ</dt><dd>${money(total)}</dd></div>
    </dl>
  </div>`;
}

module.exports={lockedItems,itemList};
