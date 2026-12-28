'use strict';

const {html,pts,rub}=require('./html');
const {labels,info}=require('./services/v2/levelForm');
const {program}=require('./services/v2/led');

const filters={all:'Все',credit:'Начисления',debit:'Списания',returns:'Возвраты',expiry:'Сгорание'};
const filterKey=value=>typeof value==='string'&&Object.hasOwn(filters,value)?value:'all';
const reasons={
  welcome:'Приветственные баллы',sale:'За покупку',review:'За отзыв',referral:'За приглашение',
  referralAdjustment:'Пересчёт за приглашение',
  restore:'Вернули списанные баллы',cancel:'Вернули баллы при отмене',refund:'Пересчёт за покупку',
  spend:'Списание при оформлении',edit:'Изменение заказа',expiry:'Срок действия истёк',legacy:'Прежний баланс'
};
const stamp=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',
  year:'numeric',hour:'2-digit',minute:'2-digit'});
const when=value=>html`<time datetime="${value.toISOString()}">${stamp.format(value)}</time>`;
const percent=bps=>pts(bps/100)+'%';
const count=new Intl.PluralRules('ru-RU');
function plural(n,one,few,many){
  const word={one,few,many}[count.select(Math.abs(n))]||many;
  return (n<0?'−':'')+pts(Math.abs(n))+' '+word;
}
const points=n=>plural(n,'балл','балла','баллов');
const period=m=>m?'За '+plural(m,'месяц','месяца','месяцев'):'За всё время';
const amount=(key,n)=>key==='turnover'?rub(n/100):pts(n);

