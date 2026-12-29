const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const { page,flash } = require('../http/pages');
const { wrap } = require('../http/access');
const { isStaff,isLead } = require('../department');
const { memberLabel, titles, telegramOffer } = require('../http/clubAccess');
const { html } = require('../html');
const dateTime=d=>d ? new Date(d).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})+' МСК' : '';
const { current,connectTelegram,submit,decide,queue,text,stop,policy,settings } = require('../services/v2/applications');
const { kinds, safeTarget } = require('../services/v2/iam');

const handle=fn=>wrap(async(req,res,next)=>{
  try{await fn(req,res,next);}
  catch(e){
    if(!e.iamStatus && e.status!==422) throw e;
    res.status(e.iamStatus||422);
    page(req,res,'Проверка данных',html`<section class="panel"><h2>${e.iamStatus?e.message:'Проверьте данные заводчика.'}</h2>
      <p><a href="/help">Задать вопрос</a></p><a href="${req.path}">Вернуться</a></section>`);
  }
});

function form(kind,app,user,values,error,back){
  const d=values||app?.details||user;
  const field=(name,title,limit,required=true,type='text')=>html`<label>${title}
    <input type="${type}" name="${name}" value="${typeof d[name]==='string'?d[name]:''}" maxlength="${limit}" ${required?'required':''}></label>`;
  const heading=kind==='owner'?'Заявка владельца':'Заявка заводчика';
  const editable=!app || ['clarify','denied'].includes(app.status);
  return html`<section class="panel iam-copy"><h1 class="h1">${heading}</h1>
    ${app && html`<p>${titles[app.status]} · ${dateTime(app.submitted)}</p>
      ${app.status==='pending' && app.due_at && html`<p>Ответ до ${dateTime(app.due_at)}</p>`}
      ${app.reason && html`<p>${app.reason}</p>`}`}
    ${error && html`<p role="alert">${error}</p>`}
    ${!editable ? html`<p>${[d.name,d.city,d.kennel,d.url,d.breeds,d.pet,d.breed,d.age].filter(Boolean).join(' · ')}</p>
      <a href="/app">Вернуться в клуб</a>` : html`
    <form method="post" class="form">
      <input type="hidden" name="returnTo" value="${safeTarget(back)}">
      <input type="hidden" name="revision" value="${app?.revision}">
      ${field('name','Имя',100)}${field('city','Город',100)}
      ${kind==='breeder'? html`${field('breeds','Породы',200)}
        <p>Для начала укажите один питомник или ссылку на его страницу.</p>
        ${field('kennel','Название питомника',150,false)}${field('url','Ссылка на страницу',500,false,'url')}` :
        html`${field('kennel','Питомник или имя заводчика',150)}
        <label>Кто у вас живёт?<select name="species" required><option value="">Выберите</option>
          <option value="cat" ${d.species==='cat'?'selected':''}>Кошка</option>
          <option value="dog" ${d.species==='dog'?'selected':''}>Собака</option></select></label>
        ${field('pet','Кличка, если уже есть',100,false)}${field('breed','Порода',200)}${field('age','Возраст',60)}`}
      ${app && html`<label>Ответ менеджеру<textarea maxlength="1000" name="answer">${values?.answer}</textarea></label>`}
      <button class="btn">${app?'Отправить дополнение':'Отправить заявку'}</button>
    </form>`}
    <p><a href="/help">Задать вопрос</a></p></section>`;
}

