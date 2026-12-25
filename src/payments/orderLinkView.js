const {html,rub}=require('../html');
const {amount}=require('./orderBill');
const {validCode}=require('./orderBalance');
const stamp=date=>new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'})+' МСК';
const states={
  waiting:['Заказ согласовывается','neutral'],
  registering:['Готовим ссылку','neutral'],
  pending:['Ожидает оплаты','pending'],
  review:['Нужна проверка оплаты','pending'],
  paid:['Оплачено','paid'],
  expired:['Срок ссылки истёк','pending'],
  refunded:['Оплата возвращена','neutral'],
  reversed:['Платёж отменён','reversed'],
  partial:['Частичный возврат','pending'],
  overpaid:['Переплата','pending'],
  cancelled:['Заказ отменён','reversed'],
  updating:['Пересчитываем сумму','neutral'],
};
const money=kopecks=>rub(kopecks/100);
const known=value=>Number.isSafeInteger(value) && value>=0;
const permanent=link=>known(link.total);

function status(link,audience='customer') {
  // Старые ссылки передавали только url или признак истечения срока.
  let state=link.state || (link.expired?'expired':link.url?'pending':'review');
  if (!Object.hasOwn(states,state)) state='review';
  const managed=permanent(link);
  const valid=link.expires ? new Date(link.expires)>Date.now() : managed;
  if (state==='pending' && link.expires && !valid) state='expired';
  const [label,tone]=states[state];
  const canPay=state==='pending' && valid && (!managed || (link.canPay===true &&
    known(link.due) && link.due>0 && !link.overpaid));
  const url=(managed || canPay) &&
    /^https:\/\/[^/\s?#@]+\/(?:pay#[\w-]{22}|p\/[1-9]\d{0,9})$/.test(link.url) && link.url;
  const title=audience==='staff' && state==='waiting' ? 'Ждем расходник' :
    managed && state==='pending' && link.paid>0 ? 'Частично оплачено' :
    managed && state==='expired' ? 'Срок оплаты истёк' : label;
  return {state,label:title,tone,url,canPay,managed,audience};
}

function paymentBadge(link) {
  const {label,tone,managed}=status(link,'staff');
  return html`<span class="ds-state ds-payment-${tone}">${managed?'Оплата':'Сбер'} · ${label}</span>`;
}

function amounts(link,view) {
  const line=(title,value)=>known(value) && html`<div><dt>${title}</dt><dd>${money(value)}</dd></div>`;
  return html`<dl class="pay-amounts">
    ${line('Сумма заказа',link.total)}
    ${line('Оплачено',link.paid)}
    ${link.overpaid>0 ? line('Переплата',link.overpaid) :
      view.state!=='cancelled' && line(view.canPay ? link.paid>0?'К доплате':'К оплате':'Остаток',link.due)}
  </dl>`;
}

function guidance(link,{state,canPay,url,audience}) {
  const staff=audience==='staff';
  if (canPay) return link.expires && 'Оплатить можно до '+stamp(link.expires);
  if (state==='waiting') {
    if (staff) return 'Оплата станет доступна после оформления расходного ордера на весь заказ.';
    return audience==='customer' && !url ? 'Ссылка на оплату появится здесь после согласования.' :
      'Вернитесь к оплате позже.';
  }
  if (state==='registering' || state==='updating') return 'Обновите статус через минуту.';
  if (state==='review' || state==='pending') return staff ? 'Сверьте платёж с банком до повторной оплаты.'
    : 'Уточните статус у менеджера. Не оплачивайте заказ повторно.';
  if (state==='overpaid') return staff ? 'Согласуйте с покупателем возврат переплаты.' :
    'Обратитесь к менеджеру по поводу возврата переплаты.';
  if (state==='expired') return staff ? 'Проверьте статус перед повторной оплатой.' :
    'Уточните у менеджера, как продолжить оплату. Если деньги уже списаны, не платите повторно.';
  if (state==='paid' && link.paidAt) return 'Оплата · '+stamp(link.paidAt);
}

function customerPayment(link) {
  if (!link) return '';
  const view=status(link);
  const {state,label,tone,url,canPay,managed}=view;
  const note=guidance(link,view);
  return html`<section class="panel o-payment o-payment-${tone}" aria-label="Оплата по ссылке">
    <div>
      <b>${label}${!managed && (state==='paid'||url) && html` · ${money(link.amount)}`}</b>
      ${managed && amounts(link,view)}
      ${note && html`<div class="muted">${note}</div>`}
    </div>
    ${url && html`<a class="${canPay?'btn-cta':'btn-ghost-s bordered'}" href="${url}" rel="noreferrer">${canPay?
      link.paid>0?'Доплатить':'Оплатить заказ':'Подробнее об оплате'}</a>`}
  </section>`;
}

function history(rows) {
  if (!rows?.length) return '';
  return html`<details class="ds-pay-history">
    <summary>История платежей · ${rows.length}</summary>
    <ol>${rows.map(row=>{
      const [label,tone]=Object.hasOwn(states,row.state)?states[row.state]:states.review;
      const when=row.paidAt || row.createdAt;
      return html`<li>
        <div class="ds-pair"><b>№ ${row.number}</b>${known(row.amount) && html`<b>${money(row.amount)}</b>`}</div>
        <small class="ds-payment-${tone}">${label}${known(row.paid) && row.paid!==row.amount && row.paid>0 && ' · Оплачено '+money(row.paid)}</small>
        ${when && html`<small>${row.paidAt?'Оплата':'Создан'} · ${stamp(when)}</small>`}
      </li>`;
    })}</ol>
  </details>`;
}

function paymentPanel(o,action,token) {
  const link=o.checkoutLink;
  const canAct=!!token && !o.readOnly && !o.lock_id && !o.stopped;
  if (!link) {
    if (!canAct || o.details?.payment!=='online' || o.payment_check || o.details.payment_review ||
        o.status!=='confirmed' || o.cancel_request_id || o.details.sberLink) return '';
    return html`<small>Ссылку покупателю отправляет менеджер вручную. Оплату проверьте в банке.</small>`;
  }
  const view=status(link,'staff');
  const {state,label,tone,url,canPay,managed}=view;
  const note=guidance(link,view);
  const value=link.total??link.amount??amount(o);
  const renew=state==='expired' && link.renew && link.code;
  const hidden=html`<input type="hidden" name="token" value="${token}">
    <input type="hidden" name="edit_revision" value="${o.edit_revision}">
    <input type="hidden" name="kopecks" value="${value}">
    ${link.code && html`<input type="hidden" name="code" value="${link.code}">`}`;
  return html`<section class="ds-payment-link" id="payment-link" aria-label="Оплата заказа">
    <div class="ds-pair"><b class="ds-payment-${tone}">${managed?'Оплата':'Сбер'} · ${label}</b>
      ${!managed && known(value) && value>0 && html`<b>${money(value)}</b>`}</div>
    ${managed && amounts(link,view)}
    ${note && html`<small>${note}</small>`}
    ${link.checkedAt && html`<small>Сверка со Сбером · ${stamp(link.checkedAt)}</small>`}
    ${link.smsAt && html`<small>СМС принято · ${stamp(link.smsAt)}</small>`}
    ${canAct && url && html`<div data-write>
        ${managed && html`<small>Постоянная ссылка на заказ</small>`}
        <div class="ds-pay-copy">
          <input aria-label="Ссылка на оплату" readonly value="${url}">
          <button class="ds-btn ds-soft" type="button" data-copy-payment aria-live="polite">Копировать</button>
        </div>
        ${canPay && link.code && link.contacts?.length>0 && html`<details><summary>Отправить по СМС</summary>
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
      ${renew && html`<button class="ds-btn" name="action" value="renew">${managed?'Обновить срок оплаты':'Выпустить новую ссылку'}</button>`}
    </form>`}
    ${history(link.history)}
  </section>`;
}

const page=(title,content)=>String(html`<!doctype html><html lang="ru"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Оплата заказа · КотМатрос</title><link rel="stylesheet" href="/style.css?v=88">
  </head><body class="pay-page"><main>
    <img src="/brand/logo.svg" width="136" height="40" alt="КотМатрос">
    <section class="panel"><h1>${title}</h1>${content}</section>
  </main></body></html>`);

function paymentSummary(code,data,{changed=false,back=false,number=data.siteNumber}={}) {
  const view=status(data,'public');
  const canPay=view.managed && view.canPay && typeof data.ticket==='string' && data.ticket.length>0;
  const note=guidance(number ? {...data,paidAt:null} : data,view);
  // На открытой странице используем только номер сайта. Код страницы и номер 1С не выдаём.
  const hidden=number ? html`<input type="hidden" name="number" value="${number}">` :
    html`<input type="hidden" name="code" value="${code}">`;
  const label=number || data.number;
  return page(label?'Заказ № '+label:'Оплата заказа',html`
    <span class="pay-status pay-status-${view.tone}">${view.label}</span>
    ${changed && html`<p class="pay-alert" role="alert">Сумма или статус заказа могли измениться. Проверьте актуальные данные.</p>`}
    ${amounts(data,view)}
    ${note && html`<p class="muted">${note}</p>`}
    ${(back || changed) && canPay && html`<p class="muted">Если деньги уже списаны, не платите повторно. Обновите статус через минуту.</p>`}
    ${canPay && html`<form method="post" action="/pay/confirm">
      ${hidden}<input type="hidden" name="ticket" value="${data.ticket}">
      <button class="btn-cta" type="submit">${data.paid>0?'Доплатить':'Оплатить'} ${money(data.due)}</button>
    </form>`}
    <form method="post" action="/pay/open">
      ${hidden}<input type="hidden" name="back" value="1">
      <button class="btn-ghost-s" type="submit">Обновить статус</button>
    </form>`);
}

function publicRoutes(app,service) {
  // Запросы к банку и 1С ограничиваем отдельно от обычных просмотров.
  const counts=new Map();
  let minute;
  function limited(req,res,action) {
    const now=Math.floor(Date.now()/60000);
    if (minute!==now) { counts.clear(); minute=now; }
    const key=action+':'+req.ip;
    const count=counts.get(key)||0;
    if (count>=(action==='view'?60:12) || counts.size>=10000) {
      res.set({'Retry-After':'60'});
      res.status(429).send(page('Попробуйте через минуту','Слишком много запросов. Если деньги уже списаны, не платите повторно.'));
      return true;
    }
    counts.set(key,count+1);
    return false;
  }
  function headers(res) {
    // Формам на этом же сайте нужен Origin, при переходе в банк адрес не передаём.
    res.set({'Referrer-Policy':'same-origin','Cache-Control':'no-store','X-Robots-Tag':'noindex',
      'X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'"});
  }
  const unavailable=res=>res.status(409).send(page('Ссылка недоступна','Уточните статус платежа у менеджера. Не оплачивайте заказ повторно.'));
  const result=(res,r)=>r.redirect ? res.redirect(303,r.redirect) :
    res.send(page(r.paid?'Оплата подтверждена':'Оплата пока не подтверждена',
      r.paid?'Спасибо за заказ.':'Уточните статус у менеджера перед повторной оплатой.'));
  function open(req,res) {
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    res.send(page('Оплата заказа',html`<form method="post" action="/pay/open">
      <input type="hidden" name="code"><input type="hidden" name="back" value="${req.path==='/pay/result'?'1':'0'}">
      <p>Проверяем статус заказа…</p><noscript>Для открытия ссылки включите JavaScript.</noscript>
      </form><script src="/openPayment.js"></script>`));
  }
  app.get('/pay',open);
  app.get('/pay/result',open);
  app.get('/p/:number',async(req,res)=>{
    if (req.kennelSub) return res.sendStatus(404);
    headers(res);
    if (limited(req,res,'view')) return;
    const {number}=req.params;
    try {
      const data=await service.preview(number);
      if (data) return res.send(paymentSummary(null,data,{number}));
    } catch { /* Не раскрываем причину недоступности заказа. */ }
    return res.sendStatus(404);
  });
  async function pageCode(body) {
    if (body.number===undefined) return body.code;
    if (body.code!==undefined) return null;
    return service.resolveNumber(body.number);
  }
  app.post('/pay/open',async(req,res)=>{
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    const {number}=req.body, back=req.body.back==='1';
    if (number!==undefined && limited(req,res,'refresh')) return;
    try {
      const code=await pageCode(req.body);
      if (!validCode(code)) return unavailable(res);
      const data=await service.summary(code,back);
      if (data===null) return number===undefined ? result(res,await service.customer(code,back)) : unavailable(res);
      return res.send(paymentSummary(code,data,{back,number}));
    } catch { return unavailable(res); }
  });
  app.post('/pay/confirm',async(req,res)=>{
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    const {number,ticket}=req.body;
    if (number!==undefined && limited(req,res,'confirm')) return;
    let code;
    try { code=await pageCode(req.body); } catch { return unavailable(res); }
    if (!validCode(code)) return unavailable(res);
    if (typeof ticket==='string' && ticket) {
      try {
        const r=await service.confirm(code,ticket);
        if (r.redirect || r.paid===true) return result(res,r);
      } catch { /* При изменении суммы или ошибке заново показываем расчёт. */ }
    }
    try {
      const data=await service.summary(code,false);
      if (data) return res.status(409).send(paymentSummary(code,data,{changed:true,number}));
    } catch { /* Не передаём покупателю служебный ответ банка. */ }
    return unavailable(res);
  });
}
module.exports={paymentBadge,paymentPanel,customerPayment,publicRoutes};
