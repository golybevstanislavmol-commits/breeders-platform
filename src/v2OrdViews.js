'use strict';
const {html,rub}=require('./html');
const {memberLabel}=require('./http/clubAccess');
const shipViews=require('./v2ShipViews');
const money=n=>rub(n/100);
const field=(key,value)=>html`<input type="hidden" name="${key}" value="${value}">`;
const styles=html`<link rel="stylesheet" href="/v2Ord.css">`;
const date=d=>d?.split('-').reverse().join('.');
const {ORDER_STATUS,orderStatus}=require('./orderStatus');
const status=o=>o.warehouse_status&&ORDER_STATUS[orderStatus(o)]||({new:'Заказ согласовывается',confirmed:'Заказ подтверждён',cancelled:'Заказ отменён'})[o.status]||'Заказ в работе';
const amount=(total,fee)=>html`${money(total)} ${fee===null&&html`<small>Без доставки</small>`}`;


function manualInput(key,value='',unpriced=false){
  const adding=key==='addPrice';
  return html`<label class="ord-manual" ${adding&&'data-add-price'}>Цена за упаковку, ₽
    <input type="text" inputmode="decimal" name="${key}" value="${value}" placeholder="0,00"
      autocomplete="off" ${unpriced&&'data-unpriced'} pattern="[0-9]{1,10}([,.][0-9]{1,2})?" title="Рубли и до двух знаков копеек">
    ${adding&&html`<small>Только для позиции без цены. Цена действует в этом заказе.</small>`}
  </label>`;
}

function lines(items,editable,{manager=false,create=false,body={}}={}){
  return html`<ul class="ord-rows">${items.map(i=>{
    const manual=manager&&i.manualPrice===true;
    const key='manual_'+i.id;
    const entered=String(i.id)===body.addProduct?body.addPrice:body[key];
    const priced=Number.isSafeInteger(i.unit)&&i.unit>0;
    const value=priced?(i.unit/100).toFixed(2).replace('.',','):typeof entered==='string'?entered:'';
    return html`<li>
    <div><strong>${i.name}</strong><br><small>${[i.sku,i.pack,i.stockLabel].filter(Boolean).join(' · ')}</small>
    ${manual&&html`<span class="ord-manual-flag">Ручная цена</span>`}
    ${(!manual||priced)&&html`<p>${i.qty} × ${money(i.unit)}${i.gift>0&&html` · В подарок ${i.gift}`}</p>`}</div>
    ${editable&&i.qty>(i.autoGift||0)&&html`<label>Упаковок<input type="number" min="0" max="999" name="qty_${i.id}" value="${i.qty-(i.autoGift||0)}" required></label>
      ${manual&&create&&manualInput(key,value,!priced)}`}
    ${(!manual||priced)&&html`<strong>${money(i.cash)}</strong>`}</li>`;
  })}</ul>`;
}

