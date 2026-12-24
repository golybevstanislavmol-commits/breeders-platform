const {randomBytes,createHmac}=require('node:crypto');
const {html}=require('./html');
const clients=require('./managerClients');
const desk=require('./deskData');
const {adminActions,saveAction}=require('./analyticsViews');
const {actionResult}=require('./analytics');
const token=req=>req.session.staffToken ||= randomBytes(24).toString('hex');
const {isStaff,isLead}=require('./department');
const {registerRoles}=require('./staffRoles');
const {EMAIL_RE}=require('./input');

// Доступ к карточке проверяется до чтения подробностей. В поиск передаём только город.
async function profileFields(db,key){
 const sql=key.startsWith('c')?
  `SELECT coalesce(c.city,g.city) city,coalesce(c.address,g.address) address,
    coalesce(c.breeds,g.breeds) breeds,coalesce(c.email,g.email) email
   FROM archive_contacts c LEFT JOIN users g ON g.desk_contact_id=c.id AND g.desk_guest
   WHERE c.id=$1`:
  "SELECT city,address,breeds,email FROM users WHERE id=$1 AND role='breeder' AND NOT is_admin AND desk_contact_id IS NULL";
 const {rows:[fields]}=await db.query(sql,[Number(key.slice(1))]);
 if(!fields)throw new desk.DeskError('Обновите карточку клиента.',409);
 return fields;
}
function profileValues(b){
 const values=[];
 for(const [key,max] of Object.entries({city:100,address:500,breeds:200,email:200})){
  if(typeof b[key]!=='string')throw new desk.DeskError('Проверьте поля профиля.');
  const raw=key==='address'?b[key].replace(/\r\n?/g,'\n'):b[key];
  if(raw.length>max || /\p{Cc}/u.test(key==='address'?raw.replaceAll('\n',''):raw))
   throw new desk.DeskError('Проверьте длину и формат полей профиля.');
  const value=raw.trim();
  if(key==='email' && value && !EMAIL_RE.test(value))throw new desk.DeskError('Проверьте адрес электронной почты.');
  values.push((key==='email'?value.toLowerCase():value)||null);
 }
 return values;
}
// Отдельная версия для каждой формы. Нельзя применить правку к другой карточке или затереть свежие данные.
function version(req,c,field,fields){
 const state=[c.subject,c.name,c.phone];
 if(field==='kennels')state.push(field,c.kennel||'');
 if(field==='profile')state.push(field,fields.city,fields.address,fields.breeds,fields.email);
 return createHmac('sha256',token(req)).update(JSON.stringify(state)).digest('base64url');
}
async function editClient(db,req,field,values){
 const {key}=req.params;
 const id=Number(key.slice(1)),archive=key.startsWith('c');
 await desk.staffLock(db,req);
 if(archive){
  await db.query('SELECT FROM archive_contacts WHERE id=$1 FOR UPDATE',[id]);
  await db.query('SELECT FROM users WHERE desk_contact_id=$1 AND desk_guest FOR UPDATE',[id]);
 }else{
  await db.query("SELECT FROM users WHERE id=$1 AND role='breeder' AND NOT is_admin AND desk_contact_id IS NULL FOR UPDATE",[id]);
 }
 const current=await desk.client(db,req.user,key);
 const fields=field==='profile' && await profileFields(db,key);
 if(req.body.version!==version(req,current,field,fields))
  throw new desk.DeskError('Данные уже изменились. Обновите карточку клиента.',409);
 // Имена колонок заданы здесь. Совпадение телефона не даёт права менять отдельный кабинет.
 const set={name:'name=$2',kennels:'kennel=$2',profile:'city=$2,address=$3,breeds=$4,email=$5'}[field];
 const args=[id,...values];
 if(archive){
  await db.query("UPDATE archive_contacts SET "+(field==='name'?'display_name=$2':set)+",revision=revision+1 WHERE id=$1",args);
 }
 const where=archive?'desk_contact_id=$1 AND desk_guest':'id=$1 AND desk_contact_id IS NULL';
 await db.query("UPDATE users SET "+set+" WHERE "+where+" AND role='breeder' AND NOT is_admin",args);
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
   const [profile,fields]=await Promise.all([
    clients.profile(pool,req.user,data.selected,req.query),profileFields(pool,req.params.key)
   ]);
   data.fields=fields;
   data.nameVersion=version(req,data.selected,'name');
   data.kennelVersion=version(req,data.selected,'kennels');
   data.profileVersion=version(req,data.selected,'profile',fields);
   page(req,res,'Карточка клиента',clients.card(data,profile,token(req)),{wide:true});
 }));
 function saveClient(field,parse,message){
  return wrap(async(req,res)=>{
   if(req.body.token!==req.session.staffToken)return res.sendStatus(403);
   if(!/^[uc][1-9]\d{0,8}$/.test(req.params.key))return res.sendStatus(404);
   try{
    const values=parse(req.body);
    await inTx(db=>editClient(db,req,field,values));
   }catch(e){
    if(e instanceof desk.DeskError)return res.status(e.status).send(e.message);
    throw e;
   }
   flash(req,'success',message);
   const history=Math.max(1,Math.min(100000,parseInt(req.query.history,10)||1));
   res.redirect(303,clients.href(clients.params(req.query,req.user),req.params.key,history));
  });
 }
 app.post('/manager/:key/name',saveClient('name',({name})=>{
   if(typeof name!=='string'||name.length>100||!/\p{L}/u.test(name)||/[\p{Cc}<>]/u.test(name))
    throw new desk.DeskError('Укажите имя клиента длиной до 100 символов.');
   return [name.trim().replace(/\s+/gu,' ')];
 },'Имя клиента сохранено'));
 app.post('/manager/:key/kennels',saveClient('kennels',b=>[desk.kennelValue(b.kennel_names)],'Названия питомников сохранены'));
 app.post('/manager/:key/profile',saveClient('profile',profileValues,'Данные клиента сохранены'));
 app.post('/manager/:key',wrap(async(req,res)=>{
   const lead=isLead(req.user);
   if(req.body.token!==req.session.staffToken||(!lead && req.body.manager!=null)||req.body.subject!=null)return res.sendStatus(403);
   req.body.subject=req.params.key;
   if(!lead)req.body.manager=String(req.user.id);
   await saveAction(req,res,inTx,flash,lead?'lead':'manager',clients.href(clients.params(req.query,req.user),req.params.key));
 }));
}
module.exports={register,assignment,token};
