'use strict';
const {wrap,admin}=require('../http/access');
const {inTx}=require('../db/transaction');
const {page}=require('../http/pages');
const {html}=require('../html');
const kit=require('../services/v2/kit');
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
      const p=rows.find(r=>r.species===s&&r.tier===t)?.policy||{};
      return html`<details class="panel"><summary>${t} · ${p.enabled?'Действует':'Выключена'}</summary>
        <form method="post" class="form">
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
function details(l,bookings,info){
  return html`<h2>${l.title} · ${l.breed}</h2>
    <p>${species[l.species]} · ${l.birth} · ${l.total} малышей</p>
    ${info&&html`<p>Запрошено ${l.requested} · ${l.verified_at?'Помёт подтверждён':'Помёт на проверке'}</p>
      ${info.policy&&html`<p>Подходят артикулы ${info.policy.skus.join(', ')} за ${info.policy.days} дн.
        ${info.policy.current?'Можно добавить новый заказ.':''}</p>`}
      <p>${info.reason||'Можно получить ещё '+info.available}</p>
      ${info.excluded.map(e=>html`<p>Заказ № ${e.order} · ${e.reason}</p>`)}`}
    ${bookings.map(b=>html`<p>Заказ № ${b.order_id} · ${b.released_at?'Бронь снята':html`Закреплено ${b.approved} · выдано ${b.shipped}${b.issue?' · нужна сверка':''}`}</p>`)}`;
}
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
      ${form(l,'request',l.requested?'Обновить заявку':'Запросить наборы «Мой малыш»',input('count','Всего наборов на помёт',l.requested||l.total))}
      <h3>Пригласить владельца</h3>
      ${kids.map(k=>html`<p>${k.name||'Малыш'} · <a href="/app/invitations?kid=${k.id}">Пригласить</a></p>`)}
      ${form(l,l.is_public?'hide':'publish',l.is_public?'Скрыть помёт':'Опубликовать помёт на сайте питомника')}
    </article>`)}`;
}
function workplace({orderInfo:o,list}){
  return html`<h1>Мой малыш${o&&' · заказ № '+o.id}</h1>
    ${!list.length&&html`<p>Заявок пока нет.</p>`}
    ${list.map(({l,info,orders,bookings})=>{
      const linked=bookings.some(b=>b.order_id===o?.id);
      return html`<article class="panel iam-copy">${details(l,bookings,info)}
        ${bookings.filter(b=>b.shipped&&b.issue==='review_return').map(b=>o?.id===b.order_id?
          form(l,'review','Подтвердить сверку выдачи после возврата',html`<input type="hidden" name="booking" value="${b.id}">
            <label>Решение сотрудника<input name="reason" maxlength="100" required></label>`):
          html`<a href="${staff}/${b.order_id}">Сверить выдачу по заказу № ${b.order_id}</a>`)}
        ${!l.verified_at?form(l,'verify','Подтвердить помёт'):!o?orders.map(r=>html`
          <p><a href="${staff}/${r.id}">Выбрать заказ № ${r.id}</a></p>`):
          o.status==='new'&&(linked?form(l,'release','Снять резерв'):info.available>0&&
            form(l,'reserve','Закрепить за заказом',input('count','Согласованное количество',info.available)))}
      </article>`;
    })}`;
}
function route(handler){
  return wrap(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const result=await inTx(db=>handler(db,req));
      if(req.method==='POST')return res.redirect(303,result||req.path);
      page(req,res,title,result);
    }catch(e){
      if(!e.iamStatus&&!e.levelStatus)throw e;
      res.status(e.iamStatus||e.levelStatus).type('text/plain').send(e.message);
    }
  });
}
module.exports=function routes(app){
  app.get(settings,admin,route(model));
  app.post(settings,admin,route(async(db,req)=>kit.save(db,await crm.actor(db,req.user),req.body)));
  app.get(member,route(async(db,req)=>account(await kit.memberPage(db,await kit.mine(db,req),req.query))));
  app.post(member,route(async(db,req)=>member+'?id='+await kit.edit(db,await kit.mine(db,req),req.body)));
  for(const url of [staff,staff+'/:id']){
    app.get(url,route(async(db,req)=>workplace(await kit.staffPage(db,await crm.actor(db,req.user),req.params.id))));
    app.post(url,route(async(db,req)=>{
      const u=await crm.actor(db,req.user);
      if(req.body.action==='verify')await kit.verify(db,u,req.body.id);
      else await kit.book(db,u,req.params.id,req.body);
    }));
  }
};
