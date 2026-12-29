CREATE TABLE IF NOT EXISTS pay_attempts (
 id serial PRIMARY KEY,order_id integer NOT NULL REFERENCES orders(id),revision integer NOT NULL,
 merchant_number text NOT NULL UNIQUE, status text NOT NULL CHECK(status IN ('pending','paid','expired','closed','review')),
 amount bigint NOT NULL CHECK(amount>0),until_at timestamptz NOT NULL,renewed boolean NOT NULL DEFAULT false,
 ticket uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,created_at timestamptz NOT NULL,checked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS pay_one_live ON pay_attempts(order_id) WHERE status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS pay_one_extension ON pay_attempts(order_id) WHERE renewed;
CREATE INDEX IF NOT EXISTS pay_checks ON pay_attempts(order_id,id);
CREATE TABLE IF NOT EXISTS pay_sandbox (
 attempt_id integer PRIMARY KEY REFERENCES pay_attempts(id),bank_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','closed','expired','unknown')),
 amount bigint NOT NULL CHECK(amount>0),merchant_number text NOT NULL UNIQUE
);
ALTER TABLE pay_sandbox ADD COLUMN IF NOT EXISTS scenario_revision integer NOT NULL DEFAULT 1;
-- Revisit older attempts once on upgrade and whenever a bank fact changes.
-- Acknowledgement happens under the same row lock as reconciliation.
ALTER TABLE pay_sandbox ADD COLUMN IF NOT EXISTS bank_dirty boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS pay_bank_dirty ON pay_sandbox(attempt_id) WHERE bank_dirty;
CREATE OR REPLACE FUNCTION pay_bank_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.bank_dirty:=true;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pay_bank_changed BEFORE UPDATE OF status,amount,merchant_number,bank_id ON pay_sandbox
 FOR EACH ROW WHEN ((OLD.status,OLD.amount,OLD.merchant_number,OLD.bank_id)
   IS DISTINCT FROM (NEW.status,NEW.amount,NEW.merchant_number,NEW.bank_id))
 EXECUTE FUNCTION pay_bank_changed();
CREATE TABLE IF NOT EXISTS v2_controls (
 name text PRIMARY KEY,enabled boolean NOT NULL DEFAULT true
);
INSERT INTO v2_controls(name) VALUES('ut_dispatch'),('payment_registration'),('notifications') ON CONFLICT DO NOTHING;

-- A payment fact stays assigned after its task is completed.
CREATE TABLE IF NOT EXISTS pay_case_tasks (
 event_id bigint PRIMARY KEY REFERENCES v2_events(id),
 task_id integer NOT NULL REFERENCES crm_tasks(id)
);
CREATE INDEX IF NOT EXISTS pay_case_by_task ON pay_case_tasks(task_id);

ALTER TABLE v2_controls ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS v2_control_changes (
 name text NOT NULL REFERENCES v2_controls(name),revision integer NOT NULL,
 actor integer NOT NULL REFERENCES users(id),enabled boolean NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(name,revision)
);
