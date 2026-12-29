const { html, rub } = require('./html');
const { normPhone, phoneSearch } = require('./input');
const { ORDER_STATUS, tgCard } = require('./views');
const intake = require('./onec/intake');
const CO = require('./checkout');
const { paymentLabel, onReceipt } = require('./paymentMethods');
const flow = require('./orderFlow');
const { orderStatus, deliveryLabel } = require('./orderStatus');
const { eventOrigin } = require('./orderAudit');
const warehouse = require('./warehouseLabel');
const { describe } = require('./pickup');
const pickupView = require('./pickupView');
const { toHouse } = require('./delivery/geo');
const products = require('./orderProducts');
const lineView = require('./orderLineView');
const utPayment = require('./utPaymentView');
const { paymentBadge } = require('./payments/orderLinkView');
const paymentView = require('./deskPaymentView');

const fmt = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
const stamp = date => fmt.format(date);
const { dueKopecks, unknownFee } = utPayment;
const amount = o => rub(dueKopecks(o)/100);
function courierMap(d, address) {
  if (d.method!=='courier') return '';
  const {city,street}=d.addr||{};
  const query=toHouse(city && street ? city+', '+street : d.address||address);
  if (!query) return '';
  return html`<small><a href="https://yandex.ru/maps/?text=${encodeURIComponent(query)}"
    target="_blank" rel="noopener noreferrer">Адрес на карте ↗</a></small>`;
}
const paymentStates = {
  paid: ['Оплачен','paid'], pending: ['Ожидает оплаты','pending'],
  expired: ['Не оплачен','pending'], reversed: ['Платёж отменён','reversed'],
  refunded: ['Оплата возвращена','neutral'], partial: ['Частичный возврат','pending'],
  review: ['Проверить оплату','pending'],
};
function paymentStatus(o) {
  const p=o.payment_check;
  if (!p) return ['Оплата не проверена','neutral'];
  if (o.details?.payment!=='online' || o.details.payment_review || unknownFee(o) ||
      p.revision!==o.edit_revision || p.amount!==dueKopecks(o) || !Object.hasOwn(paymentStates,p.state))
    return paymentStates.review;
  return paymentStates[p.state];
}
const missingDay = o => o.details?.method==='courier' && !o.details.date && !!o.details.delivery;
const editable = o => !o.cancel_request_id && !o.exchange && ['new','confirmed'].includes(o.status);
function state(o) {
  const status=orderStatus(o);
  return html`<span class="ds-state ds-${status}">${ORDER_STATUS[status]}</span>
    ${o.my_draft && !flow.editBlock(o) && html`<small class="ds-my-draft">Мой черновик</small>`}`;
}
const channel = o => o.created_by?'Менеджер':'Сайт';
function phoneLink(phone, stopped) {
  const number = !stopped && phoneSearch(phone) && normPhone(phone);
  return number ? html`<a class="ds-phone" href="tel:${number}" aria-label="Позвонить ${phone}">${phone}</a>` : phone;
}
const owner = o => o.assignable ? o.owner||'Без ответственного' : 'Только администратор';
function queueManager(o) {
  const manager = o.onec_manager_name;
  const differentOwner = o.owner_id && o.owner_id !== o.onec_manager_id;
  return html`
    ${manager && html`<small class="ds-manager">Менеджер · ${manager}</small>`}
    ${(!manager || differentOwner) && html`<small class="ds-manager">${o.assignable && o.owner ? 'Ответственный · ' : ''}${owner(o)}</small>`}`;
}
const remoteStatus = {КОбеспечению:'К обеспечению',Закрыт:'Закрыт',КВыполнению:'К выполнению'};
const exchange = {queued:'В очереди',working:'Идёт обмен',synced:'Проведён в 1С',done:'Завершено',error:'Требуется проверка'};
const actions = {confirmed:'Подтвердить заказ',shipped:'Отметить отгрузку'};
const special = ['amounts','series','delivery','error','manual','review','free'];
const seriesIssue=o=>o.series_alert && ['new','confirmed'].includes(o.status) &&
  (!o.exchange||o.exchange==='synced') ? o.series_alert : null;
const repeatLink=(base,id,subject)=>html`<a class="ds-repeat" href="${base}/new?repeat=${id}&subject=${subject}">Повторить и изменить</a>`;
const lockLabel=o=>html`<small class="ds-lock" data-editor="${o.id}" data-series-at="${seriesIssue(o)?.at||''}"
  data-order-status="${orderStatus(o)}" data-delivery-status="${o.delivery_status||''}"
  ${o.remote_shipment?.uncertain && 'data-stage-uncertain'}>${o.lock_id && 'Редактирует '+o.lock_name}</small>`;

const shipmentStatuses = {
  КОтгрузке:'К отгрузке', КОтбору:'К отбору', ВОтборе:'В отборе', КСборке:'К сборке',
  НаСборке:'На сборке', КПроверке:'К проверке', ВРаботе:'В работе', КВыполнению:'К выполнению',
};
function shipmentStatus(r) {
  if (r.deleted) return 'Помечен на удаление';
  if (!r.posted) return 'Черновик';
  return shipmentStatuses[r.status] || r.status || 'Статус не указан';
}
function shipment(o,detail=false) {
  const s=o.remote_shipment;
  const warning=s?.uncertain && html`<small class="ds-warn">Этап склада требует сверки</small>`;
  if (!s?.orders?.length) return warning;
  if (!detail) {
    if (warning) return warning;
    if (orderStatus(o)==='partial') return '';
    const labels=[...new Set(s.orders.map(shipmentStatus))];
    if (labels.length===1 && labels[0]===ORDER_STATUS[orderStatus(o)]) return '';
    return html`<small class="ds-shipment">${s.orders.length===1?'Ордер':'Ордера'} · ${labels.join(', ')}</small>`;
  }
  const time=new Date(s.checkedAt);
  return html`<div class="ds-tip">
    ${warning}
    ${s.orders.map(r=>html`<p>Расходный ордер${r.number && ' № '+r.number} · <b>${shipmentStatus(r)}</b></p>`)}
    ${!warning && orderStatus(o)==='partial' && html`<small>По проведённым ордерам отгружена только часть товаров.</small>`}
    ${s.checkedAt && Number.isFinite(+time) && html`<small>По данным 1С на ${stamp(time)} МСК</small>`}
  </div>`;
}

