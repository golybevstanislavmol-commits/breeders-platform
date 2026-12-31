'use strict';
const {html,header,rub,favicon}=require('./view').helpers;
const {products,balance}=require('./v2Receipts');

function page(title,content){
  return html`<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="strict-origin">
    <link rel="stylesheet" href="/style.css"><title>${title} · ЛигаЛап</title>${favicon}</head>
    <body class="ll-page">${header()}<main class="wrap"><section class="panel login">
      <h1>${title}</h1>${content}
    </section></main>${require('./privacy').footer()}</body></html>`.content;
}

function details(path,error){
  return html`<form class="entry" action="${path}/items" method="post" autocomplete="off">
    <h2>Состав заказа</h2>
    <label>Последние 4 цифры телефона покупателя
      <input name="digits" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required placeholder="••••" autocomplete="off"></label>
    ${error&&html`<p role="alert">${error}</p>`}
    <button class="quiet" type="submit">Показать состав</button>
  </form>`;
}
function itemsPage(path,result,catalog){
  const back=html`<p><a href="${path}">Вернуться к оплате</a></p>`;
  if(result.status===200)return page('Заказ '+result.number,html`
    <div class="order-card">${products(result.items,false,{snapshot:catalog?.(),publicPage:true})}</div>
    ${result.delivery>0&&html`<p>Доставка · ${rub(result.delivery)}</p>`}
    <p><strong>Итого · ${rub(result.total)}</strong></p>${back}`);
  const text={400:'Введите ровно 4 цифры.',403:'Цифры не совпали. Проверьте телефон покупателя.',
    429:'Слишком много попыток. Попробуйте позже или свяжитесь с менеджером.'}[result.status];
  return page('Оплата заказа',html`${text?details(path,text):html`<p>Состав заказа недоступен.</p>`}${back}`);
}
function summary(path,result,changed){
  const messages={pending:'Оплата заказа',paid:'Заказ оплачен',expired:'Срок оплаты истёк',
    review:'Сумма уточняется',checking:'Проверяем оплату'};
  const pending=result.state==='pending'&&result.ticket;
  return page(messages[result.state]||messages.checking,html`
    <p>${result.number}</p>
    <div class="heading"><span>Сумма заказа</span><strong>${rub(result.total)}</strong></div>
    ${pending&&html`${balance(result)}
      ${changed&&html`<p role="alert">Проверьте сумму ещё раз и подтвердите оплату.</p>`}
      <form method="post" action="${path}/confirm">
        <input type="hidden" name="ticket" value="${result.ticket}">
        <button type="submit">${result.paid?'Доплатить':'Оплатить'} в Сбере</button>
      </form>
      <p>Реквизиты карты вводятся на странице банка.</p>
      ${details(path)}`}
    ${result.state==='checking'&&html`<p>Не оплачивайте заказ повторно. Проверьте статус через минуту.</p>
      <a href="${path}">Проверить оплату</a>`}
    ${['expired','review'].includes(result.state)&&html`<p>Свяжитесь с менеджером. Если деньги списаны, не оплачивайте заказ повторно.</p>`}
    <p><a href="/account">В кабинет</a></p>`);
}

// A callback only wakes up the existing worker. Query parameters from the
// bank never confirm a payment, and order numbers alone grant no access.
async function paymentPage({req,path,post,send,redirect,form,catalog},connect,bank){
  const hook=path.match(/^\/v2\/sber\/([A-Za-z0-9_-]{43})(?:\?[^#]{0,512})?$/);
  if(hook&&post){
    let length=0;
    for await(const chunk of req){length+=chunk.length;if(length>32768)return send(413)}
    const ok=await connect(db=>bank.callback(db,hook[1]));
    return send(ok?200:404,ok?'OK':'','text/plain');
  }
  const match=path.match(/^\/v2\/pay\/([A-Za-z0-9_-]{43})(?:\/(items|confirm)|\?[^#]{0,512})?$/);
  if(!match||post!==!!match[2])return send(404);
  const [,key,action]=match,base='/v2/pay/'+key;
  const b=post&&await form(req,256);
  if(post&&(!b||Object.keys(b).length!==1))return send(400);
  if(action==='items'){
    const result=await connect(db=>bank.contents(db,key,b.digits,req.socket.remoteAddress));
    return send(result.status,itemsPage(base,result,catalog));
  }
  if(post&&!/^[A-Za-z0-9_-]{43}$/.test(b.ticket||''))return send(400);
  // The gateway validates the bank's exact form URL against the stored bank
  // ID again on confirmation. Never accept a redirect destination from HTTP.
  const result=await connect(db=>bank.open(db,key,b?.ticket));
  if(!result)return send(404,page('Заказ недоступен',html`<p>Проверьте ссылку или запросите её у менеджера.</p>`));
  if(post&&result.state==='pending'&&result.formUrl)return redirect(result.formUrl);
  const changed=post&&result.state==='pending';
  return send(changed?409:200,summary(base,result,changed));
}
module.exports={paymentPage};
