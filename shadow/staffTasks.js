'use strict';

// Same work calendar and transaction lock as the CRM. The imported staff,
// customer and order tables belong to a read-only snapshot.
const cal=require('../src/services/v2/crmCalendar');
const {lock}=require('../src/services/v2/crm');
const {transaction}=require('./v2Ledger');
const {normalize}=require('./deskPhone');
const {orderScope}=require('./liveAccess');
const roles=require('./roles');
const {html,frame,tokenField,time,phoneMask}=require('./view').helpers;
const one=async(db,sql,params)=>(await db.query(sql,params)).rows[0];
const check=(ok,text,status=422)=>{if(!ok)cal.stop(status,text)};
const changed='Задача уже изменилась. Откройте список заново.';
const denied='Нет доступа к этой задаче.';
const lead=who=>who.role==='admin'||who.role==='lead';
const workday=cal.policy();
const contactDeadline=start=>cal.deadline(start,workday,120*cal.minute);
const moscowDate=at=>new Date(+at+180*cal.minute).toISOString().slice(0,10);
const activeCoverage=(a='a',at='now()')=>`${a}.ended_at IS NULL AND ${a}.starts_at<=${at} AND ${a}.until_at>${at}`;
const eligible=`u.staff_epoch IS NOT NULL AND NOT u.is_admin AND NOT u.desk_guest AND u.role IN ('manager','lead_manager')`;
const results={
  consulted:'Связались, консультация проведена',
  ordered:'Оформлен первый заказ',
  later:'Связаться позже',
  missed:'Не дозвонился',
  refused:'Клиент отказался'
};
async function install(db){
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
async function activated(db,{subject,manager,actor,applicationId}){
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
async function orderPlaced(db,subject,orderId){
  // Keep the same contact task. A placed order does not prove the customer
  // was contacted. The statistics below exclude subsequent cancellations.
  await db.query(`UPDATE v2.first_contacts SET order_id=$2,revision=revision+1
    WHERE subject=$1 AND order_id IS NULL AND done_at IS NULL`,[subject,orderId]);
}

// Keep $1 as the authenticated employee for the shared receipt permission check.
const visibility=`FROM v2.first_contacts t JOIN v2.client_assignments a USING(subject)
  LEFT JOIN v2.staff_absences x ON x.manager=a.manager AND ${activeCoverage('x','$2::timestamptz')}
  JOIN v2.client_applications f ON f.id=t.application_id AND f.status='approved' AND f.subject=t.subject`;
const allowed=`($3::boolean OR coalesce(x.substitute,a.manager)=$1) AND
  (SELECT result FROM public.analytics_actions WHERE subject=t.subject ORDER BY id DESC LIMIT 1)
    IS DISTINCT FROM 'stop'`;
const visibilityArgs=(who,at)=>[who.id,at,lead(who)];
const orderMatch=`LEFT JOIN LATERAL (
  SELECT * FROM (
    SELECT o.created_at,o.id,o.number,o.checkout_key FROM v2.orders o
      WHERE o.user_id=f.user_id AND o.created_at>=t.created_at AND o.status<>'cancelled'
    UNION ALL
    SELECT o.created_at,o.id,'KM-'||o.id,NULL::uuid FROM public.orders o
      WHERE o.user_id=f.user_id AND o.created_at>=t.created_at AND o.status<>'cancelled'
  ) matched ORDER BY created_at,id LIMIT 1
) sale ON true`;
async function managers(db){
  return (await db.query(`SELECT u.id,u.name FROM public.users u WHERE ${eligible} ORDER BY u.name,u.id`)).rows;
}
async function assign(db,who,b,at){
  check(lead(who),denied,403);
  if(b.action==='end'){
    const {rowCount}=await db.query(`UPDATE v2.staff_absences SET ended_at=$2,ended_by=$3
      WHERE id::text=$1 AND ended_at IS NULL AND until_at>$2`,[b.cover,at,who.id]);
    check(rowCount,'Это замещение уже закончилось.',409);
    return;
  }
  const staff=await managers(db);
  const valid=id=>staff.some(m=>String(m.id)===id);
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
async function record(db,who,b,at){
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
    const staff=await managers(db),next=staff.find(m=>String(m.id)===b.manager);
    check(next&&next.id!==t.manager,'Выберите нового менеджера.');
    const prior=staff.find(m=>m.id===t.manager);
    action='reassign';
    note=`${prior?.name||'№ '+t.manager} → ${next.name}`;
    await db.query(`UPDATE v2.client_assignments SET manager=$2,assigned_at=$3,actor=$4
      WHERE subject=$1`,[t.subject,next.id,at,who.id]);
    await db.query(`UPDATE v2.first_contacts SET revision=$2 WHERE application_id=$1`,[t.application_id,revision]);
  }else{
    check(!t.done_at,changed,409);
    check(Object.hasOwn(results,action),'Выберите результат связи.');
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
async function phone(db,who,value){
  check(who.role!=='admin'&&await one(db,`SELECT 1 FROM public.users u WHERE ${eligible} AND id=$1`,[who.id]),denied,403);
  if(!value)return db.query('DELETE FROM v2.staff_contact_numbers WHERE manager=$1',[who.id]);
  const number=normalize(value);
  check(number,'Введите рабочий номер полностью или очистите поле.');
  await db.query(`INSERT INTO v2.staff_contact_numbers(manager,phone) VALUES($1,$2)
    ON CONFLICT(manager) DO UPDATE SET phone=excluded.phone`,[who.id,number]);
}
async function board(db,who,at,employee){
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
      LEFT JOIN v2.orders o ON o.checkout_key=sale.checkout_key AND ${require('./v2Receipts').ownerSQL(who)}
      LEFT JOIN public.users m ON m.id=a.manager LEFT JOIN public.users s ON s.id=x.substitute
    WHERE ${allowed}${person?' AND a.manager=$4':''}
    ORDER BY t.done_at DESC NULLS FIRST,t.due_at,t.application_id`,args)).rows;
  // A corrected report never changes the customer, contact log or order.
  // If a purchase is recorded later it always counts.
  for(const t of tasks)t.excluded=!t.purchased&&t.events?.find(e=>['include','exclude'].includes(e.action))?.action==='exclude';
  const personal=await one(db,`SELECT n.phone FROM public.users u LEFT JOIN v2.staff_contact_numbers n ON n.manager=u.id
    WHERE ${eligible} AND u.id=$1`,[who.id]);
  const covers=(await db.query(`SELECT x.*,m.name AS owner,s.name AS replacement,x.starts_at>$2 AS planned
    FROM v2.staff_absences x LEFT JOIN public.users m ON m.id=x.manager LEFT JOIN public.users s ON s.id=x.substitute
    WHERE x.ended_at IS NULL AND x.until_at>$2 AND ($3::boolean OR $1 IN (x.manager,x.substitute))
      ${person?'AND $4 IN (x.manager,x.substitute)':''}
    ORDER BY x.starts_at`,args)).rows;
  if(!lead(who))return {tasks,personal,covers};
  if(person)return {tasks,personal,covers,person,staff:await managers(db)};
  const intake=await one(db,`SELECT count(*)::integer AS pending,count(*) FILTER(WHERE due_at<$1)::integer AS overdue
    FROM v2.client_applications WHERE status='pending' AND verified_at IS NOT NULL`,[at]);
  return {tasks,personal,covers,intake,staff:await managers(db)};
}

function create({connect,env,store,clock=Date.now,archiveService}){
  const run=work=>connect(db=>transaction(db,()=>work(db)));
  async function contact(subject){
    if(!/^[uc][1-9]\d{0,9}$/.test(subject))return null;
    return run(async db=>await one(db,`WITH latest AS (
        SELECT manager,result FROM public.analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1
      ), assigned AS (
        SELECT coalesce((SELECT manager FROM v2.client_assignments WHERE subject=$1),
          (SELECT manager FROM v2.desk_clients WHERE 'u'||id=$1),
          (SELECT manager FROM latest)) AS manager
        WHERE NOT EXISTS(SELECT 1 FROM latest WHERE result='stop')
      )
      SELECT u.name,n.phone FROM assigned a
        LEFT JOIN v2.staff_absences x ON x.manager=a.manager AND ${activeCoverage('x','$2::timestamptz')}
        JOIN public.users u ON u.id=coalesce(x.substitute,a.manager)
        LEFT JOIN v2.staff_contact_numbers n ON n.manager=u.id WHERE ${eligible}`,[subject,new Date(clock())])||null);
  }
  const viewer=async(db,session)=>require('./v2Receipts').viewer(db,orderScope(session),env);
  // One connection, one current employee check and one result for the
  // whole dashboard. Only include subqueries visible to the effective role.
  async function counters(session,{applications=false,access=false}={}){
    if(!roles.staff(session?.role)||!orderScope(session))return null;
    return run(async db=>{
      const who=await viewer(db,session);
      if(!who?.staff)return null;
      const columns=['count(*)::integer AS "taskCount"'];
      if(applications&&lead(who))columns.push('('+require('./clientIntake').pendingCount+') AS "applicationCount"');
      if(access&&who.role==='admin'&&!session.admin)columns.push('('+require('./smsAccess').reviewCount+') AS "accessReviews"');
      return one(db,`SELECT ${columns.join(',')} ${visibility}
        WHERE ${allowed} AND t.done_at IS NULL`,visibilityArgs(who,new Date(clock())));
    });
  }
  const count=async session=>(await counters(session))?.taskCount??0;
  async function handle({session,post,b,send,redirect,current=()=>true,phoneNonce,employee}){
    if(!roles.staff(session?.role)||!orderScope(session)||!current())return send(403);
    if(employee!=null&&(post||session.role!=='admin'||session.admin))return send(403);
    try{
      const data=await run(async db=>{
        let subject;
        if(post)await lock(db);
        const who=await viewer(db,session);
        check(who?.staff&&current(),denied,403);
        const at=new Date(clock());
        if(!post)return board(db,who,at,employee);
        if(b.action==='cover'||b.action==='end')await assign(db,who,b,at);
        else if(b.action==='phone')await phone(db,who,b.phone);
        else if(['result','reassign','exclude','include'].includes(b.action))subject=await record(db,who,b,at);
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
          const trial=store.customerTrials(t.subject).find(r=>!r.draft&&!r.shopPricing&&r.status!=='cancelled'&&
            r.buyerSubject===t.subject&&roles.visible(r,session.role)&&Date.parse(r.created)>=+new Date(t.created_at)&&
            normalize(r.details?.buyer_phone)===t.phone);
          if(trial)t.draft=trial.id;
        }
      }
      return send(200,page(data,session,phoneNonce));
    }catch(e){
      if(!e.iamStatus)throw e;
      return send(e.iamStatus,frame('Задачи',html`<section class="panel">
        <p role="alert">${e.message}</p><a href="/tasks">К задачам</a></section>`,session.token,true,session.role,{},'tasks'));
    }
  }
  return {count,counters,contact,handle};
}
function dashboard(tasks,open,intake){
  const stats=new Map();
  let converted=0,unreached=0,late=0;
  for(const t of tasks){
    let p=stats.get(t.manager);
    if(!p){
      p={name:t.owner||'Сотрудник № '+t.manager,total:0,reached:0,ordered:0,late:0,drafts:0};
      stats.set(t.manager,p);
    }
    p.total++;
    if(t.reached_at)p.reached++;
    else unreached++;
    if(!t.done_at&&t.overdue){p.late++;late++}
    if(t.purchased){p.ordered++;converted++}
    if(t.draft)p.drafts++;
  }
  const pct=(n,total)=>total?Math.round(100*n/total)+' %':'—';
  return html`<section class="panel st-overview">
    <div class="st-numbers">
      <a href="/applications"><b>${intake.pending}</b>Ждут решения${intake.overdue>0&&html`<small>Просрочено · ${intake.overdue}</small>`}</a>
      <span><b>${open.length}</b>Открыто задач</span>
      <span><b>${late}</b>Просрочено</span>
      <span><b>${unreached}</b>Не связались</span>
      <span><b>${tasks.length-converted}</b>Без первого заказа</span>
      <span><b>${pct(converted,tasks.length)}</b>Конверсия в заказ</span>
    </div>
    ${tasks.length>0&&html`<details><summary>По менеджерам</summary>
      <p>Учитываем первый заказ после одобрения анкеты. Отмены и черновики в конверсию не входят.</p>
      ${[...stats.values()].map(p=>html`<div class="st-person">
        <strong>${p.name}</strong>
        <span>Одобрено · ${p.total}</span><span>Связались · ${p.reached}</span>
        <span>Просрочено · ${p.late}</span><span>Без заказа · ${p.total-p.ordered}</span>
        <span>Черновики · ${p.drafts}</span><b>Заказали · ${p.ordered} (${pct(p.ordered,p.total)})</b>
      </div>`)}
    </details>`}
  </section>`;
}
function choices(staff,skip,selected){
  return html`<option value="">Выберите менеджера</option>
    ${staff.filter(p=>p.id!==skip).map(p=>html`<option value="${p.id}" ${p.id===selected&&'selected'}>${p.name||'Сотрудник № '+p.id}</option>`)}`;
}
function coverage({staff,covers,personal,person},token){
  return html`<section class="st-tools">
    ${(staff||covers.length>0)&&html`<details id="coverage" class="panel st-cover" ${(!staff||!!person)&&'open'}>
      <summary>Замещение менеджеров${covers.length>0&&html` · ${covers.length}`}</summary>
      <p>На время отсутствия менеджера его задачи и обращения переходят к коллеге. После окончания срока они вернутся автоматически.</p>
      ${covers.map(c=>html`<div class="st-cover-row">
        <div><strong>${c.owner}</strong> → ${c.replacement}
          <p>${c.planned?'Запланировано':'Действует'} · ${time(c.starts_at)} — ${time(c.until_at)}</p></div>
        ${staff&&html`<form method="post" action="/tasks">${tokenField(token)}
          <input type="hidden" name="cover" value="${c.id}">
          <button class="quiet" name="action" value="end">${c.planned?'Отменить':'Завершить'}</button>
        </form>`}</div>`)}
      ${staff&&html`<form method="post" action="/tasks" class="st-fields">${tokenField(token)}
        <label>Кто отсутствует<select name="manager" required>${choices(staff,null,person?.id)}</select></label>
        <label>Кто заменяет<select name="substitute" required>${choices(staff)}</select></label>
        <label>С какого времени · МСК<input type="datetime-local" name="starts"><small>Пусто — с текущего момента</small></label>
        <label>До какого времени · МСК<input type="datetime-local" name="until" required></label>
        <button name="action" value="cover">Назначить замещение</button>
      </form>`}
    </details>`}
    ${personal&&html`<details class="panel"><summary>Мой рабочий телефон</summary>
      <p>Этот номер видят закреплённые за вами клиенты. Чтобы скрыть его, очистите поле и сохраните.</p>
      <form method="post" action="/tasks" class="st-fields">${tokenField(token)}
        <label>Телефон для связи<input type="tel" data-phone="buyer" name="phone" autocomplete="off" value="${personal.phone}"></label>
        <button class="quiet" name="action" value="phone">Сохранить телефон</button>
      </form>
    </details>`}
  </section>`;
}
function card(t,staff,token,admin=false){
  const key=html`${tokenField(token)}<input type="hidden" name="task" value="${t.application_id}">
    <input type="hidden" name="revision" value="${t.revision}">`;
  const orderPath=t.ledger?t.checkout_key&&'/v2/orders/'+t.checkout_key:'/orders/'+t.purchased;
  const order=html`Первый заказ · ${t.number}`;
  return html`<article data-task="${t.application_id}" class="panel st-task">
    <div class="st-title">
      <div><h3><a href="/history/${t.subject}">${t.name}</a></h3>
        <p>${[t.kennel,t.city].filter(Boolean).join(' · ')}</p></div>
      ${t.done_at?html`<span class="tag">${results[t.result]}</span>`:
        html`<span class="tag ${t.overdue?'warn':'ready'}">${t.overdue?'Просрочено':'Связаться до'} · ${time(t.due_at)}</span>`}
    </div>
    <div class="st-meta">
      <a href="tel:${t.phone}">${t.phone}</a>
      <span>Создана · ${time(t.created_at)}</span>
      <span>Менеджер · ${t.owner||'№ '+t.manager}${t.substitute&&html` · заменяет ${t.replacement}`}</span>
      ${t.missed>0&&html`<span>Не дозвонились · ${t.missed} из 3</span>`}
      ${t.done_at&&html`<span>Завершена · ${time(t.done_at)}</span>`}
    </div>
    ${t.question&&html`<p><b>Комментарий клиента</b> · ${t.question}</p>`}
    <div class="actions">
      ${t.purchased?(orderPath?html`<a href="${orderPath}">${order}</a>`:order):
        html`<a href="/manager/v2-orders/new?subject=${t.subject}">Создать заказ</a>`}
      ${t.draft&&html`<a href="/manager/v2-orders/${t.draft}">Черновик заказа</a>`}
    </div>
    ${!t.done_at&&html`<form method="post" action="/tasks" class="st-fields st-result">${key}
      <label>Результат связи<select name="result" required>
        <option value="">Выберите результат</option>
        ${Object.entries(results).filter(([k])=>k!=='ordered'||t.purchased).map(([k,v])=>html`<option value="${k}">${v}</option>`)}
      </select></label>
      <label class="st-next">Следующий звонок · МСК<input name="next" type="datetime-local"></label>
      <label>Комментарий<input type="text" name="note" maxlength="500" placeholder="О чём договорились"></label>
      <button name="action" value="result">Сохранить результат</button>
    </form>`}
    ${staff&&staff.some(p=>p.id!==t.manager)&&html`<details><summary>Сменить ответственного</summary>
      <form method="post" action="/tasks" class="st-fields">${key}
        <label>Новый менеджер клиента<select name="manager" required>${choices(staff,t.manager)}</select></label>
        <button class="quiet" name="action" value="reassign">Передать клиента</button>
      </form>
    </details>`}
    ${t.excluded&&html`<p>Исключена из статистики отдела</p>`}
    ${admin&&t.done_at&&!t.purchased&&html`<details>
      <summary>${t.excluded?'Вернуть в статистику':'Исключить из статистики'}</summary>
      <p>Это изменит показатели отдела. Карточка клиента и история звонков сохранятся.</p>
      <form method="post" action="/tasks" class="st-fields">${key}
        <label>Причина<input name="note" required maxlength="500"></label>
        <button class="quiet" name="action" value="${t.excluded?'include':'exclude'}">Подтвердить</button>
      </form>
    </details>`}
    ${t.events?.length>0&&html`<details><summary>История · ${t.events.length}</summary>
      ${t.events.map(e=>html`<div class="st-event">
        <b>${results[e.action]||({include:'Возврат в статистику',exclude:'Исключение из статистики'})[e.action]||'Смена менеджера'}</b> · ${time(e.at)} · ${e.name}
        ${e.note&&html`<p>${e.note}</p>`}
      </div>`)}
    </details>`}
  </article>`;
}
function page(data,session,nonce){
  const {tasks,intake,staff,person}=data,open=tasks.filter(t=>!t.done_at),done=tasks.filter(t=>t.done_at);
  return frame('Задачи',html`<div class="st-board">
    <h1>${person?'Задачи · '+(person.name||'Сотрудник № '+person.id):staff?'Задачи отдела':'Мои задачи'}</h1>
    ${person?html`<a href="/tasks">Все задачи отдела</a>`:staff&&dashboard(tasks.filter(t=>!t.excluded),open,intake)}
    ${coverage(data,session.token)}
    <h2 id="contacts">Первый контакт · ${open.length}</h2>
    <p>Первый звонок в течение двух рабочих часов. Если клиент не отвечает, повторите звонок в следующий рабочий день. После трёх попыток задача закроется.</p>
    ${open.length?open.map(t=>card(t,staff,session.token)):html`<div class="panel">Нет открытых задач</div>`}
    ${done.length>0&&html`<details class="st-closed"><summary>Завершённые задачи · ${done.length}</summary>
      ${done.map(t=>card(t,staff,session.token,session.role==='admin'))}</details>`}
  </div>`,session.token,true,session.role,{},'tasks',phoneMask(nonce));
}
module.exports={install,activated,orderPlaced,activeCoverage,create,eligible};
