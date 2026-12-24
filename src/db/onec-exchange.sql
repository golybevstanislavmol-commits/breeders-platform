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
CREATE INDEX IF NOT EXISTS ut_watch ON ut_orders (order_id) WHERE state IN ('synced','error') AND job->>'ref' IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ut_ref ON ut_orders ((job->>'ref')) WHERE job->>'ref' IS NOT NULL;
-- Версия для истории не даёт разрешения перезаписать документ при расхождении.
ALTER TABLE ut_orders ADD COLUMN IF NOT EXISTS observed_version text;

-- Снимок режима в момент оформления. У старых заказов автоматическая отправка не включается.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_auto boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_review text;
-- Этап склада из последней успешной проверки и отдельные отметки курьера.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS warehouse_status text
 CHECK (warehouse_status IN ('warehouse','to_ship','prepared','partial','shipped'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_status text
 CHECK (delivery_status IN ('courier','failed'));
-- Выбор при оформлении сохраняется независимо от автора и текущей привязки клиента.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_manager_id integer REFERENCES users(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_manager_ref uuid
 CHECK ((onec_manager_id IS NULL) = (onec_manager_ref IS NULL));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS series_alert jsonb;
CREATE INDEX IF NOT EXISTS orders_series_alert ON orders(id) WHERE series_alert IS NOT NULL;

-- Отключённая вручную связь остаётся пустой и не восстанавливается при старте.
CREATE TABLE IF NOT EXISTS ut_managers (
 uid INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 manager_ref UUID UNIQUE,
 label TEXT,
 revision INTEGER NOT NULL DEFAULT 1,
 changed_by INTEGER REFERENCES users(id),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK ((manager_ref IS NULL) = (label IS NULL)),
 CHECK (manager_ref <> '00000000-0000-0000-0000-000000000000')
);

-- NULL означает, что POST мог пройти и повторять его до сверки нельзя.
CREATE TABLE IF NOT EXISTS ut_delivery_points (
 partner UUID NOT NULL,
 address_hash TEXT NOT NULL,
 point UUID,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (partner,address_hash)
);
