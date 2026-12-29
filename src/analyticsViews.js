const {html,rub}=require('./html');
const {randomBytes}=require('node:crypto');
const {iso,day,actionResult}=require('./analytics');
const {eligible}=require('./department');
const base='/admin/analytics';
const tabs={overview:'Обзор',clients:'Клиенты',lost:'Возврат клиентов',products:'Товары',brands:'Бренды',forecast:'Прогноз',team:'Менеджеры'};
const states={active:'В своём ритме',due:'В течение недели',late:'Задержка',risk:'Пропущено два интервала',lost:'Долгий перерыв',once:'Одна закупка',back:'Вернулись',check:'Проверить группу'};
const outcomes={assigned:'В работе',call:'Связались',retry:'Не дозвонились',waiting:'Планирует заказ',price:'Цена',stock:'Нет товара',delivery:'Доставка',other:'Сменил поставщика',feed:'Не подошёл корм',season:'Сезонность',smaller:'Меньше животных',closed:'Питомник закрыт',different:'Другой номер',returned:'Заказ подтверждён',stop:'Не связываться'};
const labels={owner:'Назначен ответственный',...outcomes};
const date=d=>d==null?'—':iso(d).split('-').reverse().join('.');
const money=x=>rub(Math.round(x));
const kg=x=>Number(x.toFixed(1)).toLocaleString('ru-RU')+' кг';
const total=(a,f)=>a.reduce((s,c)=>s+f(c),0);
const kpi=(title,v,sub='')=>html`<div><small>${title}</small><strong>${v}</strong><small>${sub}</small></div>`;
const delta=(x,y)=>y?(x>=y?'+':'')+Math.round(100*(x/y-1))+'%':'Нет базы сравнения';
const options=(o,v)=>Object.entries(o).map(([k,label])=>html`<option value="${k}" ${k===v?'selected':''}>${label}</option>`);
const strip=(label,x,max,v)=>html`<div class="an-line"><div><b>${label}</b><span>${v}</span></div><meter value="${x}" min="0" max="${max||1}"></meter></div>`;
const empty=html`<p>По этим условиям записей нет.</p>`;
function adminActions(key,csrf,managers,a,action='') {
 const token=html`<input type="hidden" name="token" value="${csrf}"><input type="hidden" name="subject" value="${key}"><input type="hidden" name="last" value="${a?.id||0}">`;
 const picker=html`<label>Ответственный менеджер<select required name="manager"><option value="">Выберите сотрудника</option>${options(managers,String(a?.manager||''))}</select></label>`;
 const title=a?.manager?'Сменить ответственного':'Назначить ответственного';
 return html`<form class="an-form" method="post" action="${action}">
   ${token}<input type="hidden" name="intent" value="owner">
   ${picker}<button class="btn small">${title}</button>
 </form>
 <small>${a?.result==='stop'?'Запрет на связь сохранится.':a?.due||a?.result==='assigned'?'Текущая задача и срок сохранятся.':'Новая задача не появится.'}</small>
 <details><summary>${a?.manager?'Задача или результат контакта':'Назначить с задачей'}</summary>
   <form class="an-form" method="post" action="${action}">
     ${token}<input type="hidden" name="intent" value="task">
     ${a?.manager?html`<input type="hidden" name="manager" value="${a.manager}">`:picker}
     <label>Результат<select name="result">${options(outcomes,a?.result==='stop'?'stop':'assigned')}</select></label>
     <label>Следующий контакт<input type="date" name="due" value="${a?.due||''}"></label>
     <label>Задача или заметка<input name="note" maxlength="300"></label>
     <button class="btn small">Сохранить</button>
   </form>
 </details>`;
}
async function view(pool,req){
 const {rows:[row]}=await pool.query('SELECT summary,built FROM analytics_daily ORDER BY day DESC LIMIT 1');
 if(!row)return html`<h1>Аналитика</h1><p>Первый отчёт ещё не готов. Обновите страницу через несколько минут.</p>`;
 const {today,sources,clients}=row.summary;
 if(!row.summary.history)return html`<h1>Аналитика</h1><p>Обновляем сводный отчёт. Обновите страницу через минуту.</p>`;
 const state=(await pool.query("SELECT value FROM settings WHERE key='analytics_state'")).rows[0]?.value;
 const q=req.query,tab=Object.hasOwn(tabs,q.tab)?q.tab:'overview';
 const span=[30,90,180,365].includes(+q.days)?+q.days:30;
 const product=tab==="products"&&Object.hasOwn(row.summary.history,q.item)?row.summary.history[q.item]:null;
 const url=opts=>base+'?'+new URLSearchParams({tab,days:span,...opts});
 const nav=(o,v,f)=>html`<div class="filters">${Object.entries(o).map(([key,title])=>html`<a class="${key===v?'on':''}" href="${url(f(key))}">${title}</a>`)}</div>`;
 const window=sources.all.windows[span],{current:m,previous:b,brands}=window;
 const metric=Object.hasOwn(metrics,q.metric)?q.metric:'rub';
 const lost=clients.filter(c=>c.state==='lost');
 const windowed=['overview','brands','products'].includes(tab);
 const header=html`<h1>Аналитика</h1>
 <p class="muted">Срез на ${date(today)} · расчёт ${new Date(row.built).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК · ежедневно в 06:00</p>
 ${state==='running'?html`<p>Идёт сверка с 1С. Показан предыдущий расчёт.</p>`:state==='failed'||today<day(Date.now()-21600000)?html`<p class="minus">Данные требуют обновления. Показан последний сохранённый расчёт. Повтор автоматический.</p>`:''}
 ${nav(tabs,tab,tab=>({tab}))}
 ${windowed?html`
 ${nav({30:'30 дней',90:'90 дней',180:'180 дней',365:'Год'},String(span),days=>({days,...(product?{item:product.id}:{})}))}
 <p class="muted">${date(today-span+1)} — ${date(today)} · сравнение с предыдущими ${span} днями. Последний заказ · ${date(sources.all.last)}</p>`:''}`;
 let body;
 if(tab==='overview'){
   body=html`<div class="an-cards">
    ${kpi('Сумма заказов',money(m.rub),delta(m.rub,b.rub))}
    ${kpi('Закрыто / доставлено',money(m.closed),delta(m.closed,b.closed))}
    ${kpi('Корма и лакомства',kg(m.kg),delta(m.kg,b.kg))}
    ${kpi('Заказы',m.count,delta(m.count,b.count))}
    ${kpi('Средний чек',money(m.avg),delta(m.avg,b.avg))}
    ${kpi('Покупатели',m.buyers,delta(m.buyers,b.buyers))}</div>
    <p class="muted">Без однозначного покупателя · ${m.unknown} заказов. Без веса · ${m.missing} строк кормов.</p>
    ${chart(window,metric,url)}
    <section class="panel"><h2>Что покупают</h2>${window.products.filter(p=>p.count).slice(0,5).map(p=>strip(html`<a href="${url({tab:"products",item:p.id})}">${p.title} →</a>`,p.rub,window.products[0].rub,money(p.rub)))}
    <a href="${url({tab:'products'})}">Все товары и повторные покупки →</a></section>
    <section class="panel"><h2>Лидеры периода</h2>${brands.filter(x=>x.rub).slice(0,5).map(x=>strip(x.name,x.rub,brands[0].rub,money(x.rub)))}
    <a href="${url({tab:'brands'})}">Все бренды →</a></section>
    <section class="panel"><h2>Клиентская база</h2>
    ${Object.entries(states).map(([s,title])=>html`<a class="an-line" href="${url({tab:'clients',state:s})}">${strip(title,clients.filter(c=>c.state===s).length,clients.length,clients.filter(c=>c.state===s).length)}</a>`)}
    <p><a href="${url({tab:'lost'})}">Долгий перерыв · ${money(total(lost,c=>c.rub))} за 30 дней до паузы →</a></p></section>`;
 }else if(tab==='products'){
   body=product?await require('./productInsights').detail(pool,product,clients,today,span,q,url,row.summary.history):productView(window,q,url,span,row.summary.history);
 }else if(tab==='brands'){
   body=html`<section class="panel"><h2>Бренды и линейки</h2>
   <details><summary>Смена основной марки корма</summary><p>Сравниваем марки с наибольшим весом покупок за каждый из двух периодов. Показаны десять самых частых переходов.</p>
   ${sources.all.windows[span].changes?.length?sources.all.windows[span].changes.map(([pair,n])=>html`<p>${pair} · ${n}</p>`):empty}</details>
   <p>Удержание показывает, сколько покупателей прошлого периода снова выбрали эту марку.</p>
   ${brands.length?brands.map(x=>html`<div class="an-row">${strip(x.name,x.rub,brands[0].rub,money(x.rub))}
    <div>${kg(x.kg)} · ${delta(x.rub,x.before)} · покупателей ${x.buyers}</div>
    <small>Ранее ${money(x.before)} · вернулись ${x.kept} из ${x.prior}</small></div>`):empty}</section>`;
 }else{
   const {rows:actions}=await pool.query(`SELECT a.id,a.subject,a.manager,a.created,a.owner_change,a.note,a.due::text AS due,
     ${actionResult} AS result,u.name FROM analytics_actions a LEFT JOIN users u ON u.id=a.manager ORDER BY a.id DESC`);
   const last=new Map();
   for(const a of actions)if(!last.has(a.subject))last.set(a.subject,a);
   // A staff callback may have moved or been completed in CRM since the last sales outcome.
   // Only replace the display date for imported/linked tasks. Keep the original history intact.
   if(req.club){
     const {rows:callbacks}=await pool.query(`SELECT subject,
       min((due_at AT TIME ZONE 'Europe/Moscow')::date) FILTER (WHERE done_at IS NULL)::text AS due
       FROM crm_tasks WHERE legacy_action IS NOT NULL OR callback GROUP BY subject`);
     for(const c of callbacks)if(last.has(c.subject)){
       const a=last.get(c.subject);
       last.set(c.subject,{...a,due:a.result==='stop'?null:c.due});
     }
   }
   const names=new Map((await pool.query(`SELECT 'c'||id AS key,display_name AS name,kennel FROM archive_contacts
     UNION ALL SELECT 'u'||id,name,kennel FROM users`)).rows.map(x=>[x.key,x]));
   const managers=Object.fromEntries((await pool.query(`SELECT id,name||' · '||coalesce(staff_login,right(phone,4)) AS name FROM users WHERE NOT desk_guest AND (is_admin OR role IN ('manager','lead_manager')) ORDER BY id`)).rows.map(u=>[u.id,u.name]));
   const filter=Object.hasOwn(states,q.state)?q.state:'';
   const term=String(q.search||'').trim().toLowerCase().slice(0,80);
   let list=clients.filter(c=>names.has(c.key));
   const label=c=>[names.get(c.key)?.name,names.get(c.key)?.kennel].filter(Boolean).join(' · ')||'Контакт № '+c.key.slice(1);
   const due=c=>last.get(c.key)?.due;
   const pending=c=>due(c)&&due(c)<=iso(day(Date.now()))&&last.get(c.key)?.result!=='stop';
   let top='';
   if(tab==='clients'){
     list=list.filter(c=>(!filter||c.state===filter)&&(!term||[label(c),c.key,...c.brands.map(x=>x[0])].join(' ').toLowerCase().includes(term)));
     top=html`<form class="an-form"><input type="hidden" name="tab" value="clients"><input name="search" placeholder="Имя, питомник, № или бренд" maxlength="80" value="${term}"><select name="state"><option value="">Все клиенты</option>${options(states,filter)}</select><button class="btn small">Найти</button></form>`;
   }else if(tab==='lost'){
     list=list.filter(c=>c.state==='lost');
     top=html`<div class="an-cards">${kpi('Прежний оборот за 30 дней',money(total(list,c=>c.rub)))}${kpi('Кормов за 30 дней',kg(total(list,c=>c.kg)))}</div>
       <p>От трёх дней покупок, перерыв от 90 дней и двух обычных интервалов. Сначала самые крупные по прежнему обороту. Суммы показывают потенциал возврата.</p>`;
   }else if(tab==='forecast'){
     list=list.filter(c=>c.next).sort((a,b)=>a.due-b.due);
     top=html`<div class="an-cards">${kpi('Ближайшие 30 дней',money(total(list,c=>c.next.rub)))}${kpi('Ожидаемый объём',kg(total(list,c=>c.next.kg)))}</div>
     <p>По одной ближайшей закупке для клиентов с тремя и более днями покупок. Дата по медиане интервалов, сумма и вес по среднему за день закупки за последние 90 дней активности.</p>`;
   }else{
     const keys=new Set(list.map(c=>c.key));
     for(const key of last.keys())if(!keys.has(key)&&names.has(key))list.push({key,brands:[],rub:0,kg:0,life:0,count:0,avg:0,state:'other'});
     list=list.filter(c=>last.has(c.key)).sort((a,b)=>Number(!!pending(b))-Number(!!pending(a)));
     const follow=new Map();
     const index=new Map(list.map(c=>[c.key,c]));
     const attributed=new Set();
     for(const a of actions){
       if(a.owner_change||!['call','waiting','returned'].includes(a.result))continue;
       const start=day(+a.created),sales=index.get(a.subject)?.sales||[];
       for(const [d,amount] of sales){
         if(d<=start||d>start+30||attributed.has(a.subject+'-'+d))continue;
         const value=follow.get(a.manager)||{rub:0,keys:new Set()};
         value.rub+=amount;value.keys.add(a.subject);
         follow.set(a.manager,value);
       }
       for(const [d] of sales)if(d>start&&d<=start+30)attributed.add(a.subject+'-'+d);
     }
     const reasons=Object.entries(labels).map(([k,v])=>[v,list.filter(c=>last.get(c.key).result===k)]).filter(x=>x[1].length);
     top=html`<section class="panel"><h2>Работа с клиентами</h2><p>Назначить контакт можно в карточке любой вкладки списка клиентов. Сначала показаны задачи на сегодня и просроченные.</p>
     <p class="muted">Сумма после связи учитывает заказы за последние 365 дней в течение 30 дней со следующего дня после последнего контакта. Это наблюдение, причинная связь не установлена.</p>
     ${Object.entries(managers).map(([id,name])=>{
       const mine=list.filter(c=>String(last.get(c.key).manager)===id);
       return html`<p><b>${name}</b> · в списке ${mine.length} · срок наступил ${mine.filter(pending).length} · отмечено возвратов ${mine.filter(c=>last.get(c.key).result==='returned').length}<br>После связи · ${follow.get(+id)?.keys.size||0} клиентов · ${money(follow.get(+id)?.rub||0)}</p>`;
     })}
     <h3>Последний результат и прежний оборот за 30 дней</h3>
     ${reasons.map(([title,group])=>strip(title+' · '+group.length,group.length,list.length,money(total(group,c=>c.rub))))}</section>`;
   }
   const page=Math.min(Math.max(1,parseInt(q.page,10)||1),Math.max(1,Math.ceil(list.length/25)));
   const link=p=>url({page:p,state:filter,search:term});
   body=html`${top}<section class="panel"><h2>${tabs[tab]} · ${list.length}</h2>
   ${list.length?list.slice((page-1)*25,page*25).map(c=>{
     const a=last.get(c.key);
     const href=(c.key[0]==='c'?'/admin/breeders/contact/':'/admin/users/')+c.key.slice(1);
     return html`<article class="an-row"><div class="an-line"><div><a href="${href}"><b>${label(c)}</b> ↗</a><b>${states[c.state]||'Вне расчёта'}</b></div></div>
     <p>${c.next&&tab==='forecast'?html`Ожидается ${date(c.due)} · ${money(c.next.rub)} · ${kg(c.next.kg)}`:html`<b>${money(c.rub)} · ${kg(c.kg)}</b> за 30 дней`}</p>
     <small>Последняя закупка ${date(c.last)} · перерыв ${c.age} дн. · интервал ${c.cycle??'—'} дн.</small>
     <p>${c.brands.slice(0,4).map(x=>x[0]).join(' · ')}</p>
     ${a?html`<p class="${pending(c)||a.result==='stop'?'minus':'muted'}">${a.name} · ${labels[a.result]} ${a.due?' · срок '+a.due:''} ${a.note}</p>`:''}
     <details><summary>История и работа с клиентом</summary>
     <p>Дней покупок · ${c.count} · сумма ${money(c.life)} · чек ${money(c.avg)}</p>
     ${c.brands.map(([n,w])=>html`<div>${n} · ${kg(w)} за 30 дней</div>`)}
     ${actions.filter(x=>x.subject===c.key).map(x=>html`<p><small>${date(day(+x.created))} · ${x.name} · ${x.owner_change?labels.owner:labels[x.result]}${x.note&&!x.owner_change?' · '+x.note:''}</small></p>`)}
     ${adminActions(c.key,req.session.analyticsToken,managers,a,base)}</details></article>`;
   }):empty}
   <p>${page>1?html`<a href="${link(page-1)}">← Назад</a>`:''} · ${page} / ${Math.max(1,Math.ceil(list.length/25))} · ${page*25<list.length?html`<a href="${link(page+1)}">Далее →</a>`:''}</p></section>`;
 }
 return html`<div class="analytics">${header}${body}
 <details class="panel"><summary>Источники и методика</summary><p>Розница 1С · проведённые заказы с положительной суммой и действующими строками. Сайт · подтверждённые, отгруженные и доставленные заказы без администраторов, до списания баллов. Доставка исключена из суммы сайта. Закрытие заказа не подтверждает оплату.</p>
 <p>Объединяем 1С и сайт. Если совпали покупатель по подтверждённому телефону, день, сумма и корзина по артикулам и количеству, учитываем пару один раз по данным 1С. Без общего номера заказа возможны расхождения. Общие номера без выбранного основного не распределяются.</p>
 <p>Показатель за 30 дней в карточке — сумма последних 90 дней по дату последней закупки, делённая на три. Вес кормов и лакомств оценивается по названию, фасовке и справочнику. Смена статуса менеджером не меняет заказы и не отправляет сообщения.</p></details></div>`;
}
function register({app,pool,admin,wrap,render,flash,inTx}){
 app.use(base,admin,(req,res,next)=>{
   res.set('Referrer-Policy','same-origin');
   res.set('X-Frame-Options','DENY');
   req.session.analyticsToken ||= randomBytes(24).toString('hex');
   next();
 });
 app.get(base,wrap(async(req,res)=>render(req,res,await view(pool,req))));
 app.post(base,wrap(async(req,res)=>{
   const b=req.body;
   if(b.token!==req.session.analyticsToken)return res.sendStatus(403);
   await saveAction(req,res,inTx,flash,'analytics');
 }));
}
async function saveAction(req,res,inTx,flash,mode,managerPath){
   const b=req.body;
   const staff=mode==='manager'||mode==='lead';
   // В рабочем месте доступны только передача клиента и итог состоявшегося контакта.
   // Старую вкладку с формой задачи нельзя использовать для записи срока.
   const contact=staff && b.intent==='contact';
   if(staff && b.intent!=='owner' && (!contact || b.due!==undefined || b.result==='assigned'))return res.sendStatus(403);
   if(typeof b.subject!=='string'||typeof b.manager!=='string'||typeof b.last!=='string'||!/^[cu]\d{1,9}$/.test(b.subject)||!/^\d{1,9}$/.test(b.manager)||!/^\d{1,9}$/.test(b.last)||
     (b.intent!==undefined&&!contact&&!['owner','task'].includes(b.intent)))return res.sendStatus(400);
   // Старая форма присылала «В работе» при смене менеджера по умолчанию.
   const owner=b.intent==='owner'||(b.intent===undefined&&mode!=='manager'&&b.result==='assigned'&&b.due===''&&b.note==='');
   if(owner&&mode==='manager')return res.sendStatus(403);
   if(b.intent==='owner'&&[b.result,b.note,b.due].some(v=>v!==undefined))return res.sendStatus(400);
   if(!owner&&(typeof b.result!=='string'||!Object.hasOwn(outcomes,b.result)||typeof b.note!=='string'||
     b.note.length>300||(!contact&&typeof b.due!=='string')||
     (b.due&&(!/^20\d\d-\d\d-\d\d$/.test(b.due)||!Number.isFinite(Date.parse(b.due))||iso(Date.parse(b.due)/86400000)!==b.due))))return res.sendStatus(400);
   const saved=await inTx(async db=>{
     await db.query('SELECT pg_advisory_xact_lock(915341)');
     const actor=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND NOT desk_guest AND
       (CASE WHEN $3::text IS NULL THEN is_admin ELSE NOT is_admin AND role=$3 AND staff_epoch=$4 END) FOR SHARE`,
       [req.user.id,req.session.accessEpoch,staff?(mode==='lead'?'lead_manager':'manager'):null,req.session.staffEpoch??-1]);
     if(!actor.rowCount)return false;
     const {rows:[current]}=await db.query(`SELECT a.id,a.manager,${actionResult} AS result,a.due::text,a.note
       FROM analytics_actions a WHERE a.subject=$1 ORDER BY a.id DESC LIMIT 1`,[b.subject]);
     if((current?.id||0)!==+b.last)return false;
     if(contact && current?.manager!==+b.manager)return false;
     if(!owner && staff && current?.result==='stop' && b.result!=='stop')return false;
     if(b.intent==='task'&&current?.manager&&current.manager!==+b.manager)return false;
     if(mode==='manager' && (current?.manager!==req.user.id || +b.manager!==req.user.id))return false;
     if(mode==='lead'){
       const allowed=await db.query(`SELECT 1 WHERE ${eligible('$1::text','$2::int')}`,[b.subject,current?.manager??null]);
       if(!allowed.rowCount)return false;
     }
     if(owner&&current?.manager===+b.manager)return 'same';
     // Храним состояние на момент передачи под блокировкой. Перенос результата
     // не означает новый звонок и не должен менять атрибуцию продаж.
     const result=owner?(current?.result||'owner'):b.result;
     const note=owner?(result==='owner'?'':current.note):b.note.trim();
     const due=owner?current?.due:['stop','returned','closed'].includes(result)?null:b.due||null;
     const r=await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,due,actor,owner_change)
       SELECT $1,id,$3,$4,$5,$7,$8 FROM users WHERE id=$2 AND NOT desk_guest
       AND (CASE WHEN is_admin THEN $6 NOT IN ('manager','lead') ELSE role IN ('manager','lead_manager') END)
       AND ($6<>'analytics' OR EXISTS(
         SELECT FROM jsonb_array_elements((SELECT summary->'clients' FROM analytics_daily ORDER BY day DESC LIMIT 1)) c WHERE c->>'key'=$1)
         OR EXISTS(SELECT FROM analytics_actions WHERE subject=$1))
       AND (EXISTS(SELECT FROM archive_contacts WHERE 'c'||id=$1 AND
          ($6='analytics' OR disposition='customer' OR (disposition='pending' AND NOT suspect)))
         OR EXISTS(SELECT FROM users WHERE 'u'||id=$1 AND ($6='analytics' OR (role='breeder' AND NOT is_admin AND desk_contact_id IS NULL))))`,
       [b.subject,b.manager,result,note,due??null,mode,req.user.id,owner]);
     if(r.rowCount&&req.club&&result==='stop'&&!owner){
       const {rows:[client]}=await db.query('SELECT uid FROM crm_clients WHERE subject=$1',[b.subject]);
       if(client?.uid)await require('./services/v2/noticeCenter').cancelProactive(db,client.uid);
     }
     return !!r.rowCount;
   });
   if(!saved)return res.status(409).send('Данные изменились. Обновите список.');
   flash(req,'ok',saved==='same'?'Этот сотрудник уже отвечает за клиента':owner?'Ответственный назначен':'Результат сохранён');
   const target=b.subject[0]==='c'?'/admin/breeders/contact/':'/admin/users/';
   res.redirect(303,staff?managerPath||'/manager/'+b.subject:mode==='assign'?target+b.subject.slice(1):base+'?tab=team');
}
module.exports={register,saveAction,outcomes,labels,adminActions};

