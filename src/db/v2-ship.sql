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

-- A reopening cannot revive invitations sent before a closure or relocation.
ALTER TABLE ship_points ADD COLUMN IF NOT EXISTS generation integer NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION ship_point_generation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.generation := OLD.generation + CASE WHEN NEW.generation IS DISTINCT FROM OLD.generation OR (OLD.enabled AND NOT NEW.enabled) OR
   (OLD.city,OLD.address,OLD.warehouse) IS DISTINCT FROM (NEW.city,NEW.address,NEW.warehouse)
   THEN 1 ELSE 0 END;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER ship_point_generation BEFORE UPDATE ON ship_points
 FOR EACH ROW EXECUTE FUNCTION ship_point_generation();
-- One effective pickup warehouse for checkout, operations and order lists.
-- Mirror sku.normalizeCity, including Russian letters on databases with locale C.
CREATE OR REPLACE FUNCTION ship_point_warehouse(explicit_id uuid, city_name text, cities jsonb)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT coalesce(explicit_id, (cities->>translate(
   trim(regexp_replace(city_name,'[[:space:]]+',' ','g')),
   'ABCDEFGHIJKLMNOPQRSTUVWXYZАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё',
   'abcdefghijklmnopqrstuvwxyzабвгдеежзийклмнопрстуфхцчшщъыьэюяе'))::uuid)
$$;
CREATE OR REPLACE VIEW ship_effective_points AS
 SELECT p.*,ship_point_warehouse(p.warehouse,p.city,c.cities) AS effective_warehouse
 FROM sku_config c CROSS JOIN ship_points p WHERE c.id;

-- A removal followed by a restoration must not reactivate an old invitation.
CREATE OR REPLACE FUNCTION ship_point_city_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE ship_points p SET generation=generation+1 WHERE p.warehouse IS NULL AND
   ship_point_warehouse(NULL,p.city,OLD.cities) IS DISTINCT FROM ship_point_warehouse(NULL,p.city,NEW.cities);
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER ship_point_city_changed AFTER UPDATE OF cities ON sku_config
 FOR EACH ROW WHEN (OLD.cities IS DISTINCT FROM NEW.cities) EXECUTE FUNCTION ship_point_city_changed();

CREATE OR REPLACE FUNCTION ship_on_hold(d jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce(d->>'method'='pickup' AND d->>'point' IS NOT NULL AND NOT EXISTS(
    SELECT FROM ship_effective_points p WHERE p.point=d->>'point' AND p.enabled
      AND p.generation::text=coalesce(d->>'pointGeneration','0')
      AND p.effective_warehouse::text=d->>'warehouse'
 ),false)
$$;
