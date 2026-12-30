'use strict';
const roles=require('./roles');
const {html,frame,icon,tokenField}=require('./view').helpers;
const icons={manager:'user-round',lead:'users',breeder:'house',owner:'paw-print',applicant:'file-text'};

function choices(token,findClient){
  return html`<form class="ll-preview-roles" method="post" action="/preview">
    ${tokenField(token)}<input type="hidden" name="action" value="start">
    ${Object.entries(icons).map(([role,shape])=>html`
      <button name="role" value="${role}">${icon(shape,18)}${roles.title(role)}</button>`)}
    ${findClient&&html`<a href="/preview">${icon('search',18)}Найти клиента</a>`}
  </form>`;
}

function shortcut(token){
  return html`<section class="ll-preview-choice">
    <div class="heading"><h2>Посмотреть как</h2><small>Только просмотр</small></div>
    ${choices(token,true)}
  </section>`;
}

function masked(phone){
  const digits=String(phone||'').replace(/\D/g,'');
  return digits.length===11?'+'+digits[0]+' '+digits.slice(1,4)+' •••-••-'+digits.slice(-2):'';
}

function customer({subject,name,phone,city,role,count,guest},token){
  const info=[guest&&'Гостевая карточка',masked(phone),city,'Заказов · '+count].filter(Boolean);
  return html`<li class="ll-preview-customer">
    <b>${name||'Клиент'}</b>
    <small>${info.join(' · ')}</small>
    <form method="post" action="/preview">
      ${tokenField(token)}<input type="hidden" name="action" value="start">
      <input type="hidden" name="subject" value="${subject}">
      ${roles.shopper(role)?html`
        <span>${roles.title(role)}</span>
        <button class="quiet" name="role" value="${role}">Открыть кабинет ${icon('chevron-right',16)}</button>`:
        html`<small>По заказам нельзя определить роль. Выберите вид кабинета.</small>
          <button class="quiet" name="role" value="breeder">Как заводчик</button>
          <button class="quiet" name="role" value="owner">Как владелец</button>`}
    </form>
  </li>`;
}

function page({token,q='',results,error,role='admin'}){
  return frame('Посмотреть как',html`<div class="ll-dash">
    <a href="/account">← Мой кабинет</a>
    <h1>Посмотреть как</h1>
    <p>Откройте кабинет клиента или выберите роль. В режиме просмотра изменения не сохраняются.</p>
    <form class="ll-preview-search" method="post" action="/preview" role="search" autocomplete="off">
      ${tokenField(token)}<input type="hidden" name="action" value="search">
      <label for="ll-preview-q">Имя, телефон или № заказа</label>
      <input id="ll-preview-q" name="q" value="${q}" type="search" maxlength="120" placeholder="Например, № 100" required>
      <button>Найти</button>
    </form>
    ${error&&html`<p role="alert">${error}</p>`}
    ${results&&!error&&(results.length?html`<ul aria-label="Найденные клиенты">${results.map(c=>customer(c,token))}</ul>`:
      html`<p class="ll-hint" role="status">В истории заказов совпадений нет. Проверьте имя, телефон или номер заказа.</p>`)}
    <section class="ll-preview-choice"><h2>Кабинеты по ролям</h2>${choices(token,false)}</section>
  </div>`,token,false,role);
}

function banner({token,role,name}){
  const label=[name,roles.title(role)].filter(Boolean).join(' · ');
  return html`<aside class="ll-preview-bar" aria-label="Режим просмотра"><div>
    <div><b>Только просмотр</b><span title="${label}">${label}</span></div>
    <a href="/preview" aria-label="Сменить роль или клиента">Сменить</a>
    <form method="post" action="/preview">${tokenField(token)}
      <button name="action" value="exit" aria-label="Вернуться в кабинет администратора">${icon('arrow-left',16)}К админу</button>
    </form>
  </div></aside>`;
}

module.exports={page,banner,shortcut};
