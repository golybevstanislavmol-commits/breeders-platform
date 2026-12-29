'use strict';
const {inTx}=require('../db/transaction');
const {page,flash}=require('../http/pages');
const {wrap}=require('../http/access');
const {html,rub}=require('../html');
const crm=require('../services/v2/crm');

const root='/manager/crm';
const pages={today:'Мой день',queue:'Общая очередь',applications:'Заявки',orders:'Заказы',clients:'Клиенты',repeat:'Повторы'};
const filters={orders:'Заказы',talk:'Разговоры',tasks:'Задачи',profile:'Профиль и ответственные',terms:'Договорённости'};
const labels={block:'Установлен запрет на связь',unblock:'Снят запрет отдела',profile:'Исправлена карточка клиента',packs:'Закреплённые фасовки',pin:'Изменён профиль',assign:'Назначен ответственный',transfer:'Передача клиента',substitute:'Временная подмена',correct:'Исправление',
  contact:'Контакт',scheduled:'Назначена задача',done:'Задача выполнена',start:'В работе',task:'Задача',reschedule:'Перенос',
  review:'Проверка заказа',agreement:'Договорённость'};
const time=d=>d?new Date(d).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})+' МСК':'';
const menu=()=>html`<nav class="iam-actions" aria-label="Дела отдела">${Object.entries(pages).map(([k,title])=>html`<a href="${crm.home[k]}">${title}</a>`)}</nav>`;
const due=required=>html`<label>Дата и время, МСК<input name="due" type="datetime-local" ${required?'required':''}></label>`;
const reason=html`<label>Причина<input name="reason" required maxlength="500"></label>`;
const note=label=>html`<label>${label}<textarea name="note" maxlength="1000" required></textarea></label>`;
const result=html`<label>Результат<input name="result" maxlength="500" required></label>`;
const options=entries=>entries.map(([key,label])=>html`<option value="${key}">${label}</option>`);
const selectStaff=(people,field='target')=>html`<label>Сотрудник<select name="${field}" required>
  <option value="">Выберите сотрудника</option>${options(people.map(p=>[p.id,p.name+(p.until_at?' · до '+time(p.until_at):'')]))}</select></label>`;