const warningText = {
  mismatch:'Суммы не совпадают', missing:'Нет проведённого счёта',
  ambiguous:'Найдено несколько счетов', invalid:'Не удалось сверить суммы',
};
function amountWarning(o,detail=false) {
  const w=o.remote_shipment?.warning;
  if (!w) return html`<div data-amount-version="" hidden></div>`;
  const money=n=>Number.isFinite(n)?rub(n):'нет данных';
  const collect=Number.isFinite(w.collect) || (o.details?.method==='courier' && onReceipt(o.details.payment));
  return html`<div class="ds-amounts" data-amount-version="${o.amount_version}" role="note">
    <strong>${warningText[w.kind]||'Проверьте суммы в 1С'}</strong>
    <span>Заказ 1С <b>${money(w.order)}</b></span>
    <span>Счёт <b>${money(w.invoice)}</b></span>
    ${collect && html`<span>К получению курьером <b>${money(w.collect)}</b></span>`}
    ${detail && html`<span>${collect?'Уточните сумму у логиста до расчёта с клиентом.':'Сверьте заказ и счёт в 1С перед оплатой.'}</span>`}
  </div>`;
}

// Только параметры нашей очереди, без перенаправлений на произвольный URL.
function search({view,q,subject,source,page,team,owner,extra}, row) {
  const params=new URLSearchParams();
  if (team) params.set('team','1');
  if (team && owner && !extra?.owner) params.set('owner',owner);
  if (view && view!=='open') params.set('view',view);
  if (q) params.set('q',q);
  if (subject) params.set('subject',subject);
  if (source && !extra?.source) params.set('source',source);
  require('./deskOrderFilters').append(params,extra);
  if (page>1) params.set('page',page);
  if (row>0) params.set('row',row);
  return params.size?'?'+params:'';
}

function nextStep(o, admin, team) {
  if (o.cancel_request_id) return html`<small class="ds-warn">${admin?'Проверить отмену':'Отмена на проверке'}</small>`;
  if (o.exchange==='error') return admin?html`<small class="ds-warn">Проверить обмен с 1С</small>`:'';
  if (['queued','working'].includes(o.exchange)) return html`<small>Ждём ответ 1С</small>`;
  if (['delivered','cancelled'].includes(o.status)) return '';
  if (seriesIssue(o)) return html`<small class="ds-warn">Заменить серию${o.series_alert.sku?' · '+o.series_alert.sku:''}</small>`;
  if (admin && !o.exchange && o.onec_review) return html`<small class="ds-warn">Проверить в 1С</small>`;
  if ((admin && o.remote_shipment?.warning) || o.remote_shipment?.uncertain) return '';
  if ((admin||team) && o.assignable && !o.owner_id) return html`<small>Назначить ответственного</small>`;
  if (o.warehouse_status || o.warehouse_state==='locked') {
    if (orderStatus(o)==='shipped' && o.delivery_status) return html`<small>${deliveryLabel(o)}</small>`;
    return '';
  }
  if (o.exchange && !flow.nextStatuses(o).length) return admin?html`<small class="ds-warn">Сверить с 1С</small>`:'';
  if (editable(o) && (unknownFee(o)||missingDay(o))) return html`<small class="ds-attention">${unknownFee(o)?'Согласовать доставку':'Назначить дату доставки'}</small>`;
  if (o.dispatch && o.status==='confirmed') return html`<small>Ожидает ордера</small>`;
  return o.status==='confirmed'?html`<small>Отметить отгрузку</small>`:'';
}

function frame(base,title,content,{newOrder=false,data,back,backLabel,team,editing=false}={}) {
  const admin = base==='/admin/desk';
  return html`<link rel="stylesheet" href="/desk.css?v=22">
  <script defer src="/desk.js?v=11"></script>
  <div class="desk" data-locks="${base}/locks">
    <nav class="ds-nav ds-toolbar" aria-label="Рабочее место">
      ${data ? html`<a href="${admin?'/admin/orders':'/manager'+search({team,owner:data.owner})}">← ${admin?'Админка':team?'Клиенты отдела':'Мои клиенты'}</a>`
        : html`<a href="${back||base}">← ${backLabel||(editing?'К заказу':'Очередь заказов')}</a>`}
      ${data && !admin && html`<a href="${base}/archive">Архив заказов</a>`}
      ${admin && html`<a href="/admin/users?role=manager">Менеджеры</a>`}
      ${(admin || data?.lead) && html`<a href="${require('./config').iamEnabled()?'/manager/terms':'/manager/offers'}">Акции</a>`}
      ${data && html`<div class="ds-nav ds-alerts">
        ${special.filter(v=>data.filters[v] && (data.counts[v]>0 || data.view===v || v==='free'||v==='series')).map(v=>html`<a
          ${v==='series'&&html`data-series-count="${data.counts[v]}" ${!data.counts[v]&&data.view!==v&&'hidden'}`}
          class="${v==='delivery'?'ds-attention':v==='free'?'':'ds-warn'}" aria-current="${data.view===v?'page':'false'}"
          href="${base+search({...data,view:v===data.view?'open':v,page:1})}">${data.filters[v]} · ${data.counts[v]}${data.view===v?' ×':''}</a>`)}
      </div>`}
    </nav>
    ${(!back||newOrder||editing) && html`<div class="ds-head"><h1>${title}</h1>
      ${!newOrder && !editing && html`<a class="ds-btn" href="${base}/new${search({team,subject:data?.subject})}">＋ Создать заказ</a>`}
    </div>`}${content}
  </div>`;
}

