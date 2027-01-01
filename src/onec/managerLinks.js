const {html}=require('../html');
const {isLead,isStaff}=require('../department');
const {condition,read}=require('./audit');
const {ref}=require('./identity');
const roles=['manager','lead_manager'];
const normalize=s=>String(s||'').trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ');
const active=u=>ref(u.Ref_Key)&&u.DeletionMark===false&&u.Недействителен===false&&u.Description?.trim();
const filters='DeletionMark eq false and Недействителен eq false';
const fields=['Ref_Key','Description','Недействителен','DeletionMark'];
async function byId(id,query=read){
 if(!ref(id))return null;
 const rows=await query('Catalog_Пользователи',fields,filters+' and '+condition([id],'Ref_Key'),2);
 return rows.length===1&&ref(rows[0].Ref_Key)===ref(id)&&active(rows[0])?rows[0]:null;
}
async function directory(query=read){
 // Неполный список не позволяет исключить тёзок.
 const rows=[],seen=new Set();
 while(rows.length<2000){
  const page=await query('Catalog_Пользователи',fields,filters,500,'Ref_Key',rows.length);
  if(!page.length)return rows.filter(active);
  for(const r of page){
   if(!ref(r.Ref_Key)||seen.has(ref(r.Ref_Key)))throw Error('directory page');
   seen.add(ref(r.Ref_Key));
   rows.push(r);
  }
 }
 throw Error('directory limit');
}
function matches(name,rows){
 const [a,b]=normalize(name).split(' ');
 if(!a||!b)return [];
 return rows.filter(r=>{
  const parts=normalize(r.Description).split(' ');
  return (parts[0]===a&&parts[1]===b)||(parts[0]===b&&parts[1]===a);
 });
}

// Однократная начальная настройка для четырёх согласованных рабочих логинов.
// Существующие привязки, включая явно снятые, никогда не заменяем.
const initial=['natalia.z','vera.m','roman.m','dzhamilya.g'];
async function setup(db,query=read){
 const staff=async()=> (await db.query(`SELECT u.id,u.name,u.staff_login,m.uid,m.manager_ref FROM users u
  LEFT JOIN ut_managers m ON m.uid=u.id WHERE NOT u.is_admin AND NOT u.desk_guest
  AND u.role=ANY($1) AND u.staff_login=ANY($2)`,[roles,initial])).rows;
 const pending=(await staff()).filter(r=>!r.uid);
 if(pending.length){
  const rows=await directory(query);
  for(const u of pending){
   const found=matches(u.name,rows);
   if(found.length!==1)continue;
   await db.query(`INSERT INTO ut_managers(uid,manager_ref,label)
    SELECT id,$1,$2 FROM users WHERE id=$3 AND staff_login=$4 AND name=$5 AND role=ANY($6)
    AND NOT is_admin AND NOT desk_guest ON CONFLICT DO NOTHING`,
    [found[0].Ref_Key,found[0].Description,u.id,u.staff_login,u.name,roles]);
  }
 }
 const current=await staff();
 return {expected:initial.length,linked:current.filter(r=>r.manager_ref).length};
}

// В форму отдаём только идентификатор сотрудника и версию привязки.
async function orderManagers(db,actor,choice=null){
 if(!isLead(actor))return [];
 const {rows}=await db.query(`SELECT u.id,u.name,m.revision${choice===null?'':',m.manager_ref'}
  FROM users u JOIN ut_managers m ON m.uid=u.id
  WHERE u.role=ANY($1) AND NOT u.is_admin AND NOT u.desk_guest AND m.manager_ref IS NOT NULL
  ${choice===null?'ORDER BY u.name,u.id':"AND u.id::text||':'||m.revision::text=$2 FOR SHARE OF u,m"}`,
  choice===null?[roles]:[roles,choice]);
 return rows;
}
const employeeId=order=>order.onec_manager_id||order.created_by||order.manager;
async function resolve(db,order,query=read){
 const uid=employeeId(order);
 if(!!order.onec_manager_id!==!!order.onec_manager_ref)return null;
 if(!uid)return {};
 const {rows:[u]}=await db.query(`SELECT u.is_admin,u.desk_guest,u.role,m.manager_ref FROM users u
  LEFT JOIN ut_managers m ON m.uid=u.id WHERE u.id=$1`,[uid]);
 if(order.onec_manager_id&&u?.manager_ref!==order.onec_manager_ref)return null;
 if(!order.onec_manager_id&&u?.is_admin)return {};
 if(!isStaff(u)||!u.manager_ref||!await byId(u.manager_ref,query))return null;
 return {Менеджер_Key:u.manager_ref};
}