function review(a,lead) {
  const free=!a.busy;
  const wait=Math.max(0,Math.floor((Date.now()-new Date(a.submitted).getTime())/60000));
  return html`<article id="application-${a.id}" class="panel iam-copy"><h2>№ ${a.id} · ${memberLabel(a.kind)} · ${a.city}</h2>
    <p>${wait} мин с подачи${a.reviewer && html` · Проверяет ${a.reviewer}`}</p>
    ${a.follow_at && html`<p>Следующий контакт · ${dateTime(a.follow_at)}</p>`}
    <p>${dateTime(a.submitted)} · ${titles[a.status]} ${a.overdue && lead && html`<b>Превышен срок ответа</b>`}</p>
    <form method="post" action="/manager/applications/${a.id}" class="form">
    <input type="hidden" name="revision" value="${a.revision}">
    ${free ? html`<button class="btn" name="action" value="take">Взять на проверку</button>` : !a.details ? 'У другого сотрудника' :
      html`<p>${[a.details.name,a.details.city,a.details.kennel,a.details.breeds,a.details.url,
        {dog:'Собака',cat:'Кошка'}[a.details.species],a.details.pet,a.details.breed,a.details.age].filter(Boolean).join(' · ')}</p>
      <p>${a.phone?'Подтверждённый номер · '+a.phone:'Телефон требует проверки'}</p>
      ${a.archive && html`<p>Совпадение номера в архиве. При сомнении передайте на проверку главному менеджеру.</p>`}
      ${a.history?.filter(e=>e.data.reason||e.data.answer||e.data.internal).map(e=>html`<div>
        <b>${e.author} · ${dateTime(e.at)}</b><p>${e.data.reason||e.data.answer}</p>
        ${e.data.internal && html`<p>Для отдела · ${e.data.internal}</p>`}</div>`)}
      ${a.status==='clarify' ? 'Ожидаем ответ клиента' : html`
      ${a.kind==='owner' && html`<label>Номер проверенного заводчика в клубе, если связь установлена
         <input name="breederId" inputmode="numeric" pattern="[1-9][0-9]*"></label>`}
      <button class="btn" name="action" value="approve">Одобрить</button>
      <label>Вопрос или причина для клиента<textarea name="reason" maxlength="500"></textarea></label>
      <label>Следующий контакт, МСК<input type="datetime-local" name="follow"></label>
      <label>Внутренняя заметка<textarea name="internal" maxlength="500"></textarea></label>
      <div class="iam-actions"><button class="btn" name="action" value="ask">Запросить уточнение</button>
        <button class="link" name="action" value="deny">Отказать</button></div>`}`}
    </form></article>`;
}

