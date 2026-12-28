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
