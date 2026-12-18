const {randomBytes}=require('node:crypto');
const {html,rub}=require('./html');
const {iso,day}=require('./analytics');
const {outcomes,saveAction}=require('./analyticsViews');
const token=req=>req.session.staffToken ||= randomBytes(24).toString('hex');
const current=`WITH latest AS (SELECT DISTINCT ON(subject) * FROM analytics_actions ORDER BY subject,id DESC)`;
const date=d=>d?d.split('-').reverse().join('.'):'—';
const terminal=['stop','closed','returned'];
const options=(labels,selected)=>Object.entries(labels).map(([k,v])=>html`<option value="${k}" ${k===String(selected)?'selected':''}>${v}</option>`);
async function rolePanel(db,req,u){
 if(u.desk_guest||u.is_admin||!['manager','breeder'].includes(u.role))return '';
 const on=u.role==='manager';
 const count=on?(await db.query(current+' SELECT count(*) n FROM latest WHERE manager=$1',[u.id])).rows[0].n:0;
 return html`<details class="panel"><summary>Права доступа · ${on?'Менеджер':'Заводчик'}</summary>
 <p>${on?'Закреплено контактов · '+count+'. После снятия роли они перейдут к вам вместе со сроками задач.':'Менеджер получит доступ к телефонам, истории закупок и задачам закреплённых за ним клиентов. Перед назначением проверьте владельца аккаунта.'}</p>
 <p>Все сеансы будут завершены. Для входа потребуется пароль, Telegram нужно будет подключить заново.</p>
 <form method="post" action="/admin/users/${u.id}/staff">
 <input type="hidden" name="token" value="${token(req)}"><input type="hidden" name="role" value="${on?'breeder':'manager'}">
 <label><input type="checkbox" name="confirm" value="yes" required> Подтверждаю смену прав для ${u.phone}</label>
 <button class="btn small">${on?'Снять роль менеджера':'Назначить менеджером'}</button></form></details>`;
}
async function assignment(db,key,csrf){
 const {rows}=await db.query("SELECT id,name,phone FROM users WHERE is_admin OR role='manager' ORDER BY name,id");
 const a=(await db.query('SELECT *,due::text AS due FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',[key])).rows[0];
 return html`<details class="panel"><summary>Ответственный · ${rows.find(r=>r.id===a?.manager)?.name||'не назначен'}</summary>
 <form method="post" class="an-form" action="/admin/staff/assign">
 <input type="hidden" name="token" value="${csrf}"><input type="hidden" name="subject" value="${key}">
 <input type="hidden" name="last" value="${a?.id||0}">
 <label>Менеджер<select required name="manager"><option value="">Выберите сотрудника</option>${options(Object.fromEntries(rows.map(r=>[r.id,r.name+' · '+r.phone.slice(-4)])),a?.manager)}</select></label>
 <label>Результат<select name="result">${options(outcomes,a?.result||'assigned')}</select></label>
 <label>Следующий контакт<input type="date" name="due" value="${a?.due||''}"></label>
 <label>Задача<input name="note" maxlength="300" placeholder="Задача для нового ответственного"></label>
 <button class="btn small">Сохранить</button></form></details>`;
}
async function assigned(db,uid,key=null){
 return (await db.query(current+`
 SELECT l.*,l.due::text AS due,coalesce(c.phone,CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END) phone,
 coalesce(c.display_name,u.name) AS name,coalesce(c.kennel,u.kennel) AS kennel,
 s.info - 'sales' AS info
 FROM latest l
 JOIN users staff ON staff.id=l.manager AND staff.role='manager' AND NOT staff.is_admin
 LEFT JOIN archive_contacts c ON 'c'||c.id=l.subject AND (c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))
 LEFT JOIN users u ON 'u'||u.id=l.subject AND NOT u.is_admin AND u.role='breeder'
 LEFT JOIN jsonb_array_elements((SELECT summary->'clients' FROM analytics_daily ORDER BY day DESC LIMIT 1)) s(info)
 ON s.info->>'key'=l.subject
 WHERE l.manager=$1 AND ($2::text IS NULL OR l.subject=$2) AND (c.id IS NOT NULL OR u.id IS NOT NULL)
 ORDER BY l.due NULLS LAST,l.id DESC`,[uid,key])).rows;
}
function register({app,pool,admin,auth,wrap,flash,page,inTx,normPhone,checkoutConfig}){
 app.post('/admin/users/:id/staff',admin,wrap(async(req,res)=>{
   const b=req.body;
   if(!b.token||b.token!==req.session.staffToken)return res.sendStatus(403);
   if(!/^\d{1,9}$/.test(req.params.id)||!['manager','breeder'].includes(b.role)||b.confirm!=='yes')return res.sendStatus(400);
   const id=+req.params.id;
   const ok=await inTx(async db=>{
     await db.query('SELECT pg_advisory_xact_lock(915341)');
     // users_revoke_changed_access отзывает сеансы, привязки и увеличивает staff_epoch.
     const changed=await db.query('UPDATE users SET role=$1 WHERE id=$2 AND NOT is_admin AND NOT desk_guest AND role=$3',[b.role,id,b.role==='manager'?'breeder':'manager']);
     if(!changed.rowCount)return false;
     if(b.role==='breeder')await db.query(current+` INSERT INTO analytics_actions(subject,manager,result,note,due)
       SELECT subject,$2,CASE WHEN result IN ('stop','closed','returned') THEN result ELSE 'assigned' END,
       'Передано администратору после снятия роли',due FROM latest WHERE manager=$1`,[id,req.user.id]);
     return true;
   });
   if(!ok)return res.sendStatus(409);
   flash(req,'success',b.role==='manager'?'Роль назначена. Сотруднику нужно войти заново по паролю.':'Роль снята. Контакты переданы вам.');
   res.redirect(303,'/admin/users/'+id);
 }));
 app.post('/admin/staff/assign',admin,wrap(async(req,res)=>{
   const b=req.body;
   if(!b.token||![req.session.staffToken,req.session.archiveToken].includes(b.token))return res.sendStatus(403);
   await saveAction(req,res,inTx,flash,'assign');
 }));
 app.use('/manager',auth,(req,res,next)=>{
   res.set('Referrer-Policy','no-referrer');res.set('X-Frame-Options','DENY');
   if(req.user.role!=='manager'||req.user.is_admin)return res.sendStatus(403);
   if(req.session.staffEpoch!==req.user.staff_epoch)return res.redirect('/login');
   token(req);next();
 });
 require('./desk').register({app,pool,admin,wrap,flash,page,inTx,normPhone,checkoutConfig,token,assignment});
 app.get('/manager',wrap(async(req,res)=>{
   const list=await assigned(pool,req.user.id),today=iso(day(Date.now()));
   const due=a=>a.due&&a.due<=today&&!terminal.includes(a.result);
   const tasks=list.filter(a=>!terminal.includes(a.result));
   const filter=req.query.view;
   const shown=filter==='today'?list.filter(due):filter==='tasks'?tasks:list;
   page(req,res,'Кабинет менеджера',html`<div class="analytics"><div class="page-head"><h1>Мои заводчики</h1>
   <a class="btn small ghost" href="/manager/orders">Заказы магазина</a>
   <a class="btn small" href="/manager/orders/new">+ Создать заказ</a></div>
   <div class="filters">${[['all','Все',list.length],['tasks','Задачи',tasks.length],['today','Сегодня и просрочено',list.filter(due).length]].map(([k,title,n])=>html`<a class="${(filter||'all')===k?'on':''}" href="/manager?view=${k}">${title} · ${n}</a>`)}</div>
   <section class="panel">${shown.length?shown.map(a=>html`<article class="an-row">
     <a href="/manager/${a.subject}"><b>${a.name||a.phone} ${a.kennel}</b> →</a>
     <p class="${due(a)||a.result==='stop'?'minus':''}">${outcomes[a.result]} ${a.due?' · '+date(a.due):''}</p>
     ${a.note}</article>`):html`<p>В этом списке пока нет записей.</p>`}</section></div>`);
 }));
 app.get('/manager/:key',wrap(async(req,res)=>{
   const [a]=await assigned(pool,req.user.id,req.params.key);
   if(!a)return res.sendStatus(404);
   const c=a.info;
   const history=(await pool.query(`SELECT result,created,note FROM analytics_actions WHERE subject=$1 AND manager=$2 ORDER BY id DESC LIMIT 30`,[a.subject,req.user.id])).rows;
   page(req,res,'Карточка заводчика',html`<div class="analytics"><a href="/manager">← Мои заводчики</a>
     <div class="page-head"><a href="/manager/orders?subject=${a.subject}&view=all">Заказы клиента</a>
     <a class="btn small" href="/manager/orders/new?subject=${a.subject}">+ Создать заказ</a></div>
     <h1>${a.name||'Контакт'} ${a.kennel}</h1>
     <section class="panel">${a.result==='stop'?html`<b class="minus">Не связываться</b>`:html`<a href="tel:${a.phone}">${a.phone}</a>`}
     ${c?html`<p>Последняя закупка · ${date(iso(c.last))} · интервал ${c.cycle??'—'} дн.</p>
     <p>За 30 дней до перерыва · ${rub(Math.round(c.rub))} · ≈ ${c.kg.toFixed(1)} кг</p>
     <p>${c.brands.map(x=>x[0]).join(' · ')}</p>`:''}</section>
     <section class="panel"><h2>Задача</h2><p>${a.note}</p>
     <form method="post" class="an-form"><input type="hidden" name="token" value="${token(req)}"><input type="hidden" name="last" value="${a.id}">
     <label>Результат<select name="result">${options(a.result==='stop'?{stop:outcomes.stop}:outcomes,a.result)}</select></label>
     <label>Следующий контакт<input type="date" name="due" value="${a.due||''}"></label>
     <label>Заметка<input name="note" maxlength="300"></label><button class="btn small">Сохранить</button></form></section>
     <section class="panel"><h2>Моя история</h2>${history.map(x=>html`<p>${date(iso(day(+x.created)))} · ${outcomes[x.result]} · ${x.note}</p>`)}</section></div>`);
 }));
 app.post('/manager/:key',wrap(async(req,res)=>{
   if(req.body.token!==req.session.staffToken||req.body.manager!=null||req.body.subject!=null)return res.sendStatus(403);
   req.body.subject=req.params.key;req.body.manager=String(req.user.id);
   await saveAction(req,res,inTx,flash,'manager');
 }));
}
module.exports={register,rolePanel,assignment,token};
