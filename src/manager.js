const {randomBytes,createHmac}=require('node:crypto');
const {html}=require('./html');
const clients=require('./managerClients');
const desk=require('./deskData');
const {adminActions,saveAction}=require('./analyticsViews');
const {actionResult}=require('./analytics');
const token=req=>req.session.staffToken ||= randomBytes(24).toString('hex');
const {isStaff,isLead}=require('./department');
const {registerRoles}=require('./staffRoles');
// Не даём форме из другой карточки или старой вкладки заменить новое имя.
const nameVersion=(req,c)=>createHmac('sha256',token(req))
 .update(JSON.stringify([c.subject,c.name,c.phone])).digest('base64url');
async function rename(db,req,name){
 const {key}=req.params;
 const id=Number(key.slice(1)),archive=key.startsWith('c');
 await desk.staffLock(db,req);
 await db.query(archive?'SELECT FROM archive_contacts WHERE id=$1 FOR UPDATE':
  "SELECT FROM users WHERE id=$1 AND role='breeder' AND NOT is_admin AND desk_contact_id IS NULL FOR UPDATE",[id]);
 const current=await desk.client(db,req.user,key);
 if(req.body.version!==nameVersion(req,current))
  throw new desk.DeskError('Имя уже изменилось. Обновите карточку клиента.',409);
 if(archive){
  await db.query('UPDATE archive_contacts SET display_name=$2,revision=revision+1 WHERE id=$1',[id,name]);
  // В новом заказе у архивного контакта может использоваться связанный гостевой профиль.
  await db.query("UPDATE users SET name=$2 WHERE desk_contact_id=$1 AND desk_guest AND role='breeder' AND NOT is_admin",[id,name]);
 }else{
  await db.query("UPDATE users SET name=$2 WHERE id=$1 AND role='breeder' AND NOT is_admin AND desk_contact_id IS NULL",[id,name]);
 }
}
async function assignment(db,key,csrf){
 const {rows}=await db.query("SELECT id,name,coalesce(staff_login,right(phone,4)) AS login FROM users WHERE NOT desk_guest AND (is_admin OR role IN ('manager','lead_manager')) ORDER BY name,id");
 const a=(await db.query(`SELECT a.id,a.manager,${actionResult} AS result,a.due::text FROM analytics_actions a WHERE subject=$1 ORDER BY id DESC LIMIT 1`,[key])).rows[0];
 const managers=Object.fromEntries(rows.map(r=>[r.id,r.name+' · '+r.login]));
 return html`<details class="panel"><summary>Ответственный · ${rows.find(r=>r.id===a?.manager)?.name||'не назначен'}</summary>
 ${adminActions(key,csrf,managers,a,'/admin/staff/assign')}</details>`;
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
   page(req,res,data.team?'Клиенты отдела':'Мои клиенты',clients.directory(data),{wide:true});
 }));
 app.get('/manager/:key',wrap(async(req,res)=>{
   if(!/^[uc]\d{1,9}$/.test(req.params.key))return res.sendStatus(404);
   const data=await clients.list(pool,req.user,req.query,req.params.key);
   if(!data.selected)return res.status(404).send('Клиент недоступен. Проверьте назначение менеджера.');
   data.assign=data.lead && req.query.assign==='1';
   data.nameVersion=nameVersion(req,data.selected);
   const profile=await clients.profile(pool,req.user,data.selected,req.query);
   page(req,res,'Карточка клиента',clients.card(data,profile,token(req)),{wide:true});
 }));
 app.post('/manager/:key/name',wrap(async(req,res)=>{
   if(req.body.token!==req.session.staffToken)return res.sendStatus(403);
   if(!/^[uc][1-9]\d{0,8}$/.test(req.params.key))return res.sendStatus(404);
   const raw=req.body.name;
   if(typeof raw!=='string'||raw.length>100||!/[\p{L}]/u.test(raw)||/[\p{Cc}<>]/u.test(raw))
    return res.status(400).send('Укажите имя клиента длиной до 100 символов.');
   try{
    await inTx(db=>rename(db,req,raw.trim().replace(/\s+/gu,' ')));
   }catch(e){
    if(e instanceof desk.DeskError)return res.status(e.status).send(e.message);
    throw e;
   }
   flash(req,'success','Имя клиента сохранено');
   const history=Math.max(1,Math.min(100000,parseInt(req.query.history,10)||1));
   res.redirect(303,clients.href(clients.params(req.query,req.user),req.params.key,history));
 }));
 app.post('/manager/:key',wrap(async(req,res)=>{
   const lead=isLead(req.user);
   if(req.body.token!==req.session.staffToken||(!lead && req.body.manager!=null)||req.body.subject!=null)return res.sendStatus(403);
   req.body.subject=req.params.key;
   if(!lead)req.body.manager=String(req.user.id);
   await saveAction(req,res,inTx,flash,lead?'lead':'manager',clients.href(clients.params(req.query,req.user),req.params.key));
 }));
}
module.exports={register,assignment,token};
