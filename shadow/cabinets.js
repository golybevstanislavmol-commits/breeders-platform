'use strict';

const {html,frame,time,rub,statusNames,icon,phoneMask,tokenField}=require('./view').helpers;
const {randomUUID}=require('node:crypto');
const {amounts}=require('./amount');
const staff=require('./staffList');
const notificationEmail=require('./notificationEmail');
const choices=require('./applicationChoices');
const privacy=require('./privacy');
const labels={new:'Новые',confirmed:'Подтверждены',shipped:'В пути',delivered:'Доставлены',cancelled:'Отменены',other:'Другой статус'};
const tags={...statusNames,other:'Другой статус',closed:'Закрыт',draft:'Черновик'};
labels.draft='Черновики';
labels.closed='Закрыты';
Object.assign(labels,{warehouse:'Переданы на склад',to_ship:'К отгрузке',prepared:'Подготовлены',partial:'Отгружены частично',shipped:'Отгружены'});
const roles=require('./roles');
const summaries=new WeakMap();
const amountOf=o=>o.pendingPrice?(o.total?'от '+rub(o.total):'Уточняется'):o.provisional?'Уточняется':rub(o.total);

// Fallback for installations without the history service. Normalise legacy
// rows before passing them through the same projection as the main list.
function feed(store,index,records,role){
  const source=index||{visible:Array.from(store.currentOrders(true),row=>({row}))};
  const {rows}=staff.queue(source,records,role),result=[];
  for(let e of rows){
    if(!e.origin){
      const row=e.row,o=row?.order;
      if(!o||row.removed||!/^[1-9]\d{0,14}$/.test(row.id))continue;
      e={origin:'site',ref:String(row.id),row,number:String(row.id),date:o.created_at,
        lines:o.items||[],total:amounts(o)?.total??null};
    }
    result.push(staff.project(e,source,role));
  }
  return result.sort(staff.newest);
}