function preferences({preference:p,staff,lead,telegram}){
  return html`<section class="panel"><details><summary>Начало работы и напоминания</summary>
    <form method="post" action="${root}/telegram">
      <p>${telegram?'Тестовый Telegram подключён.':'Telegram не подключён. Напоминания о делах выключены.'}</p>
      <button class="link" name="action" value="${telegram?'disconnectTg':'sandbox'}">${telegram?'Отключить Telegram':'Подключить тестовый Telegram'}</button>
    </form>
    <form method="post" action="${root}/preferences" class="form">
      <label>При входе открыть<select name="start">${Object.entries(pages).map(([k,title])=>
        html`<option value="${k}" ${(p?.start_page||'applications')===k?'selected':''}>${title}</option>`)}</select></label>
      <label>За сколько минут напомнить в Telegram<input type="number" min="0" max="1440" name="minutes" value="${p?.minutes??''}" placeholder="Выключено"></label>
      <small>0 — в назначенное время. Оставьте поле пустым, чтобы отключить напоминания. При переносе дела время напоминания изменится автоматически.</small>
      <small>В «Моём дне» видно время тестового уведомления. Сообщение в Telegram не отправляется.</small><button class="btn">Сохранить</button>
    </form></details>
    ${lead&&html`<details><summary>Отсутствие сотрудника</summary>
      <form method="post" action="${root}/absence" class="form">${selectStaff(staff,'employee')}
        <label>Возвращение, МСК<input name="until" type="datetime-local"></label>
        <small>При досрочном возвращении оставьте дату пустой. Все открытые дела вернутся сотруднику.</small>
        ${reason}<button class="btn">Сохранить</button></form></details>`}</section>`;
}
function reminder(row,telegram){
  if(!row)return '';
  if(row.sent_at)return html`<p>В тестовом Telegram · ${time(row.sent_at)}</p>`;
  if(row.status==='review')return html`<p>Проверяем отправку напоминания</p>`;
  if(row.status==='failed')return html`<p>Не удалось отправить напоминание</p>`;
  if(!telegram)return '';
  if(row.status==='queued')return html`<p>Повторим отправку · ${time(row.retry_at)}</p>`;
  if(row.notify_at<new Date())return '';
  return html`<p>Напомним в Telegram · ${time(row.notify_at)}</p>`;
}
function dashboard(tab,model){
  const {orders,tasks,applications,staff,lead}=model;
  const contacts=tab==='today'?model.contacts:[];
  const queue=tab==='queue';
  const list=[
    ...orders.filter(o=>tab!=='today'||!o.taken_at||o.overdue).map(o=>({...o,type:'orders',title:'Заказ № '+o.order_id,key:o.order_id,due:o.deadline})),
    ...(tab==='orders'?[]:tasks.map(t=>({...t,type:'tasks',title:t.title||'Задача отдела',key:t.task_id,due:t.due_at}))),
    ...(tab==='orders'?[]:applications.map(a=>({...a,type:'applications',key:a.id,due:a.due_at,title:'Заявка № '+a.id})))
  ].sort((a,b)=>Number(b.overdue)-Number(a.overdue)||(a.due||Infinity)-(b.due||Infinity));
  return html`<section class="panel"><h1 class="h1">${pages[tab]} · ${list.length+contacts.length}</h1>
    ${tab==='orders'&&html`<p><a class="btn" href="/manager/v2-orders/create">Создать заказ</a></p>`}
    ${require('../services/v2/crmOrderSearch').form(orders.search)}
    ${contacts.map(n=>html`<article><hr><h3>Сообщить решение · заявка № ${n.id}</h3>
      <p>${n.name} · ${n.phone}</p><p>${n.reason}</p>
      <form method="post" action="/manager/applications/${n.id}/contact">
        <input type="hidden" name="revision" value="${n.revision}"><button class="btn">Решение передано</button>
      </form></article>`)}
    ${!contacts.length&&!list.length&&html`<p>Здесь пока нет дел.</p>`}
    ${list.map(r=>{
      const app=r.type==='applications',path=app?crm.home.applications+'#application-'+r.key:root+'/'+r.type+'/'+r.key;
      const archive=r.type==='orders'&&!r.manager&&(r.archive||r.needs_lead);
      return html`<article><hr><h3>${!queue||app||lead?html`<a href="${path}">${r.title}</a>`:r.title}</h3>
        <p>${r.overdue&&html`<strong>Превышен срок · </strong>`}${[r.city,r.owner,time(r.due)].filter(Boolean).join(' · ')}</p>
        ${reminder(r.reminder,model.telegram)}
        ${!app&&!r.worker&&html`<form class="form" method="post" action="${path}">
          ${(archive||lead&&!r.manager)&&selectStaff(staff.filter(s=>!s.until_at))}
          <button name="action" value="claim" class="btn">${archive||lead&&!r.manager?'Назначить':r.manager?'Подменить коллегу':'Взять клиента себе'}</button>
        </form>`}</article>`;
    })}</section>${tab==='today'&&preferences(model)}`;
}
function kennels(i){
  return i.kennels?.length?html`<p style="overflow-wrap:anywhere">${i.kennels.length===1?'Питомник':'Питомники'} · ${i.kennels.join(' · ')}</p>`:'';
}
function pager(page,count,link,label){
  if(count<=1)return '';
  return html`<nav class="iam-actions" aria-label="${label}">
      ${page>1&&html`<a href="${link(page-1)}">Предыдущая страница</a>`}
      ${page<count&&html`<a href="${link(page+1)}">Следующая страница</a>`}
    </nav>`;
}
function clients({rows:list,query:q,total,page,pageSize},{order=false}={}){
  const link=number=>(order?'/manager/v2-orders/create':crm.home.clients)+'?'+new URLSearchParams({q,page:String(number)});
  const count=Math.ceil(total/pageSize);
  return html`<section class="panel">${order?html`<h2>Выберите клиента</h2>`:html`<h1 class="h1">Клиенты</h1>`}
    <form method="get" class="form"><label>Имя, телефон или название питомника${!order&&'. Для своих клиентов также город и ответственный'}<input name="q" type="search" maxlength="100" value="${q}"></label>
      <button class="btn">Найти</button></form>
    <p role="status">Найдено клиентов · ${total}${count>1&&html` · Страница ${page} из ${count}`}</p>
    ${!list.length&&html`<p>Клиентов не найдено. Проверьте запрос.</p>
      ${order&&html`<a href="/manager/v2-orders/create?mode=draft">Принять заявку до одобрения</a>`}`}
    ${list.map(c=>html`<article><hr><h3>${c.permitted?html`<a href="${root}/clients/${c.subject}">${c.name}</a>`:c.name}</h3>
      <p>${[c.city,c.phone,c.owner||(c.archive?'Для назначения главным менеджером':'Без ответственного')].filter(Boolean).join(' · ')}</p>
      ${kennels(c)}
      ${c.can_create&&html`<a href="/manager/v2-orders/create/${c.uid}">${order?'Выбрать и добавить товары':'Создать заказ'}</a>`}
      </article>`)}
    ${pager(page,count,link,'Страницы клиентов')}</section>`;
}
function profileChanges({before,after}){
  if(!before||!after)return '';
  const labels={city:'Город',breeds:'Породы',adults:'Взрослые',babies:'Малыши',weight_grams:'Вес, г',
    diet:'Питание',food_id:'Фасовка №',address_id:'Адрес №'};
  const show=v=>(v==null||v==='')?'не указано':String(v);
  return Object.entries(labels).filter(([key])=>before[key]!==after[key]).map(([key,label])=>
    html`<p>${label} · ${show(before[key])} → ${show(after[key])}</p>`);
}
function shopping(i,overview){
  const {last,familiar,monthly,current,balance,first,kind}=overview;
  const path='/manager/repeat/'+i.subject+'?kind='+kind;
  const product=p=>[p.name,p.pack].filter(Boolean).join(' · ');
  return html`<p>${kind==='owner'?'Владелец':'Заводчик'} · ${current.name} · ${balance} баллов</p>
   ${first&&html`<p>Ближайшее дело · <a href="${root}/tasks/${first.id}">${first.title}</a> · ${time(first.due_at)}</p>`}
   ${last&&html`<h3>Последняя покупка ${last.id?'№ '+last.id:'из архива'}</h3>
   <p>${time(last.time)} · за товары ${rub(last.paid/100)}</p>
   <ul>${last.lines.map(p=>html`<li>${product(p)} · ${p.qty} шт.</li>`)}</ul>
   <a class="btn" href="${path}#repeat">Повторить заказ</a>`}
   ${familiar.length>0&&html`<h3>Привычный корм · 90 дней</h3>
   ${familiar.map(p=>html`<p>${product(p)} · заказов ${p.count}</p>`)}
   <p>В среднем ${monthly} кг в месяц</p>`}
   <p><a href="${path}">Покупки, привычный корм и повтор</a></p>`;
}
const orderActions={created:'Создан заказ',edited:'Изменён заказ',approved:'Заказ подтверждён',
  cancelled:'Заказ отменён',cancel_requested:'Запрошена отмена заказа'};
