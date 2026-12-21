CREATE TABLE IF NOT EXISTS ut_clients (
 uid INTEGER PRIMARY KEY REFERENCES users(id),
 phone TEXT UNIQUE, name TEXT, partner UUID UNIQUE, party UUID UNIQUE,
 phase TEXT NOT NULL DEFAULT 'new' CHECK(phase IN ('new','partner_pending','partner','party_pending','verify','ready')),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ut_orders (
 order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
 state TEXT NOT NULL, job JSONB NOT NULL, actor INTEGER REFERENCES users(id),
 error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 due TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ut_due ON ut_orders (due) WHERE state IN ('queued','synced','working');
CREATE UNIQUE INDEX IF NOT EXISTS ut_ref ON ut_orders ((job->>'ref')) WHERE job->>'ref' IS NOT NULL;

-- Снимок режима в момент оформления. У старых заказов автоматическая отправка не включается.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_auto boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_review text;