// Only public order fields may be shared. A draft list is role-specific
// and can change independently of an immutable history index.
function summary(store,index,records,role,rows){
  const revision=store.orderRevision;
  const cacheable=Number.isSafeInteger(revision)&&!records?.length;
  const cached=cacheable&&summaries.get(index||store);
  if(cached&&cached.revision===revision)return cached;
  const counts=Object.fromEntries(Object.keys(labels).map(key=>[key,0]));
  const recent=[],issues=[];
  let active=0;
  const stages=new Map(Object.entries(tags).map(([key,label])=>[label,key]));
  rows??=feed(store,index,records,role);
  for(const r of rows){
    const stage=r.entry.pricing?r.tone:stages.get(r.status)||'other';
    counts[stage]++;
    if(r.active)active++;
    const amount=amountOf(r);
    if(recent.length<6)recent.push({number:r.number,path:r.path,label:r.status,at:r.date,amount});
    const row=r.entry.row;
    if(!row||row.pending||row.failed)continue;
    const invoice=require('./replay/evidence').invoiceReason(row)==='amount';
    if(invoice||row.ut?.deleted||row.ut?.totalCents===0&&r.total>0)
      issues.push({number:r.number,path:r.path,invoice,amount,cancelled:row.order?.status==='cancelled',
        label:invoice?'Сверить счёт':row.ut?.deleted?'Пометка на удаление':'Нулевая сумма в 1С'});
  }
  const result={revision,counts,recent,total:rows.length,active,issues};
  if(cacheable)summaries.set(index||store,result);
  return result;
}
function trials(records,viewer){
  const rows=records.filter(row=>!row.shopPricing&&roles.visible(row,viewer));
  const groups=new Map();
  for(const row of rows){
    const key=roles.title(row.reviewRole)||'Роль не указана';
    if(!groups.has(key))groups.set(key,{orders:0,drafts:0});
    groups.get(key)[row.draft?'drafts':'orders']++;
  }
  return html`<section class="panel"><h2>Черновики заказов и заявок</h2>
    ${rows.length?html`<p>Последние записи · ${rows.length}. Не учитываются в продажах.</p>
      <table class="cab-table"><thead><tr><th>Роль</th><th>Заказы</th><th>Заявки</th></tr></thead>
      <tbody>${Array.from(groups,([role,g])=>html`<tr><th scope="row">${role}</th><td>${g.orders}</td><td>${g.drafts}</td></tr>`)}</tbody></table>`:
      html`<p>Черновиков пока нет.</p>`}
  </section>`;
}
function team({store,status,session,send,index,partial,trials:records}){
  if(!roles.allowed(session.role,'/team',false))return send(403);
  const {counts,recent,total,active,issues}=summary(store,index,records,session.role);
  const warnings=cancelled=>{
    const group=issues.filter(item=>item.cancelled===cancelled);
    if(!group.length)return '';
    return html`<section class="panel"><h2>${cancelled?'После отмены':'Требуют проверки'} · ${group.length}</h2>
      ${cancelled&&html`<p>Проверьте закрытие документов. Оплату не запрашивайте.</p>`}
      <ul class="cab-issues">${group.map(item=>html`<li><a href="${item.path}">
        <strong>Заказ № ${item.number}</strong><b>${item.amount}</b><span>${item.label}</span>${icon('chevron-right',18)}
      </a></li>`)}</ul></section>`;
  };
  return send(200,frame('Заказы отдела',html`<div class="cab-team">
    <div class="heading"><div><h1>Заказы отдела</h1>
      <p>${roles.title(session.role)} · ${status.syncedAt?'Обновлено '+time(status.syncedAt):'Ожидаем первую загрузку'}</p></div>
      <a class="cab-create" href="/manager/v2-orders">Создать заказ</a></div>
    ${status.source==='error'&&html`<p role="alert">Не удалось обновить заказы. ${total?'Показана последняя копия.':'Повторите проверку позже.'}</p>`}
    ${partial&&html`<p role="status">Часть заказов временно недоступна.</p>`}
    <section class="stats" aria-label="Заказы">
      <div>Всего<strong>${total}</strong></div><div>В работе<strong>${active}</strong></div>
      <div>Доставлены<strong>${counts.delivered}</strong></div>
    </section>
    ${session.role==='admin'&&[warnings(false),warnings(true)]}
    <div class="cab-columns"><section class="panel"><h2>Заказы по статусам</h2>
      <dl>${Object.keys(counts).filter(k=>k!=='other'||counts[k]).map(k=>html`<dt>${labels[k]}</dt><dd>${counts[k]}</dd>`)}</dl>
    </section>${trials(records||store.trials(),session.role)}</div>
    <section class="panel"><div class="heading"><h2>Последние заказы</h2>${session.role==='lead'&&html`<a href="/?scope=all">Все заказы</a>`}</div>
      ${recent.length?html`<ul class="cab-orders">${recent.map(r=>html`<li><a href="${r.path}">
        <strong>${r.number?'№ '+r.number:'Без номера'}</strong><span>${time(r.at)}</span><span>${r.label}</span><b>${r.amount}</b>
      </a></li>`)}</ul>`:html`<p>Пока нет заказов для показа.</p>`}
    </section>
  </div>`,session.token,false,session.role));
}

const kinds={breeder:'Заводчик',owner:'Владелец'};
const pets={cat:'Кошки',dog:'Собаки',both:'Кошки и собаки'};
const fields=['city','kennel','breeds'];
const clarifications={general:'Проверьте данные анкеты.',city:'Уточните город.',breeds:'Уточните породы питомцев.',pet:'Проверьте вид питомца.',kennel:'Уточните название питомника.'};
const titles={city:'Город',kennel:'Питомник',breeds:'Породы'};
// Textareas post CRLF while the directory stores single-line notes.
const note=v=>typeof v==='string'?v.replace(/[\r\n\t]+/g,' ').trim():'';
const invalidNote=v=>v.length>500||/[\p{Cc}\p{Cf}]/u.test(v);
function choice(name,title,values,current){
  return html`<fieldset class="ll-choice"><legend>${title}</legend><div>
    ${Object.entries(values).map(([k,v])=>html`<label>
      <input name="${name}" value="${k}" type="radio" required ${k===current&&'checked'}>
      <span>${v}</span></label>`)}
  </div></fieldset>`;
}
function applicationDetails(submitted,sessionOnly=false,live=false){
  const [style,status]=sessionOnly?['','Черновик']:{
    pending:['syncing','На рассмотрении'],approved:['ready','Одобрена'],
    clarify:['warn','Нужно уточнение'],rejected:['danger','Отклонена']
  }[submitted.status];
  return html`<div class="heading"><h2>Анкета</h2><span class="tag ${style}" role="status">${status}</span></div>
    ${!sessionOnly&&!live&&html`<ol class="ll-steps">
      <li>${icon('circle-check')} Анкета получена</li>
      <li>${icon(submitted.status==='pending'?'clock-3':'circle-check')} Проверка менеджером</li>
      <li>${icon(submitted.status==='pending'?'file-text':'circle-check')} Решение по заявке</li>
    </ol>`}
    ${live&&submitted.status==='pending'&&submitted.verified_at&&html`<p>Телефон подтверждён. Каталог и покупки откроются после активации аккаунта главным менеджером.</p>`}
    ${profileDetails(submitted,live?'applicant':'preview')}
    ${submitted.status==='rejected'&&html`<p class="ll-hint">${submitted.comment||clarifications[submitted.reason]||clarifications.general}</p>`}
    ${!sessionOnly&&!live&&html`<p>Решение по заявке не меняет права доступа и условия заказов.</p>`}`;
}

