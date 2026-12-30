'use strict';

const {html,frame,icon,tokenField}=require('./view').helpers;
const units=new Intl.NumberFormat('ru-RU');
const plural=new Intl.PluralRules('ru');
const quantity=(n,one,few,many)=>units.format(n)+' '+({one,few}[plural.select(n)]||many);
const switches=[['enabled','В фильтрах','canFilter'],['detail','В карточке','canDetail'],['highlight','Выделить']];

function item(row,index,rows){
  const {key,label,count,valuesCount,example}=row;
  return html`<li data-key="${key}" class="fa-row">
    <div class="fa-about">
      <h2>${label}</h2>
      <small>${quantity(count,'товар','товара','товаров')} · ${quantity(valuesCount,'значение','значения','значений')}</small>
      ${example&&html`<p>${example}</p>`}
    </div>
    <div class="fa-order">
      <span>Порядок</span>
      <button type="button" class="quiet" data-move="-1" aria-label="Поднять · ${label}" title="Поднять" ${index===0&&'disabled'}>${icon('chevron-right',19)}</button>
      <input type="number" inputmode="numeric" min="1" max="${rows.length}" value="${index+1}" aria-label="Позиция · ${label}" title="Введите номер позиции">
      <button type="button" class="quiet" data-move="1" aria-label="Опустить · ${label}" title="Опустить" ${index+1===rows.length&&'disabled'}>${icon('chevron-right',19)}</button>
    </div>
    <div class="fa-switches">
      ${switches.map(([field,name,allowed='canHighlight'])=>html`<label title="${row[allowed]===false?'Недоступно для этой характеристики':name}">
        <input type="checkbox" data-field="${field}" aria-label="${name} · ${label}" ${row[field]&&'checked'} ${row[allowed]===false&&'disabled'}>
        <span>${name}</span>
      </label>`)}
    </div>
  </li>`;
}

function page({token,nonce,rows,revision,saved,error}){
  const title='Фильтры и характеристики';
  return frame(title,html`<section class="fa-admin">
    <a class="fa-back" href="/account">${icon('arrow-left',16)} Кабинет</a>
    <h1>${title}</h1>
    <p>Выберите, где показывать характеристики. Снимите обе галочки, чтобы скрыть характеристику везде.</p>
    ${rows.some(row=>row.label==='Категория')&&html`<p>Набор фильтров зависит от категории товара. Выделенный фильтр виден во всех категориях, где есть подходящие значения.</p>`}
    <p>Выделенные фильтры сразу открыты. В карточке выделенные характеристики отмечены цветом.</p>
    <p>Меняйте порядок стрелками или укажите номер позиции.</p>
    ${error?html`<p role="alert">${error}</p>`:saved&&html`<p role="status" class="fa-success">${icon('circle-check',19)} Настройки каталога сохранены</p>`}
    ${rows.length?html`<form id="fa-form" action="/admin/catalog-filters" method="post" autocomplete="off">
      ${tokenField(token)}
      <input type="hidden" name="revision" value="${revision}">
      <input type="hidden" name="rows">
      <noscript><p role="alert">Включите JavaScript для изменения настроек.</p></noscript>
      <fieldset disabled>
        <div class="fa-tools">
          <label>${icon('search',18)}<input type="search" placeholder="Найти характеристику" aria-label="Найти характеристику"></label>
          <select aria-label="Показать характеристики">
            <option value="all">Все</option><option value="enabled">В фильтрах</option><option value="detail">В карточке</option>
            <option value="highlight">Выделенные</option><option value="hidden">Скрытые везде</option>
          </select>
        </div>
        <div class="fa-heading" aria-hidden="true">
          <span>Характеристика</span><span>Порядок</span>
          <div>${switches.map(([,name])=>html`<span>${name}</span>`)}</div>
        </div>
        <ul>${rows.map(item)}</ul>
        <p class="fa-empty" hidden>Нет подходящих характеристик. <button class="quiet" type="button" data-all>Показать все</button></p>
        <div class="fa-actions">
          <button class="quiet" type="submit" name="action" value="reset">${icon('rotate-ccw',17)} Вернуть исходные</button>
          <span role="status" aria-live="polite"></span>
          <button type="submit" name="action" value="save" disabled>Сохранить</button>
        </div>
      </fieldset>
    </form>`:html`<p>В каталоге пока нет характеристик.</p>`}
  </section>`,token,false,'admin',0,'account',html`<script defer src="/filterAdminClient.js" nonce="${nonce}"></script>`);
}
module.exports={page};