async function panel(db,req,u,token){
 if(!roles.includes(u.role))return '';
 const {rows:[link]}=await db.query('SELECT * FROM ut_managers WHERE uid=$1',[u.id]);
 const url='/admin/users/'+u.id;
 const open=req.query.onec==='1';
 const q=String(req.query.employee||'').trim().slice(0,90);
 let rows=[],error=false;
 if(open){
  try{
   if(ref(q))rows=[await byId(q)].filter(Boolean);
   else{
    const all=await directory();
    rows=q?all.filter(r=>normalize(q).split(' ').every(w=>normalize(r.Description).includes(w))):matches(u.name,all);
   }
  }catch{error=true}
 }
 const form=(key,label)=>html`<form method="post" action="${url}/onec-manager">
   <input type="hidden" name="token" value="${token(req)}">
   <input type="hidden" name="epoch" value="${u.access_epoch}">
   <input type="hidden" name="revision" value="${link?.revision||0}">
   <input type="hidden" name="ref" value="${key}">
   <button class="btn ghost">${label}</button></form>`;
 return html`<section class="panel" id="onec-manager">
  <h2>Менеджер в 1С</h2>
  <p>${link?.label||'Сотрудник не привязан'} ${link?.manager_ref&&html`<small style="overflow-wrap:anywhere">${link.manager_ref}</small>`}</p>
  <p>По умолчанию указываем автора заказа. Главный менеджер может выбрать другого сотрудника. В заказе покупателя указываем закреплённого менеджера.</p>
  ${!open?html`<a href="${url}?onec=1#onec-manager">${link?.manager_ref?'Изменить привязку':'Найти в 1С'}</a>`:html`
   <form method="get" action="${url}#onec-manager" class="form">
    <input type="hidden" name="onec" value="1">
    <label>Имя, фамилия или GUID в 1С<input name="employee" value="${q}" maxlength="90" placeholder="${u.name}"></label>
    <button class="btn">Найти</button></form>
   ${error?html`<p class="minus">Справочник пользователей 1С недоступен. Попробуйте позже.</p>`:
    !rows.length?'Действующие сотрудники не найдены. Уточните фамилию или GUID.':rows.length>20?'Уточните имя или GUID.':
    rows.map(r=>html`<p>${r.Description} <small style="overflow-wrap:anywhere">${r.Ref_Key}</small></p>
      ${ref(r.Ref_Key)===link?.manager_ref?'Уже привязан':form(r.Ref_Key,'Привязать')}`)}
   ${link?.manager_ref&&form('','Снять привязку')}
  `}
 </section>`;
}

function register({app,admin,wrap,flash,inTx}){
 app.post('/admin/users/:id/onec-manager',admin,wrap(async(req,res)=>{
  const b=req.body;
  if(!b.token||b.token!==req.session.staffToken)return res.sendStatus(403);
  if(![req.params.id,b.epoch,b.revision].every(v=>typeof v==='string'&&/^\d{1,9}$/.test(v))||
    (b.ref!==''&&!ref(b.ref)))return res.sendStatus(400);
  const uid=Number(req.params.id);
  let person=null;
  if(b.ref){
   try{person=await byId(b.ref)}catch{return res.status(503).send('Не удалось проверить сотрудника в 1С.')}
   if(!person)return res.status(409).send('Пользователь 1С недоступен.');
  }
  try{
   const saved=await inTx(async db=>{
    const actor=await db.query('SELECT FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',[req.user.id,req.user.access_epoch]);
    if(!actor.rowCount)return false;
    const staff=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND role=ANY($3)
      AND NOT is_admin AND NOT desk_guest FOR UPDATE`,[uid,b.epoch,roles]);
    if(!staff.rowCount)return false;
    const args=[uid,ref(b.ref),person?.Description||null,req.user.id];
    const result=Number(b.revision)===0?
     await db.query('INSERT INTO ut_managers(uid,manager_ref,label,changed_by) VALUES ($1,$2,$3,$4) ON CONFLICT(uid) DO NOTHING',args):
     await db.query(`UPDATE ut_managers SET manager_ref=$2,label=$3,changed_by=$4,revision=revision+1,
       updated_at=now() WHERE uid=$1 AND revision=$5`,[...args,b.revision]);
    return result.rowCount===1;
   });
   if(!saved)return res.status(409).send('Карточка изменилась. Откройте её заново.');
  }catch(e){
   if(e.code==='23505')return res.status(409).send('Этот пользователь 1С уже привязан к другому сотруднику.');
   throw e;
  }
  flash(req,'ok',person?'Сотрудник привязан к 1С.':'Привязка к 1С снята.');
  res.redirect(303,'/admin/users/'+uid+'#onec-manager');
 }));
}
module.exports={register,panel,setup,resolve,directory,byId,normalize,matches,orderManagers,employeeId};
