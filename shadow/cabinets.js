'use strict';

const {html,frame,time,rub,orderStage,statusNames}=require('./view').helpers;
const {amounts}=require('./amount');
const labels={new:'Новые',confirmed:'Подтверждены',shipped:'В пути',delivered:'Доставлены',cancelled:'Отменены',other:'Другой статус'};
const tags={...statusNames,other:'Другой статус'};
Object.assign(labels,{warehouse:'Переданы на склад',to_ship:'К отгрузке',prepared:'Подготовлены',partial:'Отгружены частично',shipped:'Отгружены'});
const roles=require('./roles');
const summaries=new WeakMap();

// Reuse only counts and public order fields. Never cache a buyer, delivery
// address, manager note or the full encrypted archive in the presentation.
function summary(store){
  const revision=store.orderRevision;
  const cached=summaries.get(store);
  if(cached&&cached.revision===revision)return cached;
  const counts=Object.fromEntries(Object.keys(labels).map(key=>[key,0]));
  const recent=[];
  let total=0;
  // currentOrders omits tombstones and already iterates newest IDs first.
  for(const {id,order,removed} of store.currentOrders()){
    if(removed||!order||!/^[1-9]\d{0,14}$/.test(id))continue;
    const stage=Object.keys(statusNames).find(key=>statusNames[key]===orderStage(order))||'other';
    counts[stage]++;
    total++;
    if(recent.length<6){
      const due=amounts(order);
      recent.push({id,stage,at:order.created_at,amount:due&&!due.provisional?rub(due.total):'Уточняется'});
    }
  }
  const result={revision,counts,recent,total};
  if(Number.isSafeInteger(revision))summaries.set(store,result);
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
  return html`<section class="panel"><h2>Пробные заказы и заявки</h2>
    ${rows.length?html`<p>Последние записи в теневой версии · ${rows.length}. В рабочую сводку они не входят.</p>
      <table class="cab-table"><thead><tr><th>Роль</th><th>Заказы</th><th>Заявки</th></tr></thead>
      <tbody>${Array.from(groups,([role,g])=>html`<tr><th scope="row">${role}</th><td>${g.orders}</td><td>${g.drafts}</td></tr>`)}</tbody></table>`:
      html`<p>В теневой версии ещё нет пробных заказов или заявок.</p>`}
  </section>`;
}
function team({store,status,session,send}){
  if(!roles.allowed(session.role,'/team',false))return send(403);
  const {counts,recent,total}=summary(store);
  const active=total-counts.delivered-counts.cancelled-counts.other;
  return send(200,frame('Заказы отдела',html`<div class="cab-team">
    <div class="heading"><div><h1>Заказы отдела</h1>
      <p>${roles.title(session.role)} · ${status.syncedAt?'Обновлено '+time(status.syncedAt):'Ожидаем первую загрузку'}</p></div>
      <nav class="actions" aria-label="Работа с заказами"><a href="/catalog">Каталог</a>
        <a class="cab-create" href="/manager/v2-orders">Создать заказ</a></nav></div>
    ${status.source==='error'&&html`<p role="alert">Не удалось обновить заказы. ${total?'Показана последняя копия.':'Повторите проверку позже.'}</p>`}
    <section class="stats" aria-label="Рабочие заказы">
      <div>Всего<strong>${total}</strong></div><div>В работе<strong>${active}</strong></div>
      <div>Доставлены<strong>${counts.delivered}</strong></div>
    </section>
    <div class="cab-columns"><section class="panel"><h2>Рабочие заказы по статусам</h2>
      <dl>${Object.keys(counts).filter(k=>k!=='other'||counts[k]).map(k=>html`<dt>${labels[k]}</dt><dd>${counts[k]}</dd>`)}</dl>
    </section>${trials(store.trials(),session.role)}</div>
    <section class="panel"><div class="heading"><h2>Последние рабочие заказы</h2><a href="/">Все заказы</a></div>
      ${recent.length?html`<ul class="cab-orders">${recent.map(r=>html`<li><a href="/orders/${r.id}">
        <strong>№ ${r.id}</strong><span>${time(r.at)}</span><span>${tags[r.stage]}</span><b>${r.amount}</b>
      </a></li>`)}</ul>`:html`<p>Пока нет заказов для показа.</p>`}
    </section>
  </div>`,session.token,false,session.role));
}