const deskPicker=require('./deskPicker');
const deskStyles=html`<link rel="stylesheet" href="/deskForm.css">${styles}`;
function pickerScripts(draft=false){
  return html`${deskPicker.productFilters({draft})}
    <script src="/deskFilters.js" defer></script>
    <script src="/deskPrice.js" defer></script>
    <script src="/v2DeskPicker.js" defer></script>`;
}
function managerPicker(catalog,{draft=false,selected=[]}={}){
  const manualIds=new Set(selected.filter(i=>i.manualPrice).map(i=>i.id));
  const choices=catalog.filter(p=>draft||p.price>0||p.manualPrice===true);
  return html`${deskPicker.productPicker({v2:true,draft})}
    <div class="ord-picker" data-ord-picker>
      <label>${draft?'Товар и фасовка':'Добавить товар'}<select name="${draft?'product':'addProduct'}" ${draft&&'required'}>
        <option value="">Выберите фасовку</option>
        ${choices.map(p=>{
          const manual=!draft&&!(p.price>0);
          const label=draft?p.label:[p.sku,p.brand,p.name,p.pack,manual?'Без цены':rub(p.price)].filter(Boolean).join(' · ');
          return html`<option value="${draft?p.key:p.id}" data-sku="${p.sku}" data-brand="${p.brand}" data-name="${p.name}" data-pack="${p.pack}"
            ${!draft&&(manual?html`data-manual="true" ${manualIds.has(p.id)&&'disabled'}`:html`data-price="${p.price}"`)}>${label}</option>`;
        })}</select></label>
      ${draft?html`<label>Упаковок<input type="number" required name="qty" min="1" max="999" value="1"></label>`:
        choices.some(p=>!(p.price>0))&&manualInput('addPrice')}
    </div>
    ${!draft&&html`<button class="btn small ghost" name="action" value="recalc" formnovalidate>Обновить состав</button>`}`;
}
function breakdown(d,redeem,showProjection=true){
  return html`<dl class="ord-break">
    <dt>Товары</dt><dd>${money(d.gross)}</dd>
    ${!d.shadow&&html`<dt>Скидка</dt><dd>${money(d.discount)}</dd>
    <dt>Списание баллов</dt><dd>${redeem}</dd>`}
    <dt>Доставка</dt><dd>${d.feeCents===null?'Стоимость согласует менеджер':money(d.feeCents)}</dd>
    ${showProjection&&html`<dt>Начислим баллов</dt><dd>${d.earned}</dd>`}
  </dl>`;
}
const summary=(d,total,points,showProjection=true)=>html`<p>${d.method==='pickup'?'Самовывоз':'Доставка'} · ${d.address}</p>
  <p>Получатель · ${d.recipientName} ${d.recipientPhone} · ${d.recipientOther?'Другой человек':'Покупатель'}</p>
  <p>Связь · ${require('./services/v2/ship').contactsList[d.contact]}</p>
  ${d.method==='pickup'?html`<p>Желаемый день · ${date(d.desiredDate)||'Не указан'}</p>`:
    html`<p>Дата доставки · ${date(d.date)||'По согласованию'} ${d.interval}</p>
    <p>Пожелания · ${d.wish||'Нет'}</p><p>Комментарий · ${d.comment||'Нет'}</p>`}
  ${d.orderNote&&html`<p>Комментарий к заказу · ${d.orderNote}</p>`}
  ${breakdown(d,points,showProjection)}
  <p>${d.paymentLabel} · ${amount(total,d.feeCents)}</p>`;
