-- Независимый контур. Начальные идентификаторы принадлежат только локальным примерам.
CREATE TABLE IF NOT EXISTS sku_config (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  breeder uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001',
  owner uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000002',
  CHECK(breeder<>owner),
  low integer NOT NULL DEFAULT 3 CHECK(low>0),
  high integer NOT NULL DEFAULT 11 CHECK(high>low+1),
  cities jsonb NOT NULL DEFAULT '{}',
  revision integer NOT NULL DEFAULT 1,
  price_version integer NOT NULL DEFAULT 0,
  stock_version integer NOT NULL DEFAULT 0,
  xml_version integer NOT NULL DEFAULT 0
);
-- Only initial demo data. Subsequent changes and an empty mapping must survive restart.
INSERT INTO sku_config(cities) VALUES ('{"москва":"00000000-0000-4000-b000-000000000101"}') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS sku_prices (
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price_type uuid NOT NULL,
  item uuid NOT NULL,
  variant uuid NOT NULL,
  pack uuid NOT NULL,
  coefficient integer NOT NULL CHECK(coefficient>0),
  cents bigint NOT NULL CHECK(cents>0 AND cents<=99999999999999),
  version integer NOT NULL,
  PRIMARY KEY(product_id,price_type)
);

-- Общая единица 1С, фасовка учитывается при чтении. Одна строка на оба вида цены.
CREATE TABLE IF NOT EXISTS sku_stock (
  item uuid NOT NULL, variant uuid NOT NULL, warehouse uuid NOT NULL,
  version integer NOT NULL,
  available integer NOT NULL CHECK(available>=0),
  lots jsonb NOT NULL,
  PRIMARY KEY(item,variant,warehouse)
);

CREATE TABLE IF NOT EXISTS sku_content (
  product_id integer PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  latest jsonb NOT NULL,
  manual text[] NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','missing','review')),
  hidden boolean NOT NULL DEFAULT false,
  line_id text,
  similar_ids integer[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS sku_history (
  id serial PRIMARY KEY, actor integer NOT NULL REFERENCES users(id),
  action text NOT NULL, version integer NOT NULL,
  product_id integer REFERENCES products(id) ON DELETE SET NULL,
  field text, at timestamptz NOT NULL DEFAULT now()
);
