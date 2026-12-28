-- Снимок заказа живёт в ORD. Здесь только адресная книга и будущие условия.
CREATE TABLE IF NOT EXISTS ship_preferences (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('owner','breeder')),
  primary_id integer REFERENCES user_addresses(id) ON DELETE SET NULL,
  contact text NOT NULL DEFAULT 'call',
  method text CHECK (method IN ('delivery','pickup')),
  point text, payment text,
  PRIMARY KEY(user_id,kind)
);

CREATE TABLE IF NOT EXISTS ship_kennels (
  kennel_id integer PRIMARY KEY REFERENCES kennel_sites(id) ON DELETE CASCADE,
  address_id integer NOT NULL REFERENCES user_addresses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ship_recipients (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text NOT NULL,
  UNIQUE(user_id,name,phone)
);

CREATE TABLE IF NOT EXISTS ship_payments (
  key text PRIMARY KEY,
  label text NOT NULL,
  hint text NOT NULL,
  receipt boolean NOT NULL,
  form text NOT NULL,
  breeder boolean NOT NULL,
  owner boolean NOT NULL,
  CHECK (key<>'online' OR receipt=false)
);
INSERT INTO ship_payments(key,label,hint,receipt,form,breeder,owner) VALUES
  ('qr_cash','QR или наличные при получении','Оплатите курьеру или в пункте выдачи',true,'',true,true),
  ('online','Оплата по ссылке','Ссылка появится в заказе после согласования',false,'',true,true)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS ship_points (
  point text PRIMARY KEY,
  city text NOT NULL,
  address text NOT NULL,
  hours text NOT NULL,
  warehouse uuid,
  enabled boolean NOT NULL
);
INSERT INTO ship_points(point,city,address,hours,warehouse,enabled)
VALUES ('TEST-MSK','Москва','Тестовый пункт · не для поездок','По согласованию',NULL,true)
ON CONFLICT DO NOTHING;

-- Маршруты и базовые даты загружает delivery/config.
CREATE TABLE IF NOT EXISTS ship_runs (
  zone text NOT NULL, day date NOT NULL,
  slot text NOT NULL DEFAULT '',
  is_full boolean NOT NULL DEFAULT false,
  PRIMARY KEY(zone,day)
);

CREATE TABLE IF NOT EXISTS ship_rules (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  revision integer NOT NULL DEFAULT 1,
  actor integer REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ship_rules DEFAULT VALUES ON CONFLICT DO NOTHING;
