const {html,rub}=require('../html');
const {brandIcons}=require('../brandIcons');
const {amount}=require('./orderBill');
const {validCode}=require('./orderBalance');
const {lockedItems,itemList}=require('./orderContentsView');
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
  if(known(link.returned)&&link.returned>0&&known(link.paid))return html`<dl class="pay-amounts">
    ${line('Сумма заказа',link.total)}
    ${line('Оплачено изначально',link.paid)}
    ${line('Возвращено',link.returned)}
    ${line('Осталось оплачено',Math.max(0,link.paid-link.returned))}
    ${link.overpaid>0&&line('Переплата',link.overpaid)}
    ${view.state!=='cancelled'&&line('К доплате',link.due)}
  </dl>`;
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
  if (state==='registering' || state==='updating') return 'Откройте ссылку ещё раз через минуту.';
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
    if (!canAct || o.details?.payment!=='online' || o.payment_choice!=null || o.payment_check || o.details.payment_review ||
        o.status!=='confirmed' || o.cancel_request_id || o.details.sberLink) return '';
    return html`<small>Ссылку покупателю отправляет менеджер вручную. Оплату проверьте в банке.</small>`;
  }
  const view=status(link,'staff');
  const {state,label,tone,url,canPay,managed}=view;
  const note=o.payment_choice!=null && ['pending','review'].includes(state) ? null : guidance(link,view);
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

const club=require('../config').iamEnabled();
const paymentBrand=club?'ЛигаЛап':'КотМатрос';
const page=(title,content,scene,number)=>String(html`<!doctype html><html lang="ru"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Оплата заказа · ${paymentBrand}</title><link rel="stylesheet" href="/style.css?v=88">
  ${brandIcons}
  <link rel="stylesheet" href="/paymentPage.css?v=5">
  </head><body class="pay-page"><main>
    <header><img src="${club?'/brand/ligalap.svg':'/brand/logo.svg'}" width="136" height="40" alt="${paymentBrand}">
      ${scene && title && html`<span>${title}</span>`}</header>
    <section class="panel ${scene?'pay-art pay-art-'+scene:''}">
      ${scene ? illustration(scene) : html`<h1>${title}</h1>`}${content}
    </section>
    ${number && lockedItems(number)}
    ${number && html`<script src="/openPayment.js?v=2" data-number="${number}"></script>`}
  </main></body></html>`);

const checking=html`<p class="pay-check" role="status">Проверяем оплату…</p>`;

const symbols={
  waiting:html`<circle r="29" stroke="#197bb5" stroke-width="5"/>
    <path d="M0-16V0l11 6" stroke="#1e5274" stroke-width="4"/>
    <circle r="4" fill="#f35d6b"/>`,
  pending:html`<circle r="30" fill="#435bb7"/>
    <g transform="rotate(-10)">
      <rect x="-19" y="-13" width="38" height="26" rx="4" fill="white"/>
      <path d="M-19-5h38" stroke="#435bb7" stroke-width="5" stroke-linecap="butt"/>
      <path d="M-13 6h8" stroke="#435bb7" stroke-width="3"/>
      <circle cx="11" cy="5" r="3.5" fill="#ffb438"/>
    </g>`,
  paid:html`<circle r="30" fill="#16835e"/>
    <path d="m-14 0 9 10 20-21" stroke="white" stroke-width="6"/>`,
  extra:html`<circle r="30" fill="#187db8"/>
    <path d="M0-14v28M-14 0h28" stroke="white" stroke-width="6"/>`,
  overpaid:html`<circle r="30" fill="#ffbf49"/>
    <g stroke="#663b0a" stroke-width="3.2">
      <path d="M12-8V-15L-14-10Q-17-9-17-6V10Q-17 14-13 14H12Q16 14 16 10V-4Q16-8 12-8H-15"/>
      <path d="M17-2H9a5 5 0 0 0 0 10h8Z" fill="#fff4dc"/>
    </g>`,
};

function illustration(scene) {
  return html`<div class="pay-sky" aria-hidden="true">
      <img src="/brand/cat.svg" width="132" height="112" alt="">
      <svg viewBox="0 0 300 158" width="300" height="158" fill="none">
        <path fill="#fff" d="M8 103a12 12 0 0 1 12-12 18 18 0 0 1 35 4 8 8 0 0 1 8 8Z
          M214 55a9 9 0 0 1 10-10 15 15 0 0 1 29-3 13 13 0 0 1 15 13Z"/>
        <path fill="#ffb438" d="m53 28 4 11 10 4-10 4-4 11-4-11-10-4 10-4ZM250 96l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z"/>
        <g stroke="#61c1ed" stroke-width="3" stroke-linecap="round"><path d="M205 20v10m-5-5h10M63 124v9m-4-4h8"/></g>
        <g transform="translate(192 112)" stroke-linecap="round" stroke-linejoin="round">
          <circle r="35" fill="white"/>${symbols[scene]}
        </g>
      </svg>
    </div>`;
}

const orderTitle=(number,data)=>number
  ? 'Заказ № '+number+(data.utNumber?' — '+data.utNumber:'')
  : data.number?'Заказ № '+data.number:'Оплата заказа';

function waitingPage(number,data,view,alert) {
  return page(orderTitle(number,data),html`
    <h1>Заказ согласовывается</h1>
    ${alert}
    <p>Проверяем состав и сумму заказа. После согласования на этой странице появится кнопка ${data.paid>0?'доплаты':'оплаты'}.</p>
    ${data.paid>0 ? amounts(data,view) : html`<dl class="pay-estimate">
      <dt>Сумма заказа</dt><dd>${money(data.total)}</dd>
    </dl>`}`,'waiting',number);
}