function proposalView(entry,o,staff){
  const {proposed:p,decision,decision_reason:reason}=entry;
  if(decision)return html`<p>${{accepted:'Изменения согласованы.',declined:'Изменения отклонены.',cancelled:'Заказ отменён.'}[decision]} ${reason}</p>`;
  return html`<details open><summary>${staff?'Редакция покупателя':'Изменения переданы менеджеру'}</summary>
    ${lines(p.items)}${summary(p.details,p.total,p.points)}
    ${staff&&o.status==='new'&&html`<form method="post" class="form">
      ${field('proposal',entry.key)}${field('revision',o.edit_revision)}
      ${entry.base_revision===o.edit_revision?html`
        <label><input type="checkbox" name="agreed" value="1"> Изменения согласованы с клиентом</label>
        <button class="btn" name="action" value="acceptChanges">Применить к заказу</button>`:
        html`<p>После отправки заказ изменился. Согласуйте новую редакцию с клиентом.</p>`}
      <label>Причина отказа для покупателя<textarea name="reason" maxlength="500"></textarea></label>
      <button class="link" name="action" value="declineChanges">Отклонить изменения и сообщить причину</button>
    </form>`}
    <p>До принятия изменений состав заказа, сумма и баллы останутся прежними.</p></details>`;
}
function currentTerms(state){
  if(state?.blocked)return html`<p role="alert">${state.blocked}</p>`;
  if(!state?.changes?.length)return '';
  return html`<div class="ord-alert ord-update" role="alert"><h3>Условия изменились</h3>
    ${state.changes.map(x=>html`<p><b>${x.name} · ${x.pack}</b><br>
      При оформлении · ${money(x.oldUnit)} · ${x.oldLabel}${x.wasShort&&' · не хватает на всю партию'}<br>
      Сейчас · ${money(x.unit)} · ${x.label}${x.shortage&&' · не хватает на всю партию'}</p>`)}
    <p>Согласуйте с покупателем весь заказ по цене оформления. Для изменения цены потребуется переоформить заказ.</p></div>`;
}
function checkout(m){
  const {ctx,token,items,loyalty:l,total,details:d,order:o}=m;
  const edit=!!o,staff=ctx.manager;
  const create=staff&&!edit;
  const unpriced=create?m.unpriced||[]:[];
  const selection=unpriced.length?[...items,...unpriced]:items;
  const schedulePickup=staff&&d.method==='pickup'&&items.some(require('./services/v2/ordStock').requiresDate);
  if(m.conflict)return html`${styles}<section class="panel">
    <h1>Заказ уже в работе или изменился</h1>
    <h2>Действующие условия</h2>${lines(o.items)}${summary(o.details,Math.round(o.total*100),o.points_used)}
    <h2>Ваши изменения</h2>${lines(items)}${summary(d,total,l.redeem)}
    <p>Черновик виден только вам. Сумма заказа и баллы остались прежними.</p>
    <form method="post">${field('attempt',token)}<button class="btn" name="action" value="forward">Передать изменения менеджеру</button></form>
    <p><a href="/app/orders/${o.id}">Оставить заказ без изменений</a></p></section>`;
  if(!edit&&!staff&&!items.length&&!m.choices)return html`<section class="panel"><h1>Нет выбранных товаров</h1>
     <p><a href="/app/cart">Перейти в корзину</a> · <a href="/app/orders">Мои заказы</a></p></section>`;
  const was=m.prior;
  const gift=m.shown.lost;
  const notices=html`
    ${m.choices&&require('./v2CartConflictViews')(m,amount,lines)}
    ${m.changed&&!m.choices&&html`<section class="panel ord-alert" role="alert" tabindex="-1">
      <h2>${was.total!==total?'Итог изменился':'Проверьте новые условия'}</h2>
      <p>Было ${amount(was.total,was.fee)} · Стало ${amount(total,d.feeCents)}</p>
      <p>${was.balance!==l.balance?'Изменился баланс баллов. ':''}
      ${was.redeem!==l.redeem?'Изменилось списание баллов. ':''}
      ${was.items.some(p=>items.some(x=>x.id===p.id&&x.unit!==p.unit))?'Изменились цены товаров. ':''}
      ${was.items.some(p=>items.some(x=>x.id===p.id&&x.stockLabel!==p.stockLabel))?'Изменилось наличие товаров. ':''}
      ${was.fee!==d.feeCents?'Изменилась стоимость доставки. ':''}
      ${was.date!==m.shown.date||was.interval!==m.shown.interval?'Изменилось время получения. ':''}
      ${was.payment!==d.payment?'Изменился способ оплаты. ':''}
      ${JSON.stringify(was.applied)!==JSON.stringify(d.applied)||JSON.stringify(was.campaigns)!==JSON.stringify(m.shown.campaigns)?'Изменились акции. ':''}
      ${was.items.some(p=>p.autoGift>(items.find(x=>x.id===p.id)?.autoGift||0))?'Не все подарки доступны. ':''}
      ${was.policy!==m.shown.policy?'Изменились условия начисления и списания баллов. ':''}
      Проверьте расчёт и подтвердите заказ ещё раз.</p>
      ${gift&&!edit&&!staff&&html`<p>Подарок больше не действует. Дополнительная упаковка стоит ${money(items.find(i=>i.id===gift.id).unit)}.</p>
        <button class="link" name="action" value="recalc">Оставить ${gift.qty}</button>
        <button class="link" name="action" value="gift-${gift.id}">Убрать ${gift.gift} и пересчитать</button>`}
    </section>`}
    ${!m.choices&&m.errors.length>0&&m.b.action&&html`<section data-order-errors class="panel ord-alert" role="alert" tabindex="-1">
      ${m.errors.map(e=>html`<p>${e}</p>`)}</section>`}`;
  if(!staff&&!edit)return require('./v2Purchase')(m,notices,lines);
  return html`${staff?deskStyles:styles}<form method="post" class="form ord-form${staff?' df ord-desk':''}" data-checkout>
    ${field('attempt',token)}${m.csrfToken&&field('token',m.csrfToken)}${ctx.firstDraft&&field('draft',ctx.firstDraft.token)}
    ${staff&&html`<div class="df-main">`}
    <div ${staff&&html`class="df-box"`}><h1 class="h1">${edit?'Изменить заказ № '+o.id:staff?'Новый заказ':'Оформление заказа'}</h1>
      ${create?html`<div class="df-row"><strong>${memberLabel(ctx.iam.kind)} · ${ctx.user.name}</strong>
        <a href="${m.d.shadow?'/manager/v2-orders':'/manager/v2-orders/create'}">Сменить клиента</a></div>`:
        html`<p>${memberLabel(ctx.iam.kind)} · ${ctx.user.name}</p>`}
      ${ctx.agreement&&html`<p>Договорённость · ${ctx.agreement}</p>`}</div>
    ${notices}
    ${!m.choices&&html`<section class="${staff?'df-box':'panel'}"><h2>Товары</h2>
    ${unpriced.length>0&&html`<p class="ord-price-note">Укажите цену за упаковку и нажмите «Обновить состав».</p>`}
    ${lines(selection,staff||edit,{manager:staff,create,body:m.b})}
    ${items.filter(i=>i.autoGift).map(i=>html`<p>${i.name} · ${i.pack} · ${i.autoGift} шт. бесплатно
      <button class="link" name="action" value="skip-gift-${i.id}" formnovalidate>Отказаться от подарка</button></p>`)}
    ${d.declinedGifts?.length>0&&html`<button class="link" name="action" value="restore-gifts" formnovalidate>Вернуть доступные подарки</button>`}
    ${staff?managerPicker(m.catalog,{selected:selection}):html`<label>Добавить товар<select name="addProduct"><option value="">Выберите фасовку</option>
      ${m.catalog.filter(p=>p.price>0).map(p=>html`<option value="${p.id}">${[p.sku,p.name,p.pack,rub(p.price)].join(' · ')}</option>`)}</select></label>
      <button class="link" name="action" value="recalc" formnovalidate>Обновить состав</button>`}
    ${edit&&html`<p>Прежний итог · ${rub(o.total)}</p>`}
    </section>`}
    ${staff&&edit?html`<section class="panel"><h2>Условия получения и оплата</h2>
      ${m.warnings?.length>0&&html`<div class="ord-alert" role="alert"><h3>Сравните с исходным заказом</h3>
        ${m.warnings.map(w=>html`<p>${w}</p>`)}${lines(o.items)}${breakdown(o.details,o.points_used,false)}</div>`}
      ${ctx.linkedEdit&&html`<p role="alert">Изменения применятся сразу к заказу и связанному тестовому счёту.</p>`}
      ${summary(d,total,l.redeem)}<p>Проверьте новый итог. После сохранения он сразу появится в заказе покупателя.</p></section>`:
    html`<section class="${staff?'df-box':'panel'}">${shipViews.fields(m.d,m.quote,{staff:!!staff})}</section>
    <section class="${staff?'df-box':'panel'}"><h2>Баллы</h2>
     <label>Списать из доступных ${l.balance}<input type="number" name="redeem" value="${m.choices&&/^\d+$/.test(m.b.redeem)?m.b.redeem:l.redeem}" min="0" step="1" required></label>
     <small>Лимит для этой покупки · ${l.maxRedeem}</small>
     ${create&&l.maxRedeem>0&&html`<div class="iam-actions" data-redeem-actions hidden>
       <button class="df-link" type="button" data-redeem="${l.maxRedeem}">Списать максимум</button>
       <button class="df-link" type="button" data-redeem="0">Не списывать</button>
     </div>`}
     <p><button class="link" name="action" value="recalc" formnovalidate>Пересчитать итог</button></p></section>
     <label ${staff&&html`class="df-box"`}>Комментарий к заказу<textarea name="orderNote" maxlength="500">${d.orderNote}</textarea></label>`}
    ${staff&&html`</div>`}
    ${!m.choices&&html`<footer class="ord-send${staff?' df-box df-total':''}">
      ${staff&&html`<h2>Итого</h2><strong>${ctx.user.name}</strong><p data-recalc-hint hidden>Пересчитайте заказ после изменения состава или цены.</p>`}
      ${unpriced.length?html`<strong>Итог после ввода цены</strong>`:
        html`<details><summary>${amount(total,d.feeCents)}</summary>${breakdown(d,l.redeem)}</details>`}
      ${staff&&html`<button class="btn" name="action" value="recalc" data-price-recalc formnovalidate hidden>Пересчитать итог</button>`}
      <button class="btn" name="action" value="submit">${edit?'Сохранить изменения':staff?'Создать заказ':'Оформить заказ'}</button>
      ${schedulePickup&&!edit&&html`<p>Для согласования даты получения всей партии создайте заказ и откройте его карточку.</p>`}
      ${staff&&!edit&&!schedulePickup&&d.feeCents!==null&&((d.date&&d.warehouse)||d.method==='pickup')&&html`<button class="btn" name="action" value="confirm">Создать и подтвердить</button>`}
    </footer>`}</form>${staff&&!m.choices&&pickerScripts()}<script src="/v2Ord.js" defer></script>`;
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
  const pending=proposals.some(p=>!p.decision);
  const d=o.details,staff=ctx.manager,open=o.status==='new'&&!o.warehouse_status,cancelled=o.status==='cancelled';
  return html`${styles}<p><a href="${staff?'/manager/v2-orders':'/app/orders'}">← Заказы</a>${!staff&&html` · <a href="/app/shop">Продолжить покупки</a>`}</p>
    <section class="panel"><h1 class="h1">${o.v2Label||"Заказ № "+o.id}</h1>
      ${staff&&o.utNumber&&html`<button type="button" class="link" data-copy-ut="${o.utNumber}">Скопировать номер 1С</button>
        <span role="status" data-copy-result></span><script src="/v2CopyUt.js" defer></script>`}
      <h2>${o.warehouse_status?status(o):o.v2Stage||status(o)}</h2>
      ${o.warehouse_status&&html`<p>На сайте · ${ORDER_STATUS[o.status]} · Склад · ${ORDER_STATUS[o.warehouse_status]}</p>`}
      ${requested&&!cancelled&&html`<p>Менеджер проверяет возможность отмены.</p>`}
      ${cancelled&&o.points_used>0&&html`<p>Возвращено баллов · ${o.points_used}</p>`}
      ${open&&!o.warehouse_status&&!staff&&html`<p>${contactRequired?'Менеджер свяжется с вами, чтобы согласовать заказ.':'Менеджер проверяет заказ.'}</p>`}
      <h2>${amount(Math.round(Number(o.total)*100),d.feeCents)}</h2>
      <p>${d.paymentLabel}</p><p>${d.method==='pickup'?'Самовывоз':'Доставка'} · ${o.address}</p>
      ${!cancelled&&(d.method==='pickup'?html`
        ${d.desiredDate&&html`<p>Желаемый день · ${date(d.desiredDate)}</p>`}
        <p>${d.date?'Согласованная дата · '+date(d.date):d.needsApproval?'Срок согласует менеджер':'Ожидайте готовности заказа'}</p>
        ${!staff&&!o.shipped&&html`<p>Перед поездкой дождитесь сообщения о готовности всей партии.</p>`}`:
        html`<p>${date(d.date)||'Дату согласует менеджер'} ${d.interval}</p>`)}
      <p>Получатель · ${d.recipientName} ${d.recipientPhone}</p>
      ${d.wish&&html`<p>Пожелания · ${d.wish}</p>`}${d.comment&&html`<p>Комментарий · ${d.comment}</p>`}
      ${d.orderNote&&html`<p>Комментарий к заказу · ${d.orderNote}</p>`}
      ${!staff&&cancelled&&html`<a class="btn" href="/app/repeat?id=${o.id}">Вернуть товары в корзину</a>`}
      ${!staff&&!cancelled&&html`<div class="iam-actions">
        ${o.canRepeat&&html`<a class="btn" href="/app/repeat?id=${o.id}">Повторить заказ</a>`}
        ${open&&!o.warehouse_status&&!o.taken_at&&html`<a class="btn" href="/app/orders/${o.id}/edit">Изменить заказ</a>`}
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
    ${!staff&&proposals.length>0&&html`<section class="panel"><h2>Ваши изменения</h2>
      ${proposals.map(p=>proposalView(p,o,false))}</section>`}
    ${panels}
    <section class="panel"><h2>Состав заказа</h2>${currentTerms(model.current||model.stock)}${lines(model.current?.items||model.stock?.items||o.items,false,{manager:staff})}${breakdown(d,o.points_used,false)}
      ${Array.isArray(approved?.snapshot?.items)&&(+approved.snapshot.total!==+o.total||!require('node:util').isDeepStrictEqual(approved.snapshot.items,o.items))&&html`
       <details><summary>Что изменилось</summary><p>При подтверждении · ${rub(approved.snapshot.total)}</p>${lines(approved.snapshot.items)}</details>`}</section>
    ${staff&&!cancelled&&html`<section class="panel"><h2>Обработка заказа</h2>
      <p>${memberLabel(d.kind)} · Подтверждённых покупок · ${previous}</p>
      <p>${ctx.user.name} · ${ctx.user.phone} · ${require('./services/v2/ship').contactsList[d.contact]}</p>
      <p><a href="/manager/crm/orders/${o.id}">${open&&!o.taken_at&&ctx.work.worker===ctx.actor.id?
        'Взять в работу или записать контакт':'Перейти к задачам и контактам'}</a></p>
      ${model.agreementNote&&html`<p>Договорённость · ${model.agreementNote}</p>`}
      ${model.canEdit&&!pending&&html`<p><a class="btn ghost" href="/manager/v2-orders/${o.id}/edit">Изменить состав</a></p>`}
      ${proposals.map(p=>proposalView(p,o,true))}
      ${approved&&html`<p>Подтвердил · ${approved.name} · ${approved.created.toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</p>`}
      ${warehousePicker(o,model.stock)}
      ${model.pickup&&html`<p role="alert">Пункт выдачи изменился. ${model.pickup.points.length?
        'Согласуйте с покупателем пункт и дату самовывоза.':d.warehouse?'На складе заказа пока нет доступных пунктов выдачи.':
        'У заказа нет склада выдачи. Проверьте привязку пункта с администратором и согласуйте переоформление.'}</p>`}
      ${open&&!pending&&!model.current?.blocked&&(!model.stock||model.stock.check)&&(!model.pickup||model.pickup.points.length>0)&&html`<form method="post" class="form">
        ${model.stock&&html`<strong>Склад для подтверждения · ${model.stock.choices.find(x=>x.id===model.stock.warehouse).label}</strong>
          ${field('warehouse',model.stock.warehouse)}${field('warehouseCheck',model.stock.check)}`}
        ${field('revision',o.edit_revision)}${field('action','approve')}
        ${model.current?.changes?.length>0&&field('stockCheck',model.current.check)}
        ${model.pickup&&html`${field('pickupCheck',model.pickup.check)}
          <label>Пункт выдачи<select name="pickupPoint" required><option value="">Выберите пункт</option>
            ${model.pickup.points.map(p=>html`<option value="${p.point}">${p.city}, ${p.address} · ${p.hours}</option>`)}
          </select></label>`}
        ${(model.pickup||d.method==='pickup'&&model.current?.needsDate)&&html`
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
  return html`<section class="panel"><h1 class="h1">${staff?(rows.archive?'Архив заказов':'Заказы отдела'):'Мои заказы'}</h1>
    ${staff&&html`<nav class="iam-actions"><a class="btn" href="/manager/v2-orders/create">Создать заказ</a>
      <a href="/manager/v2-orders/create?mode=saved">Мои заявки</a></nav>
      <p><a href="/manager/v2-orders">Заказы отдела</a> · <a href="/manager/v2-orders?history=1">Архив заказов</a></p>`}
    ${staff&&require('./services/v2/crmOrderSearch').form(rows.search)}
    ${rows.paging&&html`<nav class="iam-actions">
      ${rows.paging.page>1&&html`<a href="?page=${rows.paging.page-1}">Предыдущая страница</a>`}
      ${rows.paging.more&&html`<a href="?page=${rows.paging.page+1}">Следующая страница</a>`}
    </nav>`}
    ${staff&&html`<p><a href="/manager/crm/clients">Клиенты</a> · <a href="/manager/crm/queue">Общая очередь</a></p>`}
    ${!rows.length&&html`<p>Заказов пока нет.</p>`}
    ${rows.map((o,index)=>html`${!staff&&(!index||rows[index-1].active!==o.active)&&html`<h2>${o.active?'Активные':'История'}</h2>`}
      <article><hr><h3><a href="${prefix}/${o.id}${rows.archive?'?history=1':''}">Заказ № ${o.id} · ${rub(o.total)}</a></h3>
      ${String(o.details.version)!=='2'&&html`<p>Прежний заказ · ${require('./html').date(o.created_at)}</p>`}
      ${staff&&o.ut_number&&html`<p>1С № ${o.ut_number}${!rows.archive&&!o.covered&&!o.ut_issue&&' · Ждем расходник'}</p>`}
      ${staff&&o.ut_issue&&html`<p role="alert">${o.ut_issue==='mismatch'?'Расхождение с 1С':'Проверьте обмен с 1С'}</p>`}
      ${staff&&o.bankPaid&&html`<p>Сбер · Оплачено${o.awaitingUt&&' · Ждём отражения в 1С'}</p>`}
      <p>${rows.archive&&o.handed&&!['delivered','cancelled'].includes(o.status)?'Отгружен':rows.archive||String(o.details.version)!=='2'||o.warehouse_status?ORDER_STATUS[orderStatus(o)]:o.pickup_hold&&o.status==='confirmed'&&!o.shipped?'Выдача приостановлена':o.delivery_status==='failed'?'Не удалось вручить заказ':o.status==='confirmed'&&o.shipped&&o.details.method==='delivery'?'У курьера':
        o.status==='confirmed'&&(o.ready||o.shipped)&&o.details.method==='pickup'?'Можно забирать':status(o)}${o.details.paymentLabel&&' · '+o.details.paymentLabel}</p></article>`)}</section>`;
}
module.exports={checkout,card,list,lines,summary,deskStyles,managerPicker,pickerScripts};
