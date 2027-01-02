'use strict';
import type { Row, Fields, Db, Connect, Session, Store, Handler } from './serverTypes.cts';

// Same work calendar and transaction lock as the CRM. The imported staff,
// customer and order tables belong to a read-only snapshot.
const cal=require('../src/services/v2/crmCalendar');
const {lock}=require('../src/services/v2/crm');
const {transaction}: import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {normalize}: typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const {orderScope}=require('./liveAccess.cts');
const roles: typeof import('./roles.mts')=require('./roles.mts');
const {reactScreen,frame,staffTasks,time,phoneMask}=require('./view.cts').helpers;
const one=async(db: Db,sql: string,params: unknown[])=>(await db.query(sql,params)).rows[0];
function check(ok: unknown,text: string,status=422): asserts ok {if(!ok)cal.stop(status,text)}
const changed='Задача уже изменилась. Откройте список заново.';
const denied='Нет доступа к этой задаче.';
const lead=(who: Row)=>who.role==='admin'||who.role==='lead';
const workday=cal.policy();
const contactDeadline=(start: Date)=>cal.deadline(start,workday,120*cal.minute);
const moscowDate=(at: Date)=>new Date(+at+180*cal.minute).toISOString().slice(0,10);
const activeCoverage=(a='a',at='now()')=>`${a}.ended_at IS NULL AND ${a}.starts_at<=${at} AND ${a}.until_at>${at}`;
const eligible=`u.staff_epoch IS NOT NULL AND NOT u.is_admin AND NOT u.desk_guest AND u.role IN ('manager','lead_manager')`;
const results: Row={
  consulted:'Проконсультировали',
  ordered:'Оформлен первый заказ',
  later:'Связаться позже',
  missed:'Не дозвонился',
  refused:'Клиент отказался'
};
async function install(db: Db){
  await db.query(`CREATE TABLE IF NOT EXISTS v2.client_assignments(
      subject text PRIMARY KEY, manager integer NOT NULL, actor integer NOT NULL,
      assigned_at timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE TABLE IF NOT EXISTS v2.staff_absences(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      manager integer NOT NULL, substitute integer NOT NULL CHECK(manager<>substitute),
      starts_at timestamptz NOT NULL, until_at timestamptz NOT NULL CHECK(until_at>starts_at),
      actor integer NOT NULL, ended_at timestamptz, ended_by integer);
    CREATE INDEX IF NOT EXISTS staff_absences_active ON v2.staff_absences(manager,until_at) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS v2.staff_contact_numbers(
      manager integer PRIMARY KEY, phone text NOT NULL CHECK(phone ~ '^[+]7[0-9]{10}$'));
    CREATE TABLE IF NOT EXISTS v2.first_contacts(
      application_id uuid PRIMARY KEY, subject text NOT NULL,
      created_at timestamptz NOT NULL, due_at timestamptz NOT NULL, revision integer NOT NULL DEFAULT 0,
      first_attempt_at timestamptz, reached_at timestamptz, missed integer NOT NULL DEFAULT 0,
      last_missed date, result text, done_at timestamptz, order_id integer);
    CREATE UNIQUE INDEX IF NOT EXISTS first_contact_open ON v2.first_contacts(subject) WHERE done_at IS NULL;
    CREATE TABLE IF NOT EXISTS v2.contact_events(
      application_id uuid NOT NULL REFERENCES v2.first_contacts(application_id),
      revision integer NOT NULL, actor integer NOT NULL, action text NOT NULL, note text NOT NULL,
      created_at timestamptz NOT NULL, PRIMARY KEY(application_id,revision));`);
}

// Called in the decision transaction, never on a manual order or a form save.
async function activated(db: Db,{subject,manager,actor,applicationId}: { subject: string; manager: number; actor: number; applicationId: string }){
  await lock(db);
  const row=await one(db,`SELECT coalesce(decided_at,clock_timestamp()) AS at FROM v2.client_applications
    WHERE id=$1 AND status='approved' AND subject=$2 AND manager=$3`,[applicationId,subject,manager]);
  check(row,changed,409);
  const at=new Date(row.at);
  const {rowCount}=await db.query(`INSERT INTO v2.first_contacts(application_id,subject,created_at,due_at)
    VALUES($1,$2,$3,$4) ON CONFLICT (application_id) DO NOTHING`,[applicationId,subject,at,contactDeadline(at)]);
  if(rowCount)await db.query(`INSERT INTO v2.client_assignments(subject,manager,actor,assigned_at) VALUES($1,$2,$3,$4)
    ON CONFLICT(subject) DO UPDATE SET manager=excluded.manager,actor=excluded.actor,assigned_at=excluded.assigned_at`,
    [subject,manager,actor,at]);
}
async function orderPlaced(db: Db,subject: string,orderId: string){
  // Keep the same contact task. A placed order does not prove the customer
  // was contacted. The statistics below exclude subsequent cancellations.
  await db.query(`UPDATE v2.first_contacts SET order_id=$2,revision=revision+1
    WHERE subject=$1 AND order_id IS NULL AND done_at IS NULL`,[subject,orderId]);
}