function queue(base,data,buyer,archive,archivePage,user) {
  const {rows,filters,counts,view,page,pages,q,source,subject,lead,team}=data;
  const href=(view,page=1)=>base+search({...data,view,page});
  const toggle = active => base+search({view:view==='free'?'open':view,team:active,source,q,
    extra:active?data.extra:{...data.extra,owner:undefined},
    subject:active||!buyer?.teamOrder?subject:''});
  return html`
  ${base==='/manager/orders' && tgCard(user, { orders: true })}
  <aside class="ds-series-note" data-series-inbox="${base}" role="status" aria-live="polite" hidden></aside>
  ${base==='/manager/orders' && html`<nav class="ds-filters ds-team" aria-label="Область работы">
    <a href="${toggle(false)}" aria-current="${team?'false':'page'}">Мои заказы</a>
    <a href="${toggle(true)}" aria-current="${team?'page':'false'}">Весь отдел</a>
  </nav>`}
  ${buyer && html`<div class="ds-banner">Заказы клиента · ${buyer.name||'Контакт № '+buyer.subject.slice(1)}
    <a href="${base}/new?subject=${subject}${team?'&team=1':''}">Оформить ещё один</a></div>`}
  ${require('./deskOrderControls')(base,data,search)}
  ${rows.length ? html`<section class="ds-orders">
    <div class="ds-line ds-labels"><span>Заказ · МСК</span><span>Покупатель</span><span>Получение</span><span>Статус и действие</span><span>Сумма</span></div>
    ${rows.map((o,index)=>{
      const d=o.details||{}, pickup=d.method==='pickup';
      return html`<div class="ds-line ds-row" id="order-${o.id}">
        <a class="ds-order-link" href="${base}/${o.id}${search(data,index)}">
          ${o.remote_number
            ? html`<div class="ds-queue-ref">
                <div><b>№ ${o.id}</b> <span class="ds-queue-number">1С № ${o.remote_number}</span></div>
                <small><span>${channel(o)}</span> <span>${stamp(o.created_at)}</span></small>
              </div>`
            : html`<b>№ ${o.id}</b> · ${channel(o)}<small>${stamp(o.created_at)}</small>`}
        </a>
        <div class="ds-person"><b>${o.name}</b>
          ${o.matchedKennels?.length>0 && html`<small>Питомник · ${o.matchedKennels.join(' · ')}</small>`}
          ${o.stopped && html`<small class="ds-warn">Не связываться</small>`}
          ${o.phone && html`<small>${phoneLink(o.phone,o.stopped)}</small>`}</div>
        <div class="ds-delivery">${pickup?'Самовывоз':d.method==='courier'?'Курьер':'Получение'}
          <small>${pickup?describe(d):[d.addr?.city, d.method?CO.deliveryDay(d):o.address,d.slot].filter(Boolean).join(' · ')}</small>
          ${pickup && d.pickup_location?.note && html`<small>${d.pickup_location.note}</small>`}
          ${queueManager(o)}
        </div>
        <div class="ds-badge">${state(o)}${utPayment.render(o)}${paymentView.progress(o,true)}${shipment(o)}${lockLabel(o)}${nextStep(o,base==='/admin/desk',lead&&team)}</div>
        <div class="ds-price"><b>${amount(o)}</b><small>${o.items.reduce((s,i)=>s+i.qty,0)} шт.${unknownFee(o)?' · без доставки':''}</small></div>
        ${base==='/admin/desk' && amountWarning(o)}
      </div>${buyer && html`<div class="ds-again"><span>${products.title(o.items[0],data.links?.get(o.items[0]))}${o.items.length>1?' и ещё '+(o.items.length-1):''}</span>${repeatLink(base,o.id,subject)}</div>`}`;
    })}
  </section>`:archive.length?'':html`<section class="ds-box ds-empty"><h2>Заказов в этой выборке нет</h2>
    ${buyer && (q||source||data.owner||view!=='all')
      ? html`<a href="${base+search({team,view:'all',subject})}">Показать все заказы клиента</a>`
      : html`<a href="${base+search({team,view:'all'})}">Показать все доступные заказы</a>`}</section>`}
  ${(pages>1||page>1) && html`<nav class="ds-pages">
    ${page>1 && html`<a href="${href(view,page-1)}">← Назад</a>`}
    <span>${page} из ${pages}</span>
    ${page<pages && html`<a href="${href(view,page+1)}">Дальше →</a>`}
  </nav>`}
  ${(archive.length || archivePage>1) ? html`<section id="archive" class="ds-box ds-old"><h2>Прошлые заказы из 1С${data.archiveCount?' · '+data.archiveCount:''}</h2>
    ${archive.slice(0,10).map(a=>html`<div class="ds-old-row">
      <div class="ds-pair"><a href="${base==='/admin/desk'?'/admin/breeders/order/'+a.id:base+'/archive/'+a.id+'?subject='+subject}"><b>№ ${a.num} · ${a.day} →</b></a>
        ${a.can_repeat && repeatLink(base,'a'+a.id,subject)}</div>
      <small>${a.status} · ${a.posted?'Проведён':'Не проведён'}</small>
      ${utPayment.render(a,{archive:true})}
      ${a.items.map(l=>html`<small>${products.title(l,data.links?.get(l))} × ${l.pack>0?l.pack:l.qty}${l.cancelled?' · Отменено':''}</small>`)}
    </div>`)}
    <nav class="ds-pages">
      ${archivePage>1 && html`<a href="${href('all')}&archivePage=${archivePage-1}#archive">← Новее</a>`}
      ${archive.length>10 && html`<a href="${href('all')}&archivePage=${archivePage+1}#archive">Старше →</a>`}
    </nav>
  </section>`:''}`;
}

