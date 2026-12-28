CREATE TABLE IF NOT EXISTS ops_cases(
 order_id int NOT NULL REFERENCES orders(id),revision int NOT NULL,task_id int NOT NULL REFERENCES crm_tasks(id),
 fault text NOT NULL,place text NOT NULL,closed_at timestamptz,closed_by int REFERENCES users(id),
 PRIMARY KEY(order_id,revision)
);
CREATE TABLE IF NOT EXISTS ops_pickup(
 order_id int NOT NULL REFERENCES orders(id),revision int NOT NULL,
 reminder_at timestamptz,task_id int REFERENCES crm_tasks(id),ended_at timestamptz,
 PRIMARY KEY(order_id,revision)
);
CREATE TABLE IF NOT EXISTS ops_contacts(
 manager int PRIMARY KEY,phone text,chat text,actor int NOT NULL REFERENCES users(id),changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ops_goods(
 order_id int NOT NULL REFERENCES orders(id),line_id text NOT NULL,qty int NOT NULL CHECK(qty>0),
 kind text NOT NULL,choice text NOT NULL,dispatched boolean NOT NULL DEFAULT false,
 task_id int NOT NULL REFERENCES crm_tasks(id),details jsonb NOT NULL,
 PRIMARY KEY(order_id,line_id)
);
CREATE OR REPLACE VIEW ops_activity AS
 SELECT o.id AS order_id,
   o.status<>'cancelled' AND (
     NOT coalesce(s.shipped AND s.paid >= round(o.total*100) AND s.issue IS NULL
       AND s.paid_at IS NOT NULL AND s.shipped_at IS NOT NULL
       AND (now() AT TIME ZONE 'Europe/Moscow')::date >
         (greatest(s.paid_at,s.shipped_at) AT TIME ZONE 'Europe/Moscow')::date,false)
     OR EXISTS(SELECT FROM ops_cases c WHERE c.order_id=o.id AND c.closed_at IS NULL)
     OR EXISTS(SELECT FROM ops_goods g JOIN crm_tasks t ON g.task_id=t.id WHERE g.order_id=o.id AND t.done_at IS NULL)
   ) AS active
 FROM orders o LEFT JOIN ut_state s ON s.order_id=o.id AND s.revision=o.edit_revision;
