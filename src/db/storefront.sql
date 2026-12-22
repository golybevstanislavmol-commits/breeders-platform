ALTER TABLE products ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS sku TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS url TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS in_stock BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS features JSONB NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN IF NOT EXISTS images JSONB NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN IF NOT EXISTS pet TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT;
-- Из выгрузки: остаток на складе (NULL — неизвестен, не ограничиваем), вес с упаковкой, штрихкод.
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock INTEGER;
ALTER TABLE products ADD COLUMN IF NOT EXISTS store_stock JSONB;
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_snapshot_at timestamptz;
ALTER TABLE products ADD COLUMN IF NOT EXISTS weight NUMERIC(10,3);
ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT;
-- Фасовки одного товара: у вариантов одинаковый номер группы (id первого товара группы). Задаётся в админке,
-- выгрузка его не трогает.
ALTER TABLE products ADD COLUMN IF NOT EXISTS variant_group INTEGER;
CREATE INDEX IF NOT EXISTS products_variant_group_idx ON products(variant_group);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL CHECK (qty > 0 AND qty <= 999),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);
-- Корзина как на маркетплейсах: заказываем только отмеченные товары.
ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS selected BOOLEAN NOT NULL DEFAULT true;
-- Способ получения, получатель, дата, оплата — подробности оформления заказа.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}';
-- Адресная книга участника: адреса можно править, у адреса — комментарий для курьера.
CREATE TABLE IF NOT EXISTS user_addresses (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  city TEXT NOT NULL DEFAULT '', street TEXT NOT NULL DEFAULT '', flat TEXT NOT NULL DEFAULT '',
  entrance TEXT NOT NULL DEFAULT '', floor TEXT NOT NULL DEFAULT '', intercom TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_addresses_user_idx ON user_addresses(user_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS addr_seeded BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE user_addresses ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS products_external_idx ON products(external_id);
CREATE INDEX IF NOT EXISTS points_user_idx ON points(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS points_once_idx ON points(user_id, reason, ref_type, ref_id)
  WHERE reason IN ('registration','order','review','referral','referral_welcome','redeem','refund');
CREATE UNIQUE INDEX IF NOT EXISTS points_once_ref_order_idx ON points(user_id, reason, ref_type, ref_id)
  WHERE reason = 'referral_order';

-- Один product.id навсегда соответствует одной позиции 1С. external_id — только ключ контента.
ALTER TABLE products ADD COLUMN IF NOT EXISTS onec_ref uuid;
ALTER TABLE products ADD COLUMN IF NOT EXISTS onec_pack uuid;
ALTER TABLE products ADD COLUMN IF NOT EXISTS onec_variant uuid;
ALTER TABLE products ADD COLUMN IF NOT EXISTS onec_units integer CHECK (onec_units > 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS onec_issue text;
CREATE UNIQUE INDEX IF NOT EXISTS products_onec_idx ON products
  (onec_ref, onec_pack, coalesce(onec_variant,'00000000-0000-0000-0000-000000000000'::uuid))
  WHERE onec_ref IS NOT NULL;

-- Справочник сохраняется и после продажи последней упаковки для истории заказов.
CREATE TABLE IF NOT EXISTS onec_series (
  id uuid PRIMARY KEY,
  label text NOT NULL,
  expiry date NOT NULL
);
-- Партии общие для фасовок. Количество по GUID серии хранится в единицах 1С.
CREATE TABLE IF NOT EXISTS onec_series_stock (
  item uuid NOT NULL,
  variant uuid NOT NULL,
  warehouse uuid NOT NULL,
  tracked boolean,
  lots jsonb NOT NULL,
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (item, variant, warehouse)
);
ALTER TABLE onec_series_stock ADD COLUMN IF NOT EXISTS allocated jsonb NOT NULL DEFAULT '{}';
ALTER TABLE onec_series_stock ADD COLUMN IF NOT EXISTS available numeric;
