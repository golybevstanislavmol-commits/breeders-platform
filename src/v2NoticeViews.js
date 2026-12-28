'use strict';
const {html}=require('./html');
const {path}=require('./services/v2/msg');
const names={accepted:'Заказ подтверждён',changed:'Изменение заказа',cancelled:'Заказ отменён',
 payment_ready:'Ссылка на оплату',payment_reminder:'Напоминание об оплате',manual:'Ссылка на оплату',
 received:'Оплата получена',refund:'Возврат денег',shipped:'У курьера',ready:'Можно забирать',
 pickup_paused:'Выдача приостановлена',pickup_reminder:'Самовывоз',delivery_failed:'Нужна новая дата',repeat:'Запас корма',care:'Забота о питомце'};
const channels={telegram:'Telegram',email:'Почта',sms:'СМС'};
const stamp=at=>at.toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const act=(action,title,fields='',style='notice-link')=>html`<form method="post" action="${path}">${fields}
  <button class="${style}" name="action" value="${action}">${title}</button></form>`;
const error=channel=>html`<p class="notice-error" role="alert">${channels[channel]} · ошибка доставки. Подключите канал заново.</p>`;
function mail(c,envelope,expired){
 const editing=html`<label>Тестовый адрес<input name="email" type="email" value="${c.email||'guest@example.invalid'}"
    maxlength="80" autocomplete="off" required></label>`;
 const form=act('email',c.email_verified_at?'Сменить почту':c.email?'Запросить ещё раз':'Получить письмо',editing,'btn');
 return html`<article id="email"><h3>Электронная почта</h3>
   ${c.errors?.email&&error('email')}
   ${c.email_verified_at?html`<span class="notice-ok">Почта подтверждена</span>`:
    c.email?html`<p>${expired?'Срок подтверждения истёк.':envelope?'Письмо получено. Подтвердите адрес в течение 30 минут с момента запроса.':
      'Письмо в очереди. Через 30 секунд проверьте входящие.'}</p>`:html`<p>Используйте любой адрес на @example.invalid.</p>`}
   ${c.email&&html`<p class="notice-address">${c.email}</p>`}
   ${envelope&&act('openDemo','Подтвердить тестовую почту',html`<input type="hidden" name="envelope" value="${envelope}">`,'btn')}
   ${c.email&&!c.email_verified_at&&!expired&&!envelope&&html`<a href="${path}#email">Проверить входящие</a>`}
   ${c.email?html`<details><summary>Изменить адрес</summary><p>Старый адрес отключится сразу.</p>
     ${form}${act('removeEmail','Отключить почту')}</details>`:form}
  </article>`;
}
function preferences(c,kind,noticeVersion){
 const options=[['orders','Заказы','Подтверждение, оплата и получение'],
   ['repeat','Напоминания о корме','Даты вы выбираете сами'],
   ...(kind==='owner'?[['care','Забота о питомце','События из календаря']]:[]),
   ['marketing','Предложения клуба','Акции и новости']];
 const row=([purpose,title,note])=>{
   const off=c.stopped&&['repeat','marketing'].includes(purpose);
   const box=(key,channel)=>html`<label><input name="${key}" type="checkbox" value="1"
     ${!off&&(c[key]??(purpose==='orders'))&&'checked'} ${off&&'disabled'}> ${channels[channel]}</label>`;
   return html`<fieldset><legend>${title}</legend><small>${off?'Отключено по просьбе клиента':note}</small>
    <div class="notice-switches">${box(purpose==='orders'?'telegram':purpose+'_tg','telegram')}
      ${box(purpose+'_email','email')}</div></fieldset>`;
 };
 return html`<section><h2>Что присылать</h2><p>Настройки действуют для аккаунта. Сообщения приходят только в подключённые каналы.</p>
  <form method="post" action="${path}"><input type="hidden" name="noticeVersion" value="${noticeVersion}">${options.map(row)}
    <button class="btn" name="action" value="preferences">Сохранить настройки</button>
  </form>
  <div class="notice-links"><a href="/app/repeat?reminders=1#calendar">Управлять напоминаниями о корме →</a>
    ${kind==='owner'&&html`<a href="/app/home/pets">Календарь питомцев →</a>`}</div></section>`;
}
function history({rows,more,before}){
 return html`<section id="history"><h2>История уведомлений</h2><p>Здесь показаны сообщения для вашего профиля. Актуальные суммы и сроки смотрите в заказе.</p>
   ${!rows.length&&html`<p>Уведомлений пока нет.</p>`}
   ${rows.map(r=>html`<details class="notice-item"><summary>
      <span>${channels[r.channel]} · ${stamp(r.at)} МСК</span>
      <strong>${names[r.kind]}${r.order_id&&' · № '+r.order_id}</strong>
      ${r.status!=='sent'&&html`<small class="notice-error">${r.status==='review'?'Доставка не подтверждена':'Не доставлено'}</small>`}
    </summary>
    <p>${r.body.replace(/(?:https?:\/\/(?:(?:www\.)?ligalap\.ru|[a-z0-9-]+\.up\.railway\.app))?\/p\/\d+/gi,'[ссылка на оплату]')}</p>
    ${r.order_id&&html`<a href="/app/orders/${r.order_id}">Открыть заказ</a>`}
    </details>`)}
   <div class="notice-links">${before&&html`<a href="${path}#history">К новым сообщениям</a>`}
    ${more&&html`<a href="${path}?before=${rows.at(-1).id}#history">Показать более ранние</a>`}</div>
 </section>`;
}
function view(model,token){
 const {c,kind,expired,envelope}=model;
 const tg=!c.telegram_disconnected&&(c.sandbox_tg||c.tg_chat_id);
 return html`<link rel="stylesheet" href="/v2Notice.css">
 <div class="notices"><h1>Уведомления</h1>
   <p class="notice-test">Тестовый стенд. Письма, СМС и сообщения Telegram остаются на сайте.</p>
   ${token&&act('verify','Подтвердить адрес',html`<input type="hidden" name="token" value="${token}">`,'btn')}
   <div class="notice-layout"><div><section><h2>Мои каналы</h2>
    ${mail(c,envelope,expired)}
    <article><h3>Telegram</h3>${c.errors?.telegram&&error('telegram')}
     ${tg&&!c.errors?.telegram?html`<span class="notice-ok">Telegram подключён</span>
       ${act('disconnectTg','Отключить Telegram')}`:act('sandbox','Подключить тестовый Telegram')}
    </article></section>
    <section><h2>Не связываться</h2>
     <p>Отключает предложения клуба, напоминания и звонки о повторной покупке. Сообщения по заказу и выбранные напоминания об уходе сохранятся.</p>
     ${c.home_opt_out?html`<span class="notice-ok">Запрет включён</span>
      ${act('allowContact','Снять мой запрет')}<p>Чтобы получать новые напоминания, выберите каналы и даты заново.</p>`:
      c.stopped?html`<p>Отдел уже отключил инициативные контакты.</p>`:
       act('stopContact','Отключить предложения и повторы')}
    </section></div>
    <div>${preferences(c,kind,model.noticeVersion)}${history(model)}</div>
   </div></div>`;
}
module.exports={view,names,channels,stamp};
