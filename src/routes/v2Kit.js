'use strict';
const {wrap,admin}=require('../http/access');
const {inTx}=require('../db/transaction');
const {page,flash}=require('../http/pages');
const {html}=require('../html');
const kit=require('../services/v2/kit');
const legacy=require('../services/v2/kitHistory');
const crm=require('../services/v2/crm');
const level=require('../services/v2/level');
const member='/app/profile/litters',staff='/manager/v2-kits',settings='/admin/kits';
const title='Мой малыш';
const species={cat:'Котята',dog:'Щенки'};
const input=(name,label,value='',type='number')=>html`<label>${label}
  <input type="${type}" name="${name}" value="${value}" required></label>`;
const check=(name,label,on)=>html`<label><input type="checkbox" name="${name}" value="1" ${on?'checked':''}> ${label}</label>`;
const select=(name,label,choices,value)=>html`<label>${label}<select name="${name}">
  ${Object.entries(choices).map(([k,s])=>html`<option value="${k}" ${value===k?'selected':''}>${s}</option>`)}
  </select></label>`;

async function model(db){
  const {policy}=await level.terms(db,'breeder');
  const groups=Object.fromEntries(policy.tiers.map(t=>[t.name,t.name]));
  const {rows}=await db.query('SELECT DISTINCT ON(species,tier) * FROM kit_programs ORDER BY species,tier,id DESC');
  return html`<h1>Программы «Мой малыш»</h1>
    <p>Настройте условия для щенков и котят на каждом уровне. При изменении правил проверим все ожидающие отправки наборы.</p>
    ${Object.entries(species).map(([s,n])=>html`<h2>${n}</h2>${Object.keys(groups).map(t=>{
      const version=rows.find(r=>r.species===s&&r.tier===t);
      const p=version?.policy||{};
      return html`<details class="panel"><summary>${t} · ${p.enabled?'Действует':'Выключена'}</summary>
        <form method="post" class="form">
          <input type="hidden" name="expected" value="${version?.id||0}">
          <input type="hidden" name="tier" value="${t}"><input type="hidden" name="species" value="${s}">
          ${check('enabled','Программа включена',p.enabled)}
          ${check('proof','Нужен подтверждённый документ питомника',p.proof)}
          ${input('perBaby','Наборов на малыша',p.perBaby??1)}
          ${input('limit','Лимит на помёт',p.limit??6)}
          ${input('age','Возраст в днях · 0 без ограничения',p.age??0)}
          ${input('days','Сколько дней покупок до заявки учитывать',p.days??90)}
          ${input('skus','Артикулы подходящих товаров через запятую',p.skus?.join(', '),'text')}
          ${select('metric','Что считать',{weight:'Вес, кг',quantity:'Количество, шт.',amount:'Оплачено, ₽'},p.metric)}
          ${input('target','Сколько нужно на набор',p.target?p.target/{weight:1000,quantity:1,amount:100}[p.metric]:2,'text')}
          ${check('current','Учитывать новый заказ',p.current)}${check('reuse','Разрешить зачёт покупки в другом помёте',p.reuse)}
          ${select('mode','Передача на склад',{kit:'Готовый набор',items:'По составу'},p.mode)}
          <label>Одна строка на товар · артикул и количество через пробел
            <textarea name="parts" required>${p.parts?.map(a=>a.sku+' '+a.qty).join('\n')}</textarea></label>
          <button class="btn">Сохранить условия</button>
        </form></details>`;
    })}`)}`;
}
function form(l,action,label,content=null){
  return html`<form method="post" class="form"><input type="hidden" name="id" value="${l.id}">
    ${content}<button class="btn" name="action" value="${action}">${label}</button></form>`;
}
const {details}=require('../v2KitViews');
function account({kennels,litters}){
  return html`<h1>Мои помёты</h1><p><a href="/app/invitations">Пригласить семью без помёта</a></p>
    ${!kennels.length?html`<a class="btn" href="/app/home/kennels">Добавить питомник</a>`:html`
    <details class="panel" ${!litters.length?'open':''}><summary>Добавить помёт</summary>
      <form method="post" class="form" action="${member}">
        ${select('kennel','Питомник',Object.fromEntries(kennels.map(k=>[k.id,k.title+' · '+species[k.species]])))}
        ${input('breed','Порода','','text')}${input('birth','Дата рождения','','date')}${input('total','Сколько малышей')}
        <button class="btn" name="action" value="create">Сохранить без публикации</button></form></details>`}
    ${litters.map(({l,kids,bookings,info})=>html`<article class="panel iam-copy">
      ${details(l,bookings,info)}
      ${(l.requested||info.cap>0)&&form(l,'request',l.requested?'Обновить заявку':'Запросить наборы «Мой малыш»',html`
        ${l.prior_request&&html`<p>В прежних заявках есть такая порода и дата рождения.</p>
          ${check('different','Подтверждаю, что это другой помёт',false)}`}
        ${input('count','Всего наборов на помёт',l.requested||info.limit||l.total)}`)}
      <details><summary>Изменить количество малышей</summary>
        ${form(l,'resize','Сохранить количество',html`<input type="hidden" name="previous" value="${l.total}">
          ${input('total','Сколько малышей',l.total)}`)}
      </details>
      <h3>Пригласить владельца</h3>
      <div class="kit-kids">${kids.map(k=>html`<span>${k.name||'Малыш'} · ${k.invited?
        html`<a href="/app/invitations">${k.accepted_at?'Принято':'Ссылка создана'}</a>`:
        html`<a href="/app/invitations?kid=${k.id}">Пригласить</a>`}</span>`)}</div>
      <h3>Сайт питомника</h3>
      <p>${l.published?html`<a href="/nurseries/${l.slug}">Открыть сайт питомника</a>`:
        html`Помёт будет виден только после публикации <a href="/app/home/kennels">сайта питомника</a>.`}</p>
      ${form(l,l.is_public?'hide':'publish',l.is_public?'Скрыть помёт':'Опубликовать помёт на сайте питомника')}
    </article>`)}`;
}
function workplace({orderInfo:o,list}){
  return html`<h1>Мой малыш${o&&' · заказ № '+o.id}</h1>
    ${!o&&html`<p><a href="${legacy.base}">Прежние выдачи наборов</a></p>`}
    ${o&&html`<p><a href="/manager/v2-orders/${o.id}">К заказу № ${o.id}</a></p>`}
    ${!list.length&&html`<p>Заявок пока нет.</p>`}
    ${list.map(({l,info,orders,bookings})=>{
      const linked=bookings.find(b=>b.order_id===o?.id);
      return html`<article class="panel iam-copy">${details(l,bookings,info,true)}
        ${bookings.filter(b=>b.shipped&&b.issue==='review_return').map(b=>o?.id===b.order_id?
          form(l,'review','Подтвердить сверку выдачи после возврата',html`<input type="hidden" name="booking" value="${b.id}">
            <label>Решение сотрудника<input name="reason" maxlength="100" required></label>`):
          html`<a href="${staff}/${b.order_id}">Сверить выдачу по заказу № ${b.order_id}</a>`)}
        ${o?.status==='confirmed'&&linked&&!linked.shipped&&!linked.last_revision&&html`
          <details><summary>Отказ от наборов</summary>
            ${form(l,'refuse','Снять резерв',html`
              <input type="hidden" name="booking" value="${linked.id}">
              <input type="hidden" name="revision" value="${o.edit_revision}">
              <p>Доступно до начала сборки и оплаты. Состав платных товаров останется прежним.</p>
              <label>Причина<input name="reason" maxlength="100" required></label>
              ${check('agreed','Отказ согласован с заводчиком',false)}`)}
          </details>`}
        ${!l.verified_at?form(l,'verify','Подтвердить помёт'):!o?orders.map(r=>html`
          <p><a href="${staff}/${r.id}">Выбрать заказ № ${r.id}</a></p>`):
          o.status==='new'&&(linked?form(l,'release','Снять резерв',html`<input type="hidden" name="booking" value="${linked.id}">`):info.available>0&&
            form(l,'reserve','Закрепить за заказом',input('count','Согласованное количество',info.available)))}
      </article>`;
    })}`;
}
function route(handler){
  return wrap(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const result=await inTx(db=>handler(db,req));
      if(req.method==='POST'){
        if(req.path===settings)flash(req,'ok','Условия программы сохранены.');
        return res.redirect(303,result||req.path);
      }
      page(req,res,title,html`<link rel="stylesheet" href="/v2Kit.css">
        <div class="kits">${result}</div>`);
    }catch(e){
      if(!e.iamStatus&&!e.levelStatus)throw e;
      res.status(e.iamStatus||e.levelStatus);
      page(req,res,title,html`<section class="panel"><h1>Мой малыш</h1><p role="alert">${e.message}</p>
        <a href="${req.path.startsWith(staff)?staff:req.path===settings?settings:member}">Вернуться к списку</a></section>`);
    }
  });
}
module.exports=function routes(app){
  app.get(settings,admin,route(model));
  app.post(settings,admin,route(async(db,req)=>kit.save(db,await crm.actor(db,req.user),req.body)));
  app.get(member,route(async(db,req)=>html`
    ${account(await kit.memberPage(db,await kit.mine(db,req),req.query))}
    ${await require('./v2MemberHistory').archive(db,req,'litters')}`));
  app.post(member,route(async(db,req)=>member+'?id='+await kit.edit(db,await kit.mine(db,req),req.body)));
  app.get(legacy.base,route(async(db,req)=>legacy.page(db,await crm.actor(db,req.user),req.query.before)));
  app.post(legacy.base,route(async(db,req)=>legacy.record(db,await crm.actor(db,req.user),req.body)));
  for(const url of [staff,staff+'/:id']){
    app.get(url,route(async(db,req)=>workplace(await kit.staffPage(db,await crm.actor(db,req.user),req.params.id))));
    app.post(url,route(async(db,req)=>{
      const u=await crm.actor(db,req.user);
      if(req.body.action==='verify')await kit.verify(db,u,req.body.id,req.params.id);
      else await kit.book(db,u,req.params.id,req.body);
    }));
  }
};
