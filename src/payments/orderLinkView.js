const {html,rub}=require('../html');
const {amount,contacts}=require('./orderBill');
const stamp=date=>date.toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})+' МСК';

function paymentPanel(o,action,token) {
  const link=o.checkoutLink;
  if (!link || !token || o.readOnly || o.lock_id) return '';
  const phone=contacts(o).find(x=>x.key==='buyer')?.phone;
  const hidden=html`<input type="hidden" name="token" value="${token}">
    <input type="hidden" name="edit_revision" value="${o.edit_revision}">
    <input type="hidden" name="kopecks" value="${amount(o)}">`;
  return html`<div class="ds-payment-link" id="payment-link" data-write>
    <div class="ds-pair"><b>Ссылка на оплату</b><b>${rub(amount(o)/100)}</b></div>
    ${link.create ? phone ? html`<form method="post" action="${action}">
      ${hidden}<small>Чек на номер покупателя ${phone}. Ссылка действует 30 минут.</small>
      <button class="ds-btn" name="action" value="create">Создать ссылку Сбера</button>
    </form>` : html`<small>Для чека нужен мобильный номер покупателя.</small>` :
      html`${link.url ? html`<div class="ds-pay-copy">
        <input aria-label="Ссылка на оплату" readonly value="${link.url}">
        <button class="ds-btn ds-soft" type="button" data-copy-payment>Копировать</button></div>
        <small>До ${stamp(link.expires)}${link.smsAt?' · СМС принято '+stamp(link.smsAt):''}</small>
        ${link.contacts.length>0 && html`<details><summary>Отправить по СМС</summary>
          <form method="post" action="${action}">
            ${hidden}<input type="hidden" name="code" value="${link.code}">
            <fieldset><legend>Кому отправить</legend>
              ${link.contacts.map((p,i)=>html`<label><input type="radio" name="recipient" value="${p.key}" ${!i?'checked':''} required> ${p.label} · ${p.phone}</label>`)}
            </fieldset>
            <p>${link.message}</p>
            <button class="ds-btn" name="action" value="sms">Отправить СМС</button>
          </form></details>`}` : html`<small>${link.expired?'Срок ссылки истёк. Перед новой ссылкой проверьте статус.':'Нужна сверка со Сбером. Повторный счёт не выставлен.'}</small>`}
        <form method="post" action="${action}">${hidden}
          <button class="ds-pay-sync" name="action" value="sync">Проверить оплату</button>
        </form>`}
  </div>`;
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
module.exports={paymentPanel,publicRoutes};
