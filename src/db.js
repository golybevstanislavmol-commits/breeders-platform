const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT,
  role TEXT NOT NULL DEFAULT 'breeder',
  is_admin BOOLEAN NOT NULL DEFAULT false,
  kennel TEXT,
  breeds TEXT,
  social_tg TEXT,
  social_vk TEXT,
  social_inst TEXT,
  social_other TEXT,
  followers INTEGER,
  referral_code TEXT UNIQUE NOT NULL,
  referred_by INTEGER REFERENCES users(id),
  source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  brand TEXT NOT NULL,
  name TEXT NOT NULL,
  pack TEXT,
  price INTEGER NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  items JSONB NOT NULL,
  address TEXT NOT NULL,
  comment TEXT,
  total INTEGER NOT NULL,
  points_used INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  manager_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS litters (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  breed TEXT NOT NULL,
  birth_date DATE NOT NULL,
  puppies INTEGER NOT NULL,
  handover_date DATE,
  status TEXT NOT NULL DEFAULT 'pending',
  order_id INTEGER REFERENCES orders(id),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reviews (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER REFERENCES products(id),
  network TEXT NOT NULL,
  url TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'video',
  erid TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reject_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS points (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref_type TEXT,
  ref_id INTEGER,
  comment TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE products ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS sku TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS url TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS in_stock BOOLEAN NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS products_external_idx ON products(external_id);
CREATE INDEX IF NOT EXISTS points_user_idx ON points(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS points_once_idx ON points(user_id, reason, ref_type, ref_id)
  WHERE reason IN ('registration','order','review','referral','referral_welcome','redeem','refund');
CREATE UNIQUE INDEX IF NOT EXISTS points_once_ref_order_idx ON points(user_id, reason, ref_type, ref_id)
  WHERE reason = 'referral_order';
`;

// Тестовый каталог (товары KLATZ! с kotmatros.ru) — до подключения XML-выгрузки.
// Добавляем только новые товары: правки цен в админке не затираются.
async function seedTestCatalog() {
  const list = require('../data/test-catalog.json');
  for (const [i, p] of list.entries()) {
    await pool.query(
      `INSERT INTO products (external_id, sku, brand, name, pack, price, url, image, sort)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (external_id) DO NOTHING`,
      [p.external_id, p.sku, p.brand, p.name, p.pack, p.price, p.url, p.image, 10 + i]);
  }
  // Старые товары-заглушки больше не показываем в заказе.
  await pool.query(`UPDATE products SET active=false WHERE external_id IS NULL AND name LIKE '%(пример)'`);
}

async function migrate() {
  await pool.query(SCHEMA);
  await seedTestCatalog();
}

module.exports = { pool, migrate };
