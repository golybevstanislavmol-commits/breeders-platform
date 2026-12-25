const {html,rub}=require('../html');
const {amount}=require('./orderBill');
const stamp=date=>new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'})+' МСК';
const states={
  waiting:['Ждём склад','neutral'],
  registering:['Готовим ссылку','neutral'],
  pending:['Ожидает оплаты','pending'],
  review:['Нужна проверка оплаты','pending'],
  paid:['Оплачено','paid'],
  expired:['Срок ссылки истёк','pending'],
  refunded:['Оплата возвращена','neutral'],
  reversed:['Платёж отменён','reversed'],
  partial:['Частичный возврат','pending'],
};

function status(link) {
  // Старые ссылки передавали только url или признак истечения срока.
  let state=link.state || (link.expired?'expired':link.url?'pending':'review');
  if (!Object.hasOwn(states,state)) state='review';
  const valid=link.expires && new Date(link.expires)>Date.now();
  if (state==='pending' && link.expires && !valid) state='expired';
  const [label,tone]=states[state];
  const url=state==='pending' && valid &&
    /^https:\/\/[^/\s]+\/pay#[\w-]{22}$/.test(link.url) && link.url;
  return {state,label,tone,url};
}

function paymentBadge(link) {
  const {label,tone}=status(link);
  return html`<span class="ds-state ds-payment-${tone}">Сбер · ${label}</span>`;
}

function customerPayment(link) {
  if (!link) return '';
  const {state,label,tone,url}=status(link);
  const note={
    waiting:'Ссылка на оплату появится здесь, когда склад подготовит весь заказ.',
    registering:'Обновите страницу через минуту.',
    pending:url?'Ссылка действует до '+stamp(link.expires):'Уточните статус оплаты у менеджера.',
    review:'Уточните статус у менеджера. Не оплачивайте заказ повторно.',
    paid:link.paidAt && stamp(link.paidAt),
    expired:'Попросите менеджера прислать новую ссылку. Если деньги уже списаны, не платите повторно.',
  }[state];
  return html`<section class="panel o-payment o-payment-${tone}" aria-label="Оплата по ссылке">
    <div>
      <b>${label}${(state==='paid'||url) && html` · ${rub(link.amount/100)}`}</b>
      ${note && html`<div class="muted">${note}</div>`}
    </div>
    ${url && html`<a class="btn-cta" href="${url}" rel="noreferrer">Оплатить заказ</a>`}
  </section>`;
}

function paymentPanel(o,action,token) {
  const link=o.checkoutLink;
  const canAct=!!token && !o.readOnly && !o.lock_id && !o.stopped;
  if (!link) {
    if (!canAct || o.details?.payment!=='online' || o.payment_check || o.details.payment_review ||
        o.status!=='confirmed' || o.cancel_request_id || o.details.sberLink) return '';
    return html`<small>Ссылку покупателю отправляет менеджер вручную. Оплату проверьте в банке.</small>`;
  }
  const {state,label,tone,url}=status(link);
  const value=link.amount??amount(o);
  const renew=state==='expired' && link.renew && link.code;
  const hidden=html`<input type="hidden" name="token" value="${token}">
    <input type="hidden" name="edit_revision" value="${o.edit_revision}">
    <input type="hidden" name="kopecks" value="${value}">
    ${link.code && html`<input type="hidden" name="code" value="${link.code}">`}`;
  return html`<section class="ds-payment-link" id="payment-link" aria-label="Оплата через Сбер">
    <div class="ds-pair"><b class="ds-payment-${tone}">Сбер · ${label}</b>
      ${Number.isSafeInteger(value) && value>0 && html`<b>${rub(value/100)}</b>`}</div>
    ${state==='waiting' && html`<small>Ссылка появится после оформления расходного ордера на весь заказ.</small>`}
    ${state==='registering' && html`<small>Обновите карточку через минуту.</small>`}
    ${state==='review' && html`<small>Сверьте платёж с банком до повторной оплаты.</small>`}
    ${state==='paid' && link.paidAt && html`<small>Оплата · ${stamp(link.paidAt)}</small>`}
    ${link.checkedAt && html`<small>Сверка со Сбером · ${stamp(link.checkedAt)}</small>`}
    ${link.smsAt && html`<small>СМС принято · ${stamp(link.smsAt)}</small>`}
    ${canAct && url && html`<div data-write>
        <small>Ссылка действует до ${stamp(link.expires)}</small>
        <div class="ds-pay-copy">
          <input aria-label="Ссылка на оплату" readonly value="${url}">
          <button class="ds-btn ds-soft" type="button" data-copy-payment aria-live="polite">Копировать</button>
        </div>
        ${link.code && link.contacts?.length>0 && html`<details><summary>Отправить по СМС</summary>
          <form method="post" action="${action}">
            ${hidden}
            <fieldset><legend>Кому отправить</legend>
              ${link.contacts.map((p,i)=>html`<label><input type="radio" name="recipient" value="${p.key}" ${!i?'checked':''} required> ${p.label} · ${p.phone}</label>`)}
            </fieldset>
            <p>${link.message}</p>
            <button class="ds-btn" name="action" value="sms">Отправить СМС</button>
          </form></details>`}
    </div>`}
    ${canAct && (link.sync || renew) && html`<form method="post" action="${action}" data-write>${hidden}
      ${link.sync && html`<button class="ds-pay-sync" name="action" value="sync">Проверить оплату</button>`}
      ${renew && html`<button class="ds-btn" name="action" value="renew">Выпустить новую ссылку</button>`}
    </form>`}
  </section>`;
}

function publicRoutes(app,service) {
  function headers(res) {
    res.set({'Referrer-Policy':'no-referrer','Cache-Control':'no-store','X-Robots-Tag':'noindex',
      'X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'"});
  }
  const page=(title,content)=>String(html`<!doctype html><html lang="ru"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
    <link rel="stylesheet" href="/style.css"><main class="wrap"><section class="panel">
    <h1>${title}</h1>${content}</section></main></html>`);
  function open(req,res) {
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    res.set('Referrer-Policy','same-origin');
    res.send(page('Оплата заказа',html`<form method="post" action="/pay/open">
      <input type="hidden" name="code"><input type="hidden" name="back" value="${req.path==='/pay/result'?'1':'0'}">
      <p>Проверяем статус заказа…</p><noscript>Для открытия ссылки включите JavaScript.</noscript>
      </form><script src="/openPayment.js"></script>`));
  }
  app.get('/pay',open);
  app.get('/pay/result',open);
  app.post('/pay/open',async(req,res)=>{
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    try {
      const r=await service.customer(req.body.code,req.body.back==='1');
      if (r.redirect) return res.redirect(303,r.redirect);
      res.send(page(r.paid?'Оплата подтверждена':'Оплата пока не подтверждена',
        r.paid?'Спасибо за заказ.':'Уточните статус у менеджера перед повторной оплатой.'));
    } catch {
      res.status(409).send(page('Ссылка недоступна','Уточните статус платежа у менеджера. Не оплачивайте заказ повторно.'));
    }
  });
}
module.exports={paymentBadge,paymentPanel,customerPayment,publicRoutes};
