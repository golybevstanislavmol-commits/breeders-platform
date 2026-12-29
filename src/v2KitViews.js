'use strict';
const {html}=require('./html');
const metrics={weight:[1000,'кг'],amount:[100,'₽'],quantity:[1,'шт.']};
function measure(n,p){
 const [scale,label]=metrics[p.metric];
 return (n/scale).toLocaleString('ru-RU',{maximumFractionDigits:3})+' '+label;
}
const list=items=>items.map(p=>p.sku+' × '+p.qty).join(' · ');
function policy(info){
 const p=info.policy;
 if(!p)return html`<p>${info.reason}</p>`;
 return html`<section class="kit-program">
  <h3>Мой малыш · ${info.tier}</h3>
  <p><b>${p.mode==='kit'?'Готовый набор':'Состав набора'}</b> · ${list(p.parts)}</p>
  <p>Норма на набор · ${measure(p.target,p)} за ${p.days} дн. до заявки.
    ${p.current?'Можно учесть новый заказ.':'Новые заказы не учитываем.'}</p>
  ${info.preview&&html`<p>Предварительный расчёт с <a href="/app/orders/${info.preview}">заказом № ${info.preview}</a></p>`}
  ${info.cap>0&&html`<p>Нужно ${measure(info.cap*p.target,p)} · зачтено ${measure(info.total,p)}</p>
    ${info.deficit>0&&html`<p>Не хватает ${measure(info.deficit,p)}</p>`}
    <progress max="${info.cap*p.target}" value="${Math.min(info.total,info.cap*p.target)}"
      aria-label="Покупки для наборов"></progress>`}
  ${info.projected!=null&&html`<div class="kit-tags">
    <b>Доступно ${info.projected}${info.available!==info.projected?' после проверки':''}</b>
    ${info.remaining>0&&info.issued>0&&html`<b>Можно запросить ещё ${info.remaining}</b>`}</div>`}
  ${info.reason&&html`<p>${info.reason}</p>`}
  ${!info.reason&&info.stockLimited&&html`<p>На складе есть только часть комплектов. Оставшиеся можно запросить позже.</p>`}
  <details><summary>Условия и зачёт покупок</summary>
    <p>Подходящие артикулы · ${p.skus.join(', ')}</p>
    <p>На малыша · ${p.perBaby}. На помёт · до ${p.limit}.
      ${p.age?'Возраст до '+p.age+' дней включительно.':'Без ограничения по возрасту.'}</p>
    <p>Повторный зачёт между помётами ${p.reuse?'разрешён':'запрещён'}.</p>
    ${info.credits.filter(c=>c.free).map(c=>html`<p>№ ${c.order} · ${c.sku} · ${measure(c.free,p)}</p>`)}
    ${info.excluded.map(e=>html`<p>Заказ № ${e.order} · ${e.reason}</p>`)}
  </details>
 </section>`;
}
function pending(b){
 const received=sku=>b.lines.filter(l=>l.sku===sku).reduce((sum,l)=>sum+l.qty,0);
 const missing=b.parts.map(p=>({sku:p.sku,qty:p.qty*b.approved-received(p.sku)})).filter(p=>p.qty>0);
 return missing.length?html`<p>Осталось довезти · ${list(missing)}</p>`:null;
}
function details(l,bookings,info,staff=false){
 return html`<header>
    <h2>${l.title} · ${l.breed}</h2>
    <p>${l.species==='dog'?'Щенки':'Котята'} · ${l.birth?.split('-').reverse().join('.')} · малышей ${l.total}</p>
    ${l.requested>0&&html`<p>Запрошено ${l.requested} · ${l.verified_at?'Помёт подтверждён':'Помёт на проверке'}</p>`}
  </header>
  ${policy(info)}
  ${bookings.map(b=>html`<section class="kit-booking">
    <a href="${staff?'/manager/v2-kits':'/app/orders'}/${b.order_id}">Заказ № ${b.order_id}</a>
    ${b.released_at?' · Бронь снята':html`
      <p>Закреплено ${b.approved} · Отгрузка со склада ·
        ${b.complete===b.shipped&&b.shipped>0&&!['ambiguous','quantity_decreased','excess'].includes(b.issue)
          ?'Выдано '+b.shipped+' комплектов':'нет подтверждённого количества'}</p>
      <p>Выдача покупателю · неизвестно</p>
      ${b.issue==='incomplete'?html`<p>На сверке ${b.approved-b.shipped} · менеджер уточнит дату довоза.</p>
         ${staff&&b.lines&&pending(b)}`:b.issue&&html`<p>На сверке · ${b.issue==='review_return'?
            'часть покупки вернули. Выданные наборы остаются у вас.':'менеджер согласует количество.'}</p>`}
    `}
  </section>`)}
 `;
}
module.exports={details};
