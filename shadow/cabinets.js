'use strict';

const {html,frame,time,rub,statusNames,icon}=require('./view').helpers;
const {randomUUID}=require('node:crypto');
const {amounts}=require('./amount');
const staff=require('./staffList');
const notificationEmail=require('./notificationEmail');
const labels={new:'Новые',confirmed:'Подтверждены',shipped:'В пути',delivered:'Доставлены',cancelled:'Отменены',other:'Другой статус'};
const tags={...statusNames,other:'Другой статус',closed:'Закрыт',draft:'Черновик'};
labels.draft='Черновики';
labels.closed='Закрыты';
Object.assign(labels,{warehouse:'Переданы на склад',to_ship:'К отгрузке',prepared:'Подготовлены',partial:'Отгружены частично',shipped:'Отгружены'});
const roles=require('./roles');
const summaries=new WeakMap();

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
    const stage=stages.get(r.status)||'other';
    counts[stage]++;
    if(r.active)active++;
    const amount=r.provisional?'Уточняется':rub(r.total);
    if(recent.length<6)recent.push({number:r.number,path:r.path,label:r.status,at:r.date,amount});
    const row=r.entry.row;
    if(!row||row.pending||row.failed)continue;
    const invoice=require('./replay/evidence').invoiceReason(row)==='amount';
    if(invoice||row.ut?.deleted||row.ut?.totalCents===0&&r.total>0)
      issues.push({number:r.number,path:r.path,invoice,amount,
        label:invoice?'Сверить счёт':row.ut?.deleted?'Пометка на удаление':'Нулевая сумма в 1С'});
  }
  const result={revision,counts,recent,total:rows.length,active,issues};
  if(cacheable)summaries.set(index||store,result);
  return result;
}
function trials(records,viewer){
  const rows=records.filter(row=>roles.visible(row,viewer));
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
  return send(200,frame('Заказы отдела',html`<div class="cab-team">
    <div class="heading"><div><h1>Заказы отдела</h1>
      <p>${roles.title(session.role)} · ${status.syncedAt?'Обновлено '+time(status.syncedAt):'Ожидаем первую загрузку'}</p></div>
      <nav class="actions" aria-label="Работа с заказами"><a href="/catalog">Каталог</a>
        <a class="cab-create" href="/manager/v2-orders">Создать заказ</a></nav></div>
    ${status.source==='error'&&html`<p role="alert">Не удалось обновить заказы. ${total?'Показана последняя копия.':'Повторите проверку позже.'}</p>`}
    ${partial&&html`<p role="status">Часть заказов временно недоступна.</p>`}
    <section class="stats" aria-label="Заказы">
      <div>Всего<strong>${total}</strong></div><div>В работе<strong>${active}</strong></div>
      <div>Доставлены<strong>${counts.delivered}</strong></div>
    </section>
    ${session.role==='admin'&&issues.length>0&&html`<section class="panel"><h2>Требуют проверки · ${issues.length}</h2>
      <ul class="cab-issues">${issues.map(item=>html`<li><a href="${item.path}">
        <strong>Заказ № ${item.number}</strong><b>${item.amount}</b><span>${item.label}</span>${icon('chevron-right',18)}
      </a></li>`)}</ul></section>`}
    <div class="cab-columns"><section class="panel"><h2>Заказы по статусам</h2>
      <dl>${Object.keys(counts).filter(k=>k!=='other'||counts[k]).map(k=>html`<dt>${labels[k]}</dt><dd>${counts[k]}</dd>`)}</dl>
    </section>${trials(records||store.trials(),session.role)}</div>
    <section class="panel"><div class="heading"><h2>Последние заказы</h2><a href="/?scope=all">Все заказы</a></div>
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
const clean=v=>typeof v==='string'&&v.length<=80&&/^[\p{L}][\p{L} '’.,-]+$/u.test(v.trim())?v.trim().replace(/ +/g,' '):'';
function choice(name,title,values,current){
  return html`<fieldset class="ll-choice"><legend>${title}</legend><div>
    ${Object.entries(values).map(([k,v])=>html`<label>
      <input name="${name}" value="${k}" type="radio" required ${k===current&&'checked'}>
      <span>${v}</span></label>`)}
  </div></fieldset>`;
}
function applicationDetails(submitted,sessionOnly=false){
  const [style,status]=sessionOnly?['','Черновик']:{
    pending:['syncing','На рассмотрении'],approved:['ready','Одобрена'],rejected:['danger','Отклонена']
  }[submitted.status];
  return html`<div class="heading"><h2>Анкета</h2><span class="tag ${style}" role="status">${status}</span></div>
    ${!sessionOnly&&html`<ol class="ll-steps">
      <li>${icon('circle-check')} Анкета получена</li>
      <li>${icon(submitted.status==='pending'?'clock-3':'circle-check')} Проверка менеджером</li>
      <li>${icon(submitted.status==='pending'?'file-text':'circle-check')} Решение по заявке</li>
    </ol>`}
    <dl><dt>Роль</dt><dd>${kinds[submitted.kind]}</dd><dt>Питомцы</dt><dd>${pets[submitted.pet]}</dd>
      ${fields.filter(k=>submitted[k]).map(k=>html`<dt>${titles[k]}</dt><dd>${submitted[k]}</dd>`)}
      ${submitted.reviewer&&html`<dt>Решение принял</dt><dd>${roles.title(submitted.reviewer)}</dd>`}
    </dl>
    ${submitted.status==='rejected'&&html`<p>${clarifications[submitted.reason]||clarifications.general}</p>`}
    ${!sessionOnly&&html`<p>Решение по заявке не меняет права доступа и условия заказов.</p>`}`;
}

// The applicant and reviewers are different logins sharing the isolated inbox.
// A stale tab must never decide a replacement application after a reset.
function reviewApplication({session,post,b,send,redirect,applicationBox}){
  if(!roles.staff(session.role))return send(403);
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
  return send(200,frame('Заявки на вступление',html`<div class="cab-application">
    <h1>Заявки на вступление</h1>
    <section class="panel">
      ${submitted?applicationDetails(submitted):html`<p>Новых заявок пока нет.</p>`}
      ${submitted?.status==='pending'&&html`<form method="post" action="/applications">
        <input type="hidden" name="token" value="${session.token}">
        <input type="hidden" name="id" value="${submitted.id}">
        <button name="action" value="approve">Одобрить</button>
        <label>Что нужно уточнить при возврате?
          <select name="reason">${Object.entries(clarifications).filter(([k])=>k!=='kennel'||submitted.kind==='breeder')
            .map(([k,v])=>html`<option value="${k}">${v}</option>`)}</select></label>
        <button class="quiet" name="action" value="reject">Вернуть на уточнение</button>
      </form>`}
    </section>
  </div>`,session.token,true,session.role));
}

function application({session,post,b,send,redirect,applicationBox,notification}){
  b??={};
  if(session.role!=='applicant')return send(403);
  const submitted=applicationBox.get();
  const sessionOnly=applicationBox.sessionOnly;
  // The inbox is shared with staff. Only the applicant's private profile
  // may hold their notification address, even while the decision is pending.
  const correcting=!sessionOnly&&submitted?.status==='rejected';
  const email=post?b.email:submitted&&!correcting?'':notification?notification.get():session.notificationEmail;
  let error;
  const input=!post&&correcting?submitted:b;
  const data={kind:typeof input.kind==='string'&&Object.hasOwn(kinds,input.kind)?input.kind:'',
    pet:typeof input.pet==='string'&&Object.hasOwn(pets,input.pet)?input.pet:''};
  if(!post&&!correcting&&roles.shopper(session.intended))data.kind=session.intended;
  for(const k of fields)data[k]=k==='kennel'&&data.kind==='owner'?'':clean(input[k]);
  if(post){
    if(b.action==='reset'&&Object.keys(b).every(k=>['action','token'].includes(k))){
      delete session.intended;
      applicationBox.set(null);
      return redirect('/application');
    }
    if(b.action!=='submit'||Object.keys(b).some(k=>!['action','token','kind','pet','email','correction',...fields].includes(k)))return send(422);
    if((correcting||Object.hasOwn(b,'correction'))&&(!correcting||b.correction!==submitted.id))
      return send(409,'Анкета уже изменилась. Обновите страницу.','text/plain');
    if(submitted&&!correcting)return redirect('/application');
    const parsed=notificationEmail.parse(email);
    if(!data.kind||!data.pet)error='Выберите роль и вид питомца.';
    else if(!data.city||!data.breeds||(!data.kennel&&data.kind==='breeder'))
      error='Укажите город и породы. Для заводчика укажите питомник. Используйте от 2 до 80 символов без контактов и ссылок.';
    else if(parsed===null)error=notificationEmail.error;
    else{
      applicationBox.set({...data,id:randomUUID(),status:'pending'});
      if(Object.hasOwn(b,'email')){
        if(notification)notification.set(parsed);
        else session.notificationEmail=parsed;
      }
      return redirect('/application');
    }
  }
  const token=html`<input type="hidden" name="token" value="${session.token}">`;
  const details=submitted&&!correcting&&html`<section class="panel">
    ${applicationDetails(submitted,sessionOnly)}
    ${!sessionOnly&&submitted.status==='pending'&&html`<p>Решение появится на этой странице.</p>`}
    <form method="post" action="/application">${token}<div class="actions">
      <button class="quiet" name="action" value="reset">Сбросить и заполнить заново</button></div></form>
  </section>`;
  return send(error?422:200,frame('Вступление в клуб',html`<div class="cab-application">
    <h1>${submitted?"Моя заявка":"Вступление в клуб"}</h1>
    ${sessionOnly&&html`<p>Черновик доступен до выхода из кабинета. Анкета не отправляется менеджеру.</p>`}
    ${correcting&&html`<p role="status">Отклонена · ${roles.title(submitted.reviewer)}. ${clarifications[submitted.reason]||clarifications.general} Исправьте анкету и отправьте её повторно.</p>`}
    ${details||html`<p>Укажите город, вид питомца и породу.</p>
      <form class="panel" method="post" action="/application" autocomplete="off">${token}
        ${error&&html`<p role="alert">${error}</p>`}
        ${correcting&&html`<input type="hidden" name="correction" value="${submitted.id}">`}
        ${choice('kind','Кто вы?',kinds,data.kind)}
        <label class="cab-kennel">Название питомника <small>Обязательно для заводчика</small>
          <input name="kennel" maxlength="80" value="${data.kennel}" placeholder="Северная звезда"></label>
        <label>Город<input name="city" required minlength="2" maxlength="80" value="${data.city}" placeholder="Казань"></label>
        ${choice('pet','Питомцы',pets,data.pet)}
        <label>Породы<input name="breeds" required minlength="2" maxlength="80" value="${data.breeds}" placeholder="Бигль, корги"></label>
        ${notificationEmail.field(email)}
        <div class="actions"><button name="action" value="submit">${sessionOnly?'Сохранить черновик':correcting?'Отправить повторно':'Подать заявку'}</button></div>
      </form>`}
  </div>`,session.token,false,'applicant'));
}

module.exports={feed,summary,team,application,reviewApplication};