const returnActions={request:'Заявка на возврат',receipt:'Приём товара',approve:'Возврат одобрен',
  deny:'Отказ в возврате',warehouse:'Приёмка на складе',refund:'Возврат денег',gift:'Решение по подарку'};
function historyOrder(e){
  if(e.active==null)return '';
  if(e.active)return html`<a href="/manager/v2-orders/${e.order_id}">Заказ № ${e.order_id} · Открыть состав</a>`;
  return html`<details><summary>Заказ № ${e.order_id} · Состав</summary>
    ${Array.isArray(e.items)&&e.items.map(p=>html`<p>${[p.name||p.sku,p.pack].filter(Boolean).join(' · ')} · ${p.qty} шт.</p>`)}
  </details>`;
}
function historyEntry(e){
  if(e.source==='legacy')return html`<article><hr><strong>${require('../analyticsViews').labels[e.action]||'Контакт'} · прежняя история</strong>
    <p>${time(e.created)} · ${e.name||'Система'}</p><p>${e.note}</p>${e.details.due&&html`<p>Срок · ${e.details.due}</p>`}</article>`;
  const title=e.source==='order'?orderActions[e.action]||'Изменение заказа':returnActions[e.action]||'Событие возврата';
  return html`<article><hr><strong>${title}</strong>
    <p>${time(e.created)} · ${e.name||'Система'}</p>
    ${historyOrder(e)}
  </article>`;
}
function card(type,path,{item:i,order,rows,names,agreement,orders,directoryOnly,overview,history}){
  if(directoryOnly)return html`<section class="panel"><a href="${root}/clients">← Клиенты</a>
    <h1 class="h1">${i.name}</h1>${kennels(i)}
    <p>${[i.city,i.phone].filter(Boolean).join(' · ')}</p>
    <p>Ответственный · ${i.owner}</p>
    ${i.stopped&&html`<strong>Не связываться</strong>`}</section>`;
  const client=type==='clients',task=type==='tasks';
  const historyPage=page=>path+'?'+new URLSearchParams({...(history.filter&&{filter:history.filter}),page:String(page)})+'#history';
  const form=(action,title,fields)=>html`<details ${action==='contact'&&html`id="contact"`}><summary>${title}</summary>
    <form method="post" action="${path}" class="form"><input type="hidden" name="version" value="${i.version}">
      ${fields}<button class="btn" name="action" value="${action}">${title}</button></form></details>`;
  const items=Array.isArray(order?.items)?order.items:[];
  const title=order?'Заказ № '+order.id:task?i.title:i.name;
  return html`<section class="panel"><h1 class="h1">${title}</h1>
    ${!client&&html`<h3>${i.temporary?i.name:html`<a href="${root}/clients/${i.subject}">${i.name}</a>`}</h3>`}
    <p>${[i.city,i.phone].filter(Boolean).join(' · ')}</p>
    ${kennels(i)}
    ${i.stopped&&html`<strong>Не связываться</strong>`}
    <p>Ответственный · ${i.owner||'Не назначен'}</p>
    ${i.temporary&&html`<p>Временная подмена. Доступно только это дело.</p>`}
    ${task&&html`<p>Срок · ${time(i.due_at)}</p>`}
    ${i.pendingProposal&&html`<p>${i.openOrder?'После решения по изменениям в заказе задача закроется автоматически.':
      'Для решения по изменениям возьмите заказ в общей очереди или обратитесь к его исполнителю.'}</p>`}
    ${i.openOrder&&html`<p><a class="btn" href="/manager/v2-orders/${i.order_id}">Открыть заказ</a></p>`}
    ${order?.version==='2'&&html`<p><a class="btn" href="/manager/v2-orders/${order.id}">К согласованию заказа</a></p>`}
    ${order&&html`<p>${order.address} · ${rub(order.total)}</p>
      ${items.map(line=>html`<p>${line?.name||line?.title||line?.sku} · ${line?.qty??line?.quantity} шт.</p>`)}
      <p>Оформил · ${order.author||'Покупатель'}</p>
      <p>Исполнитель · ${order.performer||'Не назначен'}</p>
      <p>Менеджер 1С · ${order.manager_1c||'Не назначен'}</p>`}
    ${orders.map(o=>html`<p><a href="${root}/orders/${o.order_id}">Заказ № ${o.order_id}</a></p>`)}
    ${agreement&&html`<p><strong>Договорённость</strong> · ${agreement}</p>`}
    ${client&&overview&&shopping(i,overview)}
    </section><section class="panel"><h2>Действия</h2>
    ${i.manager&&html`
      ${client&&i.profile&&html`
        ${!i.staffStop&&form('block','Не связываться по инициативе отдела',reason)}
        ${i.canResume&&form('unblock','Снять запрет отдела',html`${reason}<p>Собственный отказ клиента сохраняется.</p>`)}
        ${form('profile','Изменить данные клиента',html`<input type="hidden" name="profileStamp" value="${i.profile.stamp}">
          ${[['name','Имя клиента',100],['kennel','Названия питомников через точку с запятой',150],['city','Город',100],
            ['breeds','Породы',200],['email','Электронная почта',200]].map(([k,label,limit])=>html`<label>${label}
              <input name="${k}" value="${i.profile[k]}" maxlength="${limit}" ${k==='name'&&'required'}></label>`)}
          <label>Адрес профиля<textarea name="address" maxlength="500">${i.profile.address}</textarea></label>
          <small>Названия опубликованных сайтов и оформленные заказы останутся прежними.</small>`)}
      `}
      ${task&&html`${!i.pendingProposal&&form('done','Завершить задачу',result)}${form('reschedule','Перенести задачу',html`${due(true)}${reason}`)}`}
      ${order&&!i.taken_at&&form('start','Взять в работу')}
      ${order&&form('review','Отметить проверку',note('Что проверили'))}
      ${form('contact','Записать контакт',html`<label>Канал<select name="channel">${options(Object.entries(crm.groups))}</select></label>
        ${note('Что обсудили')}${result}
        ${!i.stopped&&!i.temporary&&html`<label>Результат для отчёта отдела<select name="outcome"><option value="">Только заметка</option>
          ${options(Object.entries(require('../analyticsViews').outcomes).filter(([key])=>!['assigned','stop'].includes(key)))}</select></label>`}
        <label><input type="checkbox" name="failed" value="1"> Не удалось связаться</label>
        <label>Следующий контакт<input name="title" maxlength="200" placeholder="Связаться с клиентом"></label>${due(false)}`)}
      ${form('task','Поставить задачу',html`${note('Что сделать')}${due(true)}`)}
      ${client&&form('agreement','Обновить договорённость',note('Только для сотрудников'))}
      ${!i.temporary&&form('transfer','Передать клиента',html`${selectStaff(names.filter(n=>n.id!==i.manager))}${reason}`)}`}
    ${!i.manager&&i.archive&&client&&i.lead&&form('assign','Назначить ответственного',html`${selectStaff(names)}${reason}`)}
    </section><section class="panel" id="history"><h2>История</h2>
    <nav class="iam-actions"><a href="${path}">Все</a>${crm.filters.map(k=>html`<a href="${path}?filter=${k}">${filters[k]}</a>`)}</nav>
    ${rows.map(e=>e.source!=='crm'?historyEntry(e):html`<article><hr><strong>${labels[e.action]||'Изменение'}</strong>
      <p>${time(e.created)} · ${e.name} · запись № ${e.id}</p>
      <p>${[e.note,e.details.source,e.details.channel,e.details.result,e.reason,time(e.details.due)].filter(Boolean).join(' · ')}</p>
      ${e.details.outcome&&html`<p>${require('../analyticsViews').labels[e.details.outcome]}</p>`}
      ${e.action==='pin'&&profileChanges(e.details)}
      ${historyOrder(e)}
      ${e.details.event&&html`<p>До исправления № ${e.details.event} · ${e.details.before}</p>`}
      ${e.details.to&&html`<p>Новый ответственный · ${names.find(n=>n.id===e.details.to)?.name||'№ '+e.details.to}</p>`}
      ${i.lead&&i.manager&&e.note&&e.order_id==i.order_id&&e.task_id==i.task_id&&form('correct','Исправить запись',html`
         <input type="hidden" name="event" value="${e.id}">${note('Новый текст')}${reason}`)}</article>`)}
    ${pager(history.page,history.count,historyPage,'Страницы истории')}
    </section>`;
}
module.exports=function register(app){
  require('./v2Staff')(app);
  function route(method,path,fn){
    app[method](path,wrap(async(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{
        const value=await inTx(async db=>fn(db,await crm.actor(db,req.user),req));
        if(method==='post'){
          flash(req,'ok','Сохранено');
          return res.redirect(value||root);
        }
        page(req,res,'Работа отдела',html`${menu()}${value}`);
      }catch(e){
        if(!e.iamStatus)throw e;
        res.status(e.iamStatus);
        page(req,res,'Работа отдела',html`<section class="panel"><h2>${e.message}</h2><a href="${root}">К списку дел</a></section>`);
      }
    }));
  }
  for(const tab of ['today','queue','orders'])
    route('get',crm.home[tab],async(db,u,req)=>dashboard(tab,await crm.list(db,u,tab,req.query)));
  route('get',crm.home.clients,async(db,u,req)=>clients(await crm.search(db,u,req.query.q,req.query.page)));
  app.get(crm.home.repeat,(req,res)=>res.redirect('/manager/repeat'));
  route('post',root+'/telegram',(db,u,req)=>require('../services/v2/crmReminders').change(db,u,req.body.action));
  route('post',root+'/preferences',(db,u,req)=>crm.preferences(db,u,req.body));
  route('post',root+'/absence',(db,u,req)=>crm.absence(db,u,req.body));
  for(const type of ['orders','tasks','clients']){
    const pattern=root+'/'+type+'/:key';
    route('get',pattern,async(db,u,req)=>{
      const details=await crm.details(db,u,type,req.params.key,req.query.filter,req.query.page);
      if(type==='clients'&&details.item.uid&&!details.directoryOnly)
        details.overview=await require('../services/v2/rep').overview(db,details.item);
      return card(type,req.path,details);
    });
    route('post',pattern,async(db,u,req)=>{
      await crm.handle(db,u,type,req.params.key,req.body);
      return ['transfer','done','assign'].includes(req.body.action)?root:req.path;
    });
  }
  // The old manager routes predate case-scoped authorisation. Mount this
  // guard AFTER other isolated staff tools, before any legacy desk handlers.
  app.use('/manager',(req,res,next)=>{
    if(/^\/(?:sku|terms|v2[^/]*)(?:\/|$)/.test(req.path))return next();
    if(req.method==='GET'&&req.path==='/')return res.redirect(root);
    res.sendStatus(403);
  });
};
module.exports.clients=clients;
