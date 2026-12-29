'use strict';
const {isStaff,isLead}=require('../../department');
const {hash}=require('../../phones');
const cal=require('./crmCalendar');
const {stop,number,timestamp}=cal;
const clientData=require('./crmClient');

// An application authorises one reviewer, never ownership of the client.
async function review(ctx,{reviewers,orders}){
  return {owners:orders>0 && ctx.assignee?1:0,free:reviewers===0};
}
async function decision(ctx,{decision,reason}) {
  return {accepted:['clarify','deny'].includes(decision) ? !!text(reason,500) : decision==='approve'};
}
async function assign(ctx,{source,assignee,actor}){
  return {canAssign:!assignee && (actor==='admin'||actor==='lead_manager'||(source!=='archive' && actor==='manager'))};
}
async function transfer(ctx,{returned,temporary,owner,lead}){
  return {canEdit:!temporary && !returned && (owner===true||lead===true)};
}
async function notes(ctx,{assigned,lead,temporary}){
  return {showNotes:assigned===true||lead===true||temporary===true};
}
async function worklist(ctx,{failedContact,retry}){
  return {cancelled:false,follow:failedContact===true && !!retry};
}
const text=(value,n=500)=>typeof value==='string' && value.trim() && value.trim().length<=n && !value.includes('\0')?value.trim():'';
const id=v=>numberId(v);
function numberId(v){
  if(!['number','string'].includes(typeof v)||!/^[1-9]\d{0,9}$/.test(v)||Number(v)>2147483647) stop(404,'Запись не найдена.');
  return +v;
}
const one=async(db,q,args)=>(await db.query(q,args)).rows[0];
const elevated=u=>isLead(u)||u.is_admin;
async function lock(db){await db.query('SELECT pg_advisory_xact_lock(518726)');}
async function actor(db,user){
  if(!user || (!isStaff(user)&&!user.is_admin)) stop(403,'Нет доступа.');
  await lock(db);
  const fresh=await one(db,`SELECT * FROM users u WHERE id=$1 AND access_epoch=$2 AND NOT desk_guest
   AND NOT EXISTS(SELECT FROM iam_absences a WHERE a.manager_id=u.id AND a.until_at>now()) FOR SHARE`,[user.id,user.access_epoch]);
  if(!fresh||(!isStaff(fresh)&&!fresh.is_admin))stop(403,'Нет доступа.');
  return fresh;
}

const home={today:'/manager/crm',queue:'/manager/crm/queue',orders:'/manager/crm/orders',
  applications:'/manager/applications',clients:'/manager/crm/clients',repeat:'/manager/crm/repeat'};
