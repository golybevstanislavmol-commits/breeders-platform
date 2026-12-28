CREATE TABLE IF NOT EXISTS msg_contacts(
 user_id int PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 email text,email_verified_at timestamptz,challenge text,expires_at timestamptz,
 telegram boolean NOT NULL DEFAULT true,orders_email boolean NOT NULL DEFAULT true,
 repeat_tg boolean NOT NULL DEFAULT false,repeat_email boolean NOT NULL DEFAULT false,
 care_tg boolean NOT NULL DEFAULT false,care_email boolean NOT NULL DEFAULT false,
 marketing_tg boolean NOT NULL DEFAULT false,marketing_email boolean NOT NULL DEFAULT false,
 CHECK (email_verified_at IS NULL OR email IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS msg_outbox(
 id bigserial PRIMARY KEY,user_id integer REFERENCES users(id),order_id integer REFERENCES orders(id),
 channel text NOT NULL CHECK(channel IN ('telegram','email','sms')),kind text NOT NULL,event_key text NOT NULL,
 recipient text NOT NULL DEFAULT 'buyer',destination text,body text NOT NULL,attrs jsonb NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'queued',attempts integer NOT NULL DEFAULT 0,
 due_at timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now(),sent_at timestamptz,
 UNIQUE(event_key,channel)
);
CREATE INDEX IF NOT EXISTS msg_todo ON msg_outbox(due_at,id) WHERE status='queued';
CREATE TABLE IF NOT EXISTS msg_seen(
 key text PRIMARY KEY,processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS msg_schedule(
 id boolean PRIMARY KEY DEFAULT true CHECK(id),hours integer[] NOT NULL DEFAULT '{24,-24}',
 actor int REFERENCES users(id),changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO msg_schedule DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS msg_receipts(
 envelope bigint PRIMARY KEY REFERENCES msg_outbox(id),accepted_at timestamptz NOT NULL
);
ALTER TABLE msg_contacts ADD COLUMN IF NOT EXISTS sandbox_tg boolean NOT NULL DEFAULT false;
ALTER TABLE msg_contacts ADD COLUMN IF NOT EXISTS errors jsonb NOT NULL DEFAULT '{}';
CREATE OR REPLACE FUNCTION msg_order_cancelled() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.details->>'version'='2' AND NEW.status='cancelled' AND OLD.status IS DISTINCT FROM NEW.status THEN
   INSERT INTO v2_events(order_id,kind,event_key) VALUES(NEW.id,'cancelled',NEW.id||':cancelled:'||NEW.edit_revision)
     ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER msg_order_cancelled AFTER UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION msg_order_cancelled();