function availabilityLine(item, snapshot) {
  if (!snapshot) return '';
  const row = snapshot.get(item.product_id);
  if (!row || (item.sku && row.sku !== item.sku)) return html`<small>Проверьте артикул в каталоге</small>`;
  if (!row.store_stock) return row.stock == null ? html`<small>Остатки · нет данных</small>` : html`<small>По каталогу · ${row.stock} шт.</small>`;
  return html`<div class="ds-stock" role="group" aria-label="Остатки по складам">
    ${require('./cities').stores.map(s => {
      const count = row.store_stock[s] ?? 0;
      return html`<span class="${count>0?'ds-available':''}">${warehouse(s)} <b>${count} шт.</b></span>`;
    })}
    </div>
    ${row.stock_snapshot_at && html`<small>Данные на ${stamp(row.stock_snapshot_at)} МСК</small>`}`;
}


function sideList(base,data,id) {
  const {rows,view,page,pages,filters}=data;
  if (!rows.length) return html`<aside class="ds-side ds-box">В этой выборке больше нет заказов.<a href="${base}">В работу →</a></aside>`;
  return html`<aside class="ds-side"><nav class="ds-orders" aria-label="Очередь заказов">
    <div class="ds-pair ds-labels">${view==='all' && data.subject && !data.source ? 'Без архива 1С' : filters[view]} · ${data.counts[view]} <a href="${base+search(data)}">Все строки</a></div>
    ${rows.map((r,index)=>html`<a class="ds-compact" href="${base+'/'+r.id+search(data,index)}" aria-current="${r.id===id?'page':'false'}">
      <div class="ds-pair"><b>№ ${r.id}</b>${state(r)}</div>
      <div class="ds-pair"><b>${r.name}</b><b>${amount(r)}</b></div>
      ${utPayment.render(r)}${paymentView.progress(r,true)}${shipment(r)}${lockLabel(r)}${nextStep(r,base==='/admin/desk')}
      ${base==='/admin/desk' && html`<strong class="ds-warn" data-amount-version="${r.amount_version}" ${!r.remote_shipment?.warning && 'hidden'}>${r.remote_shipment?.warning && 'Сверить суммы'}</strong>`}
    </a>`)}
  </nav>${pages>1 && html`<div class="ds-pages">
    ${page>1 && html`<a href="${base+search({...data,page:page-1})}">← Назад</a>`}
    ${page} из ${pages}
    ${page<pages && html`<a href="${base+search({...data,page:page+1})}">Дальше →</a>`}
  </div>`}</aside>`;
}

function deliveryEditor(o,runs,fields,url) {
  if (!editable(o) || o.details?.method!=='courier') return '';
  const fee=unknownFee(o), date=!o.details.date;
  if (!fee && !date) return '';
  return html`<details class="ds-delivery-editor">
    <summary class="ds-pair"><b>${fee?'Доставка по согласованию':'Дата не выбрана'}</b>
      <span class="ds-btn">${fee?'Согласовать доставку':'Назначить дату'}</span>
    </summary>
    <form method="post" class="ds-controls" action="${url}">${fields}
      ${date && runs.length>0 && html`<label>Согласованный рейс
        <select name="agreed_run"><option value="">Не назначен</option>
          ${runs.map(r=>html`<optgroup label="${r.warehouse} · ${r.route}">
            ${r.dates.map(day=>html`<option value="${r.zoneId}/${day}">${CO.dayText(day)} · ${r.warehouse} · ${r.route}</option>`)}
          </optgroup>`)}
        </select></label><small>Выберите рейс или укажите отдельную дату.</small>`}
      ${date && html`<label>Согласованная дата доставки
        <input type="date" name="agreed_day" min="${require('./delivery/runs').moscowDay()}"></label>`}
      ${fee && html`<label>Стоимость доставки, ₽
        <input type="text" inputmode="decimal" name="fee" placeholder="Например, 350" maxlength="10" pattern="[0-9]{1,7}([.,][0-9]{1,2})?">
      </label><small>Для бесплатной доставки введите 0. Цена будет видна покупателю.</small>`}
      ${intake.canRetry(o) && require('./onec/orderRouting').manualCourier(o.details,o.created_by) &&
        html`<small>После сохранения сайт проверит заказ и отправит его в 1С, если все данные заполнены верно.</small>`}
      <button class="ds-btn" name="status" value="${o.status}">Сохранить доставку</button>
    </form>
  </details>`;
}

// Действия из сохранённой карточки недоступны до свежей проверки 1С.
const warehouseGuard = o => o.warehouse_check && 'data-warehouse-action hidden inert';
function warehouseNotice(o,href) {
  if (!o.warehouse_check) return '';
  const {reason}=require('./onec/warehouse');
  return html`<div class="ds-tip ds-pair" data-warehouse-check="${o.warehouse_check}"
      data-locked="${reason('locked')}" data-unknown="${reason('unknown')}">
    <span role="status">Проверяем в 1С, начал ли склад сборку…</span>
    <button type="button" class="ds-btn ds-soft" hidden>Проверить ещё раз</button>
    <a href="${href}" hidden>Обновить заказ</a>
    <noscript>Для проверки и изменения заказа включите JavaScript.</noscript>
  </div>`;
}