async function startPath(db,uid){
  const p=await one(db,'SELECT start_page FROM crm_preferences WHERE manager=$1',[uid]);
  return p && Object.hasOwn(home,p.start_page) ? home[p.start_page]:home.applications;
}
async function preferences(db,u,b){
  if(!Object.hasOwn(home,b.start))stop(422,'Выберите стартовую страницу.');
  const offset=b.minutes===''?null:number(b.minutes,0,1440);
  await db.query(`UPDATE msg_outbox SET status='cancelled'
    WHERE user_id=$1 AND kind='task' AND status='queued'
      AND ($2::int IS NULL OR EXISTS(SELECT FROM crm_preferences WHERE manager=$1 AND minutes IS DISTINCT FROM $2))`,[u.id,offset]);
  await db.query(`INSERT INTO crm_preferences(manager,start_page,minutes) VALUES($1,$2,$3)
    ON CONFLICT(manager) DO UPDATE SET start_page=$2,minutes=$3`,[u.id,b.start,offset]);
}
async function log(db,u,item,action,category,{note,reason,details={}}={}){
  return one(db,`INSERT INTO crm_events(subject,order_id,task_id,actor,action,category,note,reason,details)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[item.subject,item.order_id,item.task_id,u.id,action,category,note,reason,details]);
}
async function absence(db,u,b){
  if(!elevated(u)) stop(403,'Доступно главному менеджеру и администратору.');
  const manager=id(b.employee);
  const person=await one(db,'SELECT * FROM crm_staff WHERE id=$1 AND NOT is_admin',[manager]);
  if(!person||manager===u.id || !text(b.reason))stop(422,'Укажите сотрудника и причину.');
  // Revocation is permanent for cases taken temporarily during another absence.
  for(const table of ['iam_applications','crm_order_work','crm_tasks'])
    await db.query('UPDATE '+table+' SET substitute=NULL,coverage=NULL WHERE substitute=$1',[manager]);
  const until=b.until?timestamp(b.until):null;
  if(until){
    if(until<=new Date())stop(422,'Укажите будущую дату возвращения.');
    await db.query(`INSERT INTO iam_absences(manager_id,until_at) VALUES($1,$2)
       ON CONFLICT(manager_id) DO UPDATE SET until_at=$2,lease=gen_random_uuid()`,[manager,until]);
  } else await db.query('DELETE FROM iam_absences WHERE manager_id=$1',[manager]);
  await log(db,u,{},'absence','profile',{reason:text(b.reason),details:{manager,until}});
}
module.exports={review,decision,assign,transfer,notes,clock:cal.clock,worklist,home,startPath,preferences,absence,actor,lock};
// All selectors and writes below run in the same transaction, after actor().
// Locking only a GUI row is insufficient: the same action may be reached from
// the client, queue and personal list, or from two simultaneous HTTP requests.
const routes={orders:['crm_open_orders','order_id'],tasks:['crm_open_tasks','task_id'],clients:['crm_clients','subject']};
const filters=['orders','talk','tasks','profile','terms'];
async function read(db,u,type,key,claim=false){
  if(!Object.hasOwn(routes,type))stop(404,'Запись не найдена.');
  const [table,col]=routes[type];
  if(type==='clients'){
    if(!/^[uc][1-9]\d{0,9}$/.test(key))stop(404,'Клиент не найден.');
  } else key=id(key);
  if(claim&&type==='clients')stop(403,'Сначала нужен заказ.');
  const item=await one(db,'SELECT * FROM '+table+' WHERE '+col+'=$1',[key]);
  if(!item)stop(404,'Дело уже закрыто или отсутствует.');
  const owner=u.id===item.manager && !item.lease;
  const temporary=!!item.lease && u.id===item.worker;
  const lead=elevated(u);
  if(!claim && !(await notes({},{assigned:owner,temporary,lead})).showNotes)stop(403,'Доступно только исполнителю дела.');
  if(type==='clients')item.revision=(await one(db,'SELECT max(id) AS revision FROM crm_events WHERE subject=$1',[item.subject])).revision;
  if(type==='tasks'&&item.order_id&&!claim)item.pendingProposal=!!await one(db,
    `SELECT FROM ord_attempts a JOIN orders o ON o.id=a.base_id WHERE a.proposal_task=$1
      AND a.base_id=$2 AND a.sent_at IS NOT NULL AND a.decision IS NULL AND o.status='new'`,
    [item.task_id,item.order_id]);
  const version=hash(['crm',type,key,u.id,u.access_epoch,item.assignment,item.revision,item.lease,item.worker].join(':'));
  return {...item,temporary,lead,isOwner:owner,version};
}
async function available(db,target){
  const staff=await one(db,'SELECT * FROM crm_staff WHERE id=$1 AND lease IS NULL',[id(target)]);
  if(!staff) stop(422,'Выберите доступного сотрудника.');
  return staff.id;
}
async function setOwner(db,u,item,target,reason){
  const to=await available(db,target);
  if(!reason || to===item.manager)stop(422,'Нужна причина и новый ответственный.');
  await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,actor,owner_change,due)
    SELECT $1,$2,coalesce(a.result,'owner'),coalesce(a.note,'Назначение ответственного'),$4,true,a.due
      FROM (SELECT 1) seed LEFT JOIN analytics_actions a ON a.id=$3`,[item.subject,to,item.assignment,u.id]);
  await db.query(`UPDATE crm_tasks SET coverage=NULL,substitute=NULL WHERE subject=$1 AND done_at IS NULL`,[item.subject]);
  if(item.uid)await db.query(`UPDATE crm_order_work SET coverage=NULL,substitute=NULL
    WHERE order_id IN (SELECT id FROM orders WHERE user_id=$1 AND status NOT IN ('cancelled','delivered'))`,[item.uid]);
  await log(db,u,item,item.manager?'transfer':'assign','profile',{reason,details:{from:item.manager,to}});
}
async function take(db,u,item){
  if(item.worker)stop(409,'У дела уже есть исполнитель. '+(item.owner||''));
  if(item.lease){
    const table=item.task_id?'crm_tasks':'crm_order_work', col=item.task_id?'id':'order_id';
    await db.query('UPDATE '+table+' SET coverage=$1,substitute=$2,revision=revision+1 WHERE '+col+'=$3',
      [item.lease,u.id,item.task_id||item.order_id]);
    await log(db,u,item,'substitute','profile',{details:{for:item.manager}});
  } else {
    const source=item.archive || item.needs_lead ? 'archive':'new';
    const rights=await assign({},{source,assignee:item.manager,actor:u.is_admin?'admin':u.role});
    if(!rights.canAssign || item.task_id)stop(403,'Для назначения нужен главный менеджер.');
    await setOwner(db,u,item,item.target||u.id,source==='archive'?'Назначение архивного клиента':'Первый заказ клиента');
  }
  if(!item.task_id && !item.target) await db.query(`UPDATE crm_order_work SET taken_by=coalesce(taken_by,$1),taken_at=coalesce(taken_at,now()) WHERE order_id=$2`,[u.id,item.order_id]);
}
const groups=Object.freeze({phone:'Звонок',chat:'Чат',email:'Почта',personal:'Лично'});
async function handle(db,u,type,key,b){
  const {action}=b;
  // The administrator's legacy form writes analytics_actions under the same lock.
  if(['block','unblock','contact','assign','claim','transfer','profile'].includes(action))
    await db.query('SELECT pg_advisory_xact_lock(915341)');
  // Payment checks can revise an open task without taking the CRM advisory lock.
  if(type==='tasks')await db.query('SELECT id FROM crm_tasks WHERE id=$1 FOR UPDATE',[id(key)]);
  const item=await read(db,u,type,key,action==='claim');
  if(action==='claim'){
    if(b.target&&(!elevated(u)||item.lease))stop(403,'Назначает главный менеджер.');
    return take(db,u,{...item,target:b.target});
  }
  if(b.version!==item.version)stop(409,'Дело обновилось. Откройте его снова.');
  const note=text(b.note,1000),reason=text(b.reason),result=text(b.result);
  const details={};
  const canTransfer=(await transfer({},{owner:item.isOwner,lead:item.lead,temporary:item.temporary})).canEdit;
  if(action==='transfer'){
    if(!canTransfer||!item.manager)stop(403,'Нет права на постоянную передачу.');
    return setOwner(db,u,item,b.target,reason);
  }
  if(action==='assign'&&type==='clients'){
    if(!elevated(u)||item.manager||!item.archive)stop(403,'Нет права назначить клиента.');
    return setOwner(db,u,item,b.target,reason);
  }
  if(!item.manager)stop(403,'Сначала назначьте сотрудника.');
  if(action==='profile'||action==='block'||action==='unblock'){
    if(type!=='clients'||item.temporary||!(item.lead||item.isOwner))stop(403,'Недоступно для подмены.');
    if(action==='profile'){
      const fields=await clientData.edit(db,item,b);
      return log(db,u,item,action,'profile',{details:{fields}});
    }
    await clientData.block(db,u,item,action==='block',reason);
    return log(db,u,item,action,'profile',{reason});
  }
  // Increment on every accepted form, including contacts. Invalid requests roll
  // back the transaction. A new form on another object has an independent key.
  if(type==='orders') await db.query('UPDATE crm_order_work SET revision=revision+1 WHERE order_id=$1',[item.order_id]);
  if(type==='tasks') await db.query('UPDATE crm_tasks SET revision=revision+1 WHERE id=$1',[item.task_id]);
  if(action==='correct'){
    if(!item.lead)stop(403,'Исправление проверяет главный менеджер.');
    const before=await one(db,`SELECT id,note FROM crm_events WHERE id=$1 AND subject=$2 AND
      order_id IS NOT DISTINCT FROM $3 AND task_id IS NOT DISTINCT FROM $4`,[id(b.event),item.subject,item.order_id,item.task_id]);
    if(!before||!reason||!note)stop(422,'Нужны исходная запись, исправление и причина.');
    return log(db,u,item,'correct','talk',{note,reason,details:{event:before.id,before:before.note}});
  }
  if(action==='start' && type==='orders'){
    if(item.taken_at)stop(409,'Заказ уже в работе.');
    await db.query('UPDATE crm_order_work SET taken_by=$1,taken_at=now() WHERE order_id=$2',[u.id,item.order_id]);
    return log(db,u,item,'start','orders');
  }
  if(action==='done'||action==='reschedule'){
    if(type!=='tasks')stop(422,'Выберите поручение.');
    if(action==='done'){
      if(item.pendingProposal)stop(409,'Сначала рассмотрите изменения покупателя в заказе.');
      if(!result)stop(422,'Укажите результат.');
      await db.query('UPDATE crm_tasks SET done_by=$1,done_at=now() WHERE id=$2',[u.id,item.task_id]);
      details.result=result;
    } else {
      const due=timestamp(b.due);
      if(!reason||due<=new Date())stop(422,'Для переноса нужны причина и будущая дата.');
      await db.query('UPDATE crm_tasks SET due_at=$1 WHERE id=$2',[due,item.task_id]);
      Object.assign(details,{before:item.due_at,due});
    }
    await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE status='queued' AND kind='task'
      AND attrs->>'task_id'=$1`,[String(item.task_id)]);
    return log(db,u,item,action,'tasks',{note:item.title,reason,details});
  }
  if(action!=='contact'&&action!=='task'&&action!=='agreement'&&action!=='review')
    stop(422,'Действие не поддерживается.');
  if(!note)stop(422,'Опишите вопрос или договорённость.');
  if(action==='agreement'&&type!=='clients')stop(403,'Договорённости меняются из карточки клиента.');
  if(action==='contact'){
    if(item.stopped&&b.due&&!item.order_id)stop(403,'Действует запрет на инициативный контакт.');
    if(!Object.hasOwn(groups,b.channel)||!result)stop(422,'Укажите канал и результат разговора.');
    if(b.failed==='1' && !(await worklist({},{failedContact:true,retry:b.due})).follow)
      stop(422,'Для неудачной попытки назначьте следующий контакт.');
    if(b.outcome){
      const outcomes=require('../../analyticsViews').outcomes;
      if(!Object.hasOwn(outcomes,b.outcome)||['stop','assigned'].includes(b.outcome))
        stop(422,'Для запрета на связь используйте отдельную кнопку в карточке клиента.');
      details.outcome=b.outcome;
    }
    Object.assign(details,{channel:groups[b.channel],result});
  }
  if(action==='review'&&type!=='orders')stop(422,'Откройте заказ.');
  if(type==='orders' && ['contact','review'].includes(action)){
    await db.query(`UPDATE crm_order_work SET response_at=coalesce(response_at,now()),taken_at=coalesce(taken_at,now()),
       taken_by=coalesce(taken_by,$1) WHERE order_id=$2`,[u.id,item.order_id]);
  }
  if(action==='task'||(action==='contact'&&b.due)){
    const due=timestamp(b.due);
    if(+due<=Date.now())stop(422,'Укажите будущий срок.');
    const title=action==='contact'?(text(b.title,200)||'Связаться с клиентом'):note;
    const {id:task}=await one(db,`INSERT INTO crm_tasks(subject,order_id,creator,title,due_at,substitute,coverage,callback)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[item.subject,item.order_id,u.id,title,due,item.temporary?u.id:null,item.temporary?item.lease:null,action==='contact']);
    Object.assign(details,{task,due});
    await log(db,u,{...item,task_id:task},'scheduled','tasks',{note:title,details:{due,source:action==='contact'?note:null}});
  }
  const event=await log(db,u,item,action,{contact:'talk',task:'tasks',agreement:'terms',review:'orders'}[action],{note,details});
  // Only an explicit outcome counts in the old sales report. A free-text note is not proof of a call.
  if(details.outcome&&!item.stopped&&!item.temporary){
    await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,actor,crm_event_id,due)
      SELECT $1,$2,$3,$4,$5,$6,min((due_at AT TIME ZONE 'Europe/Moscow')::date)
         FROM crm_tasks WHERE subject=$1 AND done_at IS NULL AND (legacy_action IS NOT NULL OR callback)`,
      [item.subject,item.manager,details.outcome,note,u.id,event.id]);
  }
}

const pageSize=100;
const pageNumber=value=>typeof value==='string'&&/^[1-9]\d{0,7}$/.test(value)?Number(value):1;
async function details(db,u,type,key,filter,requested){
  let profile;
  if(type==='clients'){
    if(!/^[uc][1-9]\d{0,9}$/.test(key))stop(404,'Клиент не найден.');
    [profile]=await directory(db,u,'',key);
    if(!profile)stop(404,'Клиент не найден.');
    if(!profile.permitted)stop(403,'Клиент ещё не назначен.');
    if(!elevated(u)&&profile.manager!==u.id)return {item:profile,directoryOnly:true};
  }
  const item=await read(db,u,type,key);
  if(profile){
    item.kennels=profile.kennels;
    if(item.manager){
      item.profile=await clientData.profile(db,item);
      item.staffStop=(await one(db,'SELECT result FROM analytics_actions WHERE id=$1',[item.assignment]))?.result==='stop';
      item.canResume=item.staffStop&&u.is_admin;
    }
  }
  if(type==='tasks'&&item.order_id)item.openOrder=!!await one(db,
    `SELECT FROM crm_open_orders w JOIN orders o ON o.id=w.order_id
      WHERE w.order_id=$1 AND w.subject=$2 AND (w.worker=$3 OR $4) AND o.details->>'version'='2'
      UNION ALL SELECT FROM pay_case_tasks WHERE task_id=$5 AND NOT $6::boolean`,
    [item.order_id,item.subject,u.id,item.lead,item.task_id,item.temporary]);
  const selected=filters.includes(filter)?filter:null;
  const page=pageNumber(requested);
  const rows=await require('./crmHistory')(db,item,selected,page,pageSize);
  const names=(await db.query('SELECT id,name FROM crm_staff WHERE lease IS NULL ORDER BY name,id')).rows;
  const order=type==='orders' ? await one(db,`SELECT o.id,o.total,o.items,o.address,o.details->>'version' AS version,b.name AS author,g.name AS manager_1c,
      w.name AS performer FROM orders o LEFT JOIN users b ON b.id=o.created_by LEFT JOIN users g ON g.id=o.onec_manager_id
      LEFT JOIN users w ON w.id=$2 WHERE o.id=$1`,[item.order_id,item.worker]):null;
  const agreement=!item.temporary && (await one(db,`SELECT note FROM crm_events WHERE
    subject=$1 AND action='agreement' ORDER BY id DESC LIMIT 1`,[item.subject]))?.note;
  const orders=type==='clients'?(await db.query('SELECT order_id FROM crm_open_orders WHERE subject=$1 ORDER BY order_id DESC',[key])).rows:[];
  return {item,order,rows,names,agreement,orders,
    history:{page,count:Math.ceil((rows[0]?.total||0)/pageSize),filter:selected}};
}
// The directory is readable across teams. Do not use its results for mutation,
// opening an order, the activity stream, or the repeat-purchase workflow.
async function directory(db,u,value,subject=null,page=1){
  const {fold,kennels}=require('../clientLabels');
  const {alternateBuyer}=require('../../department');
  const digits=/^[+\d()\s-]+$/.test(value)?value.replace(/\D/g,''):'';
  const candidate=fold("regexp_replace(title,'[[:space:]]+',' ','g')");
  const needle=fold('$3::text');
  const alternate=/^(?:7|8)?\d{10}$/.test(digits)?
    `OR (NOT c.stopped AND (c.manager=$1 OR $2) AND c.subject IN (WITH latest AS (
      SELECT DISTINCT ON(subject) subject,manager,result FROM analytics_actions ORDER BY subject,id DESC)
      ${alternateBuyer('$4::text')}))`:'';
  const {rows}=await db.query(`SELECT c.subject,c.uid,c.name,c.owner,c.city,c.archive,c.manager,c.stopped,
    (c.manager=$1 OR $2 OR (c.manager IS NULL AND NOT c.archive AND NOT c.needs_lead))
       AND EXISTS(SELECT FROM iam_memberships m WHERE m.user_id=c.uid AND m.status='approved') AS can_create,
    CASE WHEN c.manager IS NOT NULL OR $2 THEN c.phone ELSE '••• '||right(c.phone,4) END AS phone,
    (c.manager IS NOT NULL OR $2) AS permitted, labels.names,count(*) OVER()::int AS total
    FROM crm_clients c
    LEFT JOIN users account ON account.id=c.uid
    LEFT JOIN archive_contacts archive ON archive.id=CASE WHEN left(c.subject,1)='c' THEN substr(c.subject,2)::int END
    CROSS JOIN LATERAL (
      SELECT array_agg(title ORDER BY priority,title) AS names,
        bool_or(position(${needle} IN ${candidate})>0) AS found
      FROM (
        SELECT k.title,1 AS priority FROM kennel_sites k WHERE k.user_id=c.uid
        UNION ALL SELECT unnest(string_to_array(account.kennel,';')),2
        UNION ALL SELECT unnest(string_to_array(archive.kennel,';')),3
        UNION ALL SELECT unnest(string_to_array(a.details->>'kennel',';')),4
          FROM iam_applications a JOIN iam_memberships m USING(user_id,kind)
          WHERE a.user_id=c.uid AND a.kind='breeder' AND m.status='approved'
            AND nullif(trim(account.kennel),'') IS NULL AND nullif(trim(archive.kennel),'') IS NULL
            AND NOT EXISTS(SELECT FROM kennel_sites k WHERE k.user_id=c.uid)
      ) titles WHERE nullif(trim(title),'') IS NOT NULL
    ) labels
    WHERE account.home_closed_at IS NULL AND
    CASE WHEN $5::text IS NOT NULL THEN c.subject=$5
         WHEN $3='' THEN c.manager=$1 OR $2
         ELSE labels.found OR position(${needle} IN ${fold('c.name')})>0
           OR (c.manager=$1 OR $2) AND position(${needle} IN ${fold("concat_ws(' ',c.owner,c.city)")})>0
           OR (length($4::text)>=3 AND position($4 IN c.phone)>0) ${alternate} END
    ORDER BY c.name,c.subject LIMIT $6 OFFSET $7`,[u.id,elevated(u),value,digits,subject,pageSize,(page-1)*pageSize]);
  return rows.map(({names,...r})=>({...r,kennels:kennels(names||[])}));
}
async function search(db,u,q,requested){
  const query=text(q,100).replace(/\s+/gu,' ');
  const page=pageNumber(requested);
  const rows=await directory(db,u,query,null,page);
  // The previous last page can become empty after an assignment or closure.
  if(page>1&&!rows.length)return search(db,u,query);
  return {rows,query,page,total:rows[0]?.total||0,pageSize};
}
async function list(db,u,tab,query) {
  await cal.sync(db);
  const lead=elevated(u),args=[u.id,lead,tab==='queue'];
  const search=tab==='orders'?require('./crmOrderSearch').build(query,4):null;
  const orders=(await db.query(`SELECT c.order_id,c.manager,c.archive,c.owner,c.worker,c.city,c.deadline,c.created_at,
      response_at IS NULL AND deadline<now() AS overdue,needs_lead,taken_at
    FROM crm_open_orders c ${search?"JOIN orders o ON o.id=c.order_id LEFT JOIN ut_state s ON s.order_id=o.id AND s.revision=o.edit_revision":''}
    WHERE ($3 AND c.worker IS NULL OR NOT $3 AND (c.worker=$1 OR $2))
      AND (c.manager IS NOT NULL OR $2 OR (NOT c.archive AND NOT c.needs_lead)) ${search?.where||''}
    ORDER BY c.deadline NULLS LAST,c.order_id ${search?.limit||''}`,[...args,...search?.args||[]])).rows;
  search?.attach(orders);
  const tasks=(await db.query(`SELECT task_id,order_id,worker,due_at,due_at<now() AS overdue,
      CASE WHEN worker=$1 OR $2 THEN title END AS title FROM crm_open_tasks
      WHERE ($3 AND worker IS NULL AND lease IS NOT NULL OR NOT $3 AND (worker=$1 OR $2))
      ORDER BY due_at,task_id`,args)).rows;
  const applications=(await db.query(`SELECT a.id,m.status,a.follow_at,
      CASE WHEN m.status='clarify' THEN a.follow_at ELSE least(a.due_at,a.decision_at) END AS due_at,
      m.status='pending' AND (a.due_at<now() OR a.decision_at<now()) AS overdue
    FROM iam_applications a JOIN crm_reviewers r ON r.id=a.id JOIN iam_memberships m ON m.user_id=a.user_id AND m.kind=a.kind
    WHERE m.status IN ('pending','clarify') AND ($3 AND r.worker IS NULL OR NOT $3 AND (r.worker=$1 OR $2))
      ORDER BY due_at`,args)).rows;
  const staff=lead?(await db.query('SELECT id,name,until_at FROM crm_staff WHERE NOT is_admin ORDER BY name,id')).rows:[];
  const preference=await one(db,'SELECT * FROM crm_preferences WHERE manager=$1',[u.id]);
  const contacts=(await db.query(`SELECT a.id,a.follow_at,m.revision, u.name,u.phone, a.reason FROM crm_reviewers r
    JOIN iam_applications a USING(id) JOIN iam_memberships m USING(user_id,kind)
    JOIN users u ON u.id=a.user_id JOIN crm_notices n ON n.item=a.id AND n.source='application' AND n.revision=m.revision
    WHERE r.worker=$1 AND m.status='denied' AND n.channel='staff' AND NOT EXISTS(
      SELECT FROM crm_notice_contacts d WHERE d.item=n.item AND d.revision=n.revision)`,[u.id])).rows;
  const telegram=tab==='today'&&await require('./crmReminders').dashboard(db,u.id,tasks);
  return {orders,tasks,applications,staff,preference,lead,contacts,telegram};

}
Object.assign(module.exports,{elevated,read,details,search,list,handle,groups,filters});
