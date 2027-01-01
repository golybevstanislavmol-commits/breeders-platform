'use strict';

const {html,frame,icon,tokenField}=require('./view').helpers;
const {quantity,productCount}=require('./catalogView');

// Keep the initial model limited to fields the editor actually displays.
// The React root consumes these escaped records once, before rendering.
function item({key,label,count,valuesCount,example,canFilter,canDetail,enabled,detail,highlight}){
  const summary=productCount(count)+' · '+quantity(valuesCount,'значение','значения','значений');
  const model={label,summary,example,canFilter,canDetail,enabled,detail,highlight};
  return html`<template data-key="${key}" data-row="${JSON.stringify(model)}"></template>`;
}

function page({token,nonce,rows,revision,saved,error}){
  const title='Фильтры и характеристики';
  return frame(title,html`<section class="fa-admin">
    <h1>${title}</h1>
    <p>Выберите, где показывать характеристики. Снимите обе галочки, чтобы скрыть характеристику везде.</p>
    ${rows.some(row=>row.kind==='dept')&&html`<p>Категории и характеристики взяты из XML. Покупатель видит только значения из выбранного раздела.</p>`}
    <p>Выделенные фильтры сразу открыты. В карточке выделенные характеристики отмечены цветом.</p>
    <p>Меняйте порядок стрелками или укажите номер позиции.</p>
    ${error?html`<p role="alert">${error}</p>`:saved&&html`<p role="status" class="fa-success">${icon('circle-check',19)} Настройки каталога сохранены</p>`}
    ${rows.length?html`<form id="fa-form" action="/admin/catalog-filters" method="post" autocomplete="off">
      ${tokenField(token)}
      <input type="hidden" name="revision" value="${revision}">
      <noscript><p role="alert">Включите JavaScript для изменения настроек.</p></noscript>
      <svg width="0" height="0" aria-hidden="true" hidden><defs>
        <g id="fa-arrow">${icon('chevron-right',19)}</g>
        <g id="fa-search">${icon('search',18)}</g>
        <g id="fa-reset">${icon('rotate-ccw',17)}</g>
      </defs></svg>
      <fieldset disabled>${rows.map(item)}</fieldset>
    </form>`:html`<p>В каталоге пока нет характеристик.</p>`}
  </section>`,token,false,'admin',0,'account',rows.length?require('./uiAssets').scripts('/filterAdminClient.js',nonce):null);
}
module.exports={page};
