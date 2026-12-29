-- Presence is a lease. A new absence never re-activates the previous substitute.
ALTER TABLE iam_absences ADD COLUMN IF NOT EXISTS lease UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS substitute integer REFERENCES users(id);
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS coverage UUID;
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS follow_at timestamptz;
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS decision_at timestamptz;
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS remaining_ms bigint;
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS schedule jsonb;
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS response_at timestamptz;
CREATE TABLE IF NOT EXISTS crm_preferences(
 manager integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 start_page text NOT NULL, minutes integer CHECK(minutes BETWEEN 0 AND 1440)
);
CREATE TABLE IF NOT EXISTS crm_notices(
 source text NOT NULL,item integer NOT NULL,revision integer NOT NULL,channel text NOT NULL,
 event text NOT NULL,message text NOT NULL,created timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(source,item,revision)
);
CREATE TABLE IF NOT EXISTS crm_notice_contacts(
 item int NOT NULL REFERENCES iam_applications(id) ON DELETE CASCADE,
 revision int NOT NULL,actor int NOT NULL REFERENCES users(id), created timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(item,revision)
);
CREATE TABLE IF NOT EXISTS crm_alerts(
 source text NOT NULL,item integer NOT NULL,phase text NOT NULL,
 deadline timestamptz NOT NULL,created timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(source,item,phase,deadline)
);
CREATE TABLE IF NOT EXISTS crm_order_work(
 order_id integer PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
 response_at timestamptz, taken_by integer REFERENCES users(id), taken_at timestamptz,
 deadline timestamptz,substitute integer REFERENCES users(id), coverage UUID,
 revision integer NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS crm_tasks(
 id serial PRIMARY KEY,subject text NOT NULL,order_id integer REFERENCES orders(id),
 title text NOT NULL, due_at timestamptz NOT NULL, created timestamptz NOT NULL DEFAULT now(),
 creator integer NOT NULL REFERENCES users(id), done_at timestamptz, done_by integer REFERENCES users(id),
 substitute integer REFERENCES users(id), coverage UUID, revision integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS crm_due ON crm_tasks(subject,due_at) WHERE done_at IS NULL;
CREATE TABLE IF NOT EXISTS crm_events(
 id serial PRIMARY KEY,created timestamptz NOT NULL DEFAULT now(),actor integer NOT NULL REFERENCES users(id),
 subject text,order_id integer REFERENCES orders(id),task_id integer REFERENCES crm_tasks(id),
 action text NOT NULL,category text NOT NULL,note text,reason text,details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS crm_timeline ON crm_events(subject,id DESC);
CREATE INDEX IF NOT EXISTS crm_orders_log ON crm_events(order_id,id DESC);

CREATE OR REPLACE VIEW crm_staff AS
 SELECT u.id,u.name,x.lease,x.until_at,u.is_admin
 FROM users u LEFT JOIN iam_absences x ON x.manager_id=u.id AND x.until_at>now()
 WHERE NOT u.desk_guest AND (u.is_admin OR u.role IN ('lead_manager','manager'));

CREATE OR REPLACE VIEW crm_reviewers AS
 SELECT a.id,r.id AS permanent,r.lease,
   CASE WHEN r.lease IS NULL THEN r.id WHEN r.lease=a.coverage AND s.lease IS NULL THEN s.id END AS worker
 FROM iam_applications a LEFT JOIN crm_staff r ON r.id=a.assigned_to AND NOT r.is_admin
 LEFT JOIN crm_staff s ON s.id=a.substitute AND NOT s.is_admin;

-- Customer opt-out is independent of the employee's stop marker.
ALTER TABLE users ADD COLUMN IF NOT EXISTS home_opt_out boolean NOT NULL DEFAULT false;

-- Ownership continues to come from the latest analytics_actions row. No shadow
-- owner column in orders, and creating a new event does not change its author.
CREATE OR REPLACE VIEW crm_clients AS
 WITH clients AS (
   SELECT 'u'||u.id AS subject,u.id AS uid,u.name,u.phone,u.city,
     (EXISTS(SELECT FROM iam_memberships m WHERE m.user_id=u.id AND m.basis IN ('legacy','archive'))
      OR EXISTS(SELECT FROM orders prior WHERE prior.user_id=u.id AND prior.details->>'version' IS DISTINCT FROM '2'
        AND (prior.status='delivered' OR EXISTS(SELECT FROM crm_order_work w WHERE w.order_id=prior.id)))) AS archive
   FROM users u WHERE u.role='breeder' AND NOT u.is_admin AND u.desk_contact_id IS NULL
   UNION ALL
   SELECT 'c'||a.id,u.id,coalesce(nullif(a.display_name,''),u.name,'Клиент архива'),a.phone,a.city,true
     FROM archive_contacts a LEFT JOIN users u ON u.desk_contact_id=a.id AND u.role='breeder' AND NOT u.is_admin
     WHERE a.disposition='customer' AND NOT a.suspect)
 SELECT c.*,s.id AS manager,s.name AS owner,s.lease,a.id AS assignment,(coalesce(a.result='stop',false) OR coalesce(p.home_opt_out,false)) AS stopped,
   a.manager IS NOT NULL AND s.id IS NULL AS needs_lead
 FROM clients c LEFT JOIN users p ON p.id=c.uid LEFT JOIN LATERAL (
    SELECT id,manager,result FROM analytics_actions WHERE subject=c.subject ORDER BY id DESC LIMIT 1
 ) a ON true LEFT JOIN crm_staff s ON s.id=a.manager;

CREATE OR REPLACE VIEW crm_open_orders AS
 SELECT c.*,o.id AS order_id,o.created_at,o.status,o.created_by,o.onec_manager_id,
   w.revision,w.response_at,w.taken_at,w.taken_by,w.deadline,
   CASE WHEN c.lease IS NULL THEN c.manager WHEN c.lease=w.coverage AND s.lease IS NULL THEN s.id END AS worker
 FROM crm_clients c JOIN orders o ON o.user_id=c.uid
 JOIN crm_order_work w ON w.order_id=o.id LEFT JOIN crm_staff s ON s.id=w.substitute
 WHERE o.status NOT IN ('cancelled','delivered');

CREATE OR REPLACE VIEW crm_open_tasks AS
 SELECT c.*,t.id AS task_id,t.title,t.due_at,t.created,t.creator,t.order_id,t.revision,
   CASE WHEN c.lease IS NULL THEN c.manager WHEN c.lease=t.coverage AND s.lease IS NULL THEN s.id END AS worker
 FROM crm_clients c JOIN crm_tasks t ON t.subject=c.subject
 LEFT JOIN crm_staff s ON s.id=t.substitute WHERE t.done_at IS NULL;

-- Delivery intent only. A sender must recheck this view immediately before
-- claiming the immutable (task_id,revision,manager,notify_at) delivery key.
CREATE OR REPLACE VIEW crm_reminders AS
 SELECT t.task_id,t.worker AS manager,t.revision,t.due_at - make_interval(mins=>p.minutes) AS notify_at
 FROM crm_open_tasks t JOIN crm_preferences p ON p.manager=t.worker WHERE p.minutes IS NOT NULL;

INSERT INTO crm_order_work(order_id) SELECT id FROM orders WHERE status NOT IN ('delivered','cancelled')
 ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION crm_order_created() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE client RECORD;
BEGIN
 IF NEW.status IN ('delivered','cancelled') OR NEW.details->>'version' IS DISTINCT FROM '2' THEN RETURN NEW; END IF;
 INSERT INTO crm_order_work(order_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
 IF NEW.created_by IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(518726);
 SELECT * INTO client FROM crm_clients WHERE uid=NEW.user_id;
 IF FOUND AND client.manager IS NULL AND NOT client.needs_lead AND NOT client.archive
   AND EXISTS (SELECT FROM crm_staff WHERE id=NEW.created_by AND lease IS NULL) THEN
   INSERT INTO analytics_actions(subject,manager,result,note,actor,owner_change)
     VALUES(client.subject,NEW.created_by,CASE WHEN EXISTS(SELECT FROM analytics_actions WHERE id=client.assignment AND result='stop') THEN 'stop' ELSE 'owner' END,
            'Закреплён при оформлении первого заказа',NEW.created_by,true);
   INSERT INTO crm_events(subject,actor,order_id,action,category,details)
     VALUES(client.subject,NEW.created_by,NEW.id,'assign','profile',jsonb_build_object('to',NEW.created_by));
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER crm_order_created AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION crm_order_created();

-- A callback entered as a date in the old desk remains due through the end of that Moscow day.
-- Keep its source even after completion, so a repeated migration cannot reopen a task.
ALTER TABLE crm_tasks ADD COLUMN IF NOT EXISTS legacy_action integer;
ALTER TABLE crm_tasks ADD COLUMN IF NOT EXISTS callback boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS crm_legacy_callback ON crm_tasks(legacy_action);
ALTER TABLE analytics_actions ADD COLUMN IF NOT EXISTS crm_event_id integer;
CREATE UNIQUE INDEX IF NOT EXISTS analytics_crm_event ON analytics_actions(crm_event_id);
CREATE OR REPLACE FUNCTION crm_import_callback() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.owner_change OR NEW.crm_event_id IS NOT NULL THEN RETURN NEW; END IF;
 UPDATE crm_tasks SET done_at=now(),revision=revision+1
    WHERE subject=NEW.subject AND (legacy_action IS NOT NULL OR (callback AND order_id IS NULL AND NEW.result='stop')) AND done_at IS NULL;
 IF NEW.due IS NOT NULL AND NEW.result NOT IN ('returned','closed','stop')
     AND EXISTS(SELECT FROM crm_clients WHERE subject=NEW.subject AND manager IS NOT NULL AND NOT stopped) THEN
   INSERT INTO crm_tasks(subject,title,due_at,creator,legacy_action)
    VALUES(NEW.subject,'Перезвонить'||coalesce(' · '||nullif(NEW.note,''),''),
      (NEW.due+time '23:59:59') AT TIME ZONE 'Europe/Moscow',coalesce(NEW.actor,NEW.manager),NEW.id)
    ON CONFLICT(legacy_action) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER crm_import_callback AFTER INSERT ON analytics_actions FOR EACH ROW EXECUTE FUNCTION crm_import_callback();

WITH latest AS (
 SELECT DISTINCT ON(subject) * FROM analytics_actions
 WHERE NOT owner_change AND crm_event_id IS NULL ORDER BY subject,id DESC
)
INSERT INTO crm_tasks(subject,title,due_at,creator,legacy_action)
 SELECT a.subject,'Перезвонить'||coalesce(' · '||nullif(a.note,''),''),
   (a.due+time '23:59:59') AT TIME ZONE 'Europe/Moscow',coalesce(a.actor,c.manager),a.id
 FROM latest a JOIN crm_clients c ON c.subject=a.subject
 WHERE a.due IS NOT NULL AND a.result NOT IN ('returned','closed','stop')
   AND c.manager IS NOT NULL AND NOT c.stopped
 ON CONFLICT(legacy_action) DO NOTHING;
