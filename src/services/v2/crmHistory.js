'use strict';

// Called only after crm.read(). A substitute sees either the single assigned
// order or the single task. An order on that task does not expand the scope.
module.exports=async function history(db,item,filter,page,size){
  const {rows}=await db.query(`WITH purchases AS (
    SELECT o.id,o.items,o.status NOT IN ('delivered','cancelled') AS active
    FROM orders o WHERE o.user_id=$2 AND o.details->>'version'='2'
      AND ($3::text IS NULL OR $3='orders')
      AND ($4::boolean OR ($5::int IS NULL AND o.id=$6))
  ), timeline AS (
    SELECT 'crm' AS source,e.id,e.created,e.actor,e.order_id,e.task_id,e.action,e.note,e.reason,e.details
      FROM crm_events e WHERE e.subject=$1 AND ($3 IS NULL OR e.category=$3)
      AND ($4 OR ($5 IS NOT NULL AND e.task_id=$5) OR ($5 IS NULL AND e.order_id=$6 AND e.task_id IS NULL))
    UNION ALL
    SELECT 'legacy',a.id,a.created,coalesce(a.actor,a.manager),NULL,NULL,
       CASE WHEN a.owner_change THEN 'owner' ELSE a.result END,a.note,NULL,jsonb_build_object('due',a.due)
    FROM analytics_actions a WHERE $4 AND a.subject=$1 AND a.crm_event_id IS NULL
      AND ($3 IS NULL OR $3=CASE WHEN a.owner_change THEN 'profile' ELSE 'talk' END)
    UNION ALL
    SELECT 'order',e.id,e.created_at,e.actor,e.order_id,NULL,e.event,NULL,NULL,NULL
      FROM purchases p JOIN ord_events e ON e.order_id=p.id
      WHERE NOT (e.event='cancelled' AND EXISTS(
        SELECT FROM crm_events c WHERE c.subject=$1 AND c.order_id=e.order_id AND c.action='cancelled'))
    UNION ALL
    SELECT 'return',r.id,r.created_at,r.actor,p.id,NULL,r.action,NULL,NULL,NULL
      FROM purchases p JOIN ret_claims c ON c.order_id=p.id JOIN ret_events r ON r.claim_id=c.id
  )
  SELECT t.*,count(*) OVER()::int AS total,u.name,p.active,CASE WHEN NOT p.active THEN p.items END AS items
    FROM timeline t LEFT JOIN users u ON u.id=t.actor LEFT JOIN purchases p ON p.id=t.order_id
    ORDER BY t.created DESC,t.source,t.id DESC LIMIT $7 OFFSET $8`,
  [item.subject,item.uid,filter,!item.temporary,item.task_id,item.order_id,size,(page-1)*size]);
  return rows;
};
