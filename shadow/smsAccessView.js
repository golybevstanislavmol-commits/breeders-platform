'use strict';
const {html,frame,phoneMask,tokenField,icon,time}=require('./view').helpers;
const alert=error=>error&&html`<p role="alert">${error}</p>`;
function entry({token,nonce,phone,error}){
  return frame('Вход по СМС',html`<section class="panel login">
    <div class="ll-bubble">${icon('user-round',26)}</div><h1>Вход по СМС</h1>
    <p>Укажите основной номер, на который оформляли заказы или подавали анкету.</p>
    ${alert(error)}
    <form method="post" action="/access">${tokenField(token)}
      <label>Телефон<input type="tel" name="phone" data-phone="number" autocomplete="tel" placeholder="+7 (999) 000-00-00" maxlength="30" inputmode="tel" required value="${phone||''}"></label>
      <button name="action" value="sendSms">Получить код</button>
    </form><a class="switch-roles" href="/login">Войти с паролем</a>${phoneMask(nonce)}
  </section>`);
}
function review({token,requested,error}){
  return frame('Помощь со входом',html`<section class="panel login">
    ${requested?html`<h1>Запрос принят</h1><p>Сотрудник свяжется с вами по подтверждённому номеру.</p>`:
    html`<h1>Нужно уточнение</h1><p>Номер подтверждён. Чтобы открыть историю заказов, нужно уточнить данные у менеджера.</p>
      ${alert(error)}<form action="/access" method="post">${tokenField(token)}
        <button name="action" value="review">Попросить связаться со мной</button>
      </form>`}
    <a class="switch-roles" href="/login">Ко входу</a>
  </section>`);
}
function reviews({token,rows}){
  return frame('Помощь со входом',html`<div class="cab-application">
    <a href="/account">В кабинет</a><h1>Помощь со входом</h1>
    ${!rows.length&&html`<p>Новых обращений нет.</p>`}
    ${!!rows.length&&html`<p>Сверьте данные с клиентом. Закрытие обращения не открывает доступ к заказам.</p>
      <a href="/history/review">Проверить привязки заказов</a>`}
    ${rows.map(row=>html`<section class="panel"><h2><a href="tel:${row.phone}">${row.phone}</a></h2>
      <p>Просит связаться · ${time(row.requested_at)}</p>
      ${row.candidate&&html`<form method="post" action="/access/reviews">${tokenField(token)}
        <p>${row.candidate.name||'Клиент'} · Заказов с подтверждённой покупкой — ${row.candidate.orders}</p>
        <label>Уточните роль у клиента<select name="kind" required><option value="">Выберите роль</option>
          <option value="owner">Владелец питомца</option><option value="breeder">Заводчик</option>
        </select></label>
        <small>При следующем входе по СМС клиент увидит свои заказы без заполнения анкеты.</small>
        <button name="approve" value="${row.id}">Подтвердить роль и открыть доступ</button>
      </form>`}
      <form method="post" action="/access/reviews">${tokenField(token)}
        <div class="actions"><button class="quiet" name="close" value="${row.id}">Закрыть обращение</button></div>
      </form></section>`)}
  </div>`,token,false,'admin');
}
function password({session,recent,error}){
  return frame('Пароль для входа',html`<section class="panel login"><h1>Пароль для входа</h1>
    ${alert(error)}
    <form method="post" action="/password">${tokenField(session.token)}
    ${recent?html`<p>После сохранения завершим вход на других устройствах. Здесь вы останетесь в кабинете.</p>
       <label>Новый пароль<input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="72"></label>
       <small>Не менее 8 символов. Вход по СМС останется доступен.</small>
       <button name="action" value="save">Сохранить пароль</button>`:
      html`<p>Для изменения пароля подтвердите основной телефон по СМС.</p>
       <button name="action" value="sendSms">Получить код</button>`}
    </form><a class="switch-roles" href="/account">В кабинет</a>
  </section>`,session.token,false,session.role);
}
module.exports={entry,review,reviews,password};
