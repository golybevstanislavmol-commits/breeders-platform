'use strict';
const { html } = require('./html');
const { SORTS } = require('./catalog');

function productPicker({v2=false,draft=false}={}) {
  return html`<button type="button" id="df-picker-open" class="df-link" ${v2&&html`hidden`} aria-controls="df-picker" aria-haspopup="dialog">
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5 5"/>
    </svg>Подобрать товары
  </button>
  <dialog id="df-picker" aria-labelledby="df-picker-title">
    <header class="df-row">
      <h2 id="df-picker-title">Подбор товаров</h2>
      <button type="button" id="df-picker-close" class="df-close" aria-label="Закрыть подбор товаров">×</button>
    </header>
    <div class="df-find-product">
      <input id="df-product" type="search" placeholder="${v2?'Название или артикул':'Название, артикул, штрихкод'}" aria-label="Поиск товара"
        aria-controls="df-products" enterkeyhint="search" maxlength="100" autofocus>
    </div>
    <div class="df-tools">
      <button type="button" id="df-filters-open" aria-controls="df-filters" aria-haspopup="dialog">
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path d="M2 6h3m4 0h9M2 14h9m4 0h3"/><circle cx="7" cy="6" r="2"/><circle cx="13" cy="14" r="2"/>
        </svg>Фильтры<b id="df-filters-count" hidden></b>
      </button>
      <select id="df-sort" aria-label="Сортировка товаров">
        ${Object.entries(SORTS).filter(([key])=>!draft||!['cheap','expensive'].includes(key)).map(([value,label])=>html`<option value="${value}" ${value==='popular'?'selected':''}>${label}</option>`)}
      </select>
      <label class="df-check" id="df-available-wrap" hidden><input type="checkbox" id="df-available"><span></span></label>
    </div>
    <div id="df-chips" aria-label="Выбранные фильтры"></div>
    <div class="df-results" id="df-products" role="group" aria-label="Результаты поиска товаров"></div>
    <footer class="df-row">
      <div role="status" aria-atomic="true"><small id="df-picker-count"></small><strong id="df-picker-cost"></strong>
        <small id="df-picker-offer" hidden></small></div>
      <button type="button" id="df-picker-done" class="btn">К заказу</button>
    </footer>
  </dialog>`;
}

// У фильтров своя форма. Выбор товара не изменяет поля заказа или его черновик.
function productFilters({draft=false}={}) {
  return html`<dialog id="df-filters" aria-labelledby="df-filters-title">
    <form class="df-filter-panel" autocomplete="off">
      <header><h2 id="df-filters-title">Фильтры</h2>
        <button type="button" class="df-close" aria-label="Закрыть фильтры" autofocus>×</button></header>
      <div class="df-filter-context"></div>
      <div class="df-filter-body">
        <p role="status" class="df-filter-note"></p>
        <div class="df-filter-groups"></div>
        <fieldset class="df-filter-range" ${draft&&'hidden disabled'}><legend>${!draft&&'Цена, ₽'}</legend>
          <input name="pmin" type="number" min="0" max="9999999" inputmode="numeric" placeholder="От" aria-label="Цена от">
          <input name="pmax" type="number" min="0" max="9999999" inputmode="numeric" placeholder="До" aria-label="Цена до">
        </fieldset>
      </div>
      <footer><button class="btn ghost" type="button" id="df-filters-reset">Сбросить</button>
        <button class="btn" id="df-filters-apply" type="submit" aria-live="polite">Показать</button></footer>
    </form>
  </dialog>`;
}

module.exports = { productPicker, productFilters };
