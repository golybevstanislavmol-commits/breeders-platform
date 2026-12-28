'use strict';
const {html,rub}=require('./html');
const {memberLabel}=require('./http/clubAccess');
const shipViews=require('./v2ShipViews');
const money=n=>rub(n/100);
const field=(key,value)=>html`<input type="hidden" name="${key}" value="${value}">`;
const styles=html`<link rel="stylesheet" href="/v2Ord.css">`;
const date=d=>d?.split('-').reverse().join('.');
const status=o=>({new:'Заказ согласовывается',confirmed:'Заказ подтверждён',cancelled:'Заказ отменён'})[o.status]||'Заказ в работе';
const amount=(total,fee)=>html`${money(total)} ${fee===null&&html`<small>Без доставки</small>`}`;

function lines(items,editable){
  return html`<ul class="ord-rows">${items.map(i=>html`<li>
    <div><strong>${i.name}</strong><br><small>${[i.sku,i.pack,i.stockLabel].filter(Boolean).join(' · ')}</small>
    <p>${i.qty} × ${money(i.unit)}${i.gift>0&&html` · В подарок ${i.gift}`}</p></div>
    ${editable&&html`<label>Упаковок<input type="number" min="0" max="999" name="qty_${i.id}" value="${i.qty}" required></label>`}
    <strong>${money(i.cash)}</strong></li>`)}</ul>`;
}
function breakdown(d,redeem,showProjection=true){
  return html`<dl class="ord-break">
    <dt>Товары</dt><dd>${money(d.gross)}</dd><dt>Скидка</dt><dd>${money(d.discount)}</dd>
    <dt>Списание баллов</dt><dd>${redeem}</dd>
    <dt>Доставка</dt><dd>${d.feeCents===null?'Стоимость согласует менеджер':money(d.feeCents)}</dd>
    ${showProjection&&html`<dt>Начислим баллов</dt><dd>${d.earned}</dd>`}
  </dl>`;
}
const summary=(d,total)=>html`<p>${d.address}</p><p>${d.paymentLabel} · ${amount(total,d.feeCents)}</p>`;
function checkout(m){
  const {ctx,token,items,loyalty:l,total,details:d,order:o}=m;
  const edit=!!o,staff=ctx.manager;
  if(m.conflict)return html`${styles}<section class="panel">
    <h1>Заказ уже в работе или изменился</h1>
    <h2>Действующие условия</h2>${lines(o.items)}${summary(o.details,Math.round(o.total*100))}
    <h2>Ваши изменения</h2>${lines(items)}${summary(d,total)}
    <p>Черновик виден только вам. Сумма заказа и баллы остались прежними.</p>
    <form method="post">${field('attempt',token)}<button class="btn" name="action" value="forward">Передать изменения менеджеру</button></form>
    <p><a href="/app/orders/${o.id}">Оставить заказ без изменений</a></p></section>`;
  if(!edit&&!staff&&!items.length)return html`<section class="panel"><h1>Нет выбранных товаров</h1>
     <p><a href="/app/cart">Перейти в корзину</a> · <a href="/app/orders">Мои заказы</a></p></section>`;
  const was=m.prior;
  const gift=m.shown.lost;
  return html`${styles}<form method="post" class="form ord-form" data-checkout>
    ${field('attempt',token)}
    <div><h1 class="h1">${edit?'Изменить заказ № '+o.id:staff?'Новый заказ':'Оформление заказа'}</h1>
      <p>${memberLabel(ctx.iam.kind)} · ${ctx.user.name}</p>
      ${ctx.agreement&&html`<p>Договорённость · ${ctx.agreement}</p>`}</div>
    ${m.changed&&html`<section class="panel ord-alert" role="alert" tabindex="-1">
      <h2>${was.total!==total?'Итог изменился':'Проверьте новые условия'}</h2>
      <p>Было ${amount(was.total,was.fee)} · Стало ${amount(total,d.feeCents)}</p>
      <p>${was.balance!==l.balance?'Изменился баланс баллов. ':''}
      ${was.fee!==d.feeCents?'Изменилась стоимость доставки. ':''}
      ${was.payment!==d.payment?'Изменился способ оплаты. ':''}
      ${JSON.stringify(was.applied)!==JSON.stringify(d.applied)?'Изменились акции. ':''}
      Проверьте расчёт и подтвердите заказ ещё раз.</p>
      ${gift&&!edit&&!staff&&html`<p>Подарок больше не действует. Дополнительная упаковка стоит ${money(items.find(i=>i.id===gift.id).unit)}.</p>
        <button class="link" name="action" value="recalc">Оставить ${gift.qty}</button>
        <button class="link" name="action" value="gift-${gift.id}">Убрать ${gift.gift} и пересчитать</button>`}
    </section>`}
    ${m.errors.length>0&&m.b.action&&html`<section class="panel ord-alert" role="alert" tabindex="-1">
      ${m.errors.map(e=>html`<p>${e}</p>`)}</section>`}
    <section class="panel"><h2>Товары</h2>${lines(items,staff||edit)}
    ${(staff||edit)&&html`<label>Добавить товар<select name="addProduct"><option value="">Выберите фасовку</option>
      ${m.catalog.filter(p=>p.price>0).map(p=>html`<option value="${p.id}">${[p.sku,p.name,p.pack,rub(p.price)].join(' · ')}</option>`)}</select></label>
      <button class="link" name="action" value="recalc" formnovalidate>Обновить состав</button>`}
    ${edit&&html`<p>Прежний итог · ${rub(o.total)}</p>`}
    </section>
    <section class="panel">${shipViews.fields(m.d,m.quote)}</section>
    <section class="panel"><h2>Баллы</h2>
     <label>Списать из доступных ${l.balance}<input type="number" name="redeem" value="${l.redeem}" min="0" step="1" required></label>
     <small>Лимит для этой покупки · ${l.maxRedeem}</small>
     <p><button class="link" name="action" value="recalc" formnovalidate>Пересчитать итог</button></p></section>
    <footer class="ord-send">
      <details><summary>${amount(total,d.feeCents)}</summary>${breakdown(d,l.redeem)}</details>
      <button class="btn" name="action" value="submit">${edit?'Сохранить изменения':staff?'Создать':'Оформить заказ'}</button>
      ${staff&&d.feeCents!==null&&((d.date&&d.warehouse)||d.method==='pickup')&&html`<button class="btn" name="action" value="confirm">Создать и подтвердить</button>`}
    </footer></form><script src="/v2Ord.js" defer></script>`;
}
function warehousePicker(o,stock){
  if(!stock)return '';
  if(!stock.choices.length)return html`<p role="alert">Нет доступных складов доставки. Попросите администратора настроить склады в разделе товаров.</p>`;
  return html`<form method="get" class="form" action="/manager/v2-orders/${o.id}#stock">
    <label id="stock">Склад доставки<select name="warehouse" required>
      <option value="">Выберите склад</option>
      ${stock.choices.map(x=>html`<option value="${x.id}" ${x.id===stock.warehouse?'selected':''}>${x.label}</option>`)}
    </select></label>
    <button class="btn" type="submit">Проверить склад</button>
  </form>
  ${stock.check&&html`<p><strong>${{
      shortage:'Не хватает на всю партию',unknown:'Наличие нужно уточнить',complete:'Вся партия в наличии'
    }[stock.result]}</strong></p>
    <ul>${stock.items.map(x=>html`<li>${x.name} · ${x.pack} · ${x.qty} шт. · ${x.shortage?'Не хватает':x.stockLabel}</li>`)}</ul>
    <p>Согласуйте с покупателем дату доставки всей партии. Количество и состав заказа сохранятся.</p>`}`;
}
function card(model,panels){
  const {ctx,order:o,contactRequired,approved,requested,proposals,previous,canCancel}=model;
  const d=o.details,staff=ctx.manager,open=o.status==='new',cancelled=o.status==='cancelled';
  return html`${styles}<p><a href="${staff?'/manager/v2-orders':'/app/orders'}">← Заказы</a></p>
    <section class="panel"><h1 class="h1">${o.v2Label||"Заказ № "+o.id}</h1>
      ${staff&&o.utNumber&&html`<button type="button" class="link" data-copy-ut="${o.utNumber}">Скопировать номер 1С</button>
        <span role="status" data-copy-result></span><script src="/v2CopyUt.js" defer></script>`}
      <h2>${o.v2Stage||status(o)}</h2>
      ${requested&&!cancelled&&html`<p>Менеджер проверяет возможность отмены.</p>`}
      ${cancelled&&o.points_used>0&&html`<p>Возвращено баллов · ${o.points_used}</p>`}
      ${open&&!staff&&html`<p>${contactRequired?'Менеджер свяжется с вами, чтобы согласовать заказ.':'Менеджер проверяет заказ.'}</p>`}
      <h2>${amount(Math.round(Number(o.total)*100),d.feeCents)}</h2>
      <p>${d.paymentLabel}</p><p>${d.method==='pickup'?'Самовывоз':'Доставка'} · ${o.address}</p>
      ${!cancelled&&html`<p>${date(d.date||d.desiredDate)||'Дату согласует менеджер'} ${d.interval}</p>`}
      <p>Получатель · ${d.recipientName} ${d.recipientPhone}</p>
      ${d.wish&&html`<p>Пожелания · ${d.wish}</p>`}${d.comment&&html`<p>Комментарий · ${d.comment}</p>`}
      ${!staff&&!cancelled&&html`<div class="iam-actions">
        ${o.canRepeat&&html`<a class="btn" href="/app/repeat?id=${o.id}">Повторить заказ</a>`}
        ${open&&!o.taken_at&&html`<a class="btn" href="/app/orders/${o.id}/edit">Изменить заказ</a>`}
        ${!o.hasContact&&html`<a href="/help">Связаться с менеджером</a>`}</div>
        ${!requested&&html`<details><summary>${open?'Отменить заказ':'Запросить отмену'}</summary>
        <form class="form" method="post" action="/app/orders/${o.id}/cancel">
          <input type="hidden" name="revision" value="${o.edit_revision}">
          <label>Причина по желанию<select name="reason"><option value="">Не указывать</option>
          <option>Не подходит дата</option><option>Заказал по ошибке</option><option>Другое</option></select></label>
          <label>Другое<input name="other" maxlength="500"></label><button class="btn" name="action" value="cancel">
          ${open?'Подтвердить отмену':'Передать менеджеру'}</button>
          <a href="/app/orders/${o.id}">Оставить заказ</a></form></details>`}`}
    </section>
    ${model.stopRequest&&html`<section class="panel"><h2>Запрос на отмену</h2>
      ${model.stopRequest.reason&&html`<p>Причина покупателя · ${model.stopRequest.reason}</p>`}
      ${model.stopRequest.blocked?html`<p role="status">${model.stopRequest.blocked}</p>`:
        html`<details><summary>Проверить и отменить заказ</summary>
        <p>Сначала остановите выдачу. Сайт ещё раз сверит заказ, отгрузку и оплату.
        При отмене ссылка перестанет принимать оплату.${o.points_used>0&&' Вернём баллы · '+o.points_used}</p>
        <form class="form" method="post" action="/manager/v2-orders/${o.id}/cancel">
          ${field('revision',o.edit_revision)}${field('workVersion',ctx.work.version)}${field('requestId',model.stopRequest.id)}
          <label>Результат сверки · только для сотрудников<textarea name="reason" maxlength="500" required></textarea></label>
          <label><input type="checkbox" name="stopped" value="1" required> Склад подтвердил остановку выдачи и отгрузки</label>
          <button class="btn" name="action" value="stopConfirmed">Подтвердить отмену заказа № ${o.id}</button>
        </form></details>`}
    </section>`}
    ${panels}
    <section class="panel"><h2>Состав заказа</h2>${lines(model.stock?.items||o.items)}${breakdown(d,o.points_used,false)}
      ${Array.isArray(approved?.snapshot?.items)&&(+approved.snapshot.total!==+o.total||!require('node:util').isDeepStrictEqual(approved.snapshot.items,o.items))&&html`
       <details><summary>Что изменилось</summary><p>При подтверждении · ${rub(approved.snapshot.total)}</p>${lines(approved.snapshot.items)}</details>`}</section>
    ${staff&&!cancelled&&html`<section class="panel"><h2>Обработка заказа</h2>
      <p>${memberLabel(d.kind)} · Подтверждённых покупок · ${previous}</p>
      <p>${ctx.user.name} · ${ctx.user.phone} · ${require('./services/v2/ship').contactsList[d.contact]}</p>
      <p><a href="/manager/crm/orders/${o.id}">${open&&!o.taken_at&&ctx.work.worker===ctx.actor.id?
        'Взять в работу или записать контакт':'Перейти к задачам и контактам'}</a></p>
      ${proposals.map(({proposed:p})=>html`<details open><summary>Редакция покупателя</summary>
        ${lines(p.items)}${summary(p.details,p.total)}</details>`)}
      ${approved&&html`<p>Подтвердил · ${approved.name} · ${approved.created.toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</p>`}
      ${warehousePicker(o,model.stock)}
      ${model.pickup&&html`<p role="alert">Пункт выдачи изменился. ${model.pickup.points.length?
        'Согласуйте с покупателем пункт и дату самовывоза.':d.warehouse?'На складе заказа пока нет доступных пунктов выдачи.':
        'У заказа нет склада выдачи. Проверьте привязку пункта с администратором и согласуйте переоформление.'}</p>`}
      ${open&&(!model.stock||model.stock.check)&&(!model.pickup||model.pickup.points.length>0)&&html`<form method="post" class="form">
        ${model.stock&&html`<strong>Склад для подтверждения · ${model.stock.choices.find(x=>x.id===model.stock.warehouse).label}</strong>
          ${field('warehouse',model.stock.warehouse)}${field('warehouseCheck',model.stock.check)}`}
        ${field('revision',o.edit_revision)}${field('action','approve')}
        ${model.pickup&&html`${field('pickupCheck',model.pickup.check)}
          <label>Пункт выдачи<select name="pickupPoint" required><option value="">Выберите пункт</option>
            ${model.pickup.points.map(p=>html`<option value="${p.point}">${p.city}, ${p.address} · ${p.hours}</option>`)}
          </select></label>
          <label>Согласованная дата самовывоза<input type="date" name="pickupDate" required></label>`}
        ${d.feeCents===null&&html`<label>Согласованная доставка, ₽<input name="fee" inputmode="decimal" required></label>`}
        ${model.needsDate&&html`<label>Согласованная дата<input name="date" type="date" required></label>`}
        ${contactRequired||model.pickup?html`<button class="btn" name="agreed" value="1">Согласовано с клиентом · Подтвердить</button>`:
          html`<button class="btn">Подтвердить</button>`}</form>`}
      ${canCancel&&html`<details><summary>Отменить заказ</summary>
        <p>Заказ не уйдёт в 1С.${o.points_used>0&&' Вернём баллы · '+o.points_used}</p>
        <form method="post" action="/manager/v2-orders/${o.id}/cancel" class="form">
          ${field('revision',o.edit_revision)}${field('workVersion',ctx.work.version)}
          <label>Причина отмены · только для сотрудников<textarea name="reason" maxlength="500" required></textarea></label>
          <button class="btn" name="action" value="cancel">Подтвердить отмену заказа № ${o.id}</button>
        </form></details>`}</section>`}`;
}
function list(rows,staff){
  const prefix=staff?'/manager/v2-orders':'/app/orders';
  return html`<section class="panel"><h1 class="h1">${staff?'Заказы отдела':'Мои заказы'}</h1>
    ${staff&&html`<p><a href="/manager/crm/clients">Оформить для клиента</a> · <a href="/manager/crm/queue">Общая очередь</a></p>`}
    ${!rows.length&&html`<p>Заказов пока нет.</p>`}
    ${rows.map((o,index)=>html`${!staff&&(!index||rows[index-1].active!==o.active)&&html`<h2>${o.active?'Активные':'История'}</h2>`}
      <article><hr><h3><a href="${prefix}/${o.id}">Заказ № ${o.id} · ${rub(o.total)}</a></h3>
      ${staff&&o.ut_number&&html`<p>1С № ${o.ut_number}${!o.covered&&!o.ut_issue&&' · Ждем расходник'}</p>`}
      ${staff&&o.ut_issue&&html`<p role="alert">${o.ut_issue==='mismatch'?'Расхождение с 1С':'Проверьте обмен с 1С'}</p>`}
      ${staff&&o.bankPaid&&html`<p>Сбер · Оплачено${o.awaitingUt&&' · Ждём отражения в 1С'}</p>`}
      <p>${o.pickup_hold&&o.status==='confirmed'&&!o.shipped?'Выдача приостановлена':o.delivery_status==='failed'?'Не удалось вручить заказ':o.status==='confirmed'&&o.shipped&&o.details.method==='delivery'?'У курьера':
        o.status==='confirmed'&&(o.ready||o.shipped)&&o.details.method==='pickup'?'Можно забирать':status(o)} · ${o.details.paymentLabel}</p></article>`)}</section>`;
}
module.exports={checkout,card,list};
