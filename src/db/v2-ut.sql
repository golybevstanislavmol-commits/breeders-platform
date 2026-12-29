CREATE TABLE IF NOT EXISTS v2_events (
 id bigserial PRIMARY KEY,order_id integer NOT NULL REFERENCES orders(id),kind text NOT NULL,
 event_key text NOT NULL UNIQUE,info jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS v2_order_events ON v2_events(order_id,id);
CREATE TABLE IF NOT EXISTS ut_state (
 order_id integer PRIMARY KEY REFERENCES orders(id),revision integer NOT NULL,ref text UNIQUE,number text,
 first_snapshot jsonb,last_snapshot jsonb,posted boolean NOT NULL DEFAULT false,
 covered boolean NOT NULL DEFAULT false,ready boolean NOT NULL DEFAULT false,shipped boolean NOT NULL DEFAULT false,
 paid bigint NOT NULL DEFAULT 0 CHECK(paid>=0),accepted_at timestamptz,updated_at timestamptz NOT NULL DEFAULT now(),
 issue text,bill text UNIQUE,bill_total bigint,movements jsonb NOT NULL DEFAULT '[]',
 sequence integer NOT NULL DEFAULT 0,last_digest text,shipped_at timestamptz,paid_at timestamptz
);
CREATE TABLE IF NOT EXISTS ut_sandbox (
 order_id integer PRIMARY KEY REFERENCES orders(id),revision integer NOT NULL,documents jsonb NOT NULL,
 bills jsonb NOT NULL,packages jsonb NOT NULL DEFAULT '[]',payments jsonb NOT NULL DEFAULT '[]'
);
-- A new or corrected receipt may arrive after full shipment and payment.
-- Revisit each pre-existing sandbox snapshot once when upgrading.
ALTER TABLE ut_sandbox ADD COLUMN IF NOT EXISTS payments_dirty boolean NOT NULL DEFAULT true;
CREATE OR REPLACE FUNCTION ut_payments_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.payments_dirty:=true;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER ut_payments_changed BEFORE UPDATE OF payments ON ut_sandbox
 FOR EACH ROW WHEN (OLD.payments IS DISTINCT FROM NEW.payments) EXECUTE FUNCTION ut_payments_changed();
CREATE TABLE IF NOT EXISTS ut_queue (
 order_id integer PRIMARY KEY REFERENCES orders(id),revision integer NOT NULL,
 state text NOT NULL DEFAULT 'queued',created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ut_queue ADD COLUMN IF NOT EXISTS checked_at timestamptz;
CREATE OR REPLACE FUNCTION ut_queue_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO ut_queue(order_id,revision) VALUES (NEW.order_id, NEW.revision)
 ON CONFLICT(order_id) DO UPDATE SET state='queued',revision=EXCLUDED.revision
 WHERE ut_queue.revision<EXCLUDED.revision;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER ut_queue_approved AFTER INSERT OR UPDATE OF revision ON ord_approval
 FOR EACH ROW EXECUTE FUNCTION ut_queue_approved();
INSERT INTO ut_queue(order_id,revision)
 SELECT a.order_id,a.revision FROM ord_approval a JOIN orders o ON a.order_id=o.id
 WHERE o.status='confirmed' AND o.edit_revision=a.revision ON CONFLICT DO NOTHING;
-- An empty journal means disabled. A transition and its audit record are one write.
CREATE TABLE IF NOT EXISTS ut_demo_delivery (
 revision integer PRIMARY KEY CHECK(revision>0),
 enabled boolean NOT NULL,
 actor integer NOT NULL REFERENCES users(id),
 changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ut_state ADD COLUMN IF NOT EXISTS first_terms jsonb;
ALTER TABLE ut_state ADD COLUMN IF NOT EXISTS last_terms jsonb;

-- A new approval requeues an order but never authorizes a second creation.
ALTER TABLE ut_queue ADD COLUMN IF NOT EXISTS dispatched boolean NOT NULL DEFAULT false;
UPDATE ut_queue q SET dispatched=true WHERE NOT q.dispatched AND (
 EXISTS (SELECT FROM ut_sandbox s WHERE s.order_id=q.order_id)
 OR EXISTS (SELECT FROM ut_state s WHERE s.order_id=q.order_id AND s.posted)
 OR EXISTS (SELECT FROM v2_events e WHERE e.order_id=q.order_id
   AND (e.kind='accepted' OR e.kind='ut_issue' AND e.info->>'issue'='unknown')));

-- Keep ownership after a receipt is unposted. A disputed legacy identity
-- remains unassigned, so neither order can automatically claim it.
CREATE TABLE IF NOT EXISTS ut_payment_keys (
 payment_key text PRIMARY KEY,
 order_id integer REFERENCES orders(id)
);
WITH previous AS (
 SELECT s.order_id, position, prefix || CASE
   WHEN value ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN lower(value)
   ELSE value END AS payment_key
 FROM ut_state s CROSS JOIN LATERAL jsonb_array_elements(s.movements) WITH ORDINALITY AS m(row_data,position)
 CROSS JOIN LATERAL (VALUES ('ref:',row_data->>'ref'),('bank:',row_data->>'bankId')) AS k(prefix,value)
 WHERE value<>''
), inserted AS (
 INSERT INTO ut_payment_keys(payment_key,order_id)
 SELECT payment_key,CASE WHEN min(order_id)=max(order_id) THEN min(order_id) END
 FROM previous GROUP BY payment_key ORDER BY payment_key ON CONFLICT DO NOTHING
 RETURNING payment_key,order_id
), disputed AS (
 SELECT payment_key FROM inserted WHERE order_id IS NULL
 UNION ALL SELECT payment_key FROM ut_payment_keys WHERE order_id IS NULL
), withheld AS (
 SELECT DISTINCT order_id,position FROM previous JOIN disputed USING(payment_key)
), corrected AS (
 SELECT s.order_id,
   coalesce(jsonb_agg(row_data ORDER BY m.position) FILTER (WHERE w.position IS NULL),'[]') AS kept,
   coalesce(sum((row_data->>'paid')::bigint) FILTER (WHERE w.position IS NULL),0) AS amount
 FROM ut_state s CROSS JOIN LATERAL jsonb_array_elements(s.movements) WITH ORDINALITY AS m(row_data,position)
 LEFT JOIN withheld w ON w.order_id=s.order_id AND w.position=m.position
 WHERE s.order_id IN (SELECT order_id FROM withheld)
 GROUP BY s.order_id
)
UPDATE ut_state s SET issue='settlement',paid=c.amount,paid_at=NULL,movements=c.kept
 FROM corrected c WHERE s.order_id=c.order_id;

-- A shipment cannot be undone by editing a delivery or refreshing its status.
INSERT INTO v2_events(order_id,kind,event_key,info)
 SELECT order_id,'shipment_seen',order_id||':shipment_seen:first',jsonb_build_object('revision',revision)
 FROM ut_state WHERE shipped OR shipped_at IS NOT NULL
 ON CONFLICT(event_key) DO NOTHING;
CREATE INDEX IF NOT EXISTS ut_payment_keys_order ON ut_payment_keys(order_id);

-- A reversible comparison overlay. The stored invoice, order and payments stay intact.
CREATE TABLE IF NOT EXISTS ut_demo_incident (
 order_id integer PRIMARY KEY REFERENCES orders(id),
 revision integer NOT NULL CHECK(revision>0),
 generation integer NOT NULL CHECK(generation>0),
 active boolean NOT NULL,
 actor integer NOT NULL REFERENCES users(id)
);

-- Optional, trusted local snapshot of delivery points for a single order.
-- No catalogue rows are manufactured when the test installation lacks a snapshot.
ALTER TABLE ut_queue ADD COLUMN IF NOT EXISTS delivery_options jsonb;
ALTER TABLE ut_queue ADD COLUMN IF NOT EXISTS delivery_choice text;
