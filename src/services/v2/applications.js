const { isStaff } = require('../../department');
const { isUrl } = require('../../input');
const iam = require('./iam');
const { grant } = require('./membership');

const crm=require('./crm');
const {deadline,policy,settings,timestamp,remaining,minute,stop}=require('./crmCalendar');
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
  return (await db.query(`SELECT m.*,a.id,a.assigned_to,a.reason,a.submitted,a.details,a.target,a.due_at,a.remaining_ms,a.schedule FROM iam_memberships m
    LEFT JOIN iam_applications a USING(user_id,kind) WHERE m.user_id=$1 AND m.kind=$2`,[uid,kind])).rows[0];
}

async function checkedUser(db,actor) {
  const {rows:[user]}=await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[actor.id]);
  if(!user || user.home_closed_at || user.role!=='breeder' || user.desk_guest || user.staff_login || user.is_admin || user.access_epoch!==actor.access_epoch ||
    !(await db.query('SELECT FROM verified_phones WHERE uid=$1 AND phone=$2',[user.id,user.phone])).rowCount)
    stop(403,'Сначала подтвердите телефон для входа.');
  return user;
}
async function submit(db,actor,kind,b,target) {
  if(!iam.kinds.includes(kind)) stop(404,'Заявка не найдена.');
  await crm.lock(db);
  const {id}=await checkedUser(db,actor);
  await db.query('SELECT FROM iam_memberships WHERE user_id=$1 AND kind=$2 FOR UPDATE',[id,kind]);
  const prev=await current(db,id,kind);
  const duplicate=prev && ['approved','pending'].includes(prev.status);
  const decision=await iam.application({}, {group:kind,duplicate:!!prev});
  if(!duplicate) {
    if(prev && String(prev.revision)!==b.revision) stop(409,'Заявка уже изменилась. Откройте её снова.');
    const details=fields(kind,b);
    const resuming=prev?.status==='clarify';
    const schedule=resuming && prev.schedule || await settings(db);
    const left=resuming && prev.remaining_ms!=null ? +prev.remaining_ms : schedule.decision*minute;
    const now=new Date();
    const due=deadline(now,schedule,Math.min(left,schedule.review*minute));
    const decisionAt=deadline(now,schedule,left);
    const answer=text(b.answer,1000);
    const {rows:[m]}=await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
      VALUES($1,$2,'pending','application') ON CONFLICT (user_id,kind) DO UPDATE SET
      status='pending',revision=iam_memberships.revision+1 RETURNING revision`,[id,kind]);
    const {rows:[row]}=await db.query(`INSERT INTO iam_applications(user_id,kind,details,target,due_at,decision_at,schedule)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (user_id,kind) DO UPDATE SET details=$3,reason=NULL,
        target=COALESCE($4,iam_applications.target),updated=now(),due_at=$5,decision_at=$6,schedule=$7,
        follow_at=NULL,remaining_ms=NULL,response_at=NULL RETURNING id`,[id,kind,details,iam.safeTarget(target),due,decisionAt,schedule]);
    await db.query(`INSERT INTO iam_application_events(application_id,actor,action,revision,data)
      VALUES($1,$2,$3,$4,$5)`,[row.id,id,decision.newApplications?'submit':'amend',m.revision,{details,answer}]);
    await iam.activate(db,id,kind);
  }
  return current(db,id,kind);
}

// Pending members may connect the simulator for the current application,
// without access to orders or to the approved customer's notification inbox.
async function connectTelegram(db,actor,kind,b){
  await crm.lock(db);
  const user=await checkedUser(db,actor);
  const {rows:[row]}=await db.query(`SELECT a.id,m.revision,v.epoch
    FROM iam_applications a JOIN iam_memberships m USING(user_id,kind)
    JOIN iam_active v USING(user_id,kind)
    WHERE a.user_id=$1 AND a.kind=$2 AND m.status IN ('pending','clarify') FOR SHARE OF a,m,v`,[user.id,kind]);
  if(!row||String(row.id)!==b.application||String(row.revision)!==b.revision||String(row.epoch)!==b.epoch)
    stop(409,'Заявка уже изменилась. Откройте её снова.');
  await require('./noticeCenter').connectTg(db,user.id);
}

// Re-read the actor, the current assignee and the decision under locks. Assignment
// to this review never changes who handles the customer's future orders.
async function decide(db,actor,appId,b) {
  await crm.lock(db);
  if(!validId(appId)) stop(404,'Нет заявки.');
  const {rows:[user]}=await db.query(`SELECT u.* FROM users u JOIN iam_applications a ON a.user_id=u.id
    WHERE a.id=$1 FOR UPDATE OF u`,[appId]);
  if(!user) stop(404,'Нет заявки.');
  if(user.home_closed_at||user.desk_guest||user.is_admin||user.role!=='breeder')stop(409,'Заявка недоступна.');
  const {rows:[staff]}=await db.query(`SELECT * FROM users WHERE id=$1 AND NOT EXISTS
    (SELECT FROM iam_absences WHERE manager_id=$1 AND until_at>now()) FOR SHARE`,[actor.id]);
  if(!staff || !isStaff(staff) || staff.access_epoch!==actor.access_epoch || user.id===actor.id) stop(403,'Нет доступа.');
  const {rows:[app]}=await db.query(`SELECT a.*,m.status,m.revision,r.worker,r.lease,r.permanent,s.name AS worker_name
    FROM iam_memberships m JOIN iam_applications a USING(user_id,kind) JOIN crm_reviewers r ON r.id=a.id LEFT JOIN crm_staff s ON s.id=r.worker WHERE a.id=$1 FOR UPDATE OF m,a`,[appId]);
  const action=b.action;
  if(!['take','ask','deny','approve'].includes(action)) stop(422,'Уточните действие.');
  if(action!=='take' && app.worker!==staff.id) stop(403,'Сначала возьмите заявку.');
  const rights=await crm.review({},{reviewers:app.worker?1:0,orders:0});
  if(action==='take' && !rights.free) stop(409,'Заявку уже проверяет '+app.worker_name+'.');
  if(b.revision!==String(app.revision) || !['pending','clarify'].includes(app.status)) stop(409,'Заявка изменилась.');
  if(action!=='take' && app.status!=='pending') stop(409,'Дождитесь ответа участника.');
  const reason=['ask','deny'].includes(action) ? text(b.reason,500) : null;
  const next=action==='ask'&&b.follow?timestamp(b.follow):null;
  if(next && next<=new Date())stop(422,'Укажите будущую дату контакта.');
  if(action!=='take' && !(await crm.decision({},{decision:action==='ask'?'clarify':action,reason})).accepted) stop(422,'Напишите клиенту вопрос или причину решения.');
  const delivery=require('./msg');
  const telegram=action!=='take'&&delivery.destinations(await delivery.channels(db,user.id),'application').telegram;
  let channel=null;
  if(action==='approve') {
    if(!(await db.query('SELECT FROM verified_phones WHERE uid=$1 AND phone=$2',[user.id,user.phone])).rowCount) stop(409,'Сначала подтвердите номер.');
    channel=telegram?'telegram':'sms';
    if(app.kind==='owner') {
      const breeder=b.breederId;
      if(breeder && (!validId(breeder)||Number(breeder)===user.id)) stop(422,'Проверьте заводчика.');
      await require('./invitation').linkApplication(db,user.id,breeder?Number(breeder):null,app.details);
    }
    await grant(db,user.id,app.kind,'application');
    await db.query('UPDATE iam_applications SET response_at=now(),decision_at=NULL,follow_at=NULL WHERE id=$1',[app.id]);
    const msg=telegram ? 'Вы в клубе ЛигаЛап! Цены '+(app.kind==='owner'?'владельца':'заводчика')+' открыты.' : 'ЛигаЛап. Заявка одобрена.';
    await db.query(`INSERT INTO iam_approval_notices(user_id,kind,channel,message)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [user.id,app.kind,channel,msg+' '+process.env.PUBLIC_URL+'/app/shop']);
  } else {
    const status=action==='ask'?'clarify':action==='deny'?'denied':app.status;
    await db.query(`UPDATE iam_memberships SET status=$3,revision=revision+1 WHERE user_id=$1 AND kind=$2`,[user.id,app.kind,status]);
    if(action==='take'){
      await db.query(`UPDATE iam_applications SET assigned_to=$2,substitute=$3,coverage=$4,updated=now() WHERE id=$1`,
        [app.id,app.lease?app.permanent:staff.id,app.lease?staff.id:null,app.lease]);
    } else {
      const now=new Date();
      const schedule=app.schedule||await settings(db);
      const left=app.decision_at?remaining(now,app.decision_at,schedule):schedule.decision*minute;
      await db.query(`UPDATE iam_applications SET reason=$2,updated=now(),follow_at=$3,
        response_at=now(),due_at=NULL,decision_at=NULL,remaining_ms=$4 WHERE id=$1`,
        [app.id,reason,next,action==='ask'?left:null]);
      // No unverified fallback email. MSG can populate verified contacts later.
      channel=telegram?'telegram':'staff';
      await db.query(`INSERT INTO crm_notices(source,item,revision,channel,event,message)
        VALUES('application',$1,$2,$3,$4,'ЛигаЛап. Откройте заявку в кабинете.') ON CONFLICT DO NOTHING`,
        [app.id,app.revision+1,channel,action]);
    }
  }
  await db.query(`INSERT INTO iam_application_events(application_id,actor,action,revision,data)
    VALUES($1,$2,$3,$4,$5)`,[app.id,staff.id,action,app.revision+1,{reason,internal:text(b.internal,500),next,channel}]);
  return channel;
}