module.exports = function register(app) {
  app.get('/app/profile',handle(async(req,res,next)=>{
    if(req.user.staff_login)return next();
    const {rows}=await pool.query('SELECT * FROM iam_memberships WHERE user_id=$1',[req.user.id]);
    page(req,res,'Мой профиль',html`<section class="panel iam-copy"><h1>Мой профиль</h1><p>${req.user.name}</p>
      ${kinds.map(kind=>{
        const role=rows.find(m=>m.kind===kind);
        return html`<h2>${memberLabel(kind)}</h2>
        ${role?html`<p>${titles[role.status]}</p>${req.iam?.kind===kind ? html`<a href="/app">Выбрано · Открыть</a>`:
          html`<form method="post" action="/app/membership">
          <input type="hidden" name="epoch" value="${req.iam?.epoch}"><button class="btn" name="kind" value="${kind}">Выбрать</button></form>`}`:
          html`<a href="/app/application/${kind}">Подать заявку ${kind==='owner'?'владельца':'заводчика'}</a>`}`;
      })}
      <p><a href="/app/change-phone">Сменить номер</a></p>
      ${req.iam?.status==='approved'&&html`<p><a href="/app/home/profile">Изменить данные профиля</a> ·
        <a href="/app/profile/password">Сменить пароль</a> · <a href="/app/orders/notifications">Почта и уведомления</a></p>
        ${req.iam.kind==='breeder'&&html`<p><a href="/app/home/archive">Архив покупок по телефону</a></p>`}`}
      </section>`);
  }));
  const url='/app/application/:kind';
  app.get(url,handle(async(req,res)=>{
    const {kind}=req.params;
    if(!kinds.includes(kind)) return res.sendStatus(404);
    const row=await current(pool,req.user.id,kind);
    req.clubStatus=null;
    const choice=req.iam?.kind===kind&&telegramOffer(req.iam,req.applicationTelegram,safeTarget(req.query.returnTo));
    page(req,res,'Моя заявка',html`${form(kind,row,req.user,null,null,req.query.returnTo)}${choice}`);
  }));
  app.post(url+'/telegram',handle(async(req,res)=>{
    const {kind}=req.params;
    if(!kinds.includes(kind))return res.sendStatus(404);
    await inTx(db=>connectTelegram(db,req.user,kind,req.body));
    const path=req.body.returnTo;
    const back=['/app/cart','/app/shop','/app/profile'].includes(path)?path:safeTarget(path);
    res.redirect(303,back||'/app/application/'+kind);
  }));
  app.post(url,handle(async(req,res)=>{
    const {kind}=req.params;
    const back=safeTarget(req.body.returnTo)||safeTarget(req.session.iamTarget);
    let saved;
    try{saved=await inTx(db=>submit(db,req.user,kind,req.body,back));}
    catch(e){
      if(e.iamStatus!==422)throw e;
      res.status(422);
      return page(req,res,'Моя заявка',form(kind,await current(pool,req.user.id,kind),req.user,req.body,e.message,back));
    }
    const target=safeTarget(saved.target);
    delete req.session.iamTarget;
    res.redirect(target && (target.startsWith('/app/product/') || saved.status==='approved') ? target : '/app/shop');
  }));
  const list='/manager/applications';
  function reviewer(req,res,next){
    if(!isStaff(req.user)) return res.sendStatus(403);
    next();
  }
  function configure(req,res,next){
    if(!req.user?.is_admin && !isLead(req.user)) return res.sendStatus(403);
    next();
  }
  app.get(list+'/settings',configure,handle(async(req,res)=>{
    const p=await settings(pool);
    page(req,res,'Срок проверки',html`<section class="panel iam-copy"><h1>Срок проверки заявок</h1>
      <p>Московское время. Настройки применяются к новым срокам. Ответ на уточнение сохраняет исходный календарь.</p>
      ${!p && html`<p>Пока срок не установлен.</p>`}
      <form class="form" method="post">
        <label>Рабочие дни от 1 (пн) до 7 (вс)<input name="days" value="${p?.days}" placeholder="1,2,3,4,5" required></label>
        <label>Начало дня<input name="from" value="${p?.from}" required></label>
        <label>Конец дня<input name="to" value="${p?.to}" required></label>
        <label>Праздники через запятую в формате ГГГГ-ММ-ДД<input name="holidays" value="${p.holidays}"></label>
        ${[['review','На первую реакцию по заявке'],['order','На первую реакцию по заказу'],['decision','На решение по заявке']].map(([name,label])=>html`
          <label>${label}, рабочих минут<input type="number" min="1" max="7200" name="${name}" value="${p[name]}" required></label>`)}
        <button class="btn">Сохранить</button>
      </form></section>`);
  }));
  app.post(list+'/settings',configure,handle(async(req,res)=>{
    await pool.query(`INSERT INTO settings(key,value) VALUES('iam_review',$1)
      ON CONFLICT(key) DO UPDATE SET value=$1,updated_at=now()`,[JSON.stringify(policy(req.body))]);
    res.redirect(list+'/settings');
  }));
  app.get(list,reviewer,handle(async(req,res)=>{
    const lead=isLead(req.user);
    const items=(await inTx(async db=>{ const crm=require('../services/v2/crm'); await crm.actor(db,req.user); await require('../services/v2/crmCalendar').sync(db); return queue(db,req.user.id); })).map(x=>review(x,lead)).filter(Boolean);
    const questions=lead?(await pool.query(`SELECT q.question,coalesce(q.contact,u.phone) AS contact
      FROM iam_questions q LEFT JOIN users u ON u.id=q.user_id ORDER BY q.id DESC LIMIT 50`)).rows:[];
    page(req,res,'Заявки',html`<h1 class="h1">Заявки на вступление</h1><p><a href="/manager/crm">Мой день</a> ${lead && html` · <a href="/manager/applications/settings">Рабочее время и сроки</a>`}</p>
      ${items.length?items:html`<p>Открытых заявок нет</p>`}
      ${questions.length>0 && html`<h2>Вопросы о вступлении</h2>${questions.map(q=>html`<p class="panel">${q.contact} · ${q.question}</p>`)}`}`);
  }));
  app.post(list+'/:id/contact',reviewer,handle(async(req,res)=>{
    await inTx(db=>require('../services/v2/applications').contacted(db,req.user,req.params.id,req.body.revision));
    res.redirect('/manager/crm');
  }));
  app.post(list+'/:id',reviewer,handle(async(req,res)=>{
    const channel=await inTx(db=>decide(db,req.user,req.params.id,req.body));
    const via={sms:'СМС',telegram:'Telegram',staff:'Следующий контакт с клиентом'};
    flash(req,'ok',channel?'Решение сохранено. '+via[channel]+' · стенд без отправки.':'Заявка взята в работу.');
    res.redirect(list);
  }));
  app.post('/help',handle(async(req,res)=>{
    const q=text(req.body.question,1000),contact=text(req.body.contact,120);
    if(!q || (!req.user && !contact)) stop(422,'Напишите вопрос и укажите способ связи.');
    await pool.query('INSERT INTO iam_questions(user_id,contact,question) VALUES($1,$2,$3)',[req.user?.id,req.user?null:contact,q]);
    flash(req,'ok','Вопрос сохранён в очереди отдела.');
    res.redirect('/help');
  }));
};