function criterion(c){
  return html`<div class="wallet-metric">
    <div><strong>${labels[c.key]}</strong><span>${c.missing?'Ещё '+amount(c.key,c.missing):'Выполнено'}</span></div>
    <progress aria-label="${labels[c.key]}" max="${c.need}" value="${Math.min(c.have,c.need)}"></progress>
    <small>${amount(c.key,c.have)} из ${amount(c.key,c.need)}</small>
  </div>`;
}
function progress(step){
  return html`${step.required.filter(c=>c.need>0).map(criterion)}
    ${step.fields.length>0&&html`<p><b>Один питомник</b> · ${step.kennelMet?'условия выполнены':'заполните или подтвердите данные'}</p>
      <p class="wallet-note">${step.fields.map(f=>info[f]).join(', ')}</p>`}
    ${step.choices.map(group=>html`<div class="wallet-choice">
      <p>${group.some(c=>!c.missing)?'Одно из условий выполнено':'Выполните одно из условий'}</p>
      ${group.filter(c=>c.need>0).map(criterion)}</div>`)}`;
}
function rules(q){
  const t=q.current;
  return html`<details class="wallet-card wallet-rules">
    <summary>Как получить и потратить баллы</summary>
    <p>За товары, оплаченные деньгами, начисляем ${percent(t.rateBps)}. Учитываем покупки на сайте и через менеджера после полной оплаты и отгрузки в 1С.</p>
    <p>Скидки и возвраты уменьшают сумму для расчёта. Доставка и переплата её не увеличивают.</p>
    <p>При оформлении можно списать до ${percent(t.limitBps)} стоимости товаров, в том числе по акции.
      При отмене заказа использованные баллы возвращаются.</p>
    <p>Баллы за покупки бессрочные. Сначала списываем баллы с ближайшим сроком действия.</p>
    <h3>Отзывы</h3><p>За одобренный отзыв${q.kind==='owner'?' о купленном товаре':''} с текстом или фото · ${points(q.reviewText)}, за видео · ${points(q.reviewVideo)}.</p>
    ${t.offers.length>0&&html`<h3>Специальные акции</h3><p>${t.offers.join(', ')}</p>`}
    ${q.kind==='breeder'&&html`<h3>Приглашения</h3>
      ${['owner','breeder'].map(kind=>{
        const r=program(t,kind);
        return html`<p><b>${kind==='owner'?'Семьи':'Коллеги'}</b> · ${points(r.first)} за первую покупку.
          ${percent(r.rateBps)} с ${r.from===1?'первой':'второй'} покупки.
          Срок начисления · ${r.months?plural(r.months,'месяц','месяца','месяцев')+' с первой покупки':'бессрочно'}.</p>`;
      })}
      <a href="/app/home/families">Мои приглашения</a>
      ${t.kits&&html`<h3>Мой малыш</h3><p>${t.kits}</p>`}`}
  </details>`;
}
function card(q){
  const t=q.current;
  return html`<section class="wallet-card wallet-balance" aria-label="Баланс">
    <div class="wallet-head"><span>${q.kind==='owner'?'Владелец':'Заводчик'}</span><b>${t.name}</b></div>
    <div class="wallet-amount">${points(q.balance)}</div>
    <div>1 балл = 1 ₽</div>
    ${q.balance<0&&html`<p class="wallet-attention">Новые начисления покроют минус. Доплачивать за заказ не нужно.</p>`}
    ${q.expiresAt&&html`<p class="wallet-deadline">Ближайшее сгорание · ${points(q.expiring)}<br>До ${when(new Date(q.expiresAt))} МСК</p>`}
    <div class="wallet-rates"><div><strong>${percent(t.rateBps)}</strong>Начисление</div>
      <div><strong>до ${percent(t.limitBps)}</strong>Списание</div></div>
    ${q.rateBps>t.rateBps&&html`<p>За первую покупку начислим ${percent(q.rateBps)}.</p>`}
  </section>`;
}
function level(q){
  return html`<section class="wallet-card wallet-level">
    <h2>${q.grace?'Сохраните уровень «'+q.current.name+'»':q.next?'До уровня «'+q.next.name+'»':'У вас высший уровень'}</h2>
    <p class="wallet-note">${period(q.months)} · ${plural(q.stats.orders,'заказ','заказа','заказов')} на ${rub(q.stats.turnover/100)}</p>
    ${q.grace&&html`<p class="wallet-attention">До ${when(new Date(q.grace.until))} МСК</p>${progress(q.grace)}`}
    ${q.next&&html`${q.grace&&html`<h3>До уровня «${q.next.name}»</h3>`}${progress(q.next)}`}
    <a href="/app/shop">Перейти в каталог →</a>
  </section>`;
}
function activity(row,now){
  const more=row.amount>0;
  const title=row.reason==='referral'&&!more?'Пересчёт за приглашение':reasons[row.reason]||'Корректировка баланса';
  return html`<li class="wallet-item">
    <div><b>${title}</b>
      ${row.orderId&&html`<a href="/app/orders/${row.orderId}">Заказ № ${row.orderId}</a>`}
      <small>${when(row.at)} МСК</small>
      ${row.expiresAt>now&&html`<small>Действуют до ${when(row.expiresAt)} МСК</small>`}
    </div>
    <strong class="${more?'wallet-plus':'wallet-minus'}">${more?'+':'−'}${pts(Math.abs(row.amount))}</strong>
  </li>`;
}
const section=(filter,page)=>'?filter='+filter+'&page='+page+'#operations';
function render({q,filter,ledger,now}){
  const {page,pages,total,rows}=ledger;
  return html`<link rel="stylesheet" href="/v2Wallet.css">
    <div class="wallet"><h1>Баллы и уровень</h1>
      <div class="wallet-layout"><div class="wallet-summary">${card(q)}${level(q)}${rules(q)}</div>
        <section class="wallet-card wallet-history" id="operations">
          <div class="wallet-head"><h2>История операций</h2><small>${total}</small></div>
          <nav aria-label="Фильтр операций">${Object.entries(filters).map(([key,label])=>html`<a
            href="${section(key,1)}" ${filter===key&&html`aria-current="page"`}>${label}</a>`)}</nav>
          ${total?html`<ul>${rows.map(r=>activity(r,now))}</ul>`:
            html`<p class="wallet-note">${filter==='all'?'Операций пока нет.':'Таких операций пока нет.'}</p>`}
          ${pages>1&&html`<div class="wallet-pages">
            ${page>1&&html`<a rel="prev" href="${section(filter,page-1)}">← Новее</a>`}
            <span>${page} из ${pages}</span>
            ${page<pages&&html`<a rel="next" href="${section(filter,page+1)}">Ранее →</a>`}</div>`}
        </section>
      </div></div>`;
}
module.exports={filterKey,render};