// Keep $1 as the authenticated employee for the shared receipt permission check.
const prelaunch:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
const visibility=`FROM v2.first_contacts t JOIN v2.client_assignments a USING(subject)
  LEFT JOIN v2.staff_absences x ON x.manager=a.manager AND ${activeCoverage('x','$2::timestamptz')}
  JOIN v2.client_applications f ON f.id=t.application_id AND f.status='approved' AND f.subject=t.subject
    AND ${prelaunch.eligible('f.user_id')}`;
const allowed=`($3::boolean OR coalesce(x.substitute,a.manager)=$1) AND
  (SELECT result FROM public.analytics_actions WHERE subject=t.subject ORDER BY id DESC LIMIT 1)
    IS DISTINCT FROM 'stop'`;
const visibilityArgs=(who: Row,at: Date)=>[who.employeeId??who.id,at,lead(who)];
const orderMatch=`LEFT JOIN LATERAL (
  SELECT * FROM (
    SELECT o.created_at,o.id,o.number,o.checkout_key FROM v2.orders o
      WHERE o.user_id=f.user_id AND o.created_at>=t.created_at AND o.status<>'cancelled'
    UNION ALL
    SELECT o.created_at,o.id,'KM-'||o.id,NULL::uuid FROM public.orders o
      WHERE o.user_id=f.user_id AND o.created_at>=t.created_at AND o.status<>'cancelled'
  ) matched ORDER BY created_at,id LIMIT 1
) sale ON true`;
async function managers(db: Db){
  return (await db.query(`SELECT u.id,u.name FROM public.users u WHERE ${eligible} ORDER BY u.name,u.id`)).rows;
}
async function assign(db: Db,who: Row,b: Fields,at: Date){
  check(lead(who),denied,403);
  if(b.action==='end'){
    const {rowCount}=await db.query(`UPDATE v2.staff_absences SET ended_at=$2,ended_by=$3
      WHERE id::text=$1 AND ended_at IS NULL AND until_at>$2`,[b.cover,at,who.id]);
    check(rowCount,'Это замещение уже закончилось.',409);
    return;
  }
  const staff=await managers(db);
  const valid=(id: string | undefined)=>staff.some((m: Row)=>String(m.id)===id);
  check(valid(b.manager)&&valid(b.substitute)&&b.manager!==b.substitute,'Выберите двух разных менеджеров.');
  const starts=b.starts?cal.timestamp(b.starts):at,until=cal.timestamp(b.until);
  check(until>at&&until>starts,'Укажите окончание замещения в будущем, после его начала.');
  // One active replacement per absent employee. Replacements may cover
  // several colleagues, but may not delegate further or be absent themselves.
  const overlap=await one(db,`SELECT 1 FROM v2.staff_absences WHERE ended_at IS NULL
    AND starts_at<$4 AND until_at>$3 AND (manager IN ($1,$2) OR substitute=$1) LIMIT 1`,
    [b.manager,b.substitute,starts,until]);
  check(!overlap,'Период пересекается с другим замещением. Проверьте даты и участников.',409);
  await db.query(`INSERT INTO v2.staff_absences(manager,substitute,actor,starts_at,until_at)
    VALUES($1,$2,$3,$4,$5)`,[b.manager,b.substitute,who.id,starts,until]);
}
async function record(db: Db,who: Row,b: Fields,at: Date){
  const t=await one(db,`SELECT t.*,t.last_missed::text AS previous,a.manager,sale.id AS purchased ${visibility} ${orderMatch}
    WHERE ${allowed} AND t.application_id::text=$4 FOR UPDATE OF t,a`,[...visibilityArgs(who,at),b.task]);
  check(t,denied,403);
  check(String(t.revision)===b.revision,changed,409);
  let action=b.result,note=(b.note||'').trim(),revision=t.revision+1;
  check(note.length<=500&&!note.includes('\0'),'Сократите комментарий до 500 символов.');
  if(b.action==='exclude'||b.action==='include'){
    check(who.role==='admin',denied,403);
    check(t.done_at&&!t.purchased,changed,409);
    const previous=await one(db,`SELECT action FROM v2.contact_events
      WHERE application_id=$1 AND action IN ('exclude','include') ORDER BY revision DESC LIMIT 1`,[t.application_id]);
    action=b.action;
    check((previous?.action==='exclude')===(action==='include'),changed,409);
    check(note,'Укажите причину изменения отчёта.');
    await db.query('UPDATE v2.first_contacts SET revision=$2 WHERE application_id=$1',[t.application_id,revision]);
  }else if(b.action==='reassign'){
    check(lead(who),denied,403);
    const staff=await managers(db),next=staff.find((m: Row)=>String(m.id)===b.manager);
    check(next&&next.id!==t.manager,'Выберите нового менеджера.');
    const prior=staff.find((m: Row)=>m.id===t.manager);
    action='reassign';
    note=`${prior?.name||'№ '+t.manager} → ${next.name}`;
    await db.query(`UPDATE v2.client_assignments SET manager=$2,assigned_at=$3,actor=$4
      WHERE subject=$1`,[t.subject,next.id,at,who.id]);
    await db.query(`UPDATE v2.first_contacts SET revision=$2 WHERE application_id=$1`,[t.application_id,revision]);
  }else{
    check(!t.done_at,changed,409);
    check(Object.hasOwn(results,action!),'Выберите результат связи.');
    check(action!=='ordered'||t.purchased,'У клиента пока нет оформленного заказа.',409);
    let next=null,last=t.previous,missed=t.missed;
    if(action==='missed'){
      const today=moscowDate(at),start=cal.timestamp(today+'T00:00'),tomorrow=new Date(+start+86400000);
      check(cal.remaining(start,tomorrow,workday)>0,'Неудачную попытку можно отметить только в рабочий день.');
      check(!last||today>last,'На сегодня попытка уже отмечена. Позвоните в следующий рабочий день.',409);
      last=today;
      if(++missed<3)next=contactDeadline(tomorrow);
    }
    if(action==='later'){
      next=cal.timestamp(b.next);
      check(next>at,'Укажите время следующего звонка в будущем.');
    }
    await db.query(`UPDATE v2.first_contacts SET revision=$2,result=$3,missed=$4,last_missed=$5,
      first_attempt_at=coalesce(first_attempt_at,$6),
      reached_at=CASE WHEN $3='missed' THEN reached_at ELSE coalesce(reached_at,$6) END,
      done_at=CASE WHEN $7::timestamptz IS NULL THEN $6::timestamptz END,
      due_at=coalesce($7,due_at) WHERE application_id=$1`,
      [t.application_id,revision,action,missed,last,at,next]);
    if(next)note=[note,'Следующий звонок · '+time(next)].filter(Boolean).join(' · ');
  }
  await db.query(`INSERT INTO v2.contact_events(application_id,revision,actor,action,note,created_at)
    VALUES($1,$2,$3,$4,$5,$6)`,[t.application_id,revision,who.id,action,note,at]);
  return t.subject;
}
async function phone(db: Db,who: Row,value: string | undefined){
  const manager=who.employeeId??who.id;
  check(who.role!=='admin'&&await one(db,`SELECT 1 FROM public.users u WHERE ${eligible} AND id=$1`,[manager]),denied,403);
  if(!value)return db.query('DELETE FROM v2.staff_contact_numbers WHERE manager=$1',[manager]);
  const number=normalize(value);
  check(number,'Введите рабочий номер полностью или очистите поле.');
  await db.query(`INSERT INTO v2.staff_contact_numbers(manager,phone) VALUES($1,$2)
    ON CONFLICT(manager) DO UPDATE SET phone=excluded.phone`,[manager,number]);
}
async function board(db: Db,who: Row,at: Date,employee?: string){
  const args=visibilityArgs(who,at);
  let person;
  if(employee!=null){
    check(who.role==='admin',denied,403);
    check(/^[1-9]\d{0,9}$/.test(employee)&&Number(employee)<=2147483647,'Проверьте номер сотрудника.');
    person=await one(db,`SELECT u.id,u.name FROM public.users u WHERE u.id=$1 AND ${eligible}`,[employee]);
    check(person,'Сотрудник недоступен.',404);
    args.push(person.id);
  }
  const tasks=(await db.query(`SELECT t.*,t.due_at<$2 AS overdue,f.name,f.phone,f.city,f.kennel,f.question,
      a.manager,m.name AS owner,x.substitute,s.name AS replacement,sale.id AS purchased,sale.number,
      sale.checkout_key IS NOT NULL AS ledger,o.checkout_key,
      (SELECT jsonb_agg(jsonb_build_object('name',au.name,'at',e.created_at,'action',e.action,'note',e.note)
        ORDER BY e.revision DESC) FROM v2.contact_events e LEFT JOIN public.users au ON au.id=e.actor
        WHERE e.application_id=t.application_id) AS events
    ${visibility} ${orderMatch}
      LEFT JOIN v2.orders o ON o.checkout_key=sale.checkout_key AND ${require('./v2Receipts.cts').ownerSQL(who)}
      LEFT JOIN public.users m ON m.id=a.manager LEFT JOIN public.users s ON s.id=x.substitute
    WHERE ${allowed}${person?' AND a.manager=$4':''}
    ORDER BY t.done_at DESC NULLS FIRST,t.due_at,t.application_id`,args)).rows;
  // A corrected report never changes the customer, contact log or order.
  // If a purchase is recorded later it always counts.
  for(const t of tasks)t.excluded=!t.purchased&&t.events?.find((e: Row)=>['include','exclude'].includes(e.action))?.action==='exclude';
  const personal=await one(db,`SELECT n.phone FROM public.users u LEFT JOIN v2.staff_contact_numbers n ON n.manager=u.id
    WHERE ${eligible} AND u.id=$1`,[who.employeeId??who.id]);
  const covers=(await db.query(`SELECT x.*,m.name AS owner,s.name AS replacement,x.starts_at>$2 AS planned
    FROM v2.staff_absences x LEFT JOIN public.users m ON m.id=x.manager LEFT JOIN public.users s ON s.id=x.substitute
    WHERE x.ended_at IS NULL AND x.until_at>$2 AND ($3::boolean OR $1 IN (x.manager,x.substitute))
      ${person?'AND $4 IN (x.manager,x.substitute)':''}
    ORDER BY x.starts_at`,args)).rows;
  if(!lead(who))return {tasks,personal,covers};
  if(person)return {tasks,personal,covers,person,staff:await managers(db)};
  const intake=await one(db,`SELECT count(*)::integer AS pending,count(*) FILTER(WHERE due_at<$1)::integer AS overdue
    ${require('./clientIntake.cts').pending}`,[at]);
  return {tasks,personal,covers,intake,staff:await managers(db)};
}

