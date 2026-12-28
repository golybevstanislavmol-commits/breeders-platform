'use strict';
const {html}=require('./html');
const {names,channels,stamp}=require('./v2NoticeViews');
const {outcomes}=require('./services/v2/noticeDesk');
const states={sent:'Доставлено',queued:'В очереди',cancelled:'Снято',review:'Ответ не получен',failed:'Ошибка доставки'};
const types={...names,verify:'Подтверждение адреса',task:'Дело менеджера',application:'Заявка в клуб',
 withdraw_recipient:'Изменение получения',marketing:'Предложение клуба'};
function logRow(row){
 const {order_id:order,kind,channel,recipient,status,attempts}=row;
 return html`<article>
   <a href="?order=${order}">Заказ № ${order} · ${types[kind]||'Сообщение о заказе'}</a>
   <small>${channels[channel]} · ${recipient==='other'?'Получатель':'Покупатель'} · ${stamp(row.sent_at||row.created_at)} МСК</small>
   <p class="${status==='sent'?'notice-ok':['review','failed'].includes(status)?'notice-error':''}">${states[status]||'Уточняется'} · попыток отправки — ${attempts}</p>
   ${status==='queued'&&html`<small>Запланировано на ${stamp(row.due_at)} МСК</small>`}
   ${status==='review'&&html`<form method="post">
     <input type="hidden" name="order" value="${order}"><input type="hidden" name="envelope" value="${row.id}">
     <small>Сверка проверит факт доставки. Повторной отправки не будет.</small>
     <button class="notice-link" name="action" value="receipt">Проверить квитанцию</button></form>`}
 </article>`;
}
function simulation({order,trials,isAdmin}){
 if(!trials.length&&!isAdmin)return '';
 return html`<section><h2>Проверка доставки</h2>
   ${isAdmin&&html`<form method="post" class="form">
    <p>Проверка действует 15 минут на первую попытку отправить одно сообщение покупателю по выбранному заказу.</p>
    <label>Номер заказа на сайте<input name="order" inputmode="numeric" pattern="[1-9][0-9]{0,9}" required value="${order||''}"></label>
    <label>Канал<select name="channel"><option value="email">Почта</option><option value="telegram">Telegram</option></select></label>
    <label>Сценарий<select name="result">${Object.entries(outcomes).map(([key,v])=>html`<option value="${key}">${v}</option>`)}</select></label>
    <button name="action" value="trial" class="btn">Включить проверку</button>
   </form>`}
   ${trials.map(t=>html`<article><strong>Заказ № ${t.order_id} · ${channels[t.channel]}</strong>
    <p>${outcomes[t.result]}</p><small>До ${stamp(t.expires_at)} МСК</small>
    ${isAdmin&&html`<form method="post">
      <input type="hidden" name="order" value="${t.order_id}"><input type="hidden" name="trial" value="${t.id}">
      <button name="action" class="notice-link" value="removeTrial">Отменить проверку</button></form>`}</article>`)}
 </section>`;
}
module.exports=model=>html`<link rel="stylesheet" href="/v2Notice.css">
 <div class="notices notice-desk"><h1>Уведомления о заказах</h1>
 <p class="notice-test">Тестовый журнал. Сообщения остаются на стенде. Время указано по Москве.</p>
 <div class="notice-layout"><section><h2>${model.order?'Заказ № '+model.order:'Требуют внимания'}</h2>
   <form method="get" class="form">
    <label>Номер заказа на сайте<input name="order" inputmode="numeric" pattern="[1-9][0-9]{0,9}" value="${model.order||''}"></label>
    <button class="btn">Показать отправки</button>
    ${model.order&&html`<a href="?">К ошибкам по всем заказам</a>`}</form>
   ${model.rows.length?model.rows.map(logRow):html`<p>${model.order?'Отправок пока нет.':'Ошибок доставки и неподтверждённых отправок нет.'}</p>`}
   ${model.rows.length===40&&html`<small>Показаны последние 40 записей.</small>`}
    ${model.totals.length>0&&html`<details class="notice-item"><summary>Сводка ${model.order?'по заказу':'по всем уведомлениям'}</summary>
    ${model.totals.map(t=>html`<small>${types[t.kind]||'Служебное сообщение'} · ${states[t.status]||'Уточняется'} — ${t.n}</small>`)}
   </details>`}
 </section>
 <div>${simulation(model)}<section><h2>Напоминания об оплате</h2><form method="post" class="form">
    <label>Сроки в часах через запятую<input name="offsets" value="${model.policy.hours.join(',')}"></label>
    <p>24 — через сутки после выставления. −24 — за сутки до конца срока. Чтобы отключить напоминания, оставьте поле пустым.</p>
    <button class="btn" name="action" value="policy">Сохранить для новых ссылок</button></form></section>
 </div></div></div>`;