function profileDetails(row,audience){
  const live=audience!=='preview';
  return html`<dl>${audience==='applicant'&&html`<dt>Имя</dt><dd>${row.name}</dd>`}
    ${live&&html`<dt>Телефон</dt><dd><a href="tel:${row.phone}">${row.phone}</a></dd>`}
    <dt>Роль</dt><dd>${kinds[row.kind]}</dd><dt>Питомцы</dt><dd>${pets[row.pet]}</dd>
    ${fields.filter(k=>row[k]).map(k=>html`<dt>${titles[k]}</dt><dd>${row[k]}</dd>`)}
    ${row.reviewer&&html`<dt>Решение принял</dt><dd>${roles.title(row.reviewer)}</dd>`}
  </dl>${live&&row.question&&html`<p class="cab-question"><strong>Комментарий</strong>${row.question}</p>`}`;
}

function requestCard(row,token){
  const {managers=[],match}=row;
  const fixed=match?.managerId&&match.manager;
  const subject=/^[uc][1-9]\d{0,9}$/.test(match?.subject)&&match.subject;
  const key=html`${tokenField(token)}<input type="hidden" name="id" value="${row.id}">`;
  const late=Date.parse(row.due_at)<Date.now();
  return html`<article class="panel cab-request">
    <div class="heading"><h2>${row.name}</h2>
      ${row.due_at&&html`<span class="tag ${late?'danger':'syncing'}">${late?'Просрочено':'Рассмотреть до'} ${time(row.due_at)}</span>`}
    </div>
    ${row.created_at&&html`<small>Получена ${time(row.created_at)}</small>`}
    <div class="cab-columns"><div>${profileDetails(row,'staff')}
      ${match&&html`<aside class="ll-hint">
        <strong>${match.ambiguous?'Нужно проверить совпадения':'Клиент с таким номером'}</strong>
        ${subject&&html`<p><a href="/history/${subject}">${match.name||'Карточка клиента'}</a>
          ${Number.isInteger(match.orders)&&html` · Заказов ${match.orders}`}</p>`}
        ${match.manager&&html`<p>Ответственный · ${match.manager}</p>`}
        ${match.ambiguous&&html`<p>Для активации нужно уточнить, кому принадлежит номер. Передайте совпадения администратору.</p>`}
      </aside>`}
    </div><div>
      <p class="tag ${row.verified_at?'ready':'warn'}">${row.verified_at?'Телефон подтверждён по СМС':'Ожидаем подтверждения телефона'}</p>
      ${row.verified_at&&!match?.ambiguous&&html`<form method="post" action="/applications" class="cab-activate">${key}
        ${fixed?html`<input type="hidden" name="manager" value="${match.managerId}"><p>Клиент останется у своего менеджера.</p>`:
          html`<label>Ответственный менеджер<select name="manager" required>
            <option value="">Выберите сотрудника</option>
            ${managers.map(m=>html`<option value="${m.id}" ${m.id===row.manager&&'selected'}>${m.self?'Оставить себе · ':''}${m.name}</option>`)}
          </select></label>`}
        ${subject&&html`<label class="cab-consent"><input name="confirmMatch" required type="checkbox" value="yes">
          Данные сверены. Связать с найденной карточкой и её историей</label>`}
        <button name="action" value="approve">${fixed?'Активировать аккаунт':'Активировать и назначить'}</button>
      </form>`}
      <details class="cab-decision"><summary>Уточнить данные или отклонить</summary>
        <form method="post" action="/applications">${key}
          <label>Вопрос или причина отказа
            <small>Текст увидит клиент в кабинете.</small>
            <textarea name="comment" maxlength="500" required rows="3"></textarea>
          </label>
          <div class="actions"><button class="quiet" name="action" value="clarify">Уточнить данные</button>
            <button class="quiet cab-decline" name="action" value="reject">Отклонить</button></div>
        </form>
      </details>
    </div></div>
  </article>`;
}

