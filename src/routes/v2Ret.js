'use strict';

const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html,rub}=require('../html');
const {isLead}=require('../department');
const crm=require('../services/v2/crm');
const {stop,number}=require('../services/v2/crmCalendar');
const ret=require('../services/v2/ret');
const demo=require('../services/v2/retDemo');
const points=require('../services/v2/retPoints');
const {desk}=ret;

const date=d=>new Date(d).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})+' МСК';
const money=n=>rub(Number(n)/100);
const form=(action,label,claim,fields='',unit=null)=>html`<form method="post" class="form">
  <input type="hidden" name="operation" value="${action}"><input type="hidden" name="claim" value="${claim}">
  ${unit&&html`<input type="hidden" name="unit" value="${unit}">`}
  ${fields}<button class="btn">${label}</button></form>`;
const reason=html`<label>Причина или новые сведения<textarea required name="reason" maxlength="500"></textarea></label>`;
const names={pending:'Решение главного менеджера',denied:'Отказ',approved:'Одобрено',closed:'Закрыто'};
const giftLabels={kept:'Покупатель оставляет подарок',returned:'Покупатель возвращает подарок'};
const labels={changePoint:'Склад согласован заново',resolveExcess:'Превышение сверено',simulation:'Имитация на стенде',gift:'Решение по подарку',retryPoints:'Баллы сверены повторно',request:'Заявка',reject:'Отказ',approve:'Одобрено',resubmit:'Пересмотр',keep:'Товар оставлен',
  receipt:'Ручной приём',warehouse:'Приём в 1С',refund:'Подтверждён возврат',resolve:'Проверено',dispute:'Нужна сверка',
  unmatched:'Нет пары идентификаторов',conflict:'Расхождение источников',excess:'Превышение суммы',shortfall:'Расхождение приёмки'};