async function contacted(db,actor,appId,revision){
  await crm.actor(db,actor);
  if(!validId(appId)||!validId(revision))stop(404,'Нет заявки.');
  const {rows:[r]}=await db.query('SELECT worker FROM crm_reviewers WHERE id=$1',[appId]);
  if(!r||r.worker!==actor.id)stop(403,'Нет доступа.');
  const result=await db.query(`INSERT INTO crm_notice_contacts(item,revision,actor)
    SELECT a.id,m.revision,$3 FROM iam_applications a JOIN iam_memberships m USING(user_id,kind)
    JOIN crm_notices n ON n.source='application' AND n.item=a.id AND n.revision=m.revision
    WHERE a.id=$1 AND m.revision=$2 AND m.status='denied' AND n.channel='staff' ON CONFLICT DO NOTHING`,[appId,revision,actor.id]);
  if(!result.rowCount)stop(409,'Дело уже закрыто или обновилось.');
}
async function queue(db,uid){
  if((await db.query("SELECT FROM iam_absences WHERE manager_id=$1 AND until_at>now()",[uid])).rowCount) return [];
  return (await db.query(`SELECT a.id,a.kind,a.submitted,a.updated,a.due_at,a.follow_at,a.decision_at,
    m.status='pending' AND (a.due_at<now() OR a.decision_at<now()) AS overdue,
    m.status,m.revision,r.worker AS assigned_to,r.worker IS NOT NULL AS busy,s.name AS reviewer,
    a.details->>'city' AS city,
    CASE WHEN r.worker=$1 THEN a.details END AS details,
    CASE WHEN r.worker=$1 THEN v.phone END AS phone,
    CASE WHEN r.worker=$1 THEN EXISTS(SELECT FROM archive_contacts c WHERE c.phone=u.phone) END AS archive,
    CASE WHEN r.worker=$1 THEN (SELECT jsonb_agg(jsonb_build_object('action',e.action,'data',e.data,
      'author',author.name,'at',e.created) ORDER BY e.revision)
      FROM iam_application_events e JOIN users author ON author.id=e.actor WHERE e.application_id=a.id) END AS history
    FROM iam_applications a JOIN iam_memberships m USING(user_id,kind) JOIN crm_reviewers r ON r.id=a.id
      LEFT JOIN crm_staff s ON s.id=r.worker JOIN users u ON u.id=a.user_id
      LEFT JOIN verified_phones v ON v.uid=u.id AND v.phone=u.phone
    WHERE m.status IN ('pending','clarify') AND u.home_closed_at IS NULL AND u.role='breeder' AND NOT u.desk_guest AND NOT u.is_admin
    ORDER BY (m.status='pending' AND EXISTS(SELECT FROM iam_application_events e
      WHERE e.application_id=a.id AND e.action='amend')) DESC,a.due_at NULLS LAST,a.submitted`,[uid])).rows;
}
module.exports={connectTelegram,contacted,fields,text,current,submit,decide,queue,stop,policy,deadline,settings};