function reviewLive({session,post,b,send,redirect,intake,current,page=1}){
  if(!['admin','lead'].includes(session.role))return send(403);
  if(post){
    if(!require('../src/onec/identity').guid(b.id)||!['approve','clarify','reject'].includes(b.action))return send(422);
    const approve=b.action==='approve';
    const allowed=approve?['manager','confirmMatch']:['comment'];
    if(Object.keys(b).some(k=>!['token','id','action',...allowed].includes(k)))return send(422);
    if(approve&&(!/^[1-9]\d{0,9}$/.test(b.manager)||
      b.confirmMatch!==undefined&&b.confirmMatch!=='yes'))return send(422);
    const comment=note(b.comment);
    if(!approve&&(!comment||invalidNote(comment)))return send(422,'Укажите вопрос или причину отказа до 500 символов.','text/plain');
    const decision=approve?{manager:Number(b.manager),confirmMatch:b.confirmMatch==='yes'}:{comment};
    return intake.decide(session,{id:b.id,action:b.action,...decision}).then(result=>{
      if(!current())return send(403);
      if(approve&&!/^[uc][1-9]\d{0,9}$/.test(result?.subject))return send(409);
      return redirect(approve?'/tasks':'/applications');
    }).catch(e=>current()?send(e.public?409:503,frame('Проверка заявки',html`<div class="cab-application">
      <h1>Проверка заявки</h1><p role="alert">${e.public?e.message:'Не удалось проверить заявку. Повторите попытку.'}</p>
      <a href="/applications">Вернуться к заявкам</a></div>`,session.token,true,session.role)):send(403));
  }
  return intake.list(session,page).then(({rows,total,pages})=>{
    if(!current())return send(403);
    if(page>1&&!rows.length)return redirect('/applications');
    return send(200,frame('Заявки на вступление',html`<div class="cab-application cab-queue">
      <div class="heading"><h1>Новые клиенты</h1><span class="tag syncing">На рассмотрении · ${total}</span></div>
      ${rows.length?rows.map(row=>requestCard(row,session.token)):html`<p>Новых заявок пока нет.</p>`}
      ${pages>1&&html`<nav class="actions" aria-label="Страницы заявок">
        ${page>1&&html`<a href="/applications?page=${page-1}">Назад</a>`}
        <span>Страница ${page} из ${pages}</span>
        ${page<pages&&html`<a href="/applications?page=${page+1}">Следующие заявки</a>`}
      </nav>`}
    </div>`,session.token,true,session.role));
  })
    .catch(()=>send(503,'Не удалось загрузить заявки. Обновите страницу.','text/plain'));
}

// Separately issued review logins use an isolated inbox.
function reviewApplication({session,post,b,send,redirect,applicationBox,intake,current,page}){
  if(!roles.staff(session.role))return send(403);
  if(intake)return reviewLive({session,post,b,send,redirect,intake,current,page});
  const submitted=applicationBox.get();
  if(post){
    if(!['approve','reject'].includes(b?.action)||typeof b.id!=='string'||
      Object.keys(b).some(k=>!['action','token','id','reason'].includes(k))||
      b.reason!==undefined&&(typeof b.reason!=='string'||!Object.hasOwn(clarifications,b.reason)))return send(422);
    if(!submitted||submitted.id!==b.id||submitted.status!=='pending')
      return send(409,'Заявка изменилась. Обновите страницу.','text/plain');
    applicationBox.set({...submitted,status:b.action==='approve'?'approved':'rejected',reviewer:session.role,
      ...(b.action==='reject'?{reason:b.reason||'general'}:{})});
    return redirect('/applications');
  }
  const render=rows=>send(200,frame('Заявки на вступление',html`<div class="cab-application">
    <h1>Заявки на вступление</h1>
    ${!rows.length&&html`<p>Новых заявок пока нет.</p>`}
    ${rows.map(submitted=>html`<section class="panel">
      ${applicationDetails(submitted)}
      ${submitted.status==='pending'&&html`<form method="post" action="/applications">
        ${tokenField(session.token)}
        <input type="hidden" name="id" value="${submitted.id}">
        <button name="action" value="approve">Одобрить</button>
        <label>Что нужно уточнить при возврате?
          <select name="reason">${Object.entries(clarifications).filter(([k])=>k!=='kennel'||submitted.kind==='breeder')
            .map(([k,v])=>html`<option value="${k}">${v}</option>`)}</select></label>
        <button class="quiet" name="action" value="reject">Вернуть на уточнение</button>
      </form>`}
    </section>`)}
  </div>`,session.token,true,session.role));
  return render(submitted?[submitted]:[]);
}

