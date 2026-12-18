const {randomBytes}=require('node:crypto');
const {html}=require('./html');
const clients=require('./managerClients');
const {outcomes,saveAction}=require('./analyticsViews');
const token=req=>req.session.staffToken ||= randomBytes(24).toString('hex');
const {isStaff,isLead}=require('./department');
const {registerRoles}=require('./staffRoles');
const options=(labels,selected)=>Object.entries(labels).map(([k,v])=>html`<option value="${k}" ${k===String(selected)?'selected':''}>${v}</option>`);
async function assignment(db,key,csrf){
 const {rows}=await db.query("SELECT id,name,coalesce(staff_login,right(phone,4)) AS login FROM users WHERE NOT desk_guest AND (is_admin OR role IN ('manager','lead_manager')) ORDER BY name,id");
 const a=(await db.query('SELECT *,due::text AS due FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',[key])).rows[0];
 return html`<details class="panel"><summary>Ответственный · ${rows.find(r=>r.id===a?.manager)?.name||'не назначен'}</summary>
 <form method="post" class="an-form" action="/admin/staff/assign">
 <input type="hidden" name="token" value="${csrf}"><input type="hidden" name="subject" value="${key}">
 <input type="hidden" name="last" value="${a?.id||0}">
 <label>Менеджер<select required name="manager"><option value="">Выберите сотрудника</option>${options(Object.fromEntries(rows.map(r=>[r.id,r.name+' · '+r.login])),a?.manager)}</select></label>
 <label>Результат<select name="result">${options(outcomes,a?.result||'assigned')}</select></label>
 <label>Следующий контакт<input type="date" name="due" value="${a?.due||''}"></label>
 <label>Задача<input name="note" maxlength="300" placeholder="Задача для нового ответственного"></label>
 <button class="btn small">Сохранить</button></form></details>`;
}
function register({app,pool,admin,auth,wrap,flash,page,inTx,normPhone,checkoutConfig}){
 registerRoles({app,pool,admin,wrap,flash,inTx,token});
 app.post('/admin/staff/assign',admin,wrap(async(req,res)=>{
   const b=req.body;
   if(!b.token||![req.session.staffToken,req.session.archiveToken].includes(b.token))return res.sendStatus(403);
   await saveAction(req,res,inTx,flash,'assign');
 }));
 app.use('/manager',auth,(req,res,next)=>{
   res.set('Referrer-Policy','same-origin');res.set('X-Frame-Options','DENY');
   if(!isStaff(req.user))return res.sendStatus(403);
   if(req.session.staffEpoch!==req.user.staff_epoch)return res.redirect('/login');
   token(req);next();
 });
 require('./desk').register({app,pool,admin,wrap,flash,page,inTx,normPhone,checkoutConfig,token,assignment});
 app.get('/manager',wrap(async(req,res)=>{
   const data=await clients.list(pool,req.user,req.query);
   page(req,res,data.view==='all'?(data.team?'Клиенты отдела':'Мои клиенты'):'Задачи',clients.directory(data),{wide:true});
 }));
 app.get('/manager/:key',wrap(async(req,res)=>{
   if(!/^[uc]\d{1,9}$/.test(req.params.key))return res.sendStatus(404);
   const data=await clients.list(pool,req.user,req.query,req.params.key);
   if(!data.selected)return res.status(404).send('Клиент недоступен. Проверьте назначение менеджера.');
   data.assign=data.lead && req.query.assign==='1';
   const profile=await clients.profile(pool,req.user,data.selected,req.query);
   page(req,res,'Карточка клиента',clients.card(data,profile,token(req)),{wide:true});
 }));
 app.post('/manager/:key',wrap(async(req,res)=>{
   const lead=isLead(req.user);
   if(req.body.token!==req.session.staffToken||(!lead && req.body.manager!=null)||req.body.subject!=null)return res.sendStatus(403);
   req.body.subject=req.params.key;
   if(!lead)req.body.manager=String(req.user.id);
   await saveAction(req,res,inTx,flash,lead?'lead':'manager',clients.href(clients.params(req.query,req.user),req.params.key));
 }));
}
module.exports={register,assignment,token,dueCount:clients.dueCount};
