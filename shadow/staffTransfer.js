'use strict';

const {stop}=require('../src/services/v2/crmCalendar');
const one=async(db,sql,args)=>(await db.query(sql,args)).rows[0];

// Keep the same precedence as historySource and returningAccess. An explicit
// unassignment in the import overrides an initial owner. A stop always wins.
// Use subjects only, never a phone match or a past order's manager.
const owned=`WITH latest AS (
    SELECT DISTINCT ON(subject) subject,manager,result FROM public.analytics_actions
    WHERE subject ~ '^[uc][1-9][0-9]{0,9}$' ORDER BY subject,id DESC
  ), initial AS (
    SELECT 'u'||id AS subject,manager FROM v2.desk_clients
  ), assigned AS (
    SELECT subject FROM latest l FULL JOIN initial d USING(subject)
      FULL JOIN v2.client_assignments a USING(subject)
    WHERE l.result IS DISTINCT FROM 'stop'
      AND coalesce(a.manager,CASE WHEN l.subject IS NULL THEN d.manager ELSE l.manager END)=$1
  )`;
const covers=`ended_at IS NULL AND until_at>now() AND $1 IN (manager,substitute)`;
async function summary(db,id){
  return one(db,`${owned} SELECT
    (SELECT count(*)::int FROM assigned) AS clients,
    (SELECT count(*)::int FROM v2.first_contacts JOIN assigned USING(subject) WHERE done_at IS NULL) AS tasks,
    (SELECT count(*)::int FROM v2.staff_absences WHERE ${covers}) AS covers`,[id]);
}

// The caller verifies the administrator and holds the intake and CRM locks
// in the transaction that disables the login. No commit or cache change here.
async function disable(db,{id,actor,to,subjects}){
  const counts=await summary(db,id);
  if(counts.clients){
    if(!Number.isInteger(to)||to<1||to>2147483647||to===id)
      stop(422,'Выберите другого менеджера для передачи клиентов и задач.');
    const next=await one(db,`SELECT u.name FROM public.users u
      WHERE u.id=$1 AND ${require('./staffTasks').eligible} FOR SHARE`,[to]);
    if(!next)stop(409,'Новый менеджер недоступен. Обновите карточку сотрудника.');
    const previous=await one(db,'SELECT name FROM public.users WHERE id=$1',[id]);
    // The same open task follows its owner. Invalidate the old form without
    // resetting its deadline, attempts, callback or order. Preserve source rows.
    const moved=await one(db,`${owned}, transferred AS (
        INSERT INTO v2.client_assignments(subject,manager,actor,assigned_at)
        SELECT subject,$2,$3,now() FROM assigned
        ON CONFLICT(subject) DO UPDATE SET manager=excluded.manager,actor=excluded.actor,assigned_at=excluded.assigned_at
        RETURNING subject
      ), changed AS (
        UPDATE v2.first_contacts SET revision=revision+1
          WHERE subject IN (SELECT subject FROM transferred) AND done_at IS NULL
          RETURNING application_id,revision
      ), logged AS (
        INSERT INTO v2.contact_events(application_id,revision,actor,action,note,created_at)
          SELECT application_id,revision,$3,'reassign',$4,now() FROM changed RETURNING application_id
      ) SELECT (SELECT count(*)::int FROM transferred) AS clients,
        (SELECT count(*)::int FROM logged) AS tasks,ARRAY(SELECT subject FROM transferred) AS subjects`,
      [id,to,actor,`${previous?.name||'№ '+id} → ${next.name||'№ '+to} · отключение доступа`]);
    if(subjects)subjects.push(...moved.subjects);
    if(moved.clients!==counts.clients||moved.tasks!==counts.tasks)
      stop(409,'Список клиентов изменился. Обновите карточку сотрудника.');
  }
  await db.query(`UPDATE v2.staff_absences SET ended_at=now(),ended_by=$2 WHERE ${covers}`,[id,actor]);
  return counts;
}

function links(id,{clients,tasks,covers}){
  const {html}=require('./view').helpers;
  return html`<nav class="actions" aria-label="Клиенты и задачи сотрудника">
    <a href="/clients?employee=${id}">Закреплённые клиенты · ${clients}</a>
    <a href="/tasks?employee=${id}#contacts">Открытые задачи · ${tasks}</a>
    <a href="/tasks?employee=${id}#coverage">Замещения · ${covers}</a>
  </nav>`;
}
module.exports={summary,disable,links};