function paymentSummary(code,data,{changed=false,back=false,number=data.siteNumber}={}) {
  const view=status(data,'public');
  const alert=changed && html`<p class="pay-alert" role="alert">Сумма или статус заказа могли измениться. Проверьте актуальные данные.</p>`;
  if (number && view.state==='waiting') return waitingPage(number,data,view,alert);
  const canPay=view.managed && view.canPay && typeof data.ticket==='string' && data.ticket.length>0;
  const note=guidance(number ? {...data,paidAt:null} : data,view);
  // Для действий используется только номер сайта, независимо от подписи в шапке.
  const hidden=number ? html`<input type="hidden" name="number" value="${number}">` :
    html`<input type="hidden" name="code" value="${code}">`;
  const scene=canPay ? (data.paid>0 ? 'extra' : 'pending') :
    ['paid','overpaid'].includes(view.state) ? view.state : null;
  return page(orderTitle(number,data),html`
    ${scene ? html`<h1>${view.label}</h1>` : html`<span class="pay-status pay-status-${view.tone}">${view.label}</span>`}
    ${alert}
    ${scene==='paid' && html`<p>Спасибо за заказ!</p>`}
    ${scene==='overpaid' && html`<p>${note}</p>`}
    ${amounts(data,view)}
    ${note && scene!=='overpaid' && html`<p class="muted">${note}</p>`}
    ${(back || changed) && canPay && html`<p class="muted">Если деньги уже списаны, не платите повторно. Откройте эту ссылку чуть позже.</p>`}
    ${number&&data.renewable&&html`<form method="post" action="/p/${number}/extend">
      <button class="btn-cta">Продлить оплату</button></form>`}
    ${canPay && html`<form method="post" action="/pay/confirm">
      ${hidden}<input type="hidden" name="ticket" value="${data.ticket}">
      <button class="btn-cta" type="submit">${data.paid>0?'Доплатить':'Оплатить'} ${money(data.due)}</button>
    </form>`}
    ${number && data.registered!==false && !['paid','overpaid','cancelled','refunded','reversed','expired'].includes(view.state) &&
      html`<form hidden method="post" action="/pay/open">
      ${hidden}<input type="hidden" name="back" value="1">${checking}
    </form>`}`,scene,number);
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
      'X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'"});
  }
  const unavailable=res=>res.status(409).send(page('Ссылка недоступна','Уточните статус платежа у менеджера. Не оплачивайте заказ повторно.'));
  const result=(res,r)=>r.redirect ? res.redirect(303,r.redirect) : res.send(r.paid
    ? page(null,html`<h1>Оплата подтверждена</h1><p>Спасибо за заказ.</p>`,'paid')
    : page('Оплата пока не подтверждена','Уточните статус у менеджера перед повторной оплатой.'));
  function open(req,res) {
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    res.send(page('Оплата заказа',html`<form method="post" action="/pay/open">
      <input type="hidden" name="code"><input type="hidden" name="back" value="${req.path==='/pay/result'?'1':'0'}">
      ${checking}<noscript>Для открытия ссылки включите JavaScript.</noscript>
      </form><script src="/openPayment.js?v=2"></script>`));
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
    return res.status(404).send(page('Заказ не найден','Проверьте ссылку или запросите её у менеджера.'));
  });
  app.post('/p/:number/items',async(req,res)=>{
    if (req.kennelSub) return res.sendStatus(404);
    headers(res);
    if (limited(req,res,'items')) return;
    const {number}=req.params;
    if (!/^[1-9]\d{0,9}$/.test(number) || Number(number)>2147483647) return res.sendStatus(404);
    let result;
    try { result=await service.contents(number,req.body?.digits,req.ip); }
    catch { result={status:503}; }
    const messages={
      400:'Введите ровно 4 цифры.',
      403:'Цифры не совпали. Проверьте телефон покупателя.',
      404:'Состав заказа недоступен.',
      409:'Состав заказа обновляется. Попробуйте позже.',
      429:'Слишком много попыток. Попробуйте позже или свяжитесь с менеджером.',
      503:'Не удалось загрузить состав. Попробуйте ещё раз.',
    };
    const content=result.status===200 ? itemList(result) :
      html`<p data-pay-error>${messages[result.status]}</p>`;
    return res.status(result.status).send(page('Заказ № '+number,html`
      ${content}
      <a href="/p/${number}">Вернуться к заказу</a>`));
  });
  async function pageCode(body) {
    if (body.number===undefined) return body.code;
    if (body.code!==undefined) return null;
    return service.resolveNumber(body.number);
  }
  app.post('/pay/open',async(req,res)=>{
    if(req.kennelSub) return res.sendStatus(404);
    headers(res);
    let {number}=req.body;
    const {bankId}=req.body, back=req.body.back==='1';
    if ((number!==undefined || bankId!==undefined || back) && limited(req,res,'refresh')) return;
    try {
      if (bankId!==undefined) {
        if (!back || req.body.code!==undefined) return unavailable(res);
        const matched=await service.returnNumber(bankId);
        if (!matched || number!==undefined && matched!==number) return unavailable(res);
        number=matched;
      }
      const code=await pageCode({number,code:req.body.code});
      if (!validCode(code)) return unavailable(res);
      const data=await service.summary(code,back);
      if (data===null) return number===undefined ? result(res,await service.customer(code,back)) : unavailable(res);
      // Переходим на чистый GET только после подтверждения. При задержке
      // сохраняем результат сверки и предупреждение о повторной оплате.
      if (back && ['paid','overpaid'].includes(data.state) && data.siteNumber &&
          /^[1-9]\d{0,9}$/.test(data.siteNumber) && (number===undefined || number===data.siteNumber))
        return res.redirect(303,'/p/'+data.siteNumber);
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
        if (r.paid===true && number!==undefined) return res.redirect(303,'/p/'+number);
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
