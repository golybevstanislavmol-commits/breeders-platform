'use strict';
const {html,rub,date}=require('./html');
const dateTime=d=>new Date(d).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})+' МСК';
const {moscowDay}=require('./delivery/runs');
const hidden=(k,v)=>html`<input type="hidden" name="${k}" value="${v}">`;
const identity=m=>['context','kind','revision','epoch'].map(k=>hidden(k,m[k]));
const product=p=>[p.name,p.pack].filter(Boolean).join(' · ');
const member=k=>k==='owner'?'Владелец':'Заводчик';
const stage={late:'Задержка',soon:'Скоро повтор',later:'Следующая покупка',manual:'Мало истории'};
const description=f=>html`${f.day?html`${showDay(f.day)} · обычно через ${f.days} дн.
  ${f.left<0&&' · Задержка '+(-f.left)+' дн.'}
  ${f.approximate&&' · Объём изменился, дата приблизительная'}`:'Пока мало покупок для прогноза.'}
  <br>Дни покупок · ${f.dates.map(showDay).join(', ')}`;
const orderLink=(id,staff)=>html`<a href="${staff?'/manager/v2-orders':'/app/orders'}/${id}">№ ${id}</a>`;

function summary(m,staff){
 const order=m.order;
 if(!order)return html`<p>Пока нет покупок для повтора. Здесь появятся оплаченные и отгруженные заказы с товарами после возвратов.</p>`;
 return html`<h2>${order.prior?'Прежний заказ':order.cancelled?'Отменённый заказ':'Покупка'} ${order.id?orderLink(order.id,staff):'из архива'} · ${date(order.time)}</h2>
 ${staff&&!order.prior&&html`<p>За товары оплачено · ${rub(order.paid/100)} с учётом возвратов</p>`}
 <p>${order.prior?'Проверьте количество по исходному заказу. Прежние подарки не включены.':order.cancelled?'В корзину вернутся товары без прошлых подарков. Отменённый заказ останется без изменений.':'Количество после возвратов, без прошлых подарков.'} Цены и акции на сегодня.</p>
 ${m.rows.map(p=>html`<section class="panel"><b>${product(p)}</b>
 <p>${p.qty} шт. ${p.allowed?' × '+rub(p.price):' · Временно недоступен'}
 ${p.allowed&&p.shortage&&' · Срок всей партии согласует менеджер'}</p>
 ${!p.allowed&&!staff&&html`<a href="/app/shop?${new URLSearchParams({q:p.name})}">Подобрать замену</a>`}
 ${p.duplicates.length>0&&html`<p>Уже есть в открытом заказе ${p.duplicates.map(id=>html`<span class="rep-duplicate">${orderLink(id,staff)} · ${p.duplicateQty[id]} шт.</span>`)}. Проверьте его перед повтором.</p>`}
 ${p.existing>0&&html`<label>В корзине ${p.existing}
 <select required name="choice_${p.id}"><option value="">Выберите количество</option>
 <option value="target">${p.existing>=p.qty?'Оставить '+p.existing:'Довести до '+p.qty}</option>
 <option value="add">Добавить ещё ${p.qty} · всего ${p.existing+p.qty}</option></select></label>`}
 </section>`)}
 ${m.q.q.discount>0&&html`<p>Скидка ${rub(m.q.q.discount/100)}
 ${m.q.rules.filter(x=>m.q.q.applied.includes(x.id)).map(x=>html` · ${x.title} · до ${showDay(x.until)} включительно`)}</p>`}
 <p><strong>Доступные товары · ${rub(m.q.q.total/100)}</strong></p>
 ${m.rows.some(p=>p.allowed)?html`<p>Полный расчёт после изменения количества · ${staff?'при оформлении':'в корзине'}.</p>`:
 html`<p>В этот раз повторять нечего. ${!staff&&html`<a href="/app/shop">Выбрать другие товары</a>`}</p>`}`;
}
const channel={email:'Электронная почта',telegram:'Telegram'};
const showDay=day=>day.split('-').reverse().join('.');
function card(m,p){
 const active=p.channels.length>0;
 const f=p.pending?.length?null:p.prediction;
 const day=active&&p.day>moscowDay()?p.day:f?.day>moscowDay()?f.day:'';
 const status=active?'Запланировано':p.matched?'Напоминание снято':p.sent?'Отправлено':p.revision?'Отключено':'';
 return html`<article id="reminder-${p.id}" class="rep-food">
  <header><h3>${product(p)}</h3>${status&&html`<span class="${active?'rep-live':''}">${status}</span>`}</header>
  ${active&&html`<p class="rep-day"><strong>${showDay(p.day)} · 10:00 МСК</strong>
    <span>${p.channels.map(c=>channel[c]).join(' и ')}</span></p>`}
  ${p.matched&&html`<p>Прежнее напоминание отменено при оформлении заказа на эту фасовку.</p>`}
  ${p.pending?.length?html`<p class="rep-note">Эта фасовка уже в заказе ${p.pending.map(id=>orderLink(id,false))}.
    ${m.choices.length>0&&!active&&'Новую дату можно выбрать вручную.'}</p>`:!m.stopped&&html`<p class="rep-note">${f?.day?html`Обычно раз в ${f.days} дн. · по истории покупок ${showDay(f.day)}.
     ${f.approximate&&'Объём менялся, дата приблизительная.'}`:m.choices.length?'Пока мало покупок для прогноза. Выберите дату вручную.':'Пока мало покупок для прогноза.'}</p>`}
  ${m.choices.length>0&&html`<form method="post">${identity(m.iam)}${hidden('pid',p.id)}${hidden('reminderRevision',p.revision)}
   ${hidden('reminderStamp',p.stamp)}
   <label class="rep-date">Дата напоминания<input name="day" type="date" required min="${moscowDay(1)}" value="${day}"></label>
   <fieldset><legend>Куда напомнить</legend>${m.choices.map(c=>html`<label><input type="checkbox" name="${c}" value="1"
     ${p.channels.includes(c)&&'checked'}>${channel[c]}</label>`)}</fieldset>
   <div class="rep-actions"><button class="btn" name="action" value="remind">${active?'Изменить напоминание':'Напомнить мне'}</button>
    ${active&&html`<button class="link" formnovalidate name="action" value="off">Отключить</button>`}</div>
  </form>`}
 </article>`;
}
function calendar(m,alone=false){
 const settings=html`<a href="/app/orders/notifications">Настроить каналы</a>`;
 const planned=m.schedule.filter(p=>p.channels.length);
 return html`<link rel="stylesheet" href="/v2Rep.css">
 <section class="rep-calendar" id="calendar">
 ${alone?html`<h1>Напоминания о корме</h1><a href="/app/repeat">Повторить покупку</a>`:html`<h2>Когда напомнить о корме</h2>`}
 ${m.stopped?html`<p>Напоминания отключены. ${settings}</p>`:
  !m.schedule.length?html`<p>Пока нет покупок корма. После оплаты и отгрузки здесь появятся ваши фасовки.</p>
    <a href="/app/shop">В каталог</a>`:
  !m.choices.length?html`<p>Включите напоминания о корме в Telegram или по подтверждённой почте. ${settings}</p>`:
  html`<p>Напомним один раз в выбранный день в 10:00 по Москве. Можно выбрать несколько каналов. ${settings}</p>`}
 ${planned.length>1&&html`<nav aria-label="Запланированные напоминания">
   ${planned.map(p=>html`<a href="#reminder-${p.id}">${showDay(p.day)} · ${product(p)}</a>`)}
 </nav>`}
 ${m.schedule.map(p=>card(m,p))}
 </section>`;
}
function customer(m){
 return html`<h1>${m.order?.cancelled?'Вернуть товары в корзину':'Повторить покупку'}</h1>
 <nav><a href="/app/orders">Заказы</a> · <a href="/app/shop">Каталог</a> · <a href="/app/cart">Корзина</a></nav>
 <form method="post" class="form panel">${identity(m.iam)}${hidden('hash',m.hash)}${hidden('token',m.order?.token)}
 ${summary(m,false)}
 ${m.rows.some(x=>x.allowed)&&html`<button class="btn" name="action" value="merge">${m.order?.cancelled?'Вернуть товары в корзину':'Перенести в корзину'}</button>`}</form>
 ${m.schedule.length>0&&calendar(m)}`;
}
function fields(m){
 const options=id=>html`<label>Корм в общем профиле<select name="pid"><option value="">Не указан</option>
  ${id&&!m.products.some(p=>p.id===id)&&html`<option selected value="${id}">Временно недоступна · фасовка № ${id}</option>`}
  ${m.products.map(p=>html`<option value="${p.id}" ${p.id===id&&'selected'}>${product(p)}</option>`)}</select></label>`;
 const save=html`${hidden('kind',m.iam.kind)}<button class="btn" name="action" value="pin">Сохранить в общем профиле</button>`;
 return html`${m.pets.filter(p=>p===m.current).map(p=>html`<form class="form panel" method="post">${hidden('pet',p.id)}${hidden('profileStamp',p.stamp)}
 <h3>${[p.pet||'Питомец',p.breed,p.born&&showDay(p.born),p.age].filter(Boolean).join(' · ')}</h3>
 ${(p.breeder||p.kennel)&&html`<p>${[p.breeder,p.kennel].filter(Boolean).join(' · ')}</p>`}
 ${(p.feed||p.recommendation)&&html`<p>Рекомендация заводчика · ${[p.feed,p.recommendation].filter(Boolean).join(' · ')}</p>`}
 <label>Вес, кг<input name="weight" value="${p.weight_grams&&p.weight_grams/1000}"></label>
 <label>Питание<input name="diet" maxlength="400" value="${p.diet}"></label>${options(p.food_id)}${save}</form>`)}
 ${m.kennels.filter(k=>k===m.current).map(k=>html`<form class="form panel" method="post">${hidden('kennel',k.id)}${hidden('profileStamp',k.stamp)}<h3>${k.title}</h3>
 <p>Помёты · ${k.litters} · Наборов выдано · ${k.kits} · Приглашённые семьи · ${k.families}</p>
 <label>Город<input name="city" value="${k.city}"></label><label>Породы<input name="breeds" value="${k.breeds}"></label>
 <label>Взрослые<input name="adults" type="number" min="0" value="${k.adults||0}"></label>
 <label>Малыши<input name="babies" type="number" min="0" value="${k.babies||0}"></label>
 <label>Адрес<select name="address"><option value="">Выбрать позже</option>
 ${m.addresses.map(a=>html`<option value="${a.id}" ${k.address_id===a.id&&'selected'}>${a.city} · ${a.street}</option>`)}</select></label>
 ${options(k.food_id)}${save}</form>`)}`;
}
function terms(l){
 const names={turnover:'сумма покупок',orders:'заказы',families:'семьи',colleagues:'коллеги',litters:'помёты',reviews:'отзывы'};
 const criterion=c=>(names[c.key]||c.key)+' · '+(c.key==='turnover'?rub(c.missing/100):c.missing);
 return html`<section class="panel"><h2>${l.current.name} · ${l.balance} баллов</h2>
 <p>Доступно к списанию за повтор без изменений · ${l.redeem} баллов</p>
 ${l.expiring>0&&html`<p>До ${date(l.expiresAt)} · ${l.expiring} баллов</p>`}
 ${l.next&&html`<h3>До уровня «${l.next.name}» осталось</h3>
 ${l.next.required.filter(c=>c.missing).map(c=>html`<p>${criterion(c)}</p>`)}
 ${l.next.choices.filter(g=>g.every(c=>c.missing)).map(g=>html`<p>${g.map(criterion).join(' или ')}</p>`)}
 ${!l.next.kennelMet&&'Заполните и подтвердите сведения о питомнике.'}`}</section>`;
}
function profilePreview(m){
 const row=m.current;
 if(!row)return '';
 const food=m.products.find(p=>p.id===row.food_id);
 return html`<details class="panel rep-contacts"><summary>Как видит клиент</summary>
 <h3>${row.title||row.pet||'Питомец'}</h3>
 ${m.iam.kind==='owner'?html`<p>${[row.breed,row.born&&showDay(row.born),row.age,row.weight_grams&&row.weight_grams/1000+' кг'].filter(Boolean).join(' · ')}</p>
 ${row.diet&&html`<p>Питание · ${row.diet}</p>`}
 ${(row.feed||row.recommendation)&&html`<p>Заводчик рекомендует · ${row.feed||row.recommendation}</p>`}`:
 html`<p>${[row.city,row.street,row.breeds].filter(Boolean).join(' · ')}</p>
 ${row.adults!=null&&html`<p>Взрослых · ${row.adults} · Малышей · ${row.babies}</p>`}`}
 ${food&&html`<p>Корм · ${product(food)}</p>`}</details>`;
}
function workingPacks(m){
 if(!m.current)return '';
 const label=x=>x.title||x.pet||'Питомец';
 const selected=new Set(m.ids),shown=new Set(m.products.map(p=>p.id));
 const options=[...m.pins,...m.products.filter(p=>!selected.has(p.id))];
 return html`<section class="panel rep-working">
 <h2>${m.iam.kind==='owner'?'Питомцы':'Питомники'}</h2>
 <nav aria-label="Выбор питомца или питомника">${m.subjects.map(row=>html`<a
   href="?kind=${m.iam.kind}&amp;target=${row.id}#packs" ${m.current===row&&'aria-current=page'}>${label(row)}</a>`)}</nav>
 <h3 id="packs">Привычный корм · ${label(m.current)}</h3>
 ${m.pins.length?html`<strong>Закреплено · ${m.pins.length}</strong>
 <ul>${m.pins.map(p=>html`<li>${product(p)}${!shown.has(p.id)&&' · Временно недоступна'}</li>`)}</ul>`:
 html`<p>Пока нет закреплений. Ориентируйтесь на покупки клиента за 90 дней.</p>`}
 <details><summary>Изменить закрепления</summary>
 <form method="post">${hidden('kind',m.iam.kind)}${hidden('target',m.current.id)}${hidden('packStamp',m.packStamp)}
 <p>Список виден сотрудникам. Снимите все отметки, чтобы оставить только историю покупок.</p>
 <fieldset><legend>Фасовки</legend>${options.map(p=>html`<label><input type="checkbox" name="packs" value="${p.id}" ${selected.has(p.id)&&'checked'}>
 ${product(p)}${!shown.has(p.id)&&' · Временно недоступна'}</label>`)}</fieldset>
 <button class="btn" name="action" value="packs">Сохранить закрепления</button>
 </form></details></section>`;
}
function profile(m){
 const create='/manager/v2-orders/create/'+m.user.id;
 const {subject,phone,name,city,stopped}=m.item;
 const first=m.tasks[0];
 return html`<link rel="stylesheet" href="/v2Rep.css"><h1>${name}</h1><p>${city} · ${phone} · <a href="/manager/crm/clients/${subject}">История и договорённости</a></p>
 <nav>${m.memberships.map(x=>html`<a class="btn small" href="?kind=${x.kind}">${member(x.kind)}</a>`)}</nav>
 ${stopped?html`<p>Не связываться по повтору</p>`:html`<a href="tel:${phone}">Позвонить</a>`}
 ${m.agreement&&html`<p class="rep-agreement"><strong>Договорённости</strong><br>${m.agreement}</p>`}
 ${(m.recipients.length>0||m.addresses.length>0)&&html`<details class="panel rep-contacts">
 <summary>Получатели и адреса</summary>
 ${m.recipients.length>0&&html`<h3>Сохранённые получатели</h3>
 ${m.recipients.map(r=>html`<p>${r.name} · ${r.phone}</p>`)}`}
 ${m.addresses.length>0&&html`<h3>Адреса клиента</h3>${m.addresses.map(a=>html`<p>${a.city} · ${a.street}</p>`)}`}
 </details>`}
 <p><a href="${create}?kind=${m.iam.kind}">Создать заказ</a></p>
 ${m.active.length>0&&html`<p>В работе ${m.active.map(a=>orderLink(a.id,true))}</p>`}
 ${first&&html`<p>Ближайшее дело · <a href="/manager/crm/tasks/${first.id}">${first.title}</a> · ${dateTime(first.due_at)}</p>`}
 <section class="panel" id="repeat">${summary(m,true)}
 ${m.rows.some(x=>x.allowed)&&html`<form class="form" action="${create}" method="get">
 ${hidden('repeat',m.order.token)}${hidden('kind',m.iam.kind)}
 ${m.kennels.length>1&&html`<fieldset class="rep-destination"><legend>Выберите питомник</legend>
 <label><input type="radio" name="kennelId" value="general" required><span>Общий заказ<small>Основной адрес</small></span></label>
 ${m.kennels.map(k=>html`<label><input type="radio" name="kennelId" value="${k.id}" required>
 <span>${k.title}<small>${[k.address_city,k.street].filter(Boolean).join(' · ')||'Адрес уточнить при оформлении'}</small></span></label>`)}</fieldset>`}
 <button class="btn">Повторить заказ</button></form>`}</section>
 ${workingPacks(m)}
 <section class="panel"><h2>Привычный корм · 90 дней</h2>
 <p>В среднем ${m.monthly} кг в месяц по всем покупкам клиента</p>
 ${m.familiar.map(p=>html`<p>${product(p)} · заказов ${p.count}</p>`)}</section>${terms(m.eligibility)}
 ${fields(m)}
 ${profilePreview(m)}
 ${!stopped&&m.forecasts.map(f=>{
   const task=m.tasks.find(t=>t.repeat_product===f.id&&t.repeat_kind===m.iam.kind);
   return html`<form method="post" class="panel form"><b>${stage[f.stage]} · ${product(m.orders.flatMap(o=>o.lines).find(l=>l.id===f.id))}</b>
   <p>${description(f)}</p>${task?html`<p>Уже назначено · ${dateTime(task.due_at)} · <a href="/manager/crm/tasks/${task.id}">Открыть задачу</a></p>`:!f.day?
   html`<a href="/manager/crm/clients/${subject}#contact">Запланировать обычный контакт</a>`:html`
   ${hidden('kind',m.iam.kind)}${hidden('pid',f.id)}
   <label>Следующий контакт по Москве<input type="datetime-local" name="due" required></label>
   <label class="check"><input name="allowed" type="checkbox" value="1" required>Разрешение на связь проверено</label>
   <button class="btn" name="action" value="task">Назначить задачу</button>`}</form>`;
 })}`;
}
function workItem(w){
 const [url,label]={
   application:['/manager/applications#application-','Заявка'],
   order:['/manager/crm/orders/','Заказ'],
   task:['/manager/crm/tasks/','Задача']
 }[w.type];
 return html`<p><a href="${url}${w.id}">${label} № ${w.id}</a>${w.title&&' · '+w.title}
   ${w.unassigned&&' · Без исполнителя'}${w.overdue&&' · Просрочено'}${w.due&&' · '+dateTime(w.due)}</p>`;
}
function queue({rows,report:r}){
 return html`<h1>Повторные покупки</h1><p>Прогноз по последним 3–5 дням покупок каждой фасовки. Звонки автоматически не назначаются.</p>
 ${['late','soon'].map(k=>html`<section class="panel"><h2>${stage[k]}</h2>
 ${!rows.some(x=>x.stage===k)&&html`<p>Пока нет клиентов в этом списке.</p>`}
 ${rows.filter(x=>x.stage===k).map(x=>html`<p><a href="/manager/repeat/${x.subject}?kind=${x.kind}">${x.name}</a> · ${x.product} ${x.pack}<br>${description(x)}</p>`)}</section>`)}
 ${r&&html`<h2>Работа отдела</h2>
 <details class="panel"><summary>Нуждаются во внимании · ${r.work.length}</summary>
 ${r.work.length?r.work.map(workItem):html`<p>Нет просроченных дел и дел без исполнителя.</p>`}</details>
 <h3>Результаты за период</h3>
 <form class="form panel" method="get"><label>С<input name="from" type="date" value="${r.from}"></label>
 <label>По<input name="to" type="date" value="${r.to}"></label><button class="btn">Показать</button></form>
 ${r.people.map(p=>html`<details class="panel"><summary>${p.name} · в работе сейчас ${p.open.length} · повторов ${p.repeats} · ${rub(p.revenue/100)}</summary>
 ${p.open.length>0&&html`<h3>Сейчас в работе</h3>${p.open.map(workItem)}`}
 <h3>За выбранный период</h3>
 <p>Повторные покупки · ${p.repeats} ${p.sales.map(id=>orderLink(id,true))}</p><p>Подтверждения · ${p.confirmed} ${p.approvals.map(id=>orderLink(id,true))}</p>
 <p>Выполнено задач · ${p.done}</p>
 ${p.done>p.completed.length&&html`<p>Показаны последние ${p.completed.length}. Уточните период, чтобы увидеть остальные.</p>`}
 ${p.completed.map(t=>html`<p>№ ${t.id} · ${t.title} · ${dateTime(t.at)}</p>`)}</details>`)}`}`;
}
module.exports={profile,queue,customer,calendar};
