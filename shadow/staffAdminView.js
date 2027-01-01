'use strict';
const {html,frame,time,phoneMask,tokenField,icon}=require('./view').helpers;
const {roles,active}=require('./staffRecords');
const {normalize}=require('../src/onec/managerLinks');
const base='/admin/staff';
const entry=u=>base+'/'+u.id;
const credential=u=>u.staff_login||u.phone;
const linked=u=>u.label||u.manager_ref;
const choice=(values,selected)=>Object.entries(values).map(([k,v])=>
  html`<option value="${k}" ${selected===k&&'selected'}>${v}</option>`);
const roleField=selected=>html`<label>Роль<select name="role" required>
  ${choice({manager:roles.manager,lead_manager:roles.lead_manager},selected)}</select></label>`;
const passwords=html`<div class="sa-fields">
  <label>Новый пароль<input name="password" type="password" minlength="8" maxlength="72" required autocomplete="new-password"></label>
  <label>Повторите пароль<input name="repeat" type="password" minlength="8" maxlength="72" required autocomplete="new-password"></label>
  </div><small>Минимум 8 символов. Передайте пароль сотруднику лично.</small>`;
function state(u){
  if(!active(u.role))return html`<span class="sa-badge">Отключён</span>`;
  if(!u.has_password)return html`<span class="sa-badge sa-warn">Нужен пароль</span>`;
  return u.manager_ref?html`<span class="sa-badge sa-on">Активен</span>`:html`<span class="sa-badge sa-warn">Нет привязки</span>`;
}
function list({rows,filter,q,issues}){
  const options={all:'Все сотрудники',...roles,unbound:'Без привязки 1С'};
  const key=Object.hasOwn(options,filter)?filter:'all';
  const words=normalize(q).split(' '),digits=q.replace(/\D/g,'');
  const found=rows.filter(u=>key==='all'||u.role===key||key==='unbound'&&active(u.role)&&!u.manager_ref)
    .filter(u=>words.every(w=>normalize([u.name,credential(u),linked(u)].join(' ')).includes(w))||
      digits.length>=3&&u.phone?.includes(digits.replace(/^8(?=\d{10}$)/,'7')));
  return html`<a href="/account">← Кабинет</a>
    <div class="heading"><h1>Сотрудники</h1><a class="sa-add" href="${base}/new">${icon('plus',19)} Добавить сотрудника</a></div>
    <form class="sa-search" method="get" action="${base}">
      <input type="search" name="q" value="${q}" placeholder="Имя, логин, телефон или имя в 1С" aria-label="Поиск сотрудников" maxlength="90">
      <select aria-label="Роль и доступ" name="role">${choice(options,key)}</select>
      <button>Найти</button>${(q||key!=='all')&&html`<a href="${base}">Сбросить</a>`}
    </form>
    ${issues?.length>0&&html`<details class="panel"><summary>Замечания при переносе · ${issues.length}</summary>
      ${issues.map(item=>{
        const u=rows.find(r=>r.id===item.employee);
        return html`<p>${u?html`<a href="${entry(u)}">${u.name}</a>`:'Сотрудник № '+item.employee} · ${item.note}</p>`;
      })}</details>`}
    <section class="panel sa-roster" aria-label="Список сотрудников">
    ${!found.length&&html`<p>Сотрудники не найдены.</p>`}
    ${found.map(u=>html`<a class="sa-row" href="${entry(u)}">
      <span><strong>${u.name}</strong><small>${credential(u)}</small></span>
      <span>${roles[u.role]}</span>
      <span><small>Пользователь 1С</small>${linked(u)||'—'}</span>
      ${state(u)}${icon('chevron-right',18)}
    </a>`)}
    </section>`;
}
function form(ctx,action,body,cls=''){
  const {u,token}=ctx;
  return html`<form class="${cls}" method="post" action="${u?entry(u):base+'/new'}" autocomplete="off">
    ${tokenField(token)}<input type="hidden" name="action" value="${action}">
    ${u&&html`<input type="hidden" name="version" value="${u.version}">`}${body}</form>`;
}
function details(ctx){
  const u=ctx.u||{},values=ctx.values||{name:u.name,role:u.role,credential:credential(u)};
  return form(ctx,ctx.creating?'create':'update',html`
    <h2>Данные сотрудника</h2>
    <label>Имя и фамилия<input name="name" maxlength="100" value="${values.name}" required autocomplete="off"></label>
    ${roleField(values.role)}
    <label>Телефон или логин<input data-phone="login" name="credential" value="${values.credential}"
      required placeholder="+7 или manager.01" autocapitalize="none" spellcheck="false" autocomplete="off"></label>
    <small>Для входа по логину используйте 4–40 символов. Начните с латинской буквы.</small>
    ${ctx.creating?passwords:html`<p>При смене роли или данных для входа сотруднику потребуется войти заново.</p>`}
    <div class="actions"><button>${ctx.creating?'Создать сотрудника':'Сохранить изменения'}</button></div>`, 'panel');
}
function directory(ctx){
  const {u,results,q,rows}=ctx;
  return html`<section class="panel" id="onec"><h2>Менеджер в 1С</h2>
    ${u.manager_ref?html`<div class="sa-match"><div><strong>${u.label||'Текущая привязка'}</strong><small>${u.manager_ref}</small></div>
      ${form(ctx,'unbind',html`<button class="quiet">Снять привязку</button>`)}</div>`:
    html`<p>Сотрудник не привязан. Найдите его в справочнике 1С и проверьте ФИО.</p>`}
    <form method="get" action="${entry(u)}#onec" class="sa-search">
      <input type="search" name="q" maxlength="90" value="${q}" placeholder="Имя, фамилия или GUID" aria-label="Пользователь 1С" required>
      <button>Найти в 1С</button>
    </form>
    ${results&&(results.length>20?html`<p>Слишком много совпадений. Уточните имя или укажите GUID.</p>`:
      !results.length?html`<p>Действующих пользователей не найдено.</p>`:
      results.map(person=>{
        const related=rows.find(r=>r.manager_ref===person.ref);
        return html`<div class="sa-match"><span><strong>${person.label}</strong><small>${person.ref}</small></span>
          ${related?html`<small>${related.id===u.id?'Уже привязан':'Занято · '+related.name}</small>`:
          form(ctx,'bind',html`<input type="hidden" name="ref" value="${person.ref}">
            <button>${u.manager_ref?'Заменить привязку':'Привязать'}</button>`)}</div>`;
      }))}
    </section>`;
}
function card(ctx){
  const {u,rows,warehouse,warehouses,events,totals}=ctx;
  const enabled=active(u.role);
  const recipient=totals.clients>0&&html`<label>Кому передать клиентов (${totals.clients}) и открытые задачи (${totals.tasks})
            <select name="to" required><option value="">Выберите менеджера</option>
            ${rows.filter(r=>active(r.role)&&r.id!==u.id&&r.has_password).map(r=>html`<option value="${r.id}">${r.name} · ${credential(r)}</option>`)}
            </select></label>`;
  return html`<a href="${base}">← Сотрудники</a><div class="heading"><h1>${u.name}</h1>${state(u)}</div>
    ${enabled?html`
      ${require('./staffTransfer').links(u.id,totals)}
      <div class="sa-cols"><div>${details(ctx)}
        <details class="panel" ${!u.has_password&&'open'}><summary>${u.has_password?'Сменить пароль':'Задать пароль'}</summary>
        ${form(ctx,'password',html`${passwords}<p>Текущие сеансы сотрудника завершатся.</p>
          <div class="actions"><button>Сохранить пароль</button></div>`)}</details></div>
        <div>${directory(ctx)}
        ${ctx.canSet&&form(ctx,'warehouse',html`<h2>Настройки заказов</h2>
          <input type="hidden" name="before" value="${warehouse||''}">
          <label>Склад по умолчанию<select name="warehouse">
            <option value="">Выберет сотрудник</option>
            ${warehouses.map(w=>html`<option value="${w.id}" ${warehouse===w.id&&'selected'}>${w.name}</option>`)}
          </select></label><div class="actions"><button>Сохранить склад</button></div>`, 'panel')}
        </div></div>
      <details class="panel"><summary>Отключить доступ</summary>
        ${form(ctx,'disable',html`<p>Сеансы завершатся, привязка к 1С снимется. Текущие и будущие замещения с участием сотрудника завершатся.</p>
          ${recipient}
          <label class="sa-confirm"><input type="checkbox" name="confirm" value="yes" required> Отключить доступ сотруднику ${u.name}</label>
          <div class="actions"><button class="sa-danger">Подтвердить отключение</button></div>`)}
      </details>`:
      form(ctx,'restore',html`<h2>Восстановить доступ</h2><p>Вход · ${credential(u)}</p>
        ${roleField('manager')}${passwords}<p>После восстановления проверьте привязку к 1С.</p>
        <div class="actions"><button>Восстановить доступ</button></div>`,'panel')}
    ${!enabled&&totals.clients>0&&form(ctx,'handover',html`<h2>Передача клиентов</h2>${recipient}
      <input type="hidden" name="confirm" value="yes"><div class="actions"><button>Передать клиентов и задачи</button></div>`,'panel')}
    <section class="panel"><h2>История изменений</h2>
      ${!events.length&&html`<p>Изменений пока нет.</p>`}
      ${events.map(e=>html`<div class="sa-event">${e.action}<small>${time(e.created_at)} · ${e.author||'Перенос данных'}</small></div>`)}
    </section>`;
}
function page(ctx){
  return frame('Сотрудники',html`<div class="sa-admin">
    ${ctx.error&&html`<p role="alert">${ctx.error}</p>`}
    ${ctx.notice&&html`<p class="result" role="status">${ctx.notice.created?'Сотрудник создан. Выберите пользователя 1С.':'Изменения сохранены.'}</p>`}
    ${ctx.creating?html`<div class="sa-new"><a href="${base}">← Сотрудники</a><h1>Новый сотрудник</h1>${details(ctx)}</div>`:
      ctx.u?card(ctx):list(ctx)}${phoneMask(ctx.phoneNonce)}</div>`,ctx.token,true,'admin',undefined,'account');
}
module.exports={page};