const kinds={breeder:'Заводчик',owner:'Владелец'};
const pets={cat:'Кошки',dog:'Собаки',both:'Кошки и собаки'};
const fields=['city','kennel','breeds'];
const titles={city:'Город',kennel:'Питомник',breeds:'Породы'};
const clean=v=>typeof v==='string'&&v.length<=80&&/^[\p{L}][\p{L} '’.,-]+$/u.test(v.trim())?v.trim().replace(/ +/g,' '):'';
const options=(values,current)=>Object.entries(values).map(([k,v])=>html`<option value="${k}" ${k===current&&'selected'}>${v}</option>`);

function application({session,post,b,send,redirect}){
  b??={};
  if(session.role!=='applicant')return send(403);
  const submitted=session.application;
  let error;
  const data={kind:typeof b.kind==='string'&&Object.hasOwn(kinds,b.kind)?b.kind:'',
    pet:typeof b.pet==='string'&&Object.hasOwn(pets,b.pet)?b.pet:''};
  for(const k of fields)data[k]=clean(b[k]);
  if(post){
    if(b.action==='reset'&&Object.keys(b).every(k=>['action','token'].includes(k))){
      delete session.application;
      return redirect('/application');
    }
    if(b.action!=='submit'||Object.keys(b).some(k=>!['action','token','kind','pet',...fields].includes(k)))return send(422);
    if(submitted)return redirect('/application');
    if(!data.kind||!data.pet)error='Выберите роль и вид питомца.';
    else if(!data.city||!data.breeds||(!data.kennel&&(data.kind==='breeder'||b.kennel)))
      error='Укажите город и породы. Для заводчика укажите питомник. Используйте от 2 до 80 символов без контактов и ссылок.';
    else{
      session.application={...data,status:'pending'};
      return redirect('/application');
    }
  }
  const token=html`<input type="hidden" name="token" value="${session.token}">`;
  const details=submitted&&html`<section class="panel">
    <div class="heading"><h2>Заявка на вступление</h2><span class="tag syncing" role="status">На рассмотрении</span></div>
    <p>Это пробная заявка. Менеджер её не получит. Статус сохранится до конца сеанса или сброса заявки.</p>
    <dl><dt>Роль</dt><dd>${kinds[submitted.kind]}</dd><dt>Питомцы</dt><dd>${pets[submitted.pet]}</dd>
      ${fields.filter(k=>submitted[k]).map(k=>html`<dt>${titles[k]}</dt><dd>${submitted[k]}</dd>`)}</dl>
    <form method="post" action="/application">${token}<div class="actions">
      <button class="quiet" name="action" value="reset">Сбросить и заполнить заново</button></div></form>
  </section>`;
  return send(error?422:200,frame('Вступление в клуб',html`<div class="cab-application">
    <h1>Вступление в клуб</h1>
    ${details||html`<p>Заполните пробную заявку вымышленными данными. Контакты не нужны.</p>
      <form class="panel" method="post" action="/application" autocomplete="off">${token}
        <h2>Расскажите о питомцах</h2>
        ${error&&html`<p role="alert">${error}</p>`}
        <div class="cab-columns">
          <label>Роль в клубе<select name="kind" required><option value="">Выберите роль</option>${options(kinds,data.kind)}</select></label>
          <label>Питомцы<select name="pet" required><option value="">Выберите вид</option>${options(pets,data.pet)}</select></label>
        </div>
        <label>Город<input name="city" required minlength="2" maxlength="80" value="${data.city}" placeholder="Казань"></label>
        <label>Породы<input name="breeds" required minlength="2" maxlength="80" value="${data.breeds}" placeholder="Бигль, корги"></label>
        <label>Название питомника <small>Обязательно для заводчика</small>
          <input name="kennel" minlength="2" maxlength="80" value="${data.kennel}" placeholder="Северная звезда"></label>
        <div class="actions"><button name="action" value="submit">Подать пробную заявку</button></div>
      </form>`}
  </div>`,session.token,false,'applicant'));
}

module.exports={team,application};