function cancellation(o,admin,request,fields,url) {
  const review = require('./cancelPayment').reason(o), ask = review && !admin;
  if (o.cancel_request_id && !admin) return html`<p class="ds-tip">Запрос на отмену у администратора. Дождитесь решения.</p>`;
  if (!o.cancel_request_id && !flow.nextStatuses(o).includes('cancelled')) return '';
  return html`<details class="ds-cancel" ${o.cancel_request_id ? 'open' : warehouseGuard(o)}>
    <summary>${o.cancel_request_id?'Проверить запрос на отмену':ask?'Запросить отмену':'Отменить заказ'}</summary>
    <form method="post" class="ds-controls" action="${url}">${fields}
      ${o.cancel_request_id && html`<input type="hidden" name="request_id" value="${o.cancel_request_id}">
        <p>${request?.name} · ${request?.note}</p>`}
      <label>${o.cancel_request_id?'Причина решения':'Причина отмены'}
        <textarea name="note" rows="2" required maxlength="1000"></textarea></label>
      ${ask ? html`<small>${review} До решения администратора заказ и баллы останутся без изменений.</small>` :
        html`<small>${!review && o.exchange && 'Перед отменой проверим оплату и склад в 1С. '}Отмену нельзя отозвать.${o.points_used?' После подтверждения отмены клиенту вернутся баллы.':''}</small>
          ${review && html`<label class="ds-check"><input type="checkbox" name="reviewed" value="yes" required>
            Оплата проверена. Подтверждаю отмену. Возврат денег оформляется отдельно.</label>`}`}
      ${(!o.exchange||o.warehouse_state==='clear') && html`<button class="ds-btn" name="status" value="${ask?'request_cancel':'cancelled'}" ${warehouseGuard(o)} ${o.warehouse_check && 'disabled'}>${ask?'Передать администратору':'Отменить заказ № '+o.id}</button>`}
      ${o.cancel_request_id && html`<button class="ds-btn ds-soft" name="status" value="reject_cancel" formnovalidate>Отклонить запрос</button>`}
    </form>
  </details>`;
}

function lockPanel(base,o,token,data,row) {
  const path=base+'/'+o.id, query=search(data,row);
  return html`<div class="ds-lock-panel" role="status" data-lock-id="${o.lock_id}" ${!o.lock_id && 'hidden'}>
    ${lockLabel(o)}
    <span>${o.lock_id && 'Заказ доступен только для просмотра.'}</span>
    <a href="${path+query}" hidden>Обновить заказ</a>
    ${o.lock_id && (data.lead || base==='/admin/desk') && html`<details class="ds-unlock">
      <summary>Снять блокировку</summary>
      <form method="post" action="${path+'/unlock'+query}">
        <input type="hidden" name="token" value="${token}">
        <input type="hidden" name="lock_id" value="${o.lock_id}">
        <p>Сотрудник больше не сможет сохранить изменения из открытой формы.</p>
        <button class="ds-btn">Подтвердить снятие блокировки</button>
      </form>
    </details>`}
  </div>`;
}

// Подтверждение правки сотрудника тоже приходит с source='onec', но
// инициатор у него есть. Пометку ставим только на входящие изменения.
function incomingItemLabel(event,change) {
  if (event.source!=='onec' || event.actor || !change.item || change.personal) return '';
  const {fromQty,toQty}=change.item;
  return !fromQty?'Добавлено в 1С':!toQty?'Удалено в 1С':'Количество изменено в 1С';
}

function itemNotice(events) {
  // История идёт от новых событий к старым. Смена статуса или счёта
  // не должна скрывать последнее изменение состава.
  const event=events.find(e=>e.changes?.some(c=>c.item));
  const rows=event?.changes.filter(c=>incomingItemLabel(event,c));
  if (!rows?.length) return '';
  return html`<div class="ds-tip" role="note">
    ${rows.slice(0,3).map(c=>{
      const {sku,fromQty,toQty}=c.item;
      const count=fromQty&&toQty?fromQty+' → '+toQty:fromQty||toQty;
      return html`<div><b>${incomingItemLabel(event,c)}</b> · ${sku?'арт. '+sku:c.label} · ${count} шт.</div>`;
    })}
    <small>${stamp(event.created)} МСК${rows.length>3?' · Ещё '+(rows.length-3)+' в истории':''}</small>
  </div>`;
}

function historyEvent(e,stopped,admin) {
  if (!admin && e.source==='onec' && !e.actor) {
    const changes=e.changes?.filter(c=>c.label!=='Сверка сумм');
    if (e.changes?.length && !changes.length && e.from_status===e.status) return '';
    e={...e,changes,note:e.note==='Проверьте счёт и сумму к получению'?'Сверка документов 1С':e.note};
  }
  const observation=e.source==='onec' && !e.actor && e.from_status===e.status && !e.changes && e.note;
  if (observation) return html`<div class="ds-event">
    <b>${e.note}</b><small>Обнаружено ${stamp(e.created)} МСК</small></div>`;
  const origin=eventOrigin(e);
  const author=origin==='onec'?'1С'+(e.name?' · инициатор '+e.name:'')
    : origin==='site'?e.name||'Сотрудник':e.name;
  const title=!e.from_status?'Заказ создан':e.from_status!==e.status
    ? ORDER_STATUS[e.from_status]+' → '+ORDER_STATUS[e.status]
    : origin==='site'?'Заказ изменён на сайте':e.changes?'Заказ изменён':'Запись сотрудника';
  return html`<div class="ds-event">
    <b>${title}</b>
    <small>${stamp(e.created)} · ${author}</small>
    ${e.note && !(e.changes && e.note.startsWith('Заказ изменён\n')) && html`<p>${e.note}</p>`}
    ${eventChanges(e,stopped)}</div>`;
}

function eventChanges(event,stopped) {
  const rows=event.changes?.filter(c=>!c.personal || !stopped);
  if (!rows?.length) return '';
  return html`<details class="ds-changes" ${rows.some(c=>incomingItemLabel(event,c)) && 'open'}><summary>Что изменилось · ${rows.length}</summary>
    ${rows.map(c=>html`<div><b>${[incomingItemLabel(event,c),c.label].filter(Boolean).join(' · ')}</b>
      <span><small>Было</small>${c.from||'—'}</span>
      <span><small>Стало</small>${c.to||'—'}</span></div>`)}
  </details>`;
}

