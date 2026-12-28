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

-- Тестовый остаток не создаёт связи с номенклатурой 1С. История установки
-- остаётся и после удаления строки, поэтому повтор запроса ничего не восстановит.
CREATE TABLE IF NOT EXISTS sku_demo_stock (
  product_id integer PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  item uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  external_id text NOT NULL,
  sku text NOT NULL,
  warehouse uuid NOT NULL,
  available integer NOT NULL CHECK(available IN (0,1,5,12))
);
CREATE UNIQUE INDEX IF NOT EXISTS sku_demo_installed ON sku_history(action) WHERE action='demo-stock';

-- В режиме импорта запрещаем тестовые остатки целиком, включая позиции, которых
-- не было в снимке. Проверяем это при чтении и при установке одним правилом.
CREATE OR REPLACE VIEW sku_demo_eligible AS
SELECT p.id,p.external_id,p.sku,p.brand,p.name,p.pack,p.price,o.price AS owner_price,
  (c.cities->>'москва')::uuid AS warehouse
FROM products p JOIN iam_owner_prices o ON o.product_id=p.id CROSS JOIN sku_config c
WHERE p.active AND p.onec_issue IS NULL AND p.onec_ref IS NULL AND p.onec_pack IS NULL
  AND p.onec_variant IS NULL AND p.onec_units IS NULL
  AND NOT EXISTS (SELECT FROM sku_prices s WHERE s.product_id=p.id)
  AND NOT EXISTS (SELECT FROM sku_content m WHERE m.product_id=p.id AND (m.hidden OR m.state<>'active'))
  AND NOT EXISTS (SELECT FROM settings WHERE key='feed_url' AND coalesce(trim(value),'')<>'')
  AND c.stock_version=0 AND c.price_version=0 AND c.xml_version=0
  AND c.cities->>'москва'='00000000-0000-4000-b000-000000000101'
  AND c.breeder='00000000-0000-4000-8000-000000000001'
  AND c.owner='00000000-0000-4000-8000-000000000002';

CREATE OR REPLACE VIEW sku_inventory AS
SELECT p.id AS product_id,s.item,s.variant,s.warehouse,s.available,s.lots,p.onec_units AS units,false AS demo
FROM products p JOIN sku_stock s ON s.item=p.onec_ref
  AND s.variant=coalesce(p.onec_variant,'00000000-0000-0000-0000-000000000000'::uuid)
UNION ALL
SELECT d.product_id,d.item,'00000000-0000-0000-0000-000000000000'::uuid,d.warehouse,d.available,'[]'::jsonb,1,true
FROM sku_demo_stock d JOIN sku_demo_eligible p ON p.id=d.product_id AND p.external_id=d.external_id
  AND p.sku=d.sku AND p.warehouse=d.warehouse;
