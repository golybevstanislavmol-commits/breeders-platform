const { isStaff } = require('../../department');
const { isUrl } = require('../../input');
const iam = require('./iam');
const { grant } = require('./membership');

function stop(status, message) {
  const error = new Error(message);
  error.iamStatus=status;
  throw error;
}
const text = (s,n=200) => typeof s === 'string' && s.trim().length<=n ? s.trim() : '';
const validId = s => /^[1-9]\d{0,9}$/.test(s) && Number(s)<=2147483647;

function fields(kind,b) {
  const d={name:text(b.name,100),city:text(b.city,100),kennel:text(b.kennel,150)};
  if(!d.name || !d.city) stop(422,'Заполните имя и город.');
  if(kind==='owner'){
    Object.assign(d,{species:text(b.species),pet:text(b.pet,100),breed:text(b.breed),age:text(b.age,60)});
    if(!d.kennel || !['cat','dog'].includes(d.species) || !d.breed || !d.age)
      stop(422,'Укажите заводчика или питомник, вид, породу и возраст питомца.');
  } else {
    Object.assign(d,{breeds:text(b.breeds),url:text(b.url,500)});
    if(!d.breeds || !(d.kennel || d.url) || (d.url && !isUrl(d.url)))
      stop(422,'Укажите породы и название питомника или ссылку на его страницу. Если их нет, задайте вопрос менеджеру.');
  }
  return d;
}

async function current(db,uid,kind) {
  return (await db.query(`SELECT m.*,a.id,a.assigned_to,a.reason,a.submitted,a.details,a.target,a.due_at FROM iam_memberships m
    LEFT JOIN iam_applications a USING(user_id,kind) WHERE m.user_id=$1 AND m.kind=$2`,[uid,kind])).rows[0];
}

async function checkedUser(db,actor) {
  const {rows:[user]}=await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[actor.id]);
  if(!user || user.role!=='breeder' || user.desk_guest || user.staff_login || user.is_admin || user.access_epoch!==actor.access_epoch ||
    !(await db.query('SELECT FROM verified_phones WHERE uid=$1 AND phone=$2',[user.id,user.phone])).rowCount)
    stop(403,'Сначала подтвердите телефон для входа.');
  return user;
}
async function submit(db,actor,kind,b,target) {
  if(!iam.kinds.includes(kind)) stop(404,'Заявка не найдена.');
  const {id}=await checkedUser(db,actor);
  await db.query('SELECT FROM iam_memberships WHERE user_id=$1 AND kind=$2 FOR UPDATE',[id,kind]);
  const prev=await current(db,id,kind);
  const duplicate=prev && ['approved','pending'].includes(prev.status);
  const decision=await iam.application({}, {group:kind,duplicate:!!prev});
  if(!duplicate) {
    if(prev && String(prev.revision)!==b.revision) stop(409,'Заявка уже изменилась. Откройте её снова.');
    const details=fields(kind,b);
    const due=deadline(new Date(),await settings(db));
    const answer=text(b.answer,1000);
    const {rows:[m]}=await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
      VALUES($1,$2,'pending','application') ON CONFLICT (user_id,kind) DO UPDATE SET
      status='pending',revision=iam_memberships.revision+1 RETURNING revision`,[id,kind]);
    const {rows:[row]}=await db.query(`INSERT INTO iam_applications(user_id,kind,details,target,due_at)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT (user_id,kind) DO UPDATE SET details=$3,reason=NULL,
        target=COALESCE($4,iam_applications.target),updated=now(),due_at=$5 RETURNING id`,[id,kind,details,iam.safeTarget(target),due]);
    await db.query(`INSERT INTO iam_application_events(application_id,actor,action,revision,data)
      VALUES($1,$2,$3,$4,$5)`,[row.id,id,decision.newApplications?'submit':'amend',m.revision,{details,answer}]);
    await iam.activate(db,id,kind);
  }
  return current(db,id,kind);
}

// Re-read the actor, the current assignee and the decision under locks. Assignment
// to this review never changes who handles the customer's future orders.
const available = `EXISTS(SELECT FROM users u WHERE u.id=a.assigned_to
  AND NOT u.is_admin AND u.role IN ('manager','lead_manager') AND NOT u.desk_guest
  AND NOT EXISTS(SELECT FROM iam_absences x WHERE x.manager_id=u.id AND x.until_at>now()))`;

async function decide(db,actor,appId,b) {
  if(!validId(appId)) stop(404,'Нет заявки.');
  const {rows:[user]}=await db.query(`SELECT u.* FROM users u JOIN iam_applications a ON a.user_id=u.id
    WHERE a.id=$1 FOR UPDATE OF u`,[appId]);
  if(!user) stop(404,'Нет заявки.');
  const {rows:[staff]}=await db.query(`SELECT * FROM users WHERE id=$1 AND NOT EXISTS
    (SELECT FROM iam_absences WHERE manager_id=$1 AND until_at>now()) FOR SHARE`,[actor.id]);
  if(!staff || !isStaff(staff) || staff.access_epoch!==actor.access_epoch || user.id===actor.id) stop(403,'Нет доступа.');
  const {rows:[app]}=await db.query(`SELECT a.*,m.status,m.revision,${available} AS busy
    FROM iam_memberships m JOIN iam_applications a USING(user_id,kind) WHERE a.id=$1 FOR UPDATE OF m,a`,[appId]);
  const action=b.action;
  if(!['take','ask','deny','approve'].includes(action)) stop(422,'Уточните действие.');
  if(action!=='take' && app.assigned_to!==staff.id) stop(403,'Сначала возьмите заявку.');
  if(b.revision!==String(app.revision) || !['pending','clarify'].includes(app.status)) stop(409,'Заявка изменилась.');
  if(action==='take' && app.busy) stop(409,'Заявка уже в работе.');
  if(action!=='take' && app.status!=='pending') stop(409,'Дождитесь ответа участника.');
  const reason=['ask','deny'].includes(action) ? text(b.reason,500) : null;
  if(reason==='') stop(422,'Напишите клиенту вопрос или причину решения.');
  if(action==='approve') {
    if(app.kind==='owner') {
      const breeder=b.breederId;
      if(breeder && (!validId(breeder)||Number(breeder)===user.id)) stop(422,'Проверьте заводчика.');
      await require('./invitation').linkApplication(db,user.id,breeder?Number(breeder):null,app.details);
    }
    await grant(db,user.id,app.kind,'application');
    const msg=user.tg_chat_id ? 'Вы в клубе ЛигаЛап! Цены '+(app.kind==='owner'?'владельца':'заводчика')+' открыты.' : 'ЛигаЛап. Заявка одобрена.';
    await db.query(`INSERT INTO iam_approval_notices(user_id,kind,channel,message)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [user.id,app.kind,user.tg_chat_id?'telegram':'sms',msg+' '+process.env.PUBLIC_URL+'/app/shop']);
  } else {
    const status=action==='ask'?'clarify':action==='deny'?'denied':app.status;
    await db.query(`UPDATE iam_memberships SET status=$3,revision=revision+1 WHERE user_id=$1 AND kind=$2`,[user.id,app.kind,status]);
    await db.query(`UPDATE iam_applications SET assigned_to=$2,reason=CASE WHEN $3 THEN reason ELSE $4 END,
      updated=now() WHERE id=$1`,[app.id,staff.id,action==='take',reason]);
  }
  await db.query(`INSERT INTO iam_application_events(application_id,actor,action,revision,data)
    VALUES($1,$2,$3,$4,$5)`,[app.id,staff.id,action,app.revision+1,{reason,internal:text(b.internal,500)}]);
}