function seriesPanel(o,href,canEdit) {
  const issue=seriesIssue(o);
  const options=o.seriesOptions;
  return html`<section class="ds-series-note" id="ds-series-note" role="alert" data-order="${o.id}"
      data-notice-at="${issue?.at||''}" ${!issue&&'hidden'}>
    ${issue&&html`<b>${issue.edit?'Правка не записана в 1С':'Заказ не отправлен в 1С'} · проверьте серии</b>
      <div>${issue.message}</div>
      ${issue.edit&&html`<small>В 1С сохранился прежний состав.${o.my_draft?' Ваши изменения остались в черновике.':''}</small>`}
      ${options?.series.length>0&&html`<strong ${warehouseGuard(o)}>${warehouse(issue.store)} · доступные серии</strong>
        <ul ${warehouseGuard(o)}>${options.series.slice(0,4).map(l=>html`<li>${l.label} · <b>${l.packs} шт.</b></li>`)}</ul>
        ${options.series.length>4&&html`<small ${warehouseGuard(o)}>Ещё ${options.series.length-4} в подборе</small>`}
        ${options.series.reduce((n,l)=>n+l.packs,0)>options.limit&&html`<small ${warehouseGuard(o)}>Общий лимит склада · ${options.limit} шт.</small>`}`}
      ${options&&(!options.series.length||options.limit<issue.qty)&&html`<small ${warehouseGuard(o)}>На весь объём партий не хватает. Уменьшите количество или выберите автоподбор с обеспечением недостающего товара.</small>`}
      ${canEdit&&html`<a class="ds-btn" data-write href="${href}#df-series-notice" ${warehouseGuard(o)}>Подобрать замену</a>`}`}
  </section>`;
}

function orderNumber(o) {
  const number=o.remote_number?.trim();
  const pending=!o.readOnly && ['queued','working'].includes(o.exchange);
  if (!number && !pending) return '';
  return html`<div class="ds-onec-ref" data-number-order="${o.id}" ${pending&&!number&&'data-await-number'}
    ${pending&&o.payment_choice&&!o.payment_choice.error&&'data-await-payment'}>
    <b role="status" aria-live="polite">${number?'1С № '+number:'Ожидаем номер заказа 1С…'}</b>
    <button class="ds-btn ds-soft" type="button" data-copy-number="${number}" ${!number&&'hidden'}
      aria-label="Скопировать номер заказа 1С">Скопировать</button>
    <span role="status" class="ds-copy-result"></span>
  </div>`;
}