function queue(items,hours,locations){
  return html`<h1>Возвраты</h1>
    ${hours&&html`<details class="panel"><summary>Срок контроля · ${hours} ч.</summary>
      ${form('settings','Сохранить',null,html`<label>Часов с передачи каждой части на выплату
      <input type="number" min="1" max="2160" name="hours" value="${hours}" required></label>`)}</details>`}
    ${hours&&html`<details class="panel ret-claim"><summary>Склады приёма возвратов</summary>
      <p>Проверьте у склада адрес и часы возвратов. При смене адреса или закрытии пункта приём приостановится.</p>
      ${locations.map(p=>html`<h3>${p.city}, ${p.address}</h3>
        ${p.enabled?form('returnPoint','Сохранить условия',null,html`
          <input type="hidden" name="point" value="${p.point}">
          <input type="hidden" name="pointVersion" value="${p.version}">
          <input type="hidden" name="generation" value="${p.generation}">
          <label>Приём возвратов<select name="enabled"><option value="0">Нет</option>
            <option value="1" ${p.accepting&&'selected'}>Да</option></select></label>
          <label>Часы приёма<input name="returnHours" maxlength="180" value="${p.hours||''}"></label>`):'Пункт закрыт'}`)}
    </details>`}
    <h2>Подтверждённые покупки</h2>
    ${!items.length&&html`<p>Нет заказов для возврата.</p>`}
    ${items.map(o=>html`<article class="panel"><a href="${desk}/${o.id}">Заказ № ${o.id}</a>
      ${Number(o.pending)>0&&html`<p>Ждут одобрения · ${o.pending}</p>`}
      ${Number(o.issues)>0&&html`<p>Нужна сверка · ${o.issues}</p>`}
      ${Number(o.overdue)>0&&html`<p>Срок наступил · ${money(o.overdue)}</p>`}</article>`)}`;
}
function unit(u,c,lead,version){
  const open=c.status==='approved'&&!u.kept;
  return html`<details class="ret-item"><summary>${u.title} · № ${u.ordinal} · ${money(u.cash)}<br>
    ${u.issue?labels[u.issue]:u.kept?'Товар оставлен':u.voided?'Заявка отклонена':u.corrected_at?'Сверено':
      u.accepted_at?Number(u.paid)>0?'Выплачено '+money(u.paid):'Передано на выплату':u.external?'Принято в 1С':
        open?'Ожидается приём':'На согласовании'}</summary>
    <p>Скидка · ${money(u.discount)}. Доля списанных баллов · ${Number(u.points_share)/100}.</p>
    ${u.kept?html`<p>Товар оставлен · ${u.kept}</p>`:html`
    ${u.accepted_at&&html`<p>Передано на выплату ${date(u.accepted_at)}. Возвращено ${money(u.paid)}.</p>
      ${Number(u.due)>0&&(u.issue?html`<p role="alert">Выплата ${money(u.due)} приостановлена до сверки.</p>`:
        html`<p>Осталось ${money(u.due)} · контроль ${date(u.due_at)}</p>`)}`}
    ${u.manual&&html`<p>Принял ${u.manual.receiver} · ${u.manual.place} · ${date(u.manual.at)}</p>`}
    ${u.external&&html`<p>Принято в 1С · ${u.external.place} · ${date(u.external.at)}</p>`}
    ${u.corrected_at&&html`<p>Баллы сверены ${date(u.corrected_at)}</p>`}
    ${ret.canKeep(c,u)&&form('keep','Покупатель оставил товар',c.id,html`${versionField(version)}${reason}`,u.id)}
    ${u.accepted_at&&!u.issue&&form('dispute','Проверить выплату',c.id,html`${versionField(version)}${reason}`,u.id)}
    ${Number(u.paid)>Number(u.cash)&&html`<p>Превышение · ${money(u.paid-u.cash)}. На другие позиции не переносится.</p>
      ${open&&u.issue&&lead&&form('resolveExcess','Подтвердить результат сверки',c.id,html`
        ${versionField(version)}${reason}
        <label><input name="checked" type="checkbox" value="1" required> Сумма и источник проверены. Выплата относится только к этой позиции.</label>
        <p>Для пересчёта баллов учтём только ${money(u.cash)}.</p>`,u.id)}`}
    ${open&&u.issue&&lead&&Number(u.paid)<=Number(u.cash)&&form('resolve','Сверка выполнена',c.id,html`${versionField(version)}${reason}`,u.id)}`}
  </details>`;
}
function giftReview(c){
  const g=c.gift;
  if(!g)return '';
  const previous=g.event?.info;
  return html`<section class="ret-review"><h3>Подарок по акции</h3>
    <p>${g.legacy?'В старом заказе нет условий акции. Проверьте их с покупателем.':
      'После возврата заказ уже не даёт права на все подарки.'}</p>
    <ul>${g.gifts.map(p=>html`<li>${p.title} · в подарок ${p.gift} шт.</li>`)}</ul>
    <p>За подарок к возврату 0 ₽. Автоматической доплаты нет.</p>
    ${previous&&html`<p><b>${giftLabels[previous.decision]}</b> · ${previous.reason}</p>`}
    <details ${!previous&&html`open`}><summary>${previous?'Изменить решение':'Согласуйте с покупателем'}</summary>
      ${form('gift','Сохранить решение',c.id,html`<label>Договорённость<select name="decision" required>
        <option value="">Выберите решение</option><option value="kept">Оставляет у себя</option>
        <option value="returned">Возвращает</option></select></label>
        <label>Что согласовали<textarea name="reason" required maxlength="500"></textarea></label>`)}
    </details></section>`;
}
const versionField=n=>html`<input type="hidden" name="returnVersion" value="${n}">`;
function choosePoint(points){
  return html`<label>Склад и часы приёма<select name="returnPoint"><option value="">Выберите склад</option>
    ${points.map(p=>html`<option value="${p.version}">${p.city} · ${p.address} · ${p.hours}</option>`)}
    </select></label>
    <label><input type="checkbox" name="accepting" value="1"> Склад принимает возвраты, адрес и часы согласованы с покупателем</label>`;
}
function claim(c,items,actions,lead,canRetry,version,accepting){
  const remaining=items.filter(u=>!u.accepted_at&&!u.kept&&!u.voided);
  return html`<article class="panel iam-copy ret-claim"><h2>Заявка № ${c.id} · ${money(c.total)}</h2>
    <p>${names[c.status]} · ${c.reason}</p>
    ${c.place&&html`<p>${c.place} · ${c.hours||date(c.planned)}</p>`}
    ${c.pointHeld&&['pending','approved'].includes(c.status)&&!!remaining.length&&html`
      <p role="alert">Пункт или часы изменились. Повторно согласуйте адрес и время до поездки на склад.</p>
      ${accepting.length?form('changePoint','Сохранить новый склад',c.id,html`${versionField(version)}${choosePoint(accepting)}${reason}`):
        'Нет доступного склада. Сообщите главному менеджеру.'}`}
    ${c.status==='approved'&&items.filter(u=>u.awaiting_points).map(u=>html`
      <p>${u.title} · № ${u.ordinal} · ${money(u.paid)}. Выплата подтверждена. Баллы ждут сверки.</p>
      ${canRetry&&form('retryPoints','Повторить сверку баллов',c.id,'',u.id)}`)}
    ${items.map(u=>unit(u,c,lead,version))}
    ${giftReview(c)}
    ${c.status==='pending'&&lead&&html`
      ${items.some(u=>u.issue)&&html`<p role="alert">Проверьте приёмку в 1С перед одобрением.</p>`}
      ${!c.pointHeld&&!items.some(u=>u.issue)&&(!c.gift||c.gift.event)&&form('approve','Одобрить всю сумму',c.id,html`${versionField(version)}
        ${c.gift&&html`<input type="hidden" name="giftEvent" value="${c.gift.event.id}">`}`)}
      ${form('reject','Отклонить',c.id,reason)}`}
    ${c.status==='denied'&&form('resubmit','Передать на пересмотр',c.id,reason)}
    ${!c.pointHeld&&c.status==='approved'&&!!remaining.length&&form('receipt','Подтвердить приём',c.id,html`
      ${versionField(version)}
      <label>Принятый товар<select name="product">${[...new Map(remaining.map(u=>[u.product,u.title]))].map(([id,n])=>html`<option value="${id}">${n}</option>`)}</select></label>
      <label>Количество<input type="number" name="qty" value="1" min="1" required></label>
      <label>Кто принял<input name="receiver" required></label><label>Где<input name="place" required></label>
      <label>Когда, МСК<input name="when" type="datetime-local" required></label>
      <label><input name="checked" type="checkbox" value="1" required> В 1С нет отметки о приёме этой части</label>`)}
    <details><summary>История</summary>${actions.map(a=>html`<p>${date(a.created_at)} · ${a.name||'Сверка'} · ${labels[a.action]}
      ${a.action==='gift'&&giftLabels[a.info.decision]} ${a.info.reason} ${a.info.amount&&money(a.info.amount)}</p>`)}</details></article>`;
}
function simulator(plan,version){
  if(!plan?.actions.length&&!plan?.review)return '';
  const kind={cash:'Наличные',transfer:'Перевод',card:'Карта'};
  const actions={demoReceive:'Склад принял ещё 1 шт.',demoPartial:'Частичный возврат',demoSettle:'Подтвердить остаток',
    demoExcess:'Превысить остаток на 1 ₽',demoMirror:'Повтор через 1С'};
  return html`<details class="panel ret-claim ret-demo"><summary>Тестовый обмен · только администратор</summary>
    <p>Деньги не переводятся. Эти кнопки имитируют склад и подтверждения выплат в тестовой базе. Будут пересчитаны баллы.</p>
    ${plan.review&&html`<p role="alert">Сверьте исходные платежи с 1С. Подтвердить новую выплату пока нельзя.</p>`}
    ${plan.split&&html`<p>Выберите исходный платёж для каждой части возврата. После каждой выплаты остаток обновится.</p>`}
    ${plan.actions.map(({op,unit,amount,payment,prior})=>form(op,
      (plan.split&&op==='demoSettle'?'Вернуть по платежу':actions[op])+(amount?' · '+money(amount):''),unit.claim_id,html`
      ${payment&&html`<input type="hidden" name="movement" value="${payment.number}">`}
      ${prior&&html`<input type="hidden" name="payout" value="${prior.id}">`}
      ${plan.split&&payment&&html`<span>Платёж ${payment.number} · ${kind[payment.method]} · внесено ${money(payment.paid)}
        ${!prior&&' · доступно '+money(payment.available)}</span>`}
      ${versionField(version)}<input type="hidden" name="orderRevision" value="${plan.revision}">
      <input type="hidden" name="utSequence" value="${plan.sequence}">
      <b>Заявка № ${unit.claim_id} · ${unit.title} · № ${unit.ordinal}</b>`,unit.id))}
  </details>`;
}
function order(data,lead,plan){
  return html`<link rel="stylesheet" href="/v2Ret.css">
    <a href="${desk}">← Возвраты</a><h1>Заказ № ${data.id}</h1>
    ${simulator(plan,data.version)}
    ${data.claims.map(c=>claim(c,data.items.filter(u=>u.claim_id===c.id),data.actions.filter(a=>a.claim_id===c.id),lead,data.canRetry,data.version,data.accepting))}
    ${data.products.some(p=>p.available>0)?html`
    <section class="panel ret-new"><h2>Новая заявка</h2>
    <p>Выберите количество. Деньги возвращают вне сайта после одобрения главным менеджером.</p>
    ${data.products.filter(p=>p.gift).map(p=>html`<p>${p.title} · в подарок ${p.gift} шт. · 0 ₽.
      В заявку включайте только платные упаковки.</p>`)}
    ${form('request','Передать на одобрение',null,html`
      ${versionField(data.version)}
      ${data.products.filter(p=>p.available>0).map(p=>html`<label>${p.title} · можно вернуть ${p.available} из ${p.units} шт. · за всю строку ${money(p.cash)}
        <input type="number" name="qty${p.id}" min="0" max="${p.available}" value="0"></label>`)}
      ${reason}<label>Ситуация<select name="kind"><option value="physical">Покупатель возвращает товар</option>
      <option value="shortage">Недостача</option></select></label>
      <label><input type="checkbox" name="verified" value="1"> Недостача проверена</label>
      <fieldset><legend>Если товар нужно передать</legend>
      <label>Способ<select name="method"><option value="courier">Курьер</option>
        ${!!data.accepting.length&&html`<option value="warehouse">Склад</option>`}</select></label>
      <label>Курьер · адрес<input name="place"></label><label>Курьер · дата и время, МСК<input type="datetime-local" name="when"></label>
      ${data.accepting.length?choosePoint(data.accepting):'Нет складов с подтверждёнными часами приёма возвратов.'}</fieldset>`)}
    </section>`:html`<p>Все оплаченные позиции уже включены в заявки.</p>`}`;
}
function route(handler){
  return wrap(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const content=await inTx(db=>handler(db,req));
      if(req.method==='POST')return res.redirect(303,req.path);
      page(req,res,'Возвраты',content);
    }catch(e){
      if(!e.iamStatus)throw e;
      res.status(e.iamStatus).type('text/plain').send(e.message);
    }
  });
}
module.exports=function routes(app){
  app.get(desk,route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    const hours=(u.is_admin||isLead(u))&&(await db.query('select hours from ret_policy')).rows[0].hours;
    return queue(await ret.list(db,u),hours,hours&&await points.list(db));
  }));
  app.post(desk,route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    if(!u.is_admin&&!isLead(u))stop(403,'Нет доступа.');
    if(req.body.operation==='returnPoint')return points.save(db,u,req.body);
    await db.query('UPDATE ret_policy SET hours=$1,actor=$2,changed_at=now()',[number(req.body.hours,1,2160),u.id]);
  }));
  app.get(desk+'/:id',route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    const data=await ret.card(db,u,req.params.id);
    return order(data,isLead(u),await demo.options(db,u,data));
  }));
  app.post(desk+'/:id',route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    if(typeof req.body.operation==='string'&&req.body.operation.startsWith('demo'))return demo.apply(db,u,req.params.id,req.body);
    await ret.handle(db,u,req.params.id,req.body);
  }));
  app.get('/app/profile/orders/:id/returns',route(async(db,req)=>{
    if(req.iam?.status!=='approved')stop(403,'Нет доступа.');
    const h=await ret.history(db,{userId:req.user.id,kind:req.iam.kind,orderId:req.params.id});
    return html`<section class="panel iam-copy"><h1>Возвраты по заказу № ${req.params.id}</h1>
      <p>Оплачено изначально ${money(h.paid)}</p>
      ${h.operations.map(p=>html`<p>${date(p.at)} · ${money(p.amount)}</p>`)}
      ${!h.operations.length&&html`<p>Подтверждённых возвратов пока нет.</p>`}
      <h2>Возвращено ${money(h.returned)}</h2><p>Осталось оплачено ${money(h.remaining)}</p></section>`;
  }));
};