async function queue(db,uid){
  if((await db.query("SELECT FROM iam_absences WHERE manager_id=$1 AND until_at>now()",[uid])).rowCount) return [];
  return (await db.query(`SELECT a.id,a.kind,a.submitted,a.due_at,m.status='pending' AND a.due_at<now() AS overdue,
    m.status,m.revision,a.assigned_to,${available} AS busy,
    CASE WHEN a.assigned_to=$1 THEN a.details END AS details,
    CASE WHEN a.assigned_to=$1 THEN (SELECT data->>'answer' FROM iam_application_events e
      WHERE e.application_id=a.id AND action='amend' ORDER BY revision DESC LIMIT 1) END AS answer
    FROM iam_applications a JOIN iam_memberships m USING(user_id,kind)
    WHERE m.status IN ('pending','clarify')
    ORDER BY a.submitted LIMIT 500`,[uid])).rows;
}

module.exports={fields,text,current,submit,decide,queue,stop};
function policy(input) {
  const {hours,from,to,days}=input;
  if(![hours,from,to].every(x=>typeof x==='string' && /^\d{1,3}$/.test(x)) ||
    +hours<1 || +hours>120 || +from>=+to || +to>24 ||
    typeof days!=='string' || !/^[1-7](,[1-7]){0,6}$/.test(days)) stop(422,'Проверьте дни, часы работы и срок.');
  return {hours,from,to,days};
}

async function settings(db) {
  const {rows:[row]}=await db.query("SELECT value FROM settings WHERE key='iam_review'");
  return row?.value ? policy(JSON.parse(row.value)) : null;
}

// MSK is UTC+03. Work on a shifted UTC clock to avoid the host timezone.
function deadline(start, input) {
  if(!input) return null;
  const {hours,from,to,days}=policy(input);
  const hour=3600000;
  let left=+hours*hour;
  const day=new Date(start.getTime()+3*hour);
  for(let i=0;i<850;i++){
    const open=new Date(day).setUTCHours(+from,0,0,0);
    const close=new Date(day).setUTCHours(+to,0,0,0);
    const now=Math.max(open,day.getTime());
    if(days.split(',').includes(String(day.getUTCDay()||7)) && now<close){
      if(left<=close-now) return new Date(now+left-3*hour);
      left-=close-now;
    }
    day.setUTCHours(24,0,0,0);
  }
  stop(422,'Проверьте расписание.');
}
Object.assign(module.exports,{policy,settings,deadline});