function detail(base,o,events,token,assign,snapshot,runs,data,row) {
  const d=o.details||{},admin=base==='/admin/desk',readOnly=!!o.readOnly;
  const profile=admin?(o.subject.startsWith('c')?'/admin/breeders/contact/'+o.subject.slice(1):'/admin/users/'+o.user_id):'/manager/'+o.subject+search({team:data.team,owner:data.owner});
  const url=base+'/'+o.id+'/status'+search(data,row);
  const fields=html`<input type="hidden" name="token" value="${token}"><input type="hidden" name="from" value="${o.status}">
    <input type="hidden" name="stage" value="${o.warehouse_status||''}">
    <input type="hidden" name="delivery_stage" value="${o.delivery_status||''}">
    <input type="hidden" name="edit_revision" value="${o.edit_revision}">
    <input type="hidden" name="last_event" value="${events[0]?.id||0}">`;
  const retry=!readOnly&&o.retry_edit&&o.warehouse_state==='clear';
  const reconcile=!admin && !readOnly && data.lead && require('./deskReconcile').available(o);
  const blocked=readOnly||retry?null:flow.editBlock(o);
  const missingNumber=!readOnly&&o.exchange==='error'&&!o.remote_number&&!o.remote_ref;
  const deliveryRetry=require('./onec/deliveryRetry');
  const safeReason=[deliveryRetry.incomplete,deliveryRetry.duplicate,deliveryRetry.exists].includes(o.exchange_error);
  const [statusLabel,tone]=paymentStatus(o);
  const delivery=deliveryLabel(o);
  const next=flow.nextStatuses(o).find(s=>s!=='cancelled' && (admin || s!=='confirmed'));
  const request=events.find(e=>e.id===o.cancel_request_id);
  return html`<div class="${readOnly?'ds-col':'ds-grid'}">
    ${!readOnly && sideList(base,data,o.id)}
    <div class="ds-col">
      <section class="ds-box ds-summary">
        <div class="ds-pair ds-order-head">
          <div class="ds-order-numbers"><h1>Заказ № ${o.id}</h1></div>
          <div class="ds-order-states">${state(o)}
            ${utPayment.badge(o)}
            ${o.checkoutLink ? paymentBadge(o.checkoutLink) : !o.ut_payment && html`<span class="ds-state ds-payment-${tone}">${statusLabel}</span>`}</div>
        </div>
        ${orderNumber(o)}
        ${missingNumber&&html`<div class="ds-tip" role="status">
          ${o.canChoosePoint?html`<b>Заказ не отправлен в 1С</b>
            <p>Не удалось однозначно определить точку доставки. Проверьте адрес и зону.</p>
            <a class="ds-btn ds-soft" data-write href="${base}/${o.id}/delivery-point${search(data,row)}">Проверить точки доставки</a>`
           :html`<b>Номер заказа 1С не получен</b><p>${safeReason?o.exchange_error:'Обмен остановлен. До сверки с администратором не создавайте заказ повторно.'}</p>`}
        </div>`}
        <small>${channel(o)} · ${stamp(o.created_at)} МСК${admin?' · '+owner(o):''}</small>
        ${itemNotice(events)}
        ${admin && amountWarning(o,true)}
        ${shipment(o,true)}
        ${readOnly ? html`<small>Только просмотр · ${owner(o)}</small>` : lockPanel(base,o,token,data,row)}
        ${!readOnly&&warehouseNotice(o,base+'/'+o.id+search(data,row))}
        ${!readOnly&&seriesPanel(o,base+'/'+o.id+'/edit'+search(data,row),!o.lock_id&&!blocked&&!retry)}
        ${retry&&!o.lock_id&&html`<form method="post" action="${url}" class="ds-tip" ${warehouseGuard(o)}>
          ${fields}<b>Предыдущая правка не записана в 1С</b>
          <p>В заказе пока прежний состав. При повторе недостающее количество попадёт в 1С «К обеспечению».</p>
          ${eventChanges(o.retry_edit,o.stopped)}
          <p>Товары после правки · ${rub(o.retry_edit.total)}</p>
          <button class="ds-btn" data-write name="status" value="retry_edit" ${warehouseGuard(o)} ${o.warehouse_check && 'disabled'}>Повторить отправку правки в 1С</button>
        </form>`}
        ${!missingNumber && !readOnly && !o.lock_id && !retry && (!seriesIssue(o)||blocked) && (blocked
          ? html`<small>${blocked} ${['queued','working'].includes(o.exchange)&&html`<a data-refresh-exchange href="${base}/${o.id}${search(data,row)}">Обновить статус</a>`}</small>`
          : html`<a class="ds-btn ds-soft" data-write href="${base}/${o.id}/edit${search(data,row)}" ${warehouseGuard(o)}>${o.my_draft?'Продолжить редактирование':'Изменить заказ'}</a>`)}
        ${!admin && !readOnly && html`<div class="ds-pair ds-tip"><b>${o.owner_id?'Ответственный · '+o.owner:'Без ответственного'}</b>
          ${data.lead && !o.lock_id && !o.stopped && html`<a data-write href="${profile}${profile.includes('?')?'&':'?'}assign=1#responsible">${o.owner_id?'Передать клиента':'Назначить ответственного'} →</a>`}</div>`}
        ${o.onec_manager_name && html`<p><b>Менеджер 1С</b> · ${o.onec_manager_name}</p>`}
        <div class="ds-pair"><h2>${readOnly ? o.name : html`<a href="${profile}">${o.name} →</a>`}</h2>
          ${o.stopped?html`<b class="ds-warn">Не связываться ${o.phone}</b>`:phoneLink(o.phone,o.stopped)}
        </div>
        ${o.kennelNames?.length ? html`<p><b>${o.kennelNames.length===1?'Питомник':'Питомники'}</b> · ${o.kennelNames.join('; ')}</p>`
          : o.kennel && html`<p>${o.kennel}</p>`}
        ${(d.orderWarehouse||d.division) && html`<div class="ds-method">
          ${d.orderWarehouse && html`<div><b>Склад заказа</b><small>${warehouse(d.orderWarehouse)}</small></div>`}
          ${d.division && html`<div><b>Подразделение</b><small>${d.division.name}</small></div>`}
        </div>`}
        <div class="ds-method">
          <div><b>${CO.METHODS[d.method]||'Получение'}</b>
            <small>${d.method==='pickup' && d.point ? pickupView.summary(d) : d.address||o.address}</small>
            ${courierMap(d,o.address)}
            ${d.delivery && html`<small>${d.delivery.route?d.delivery.warehouse+' · '+d.delivery.route:
              require('./onec/orderRouting').manualCourier(d,o.created_by)?'Доставка вне расписания':'Маршрут требует согласования'}</small>`}
            ${d.method==='courier' && html`<small>${CO.deliveryDay(d)} ${d.slot}</small>`}
            ${d.addr_note && html`<small>${d.addr_note}</small>`}
            ${(d.method==='courier'||o.status==='delivered') && html`<strong class="ds-delivery-stage">${delivery}</strong>`}
            ${o.delivery_status==='courier' && !['shipped','delivered','cancelled'].includes(orderStatus(o)) &&
              html`<small class="ds-warn">Склад изменил этап. Уточните у курьера, где заказ.</small>`}
          </div>
          <div><b>Оплата</b><small>${paymentLabel(d)||'Не указана'}</small>
            ${utPayment.render(o,{detail:true})}
            ${!o.checkoutLink && (!o.ut_payment || o.payment_check) && html`<strong class="ds-payment-${tone}">${o.ut_payment && 'Сбер · '}${statusLabel}</strong>`}
            ${!o.checkoutLink && o.payment_check?.checkedAt && html`<small>Сверка со Сбером · ${stamp(new Date(o.payment_check.checkedAt))} МСК</small>`}
          </div>
        </div>
        ${paymentView.progress(o)}
        ${paymentView.editor(o,base+'/'+o.id+'/payment-method'+search(data,row),token)}
        ${paymentView.panel(o,base+'/'+o.id+'/payment'+search(data,row),token)}
        ${d.buyer && html`<p>Заказчик · ${d.buyer.name} ${phoneLink(d.buyer.phone,o.stopped)}</p>`}
        ${(d.name||d.phone) && (d.for_other || d.name!==o.name || d.phone!==o.phone) && html`<p>Получатель · ${d.name} ${phoneLink(d.phone,o.stopped)}</p>`}
        ${d.contact && (!admin||!o.stopped) && html`<small>Связь · ${{call:'Телефон',telegram:'Telegram',whatsapp:'WhatsApp'}[d.contact]}</small>`}
        ${o.comment && html`<p class="ds-tip">Комментарий · ${o.comment}</p>`}
        ${!o.stopped && o.displayNotes?.order && html`<p class="ds-tip"><b>Комментарий к заказу в 1С</b><br>${o.displayNotes.order}</p>`}
        ${!o.stopped && o.displayNotes?.delivery && html`<p class="ds-tip"><b>Дополнительная информация по доставке</b><br>${o.displayNotes.delivery}</p>`}
        ${o.manager_note && html`<p>Сообщение клиенту · ${o.manager_note}</p>`}
        ${o.desk_guest && html`<small>Клиент без кабинета. Телефон не подтверждён, автоматическое создание клиента в 1С недоступно.</small>`}
        ${!readOnly && o.assignable && html`<div class="ds-nav"><a href="${base+search({team:data.team,view:'all',subject:o.subject})}">Заказы клиента</a>
          <a href="${base}/new${search({team:data.team,subject:o.subject})}">+ Новый заказ</a></div>`}
        ${!o.lock_id && assign}
      </section>
      <section class="ds-box">
        ${!o.series_alert && o.series_warning && html`<p class="ds-warn">${o.series_warning}</p>`}
        ${admin && !o.series_alert && !o.exchange && o.onec_review && ['new','confirmed','shipped'].includes(o.status) && html`<div class="ds-tip">1С · Ручная проверка. ${o.onec_review}</div>`}
        ${!readOnly && !o.lock_id && intake.canRetry(o) && html`<form method="post" action="${url}">
          ${fields}<button class="ds-btn ds-soft" name="status" value="retry_onec">Повторить отправку в 1С</button>
        </form>`}
        ${o.exchange && html`<div class="ds-tip"><span data-exchange-caption>1С · ${o.remote_number} ${retry?'Ожидает повтора правки':!admin&&o.exchange==='error'?'Обмен не завершён':exchange[o.exchange]}</span>
          ${o.remote_invoice?.number&&(o.exchange==='error'||o.remote_shipment?.warning && !Number.isFinite(o.remote_shipment.warning.invoice)
            ?html`<p>Последний связанный счёт 1С № ${o.remote_invoice.number}</p>`
            :html`<p>Счёт 1С № ${o.remote_invoice.number} · ${o.remote_invoice.annulled?'аннулирован':'проведён'}</p>`)}
          ${o.exchange==='synced'&&o.pending_supply?.length>0&&html`<p><b>К обеспечению</b></p>
            ${o.pending_supply.map(p=>html`<p>${p.name} · нужно обеспечить ${p.need} ед. · ${p.shipping?'к отгрузке '+p.shipping:'в резерве '+p.reserved} ед.</p>`)}`}
          ${o.remote_status && html`<small>Статус в 1С при последней сверке · ${remoteStatus[o.remote_status]||o.remote_status}</small>`}
          ${!admin && o.archive_id && html`<a href="${base}/archive/${o.archive_id}">Открыть документ 1С →</a>`}
          ${admin && o.exchange==='error' && o.exchange_error && html`<p class="ds-warn">${o.exchange_error}</p>`}</div>`}
        ${reconcile && html`<a class="ds-btn" data-write href="${base}/${o.id}/reconcile${search(data,row)}">Сверить изменения 1С</a>`}
        ${admin && html`<a href="/admin/onec/orders/${o.id}">Обмен с 1С →</a>`}
        ${!readOnly && !o.lock_id && deliveryEditor(o,runs,fields,url)}
        <nav class="ds-tabs" aria-label="Данные заказа">
          <a href="#ds-goods">Состав · ${o.items.length}</a>
          <a href="#ds-history">История</a>
        </nav>
        <div id="ds-goods" class="ds-pane">
          ${d.offer && html`<div class="ds-tip"><b>Акция · ${d.offer.title}</b>
            <div>Экономия при оформлении · ${rub(d.offer.saving)}</div>
            ${d.offer.freeQty && html`<small>Бесплатно в наборе · ${d.offer.freeQty} шт.</small>`}
            ${(d.offer.freeQty || d.offer.giftQty) && html`<small>Скидка распределена между товарами набора.</small>`}</div>`}
          ${o.line_statuses?.checkedAt ? html`<small>Обеспечение по данным 1С на ${stamp(new Date(o.line_statuses.checkedAt))} МСК</small>`
            : o.legacy_lines && html`<small>Обеспечение по последним сохранённым данным обмена с 1С</small>`}
          ${o.items.map(i=>html`<div class="ds-item"><div class="ds-pair"><div>${products.title(i,snapshot?.get(i.product_id))}
            <small>${i.sku?'Арт. '+i.sku+' · ':''}${i.offerTotal!=null
              ? i.qty+' шт. · по акции' : i.qty+' × '+rub(i.price)}${i.price===0?' · Подарок':i.base_price!=null?' · Своя цена':''}</small>
            ${(i.offerGiftQty || i.offerGift) && html`<small>В подарок · ${i.offerGiftQty || i.qty} шт.</small>`}</div>
            <b>${rub(i.offerTotal??Math.round(i.price*100)*i.qty/100)}</b></div>
            ${i.seriesChoice && html`<small>Серии выбраны вручную</small>
              ${!snapshot?.get(i.product_id)?.statuses?.some(r=>r.series?.length) &&
                i.seriesChoice.map(l=>html`<small class="ds-series">${l.label} · ${l.packs} уп.</small>`)}`}
            ${lineView.forItem(o,i,snapshot?.get(i.product_id))}
            ${availabilityLine(i,snapshot)}</div>`)}
          ${o.points_used>0 && html`<div class="ds-pair">Списано баллами <b>−${rub(o.points_used)}</b></div>`}
          ${d.method==='courier' && html`<div class="ds-pair">Доставка <b>${unknownFee(o)?'Уточнить':CO.deliveryCost(d)}</b></div>`}
          <div class="ds-pair ds-total">${unknownFee(o)?'Без доставки':o.payment_choice||o.payment_check||o.ut_payment||o.checkoutLink?'Итого':'К оплате'} <b>${amount(o)}</b></div>
        </div>
        <div id="ds-history" class="ds-pane">
          ${events.map(e=>historyEvent(e,admin && o.stopped,admin))}
          ${!o.created_by && html`<div class="ds-event"><b>Оформлен на сайте</b><small>${stamp(o.created_at)}</small></div>`}
        </div>
        ${next && !readOnly && !o.lock_id && !o.cancel_request_id && html`<form class="ds-progress" method="post" action="${url}">
          ${fields}
          ${next==='shipped' && unknownFee(o) ? html`<small>До отгрузки согласуйте стоимость доставки.</small>`
            : html`<button class="ds-btn" name="status" value="${next}">${actions[next]}</button>`}
        </form>`}
        ${!readOnly && html`<div class="ds-pair ds-footer">
          ${o.assignable && html`<a class="ds-repeat" href="${base}/new?repeat=${o.id}&subject=${o.subject}">Повторить как новый</a>`}
          ${!o.lock_id && cancellation(o,admin,request,fields,url)}
        </div>`}
      </section>
    </div>
  </div>`;
}

module.exports={frame,queue,detail,search,amount,unknownFee};