const smsTime=new Intl.DateTimeFormat('ru-RU',{timeStyle:'medium',timeZone:'Europe/Moscow'});
function smsChallenge({challenge,token,error,status=200,send,session,signin=false}){
  const path=signin?(session?'/password':'/access'):'/application';
  const {id,phone,expiresAt,resendAt}=challenge;
  const key=html`${tokenField(token)}<input type="hidden" name="challenge" value="${id}">`;
  return send(status,frame('Подтверждение телефона',html`<div class="cab-application cab-sms">
    <h1>${signin?'Код из СМС':'Подтвердите телефон'}</h1>
    <section class="panel">
      <p>Отправили СМС на номер <strong>+7 ••• ••• ${phone.slice(-4)}</strong>.</p>
      <form method="post" action="${path}">${key}
        ${error&&html`<p role="alert" id="sms-error">${error}</p>`}
        <label>Код из СМС
          <input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}"
            maxlength="6" required placeholder="6 цифр" aria-describedby="${error?'sms-error sms-hint':'sms-hint'}">
        </label>
        <small id="sms-hint">Код действует до ${smsTime.format(expiresAt)} МСК. Никому его не сообщайте.</small>
        <button name="action" value="verifySms">${signin&&!session?'Войти':'Подтвердить телефон'}</button>
      </form>
      <form method="post" action="${path}">${key}
        <small>Повторная отправка доступна с ${smsTime.format(resendAt)} МСК.</small>
        <button class="quiet" name="action" value="resendSms">Отправить код ещё раз</button>
        <button class="quiet" name="action" value="cancelSms">${session?(signin?'Отмена':'Вернуться к анкете'):'Изменить номер'}</button>
      </form>
    </section>
  </div>`,session?.token,false,session?.role,{},'apply'));
}

