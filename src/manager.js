const {randomBytes}=require('node:crypto');
const {html}=require('./html');
const clients=require('./managerClients');
const {outcomes,saveAction}=require('./analyticsViews');
const token=req=>req.session.staffToken ||= randomBytes(24).toString('hex');
const current=`WITH latest AS (SELECT DISTINCT ON(subject) * FROM analytics_actions ORDER BY subject,id DESC)`;
const options=(labels,selected)=>Object.entries(labels).map(([k,v])=>html`<option value="${k}" ${k===String(selected)?'selected':''}>${v}</option>`);
async function rolePanel(db,req,u){
 if(u.desk_guest||u.is_admin||!['manager','breeder'].includes(u.role))return '';
 const on=u.role==='manager';
 const count=on?(await db.query(current+' SELECT count(*) n FROM latest WHERE manager=$1',[u.id])).rows[0].n:0;
 return html`<details class="panel" id="access" ${req.query.access==='1'?'open':''}>
 <summary>Права доступа · ${on?'Менеджер':'Заводчик'} <span>Изменить роль</span></summary>
 <p>${on?'Закреплено контактов · '+count+'. После снятия роли они перейдут к вам вместе со сроками задач.':'Менеджер получит доступ к телефонам, истории закупок и задачам закреплённых за ним клиентов. Перед назначением проверьте владельца аккаунта.'}</p>
 <p>Все сеансы будут завершены. Для входа потребуется пароль, Telegram нужно будет подключить заново.</p>
 <form class="form" method="post" action="/admin/users/${u.id}/staff">
 <input type="hidden" name="token" value="${token(req)}"><input type="hidden" name="role" value="${on?'breeder':'manager'}">
 <label class="check"><input type="checkbox" name="confirm" value="yes" required> Подтверждаю смену прав для ${u.phone}</label>
 <button class="btn">${on?'Снять роль менеджера':'Назначить менеджером'}</button></form></details>`;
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
function register({app,pool,admin,auth,wrap,flash,page,inTx,normPhone,checkoutConfig}){
 app.post('/admin/users/:id/staff',admin,wrap(async(req,res)=>{
   const b=req.body;
   if(!b.token||b.token!==req.session.staffToken)return res.sendStatus(403);
   if(!/^\d{1,9}$/.test(req.params.id)||!['manager','breeder'].includes(b.role)||b.confirm!=='yes')return res.sendStatus(400);
   const id=+req.params.id;
   const ok=await inTx(async db=>{
     await db.query('SELECT pg_advisory_xact_lock(915341)');
     // users_revoke_changed_access отзывает сеансы, привязки и увеличивает staff_epoch.
     const allowed=await db.query('SELECT FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',[req.user.id,req.user.access_epoch]);
     if(!allowed.rowCount)return false;
     const changed=await db.query('UPDATE users SET role=$1 WHERE id=$2 AND NOT is_admin AND NOT desk_guest AND role=$3',[b.role,id,b.role==='manager'?'breeder':'manager']);
     if(!changed.rowCount)return false;
     if(b.role==='breeder')await db.query(current+` INSERT INTO analytics_actions(subject,manager,result,note,due)
       SELECT subject,$2,CASE WHEN result IN ('stop','closed','returned') THEN result ELSE 'assigned' END,
       'Передано администратору после снятия роли',due FROM latest WHERE manager=$1`,[id,req.user.id]);
     return true;
   });
   if(!ok)return res.status(409).send('Права уже изменены или назначение недоступно. Откройте карточку заново.');
   flash(req,'ok',b.role==='manager'?'Роль назначена. Сотруднику нужно войти заново по паролю.':'Роль снята. Контакты переданы вам.');
   res.redirect(303,'/admin/users/'+id);
 }));
 app.post('/admin/staff/assign',admin,wrap(async(req,res)=>{
   const b=req.body;
   if(!b.token||![req.session.staffToken,req.session.archiveToken].includes(b.token))return res.sendStatus(403);
   await saveAction(req,res,inTx,flash,'assign');
 }));
 app.use('/manager',auth,(req,res,next)=>{
   res.set('Referrer-Policy','same-origin');res.set('X-Frame-Options','DENY');
   if(req.user.role!=='manager'||req.user.is_admin)return res.sendStatus(403);
   if(req.session.staffEpoch!==req.user.staff_epoch)return res.redirect('/login');
   token(req);next();
 });
 require('./desk').register({app,pool,admin,wrap,flash,page,inTx,normPhone,checkoutConfig,token,assignment});
 app.get('/manager',wrap(async(req,res)=>{
   const data=await clients.list(pool,req.user.id,req.query);
   page(req,res,data.view==='all'?'Мои клиенты':'Задачи',clients.directory(data),{wide:true});
 }));
 app.get('/manager/:key',wrap(async(req,res)=>{
   if(!/^[uc]\d{1,9}$/.test(req.params.key))return res.sendStatus(404);
   const data=await clients.list(pool,req.user.id,req.query,req.params.key);
   if(!data.selected)return res.status(404).send('Клиент недоступен. Проверьте назначение менеджера.');
   const profile=await clients.profile(pool,req.user,data.selected,req.query);
   page(req,res,'Карточка клиента',clients.card(data,profile,token(req)),{wide:true});
 }));
 app.post('/manager/:key',wrap(async(req,res)=>{
   if(req.body.token!==req.session.staffToken||req.body.manager!=null||req.body.subject!=null)return res.sendStatus(403);
   req.body.subject=req.params.key;req.body.manager=String(req.user.id);
   await saveAction(req,res,inTx,flash,'manager',clients.href(clients.params(req.query),req.params.key));
 }));
}
module.exports={register,rolePanel,assignment,token,dueCount:clients.dueCount};