const metrics={rub:'Сумма',count:'Заказы',kg:'Вес корма',buyers:'Покупатели'};
function chart(w,metric,url){
 const fmt=metric==='rub'?money:metric==='kg'?kg:String;
 const peak=Math.max(0,...w.trend.flatMap(t=>[t[metric],t.before[metric]]));
 const bar=(n,color)=>{
   const height=peak?100*n/peak:0;
   return html`<svg width="45%" height="110" viewBox="0 0 20 110" preserveAspectRatio="none" aria-hidden="true"><rect x="1" y="${110-height}" width="18" height="${height}" rx="2" fill="${color}"/></svg>`;
 };
 return html`<section class="panel" id="trend"><h2>Динамика заказов</h2>
 <div class="filters">${Object.entries(metrics).map(([k,v])=>html`<a class="${metric===k?'on':''}" href="${url({metric:k})}#trend">${v}</a>`)}</div>
 <p><b style="color:#1577a5">● Выбранный период</b>　<span style="color:#657883">● Предыдущий</span></p>
 ${peak?html`<small>Максимум за интервал · ${fmt(peak)}</small>
 <div class="an-plot">${w.trend.map(t=>html`<div title="${date(t.start)} – ${date(t.end)} · ${fmt(t[metric])} / ${fmt(t.before[metric])}"><div>${bar(t[metric],'#1587ba')}${bar(t.before[metric],'#afc1cb')}</div><small>${date(t.start).slice(0,5)}</small></div>`)}</div>
 <details><summary>По интервалам · ${metrics[metric]}</summary>
 ${w.trend.map(t=>html`<div class="an-line"><div><span>${date(t.start).slice(0,5)} – ${date(t.end).slice(0,5)}</span><b>${fmt(t[metric])} / ${fmt(t.before[metric])}</b></div></div>`)}</details>`:empty}</section>`;
}
function productView(w,q,url,span,history){
 const sorters={...metrics,qty:'Количество',repeat:'Повторные покупки',drop:'Падение суммы'};
 const sort=Object.hasOwn(sorters,q.sort)?q.sort:'rub';
 const term=String(q.term||'').trim().slice(0,100);
 const value=p=>sort==='drop'?p.before-p.rub:p[sort];
 const known=new Set(w.products.map(p=>p.id));
 const past=term?Object.values(history).filter(p=>!known.has(p.id)).map(p=>({...p,count:0,qty:0,rub:0,kg:0,before:0,buyers:0,repeat:0,kept:0,prior:0})):[];
 const rows=[...w.products,...past].filter(p=>(sort==='drop'?value(p)>0:p.count||term)&&
   [p.title,p.sku,p.brand].some(x=>String(x||'').toLowerCase().includes(term.toLowerCase()))).sort((a,b)=>value(b)-value(a));
 const pages=Math.max(1,Math.ceil(rows.length/20)),page=Math.min(pages,Math.max(1,parseInt(q.page,10)||1));
 const link=page=>url({term,sort,page});
 const fmt=['rub','drop'].includes(sort)?money:sort==='kg'?kg:n=>n.toLocaleString('ru-RU');
 return html`<section class="panel"><h2>Что покупают</h2>
 <form class="an-form"><input type="hidden" name="tab" value="products"><input type="hidden" name="days" value="${span}">
 <label>Товар, бренд или артикул<input type="search" name="term" value="${term}" maxlength="100" placeholder="Например, KLATZ"></label>
 <label>Рейтинг по показателю<select name="sort">${options(sorters,sort)}</select></label><button class="btn">Показать</button></form>
 <p>Позиций · ${rows.length}　Сумма заказов по ним · ${money(total(rows,p=>p.rub))}</p>
 <small>Повторно — покупали в разные дни выбранного периода. Учитываем только определённых покупателей. Количество указано в единицах заказа. Сумма распределена по стоимости строк. ${sort==='drop'?'Полоса показывает снижение в рублях относительно прошлого периода.':''}</small>
 ${rows.length?rows.slice((page-1)*20,page*20).map((p,i)=>html`<article class="an-row">
 <small>№ ${(page-1)*20+i+1} · ${p.brand}${p.sku?' · арт. '+p.sku:''}</small>
 ${strip(html`<a href="${url({item:p.id,term,sort,page})}">${p.title} →</a>`,value(p),value(rows[0]),fmt(value(p)))}
 <div>${money(p.rub)} · ранее ${money(p.before)} · ${delta(p.rub,p.before)}</div>
 <div>Заказов ${p.count} · Количество ${fmtNum(p.qty)}${p.kg?' · '+kg(p.kg):''}</div>
 <small>Покупателей ${p.buyers} · повторно ${p.repeat} · из прошлого периода вернулись ${p.kept} из ${p.prior}</small></article>`):empty}
 ${pages>1?html`<p>${page>1?html`<a href="${link(page-1)}">← Назад</a>`:''}　${page} / ${pages}　${page<pages?html`<a href="${link(page+1)}">Далее →</a>`:''}</p>`:''}</section>`;
}
const fmtNum=n=>n.toLocaleString('ru-RU');