function application({session,post,b,send,redirect,applicationBox,notification,phoneNonce}){
  b??={};
  const {anonymous,profile,submit,verifiedPhone}=applicationBox||{};
  if(!anonymous&&session.role!=='applicant')return send(403);
  const submitted=applicationBox.get();
  const sessionOnly=applicationBox.sessionOnly;
  const token=tokenField(session.token);
  // Older applications may have been sent before confirmation by SMS was available.
  if(profile&&submitted&&!submitted.verified_at&&['pending','clarify'].includes(submitted.status)){
    if(post)return send(409,'Сначала подтвердите номер телефона.','text/plain');
    return send(200,frame('Моя заявка',html`<div class="cab-application">
      <h1>Моя заявка</h1>
      <section class="panel">
        <h2>Подтвердите телефон</h2>
        <p>После подтверждения номера по СМС менеджер сможет рассмотреть анкету. Каталог откроется после активации аккаунта.</p>
        ${profileDetails(submitted,'applicant')}
        <form method="post" action="/application">${token}
          ${privacy.checkbox()}
          <div class="actions"><button name="action" value="sendSms">Получить код по СМС</button></div>
        </form>
      </section>
    </div>`,session.token,false,session.role));
  }
  const needsSms=!!submit&&!submitted&&!verifiedPhone;
  // Never display a private notification address in staff review.
  const correcting=!sessionOnly&&(submit?submitted?.status==='clarify':submitted?.status==='rejected');
  const editing=!!profile&&submitted?.status==='pending';
  const editable=correcting||editing;
  const email=post?b.email:submitted&&!editable?'':notification?.get()||profile?.email||session.notificationEmail;
  const fixed=roles.shopper(profile?.intended)?profile.intended:profile&&submitted?.kind;
  const lockedName=profile?.name?.trim();
  const name=lockedName||(!post&&editable?submitted.name||'':b.name||'').trim().replace(/ +/g,' ');
  const phone=profile?.phone||verifiedPhone||b.phone||'';
  let error;
  const input=!post&&editable?submitted:b;
  const question=note(input.question);
  const data={kind:typeof input.kind==='string'&&Object.hasOwn(kinds,input.kind)?input.kind:'',
    pet:typeof input.pet==='string'&&Object.hasOwn(pets,input.pet)?input.pet:''};
  if(!post&&!correcting&&roles.shopper(session.intended))data.kind=session.intended;
  if(!post&&fixed)data.kind=fixed;
  data.city=choices.shortText(input.city);
  data.kennel=data.kind==='owner'?'':choices.shortText(input.kennel);
  data.breeds=choices.breeds(input.breeds);
  if(post){
    if(!submit&&b.action==='reset'&&Object.keys(b).every(k=>['action','token'].includes(k))){
      delete session.intended;
      applicationBox.set(null);
      return redirect('/application');
    }
    const extra=submit?['consent','consentVersion','question',...(!lockedName?['name']:[]),...(anonymous?['phone','password']:[])]:[];
    if(b.action!=='submit'||fixed&&b.kind!==fixed||
      Object.keys(b).some(k=>!['action','token','kind','pet','email','correction',...fields,...extra].includes(k)))return send(422);
    if((editable||Object.hasOwn(b,'correction'))&&(!editable||b.correction!==submitted.id))
      return send(409,'Анкета уже изменилась. Обновите страницу.','text/plain');
    if(submitted&&!editable)return redirect('/application');
    const parsed=notificationEmail.parse(email);
    const number=submit&&require('./deskPhone').normalize(phone);
    if(submit&&(!name||name.length>120||/[<>\p{Cc}\p{Cf}]/u.test(name)))error='Укажите имя и фамилию.';
    else if(submit&&!require('../src/phones').mobile(number))error='Укажите российский мобильный номер в формате +7 (9XX) XXX-XX-XX.';
    else if(anonymous&&(!verifiedPhone||b.password)&&(!b.password||b.password.trim().length<8))
      error='Введите не менее 8 символов без учёта пробелов по краям.';
    else if(anonymous&&Buffer.byteLength(b.password||'')>72)
      error='Пароль слишком длинный. Используйте до 72 латинских или 36 русских букв.';
    else if(submit&&invalidNote(question))error='Комментарий должен содержать не более 500 символов без служебных знаков.';
    else if(!data.kind||!data.pet)error='Выберите роль и вид питомца.';
    else if(!data.city||(!data.kennel&&data.kind==='breeder'))
      error='Укажите город. Для заводчика укажите питомник. Используйте от 2 до 80 символов без контактов и ссылок.';
    else if(!data.breeds)error='Укажите хотя бы одну породу. От 2 до 80 символов в названии, до '+choices.limit+' во всём списке.';
    else if(parsed===null)error=notificationEmail.error;
    else if(submit&&b.consent!=='yes')error='Для подачи заявки нужно согласие на обработку персональных данных.';
    else if(submit&&b.consentVersion!==privacy.versions.club)error='Условия обработки данных обновились. Прочитайте их и подтвердите согласие.';
    else if(submit)return submit({...data,name,phone:number,email:parsed,question,consent:b.consent,consentVersion:b.consentVersion,
      ...(anonymous&&{password:b.password}),...(editable&&{correction:b.correction})},notification);
    else{
      applicationBox.set({...data,id:randomUUID(),status:'pending'});
      if(Object.hasOwn(b,'email')){
        if(notification)notification.set(parsed);
        else session.notificationEmail=parsed;
      }
      return redirect('/application');
    }
  }
  const details=submitted&&!correcting&&html`<section class="panel">
    ${applicationDetails(submitted,sessionOnly,!!submit)}
    ${!sessionOnly&&!submit&&submitted.status==='pending'&&html`<p>Решение появится на этой странице.</p>`}
    ${!submit&&html`<form method="post" action="/application">${token}<div class="actions">
      <button class="quiet" name="action" value="reset">Сбросить и заполнить заново</button></div></form>`}
  </section>`;
  const submitLabel=sessionOnly?'Сохранить черновик':needsSms?'Получить код по СМС':
    correcting?'Отправить повторно':editing?'Сохранить изменения':'Подать заявку';
  const editor=(!details||editing)&&html`
      <form class="panel" method="post" action="/application" autocomplete="off">${token}
        ${error&&html`<p role="alert">${error}</p>`}
        ${editable&&html`<input type="hidden" name="correction" value="${submitted.id}">`}
        ${fixed?html`${!editing&&html`<p>Роль · ${kinds[fixed]}</p>`}<input type="hidden" name="kind" value="${fixed}">`:choice('kind','Кто вы?',kinds,data.kind)}
        ${submit&&(!editing||!lockedName)&&html`<label>Имя и фамилия<input type="text" ${lockedName?'readonly':html`name="name" required autocomplete="name"`}
          value="${name}" maxlength="120"></label>`}
        ${submit&&!editing&&html`<label>${verifiedPhone?'Телефон подтверждён':'Телефон'}<input type="tel" ${anonymous&&!verifiedPhone?html`name="phone" data-phone="number" inputmode="tel" placeholder="+7 (999) 000-00-00" autocomplete="tel" required`:'readonly'}
          value="${phone}"></label>`}
        ${anonymous&&html`<label>Пароль для входа
          <input type="password" name="password" autocomplete="new-password" minlength="8" maxlength="72" ${!verifiedPhone&&'required'}>
          <small>${verifiedPhone?'Необязательно. Можно входить по СМС.':'От 8 символов. После регистрации вы сможете войти по телефону и паролю.'}</small>
        </label>`}
        ${fixed!=='owner'&&html`<label class="cab-kennel">Название питомника <small>Обязательно для заводчика</small>
          <input name="kennel" maxlength="80" value="${data.kennel}" placeholder="Северная звезда"></label>`}
        <div class="cab-picker">
          <label id="city-label" for="application-city">Город</label>
          <input id="application-city" name="city" required minlength="2" maxlength="80" value="${data.city}" placeholder="Начните вводить город" autocomplete="off">
        </div>
        ${choice('pet','Питомцы',pets,data.pet)}
        <div class="cab-picker">
          <label id="breeds-label" for="application-breeds">Породы</label>
          <small id="breeds-hint">Можно указать несколько пород или добавить свою</small>
          <input id="application-breeds" name="breeds" required minlength="2" maxlength="${choices.limit}" value="${data.breeds}"
            aria-describedby="breeds-hint" placeholder="Бигль, корги" autocomplete="off">
        </div>
        ${notificationEmail.field(email)}
        ${submit&&html`<label>Комментарий <small>Необязательно</small>
          <textarea name="question" rows="2" maxlength="500">${question}</textarea>
        </label>`}
        ${submit&&privacy.checkbox()}
        <div class="actions"><button name="action" value="submit">${submitLabel}</button></div>
      </form>`;
  return send(error?422:200,frame('Вступление в клуб',html`<div class="cab-application">
    <h1>${submitted?"Моя заявка":"Вступление в клуб"}</h1>
    ${sessionOnly&&html`<p>Черновик доступен до выхода из кабинета. Анкета не отправляется менеджеру.</p>`}
    ${correcting&&html`<p role="status" class="ll-hint">${submit?'Нужно уточнение':'Отклонена'} · ${roles.title(submitted.reviewer)}.
      ${submitted.comment||clarifications[submitted.reason]||clarifications.general} Исправьте анкету и отправьте её повторно.</p>`}
    ${details||(needsSms?html`<p>Заполните анкету и подтвердите телефон кодом из СМС. Каталог и покупки откроются после активации аккаунта главным менеджером.</p>
      ${anonymous&&html`<p>Уже есть кабинет? <a href="/login">Войти</a></p>`}`:html`<p>Укажите город, вид питомца и породу.</p>`)}
    ${editing?html`<details class="panel cab-edit" ${error&&'open'}>
      <summary>Изменить анкету или оставить комментарий</summary>${editor}</details>`:editor}
    ${anonymous&&phoneMask(phoneNonce)}
    ${editor&&phoneNonce&&html`<script src="/applicationChoices.js" nonce="${phoneNonce}" defer></script>`}
  </div>`,anonymous?undefined:session.token,false,anonymous?undefined:'applicant'));
}

module.exports={feed,summary,amountOf,team,application,reviewApplication,smsChallenge};