function create({connect,env,store,clock=Date.now,archiveService}: { connect: Connect; env: NodeJS.ProcessEnv; store: Store; clock?: () => number; archiveService: Row }){
  const run: Connect=(work)=>connect((db: Db)=>transaction(db,()=>work(db)));
  async function contact(subject: string){
    if(!/^[uc][1-9]\d{0,9}$/.test(subject))return null;
    return run(async (db: Db)=>await one(db,`WITH assigned AS (${require('./staffAssignment.mts').assignedSubjects})
      SELECT u.name,n.phone FROM assigned a
        LEFT JOIN v2.staff_absences x ON x.manager=a.manager AND ${activeCoverage('x','$2::timestamptz')}
        JOIN public.users u ON u.id=coalesce(x.substitute,a.manager)
        LEFT JOIN v2.staff_contact_numbers n ON n.manager=u.id
      WHERE a.result IS DISTINCT FROM 'stop' AND ${eligible}`,[[subject],new Date(clock())])||null);
  }
  const viewer=async(db: Db,session: Session)=>require('./v2Receipts.cts').viewer(db,orderScope(session),env);
  // One connection, one current employee check and one result for the
  // whole dashboard. Only include subqueries visible to the effective role.
  async function counters(session: Session,{applications=false,access=false}: { applications?: boolean; access?: boolean }={}){
    if(!roles.staff(session?.role)||!orderScope(session))return null;
    return run(async (db: Db)=>{
      const who=await viewer(db,session);
      if(!who?.staff)return null;
      const columns=['count(*)::integer AS "taskCount"'];
      if(applications&&lead(who))columns.push('('+require('./clientIntake.cts').pendingCount+') AS "applicationCount"');
      if(access&&who.role==='admin'&&!session.admin)columns.push('('+require('./smsAccess.cts').reviewCount+') AS "accessReviews"');
      return one(db,`SELECT ${columns.join(',')} ${visibility}
        WHERE ${allowed} AND t.done_at IS NULL`,visibilityArgs(who,new Date(clock())));
    });
  }
  const count=async (session: Session)=>(await counters(session))?.taskCount??0;
  async function handle({session,post,b,send,redirect,current=()=>true,phoneNonce,employee}: Handler & { current?: () => boolean; phoneNonce: string; employee?: string }){
    if(!roles.staff(session?.role)||!orderScope(session)||!current())return send(403);
    if(employee!=null&&(post||session.role!=='admin'||session.admin))return send(403);
    try{
      const data=await run(async (db: Db)=>{
        let subject;
        if(post)await lock(db);
        const who=await viewer(db,session);
        check(who?.staff&&current(),denied,403);
        const at=new Date(clock());
        if(!post)return board(db,who,at,employee);
        if(b.action==='cover'||b.action==='end')await assign(db,who,b,at);
        else if(b.action==='phone')await phone(db,who,b.phone);
        else if(['result','reassign','exclude','include'].includes(b.action!))subject=await record(db,who,b,at);
        else cal.stop(400,'Неизвестное действие.');
        check(current(),denied,403);
        return subject;
      });
      if(!current())return send(403);
      if(post){
        if(b.action==='reassign')archiveService?.assignmentChanged?.(data,Number(b.manager));
        return redirect('/tasks');
      }
      if(store?.customerTrials){
        for(const t of data.tasks){
          const trial=store.customerTrials(t.subject).find((r: Row)=>!r.draft&&!r.shopPricing&&r.status!=='cancelled'&&
            r.buyerSubject===t.subject&&roles.visible(r,session.role)&&Date.parse(r.created)>=+new Date(t.created_at)&&
            normalize(r.details?.buyer_phone)===t.phone);
          if(trial)t.draft=trial.id;
        }
      }
      return send(200,page(data,session,phoneNonce));
    }catch(cause){const e=cause as Error & Row;
      if(!e.iamStatus)throw e;
      return send(e.iamStatus,frame('Задачи',reactScreen('staffNotice',{screen:'tasks',message:e.message}),
        session.token,true,session.role,{},'tasks'));
    }
  }
  return {count,counters,contact,handle};
}
function dashboard(tasks: Row[],intake: Row){
  const stats=new Map();
  let converted=0,unreached=0,late=0;
  for(const t of tasks){
    let p=stats.get(t.manager);
    if(!p){
      p={id:t.manager,name:t.owner||'Сотрудник № '+t.manager,total:0,reached:0,ordered:0,late:0,drafts:0};
      stats.set(t.manager,p);
    }
    p.total++;
    if(t.reached_at)p.reached++;
    else unreached++;
    if(!t.done_at&&t.overdue){p.late++;late++}
    if(t.purchased){p.ordered++;converted++}
    if(t.draft)p.drafts++;
  }
  const pct=(n: number,total: number)=>total?Math.round(100*n/total)+' %':'—';
  return {intake,late,unreached,withoutOrder:tasks.length-converted,conversion:pct(converted,tasks.length),
    managers:Array.from(stats.values(),p=>({...p,conversion:pct(p.ordered,p.total)}))};
}
function taskView(t: Row,admin: boolean){
  const orderPath=t.ledger?t.checkout_key&&'/v2/orders/'+t.checkout_key:'/orders/'+t.purchased;
  return {
    id:t.application_id,revision:t.revision,subject:t.subject,name:t.name,phone:t.phone,
    location:[t.kennel,t.city].filter(Boolean).join(' · '),question:t.question,
    created:time(t.created_at),due:time(t.due_at),overdue:t.overdue,missed:t.missed,
    done:t.done_at?time(t.done_at):null,result:results[t.result],
    manager:t.manager,owner:t.owner||'№ '+t.manager,replacement:t.substitute?t.replacement:null,
    order:t.purchased?{number:t.number,href:orderPath}:null,draft:t.draft,
    excluded:t.excluded,canAdjust:admin&&!!t.done_at&&!t.purchased,
    events:(t.events||[]).map((e: Row)=>({name:e.name,at:time(e.at),note:e.note,
      label:results[e.action]||({include:'Возврат в статистику',exclude:'Исключение из статистики'} as Record<string,string>)[e.action]||'Смена менеджера'}))
  };
}
function page({tasks,intake,staff,person,covers,personal}: Awaited<ReturnType<typeof board>>,session: Session,nonce: string){
  const rows=tasks.map((t: Row)=>taskView(t,session.role==='admin'));
  const content=staffTasks({
    token:session.token,results,staff,person,personal,
    open:rows.filter((t: Row)=>!t.done),done:rows.filter((t: Row)=>t.done),
    overview:intake?dashboard(tasks.filter((t: Row)=>!t.excluded),intake):null,
    covers:covers.map((c: Row)=>({id:c.id,owner:c.owner,replacement:c.replacement,planned:c.planned,
      starts:time(c.starts_at),until:time(c.until_at)}))
  });
  return frame('Задачи',content,session.token,true,session.role,{},'tasks',phoneMask(nonce));
}
module.exports={install,activated,orderPlaced,activeCoverage,create,eligible};
