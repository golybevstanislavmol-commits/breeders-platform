const { Pool } = require('pg');

const pool = new Pool({
  types: require('./money').types,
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

ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_epoch integer NOT NULL DEFAULT 0;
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

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='products' AND column_name='price' AND data_type='integer') THEN
   ALTER TABLE products ALTER COLUMN price TYPE numeric(14,2);
 END IF;
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='orders' AND column_name='total' AND data_type='integer') THEN
   ALTER TABLE orders ALTER COLUMN total TYPE numeric(14,2);
 END IF;
END $$;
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
ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout_key_idx ON orders(user_id, checkout_key)
  WHERE checkout_key IS NOT NULL;

-- Гостевые контакты не имеют логина и не подтверждают владение номером.
ALTER TABLE users ADD COLUMN IF NOT EXISTS desk_guest boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by integer REFERENCES users(id);
CREATE UNIQUE INDEX IF NOT EXISTS desk_checkout_once ON orders(created_by,checkout_key)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_customer ON orders(user_id,id DESC);
CREATE TABLE IF NOT EXISTS order_events (
  id bigserial PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor integer NOT NULL REFERENCES users(id), created timestamptz NOT NULL DEFAULT now(),
  from_status text, status text NOT NULL, note text
);
CREATE INDEX IF NOT EXISTS order_history ON order_events(order_id,id DESC);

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
ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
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

-- Сайт питомника
CREATE TABLE IF NOT EXISTS kennel_sites (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT UNIQUE NOT NULL,
  published BOOLEAN NOT NULL DEFAULT false,
  title TEXT NOT NULL,
  tagline TEXT,
  about TEXT,
  city TEXT,
  breeds TEXT,
  species TEXT NOT NULL DEFAULT 'dog',
  color TEXT NOT NULL DEFAULT '#61CCF5',
  cover_key TEXT,
  announcement TEXT,
  phone TEXT,
  email TEXT,
  social_tg TEXT,
  social_vk TEXT,
  social_inst TEXT,
  website TEXT,
  apply_open BOOLEAN NOT NULL DEFAULT true,
  apply_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS animals (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  species TEXT NOT NULL DEFAULT 'dog',
  breed TEXT,
  sex TEXT NOT NULL DEFAULT 'f',
  color TEXT,
  birth_date DATE,
  reg_no TEXT,
  titles TEXT,
  health TEXT,
  sire TEXT,
  dam TEXT,
  about TEXT,
  is_public BOOLEAN NOT NULL DEFAULT true,
  retired BOOLEAN NOT NULL DEFAULT false,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS site_litters (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'born',
  breed TEXT,
  sire_id INTEGER REFERENCES animals(id) ON DELETE SET NULL,
  dam_id INTEGER REFERENCES animals(id) ON DELETE SET NULL,
  sire_name TEXT,
  dam_name TEXT,
  birth_date DATE,
  expected TEXT,
  total INTEGER,
  available INTEGER,
  price TEXT,
  about TEXT,
  is_public BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS photos (
  id SERIAL PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  album TEXT,
  animal_id INTEGER REFERENCES animals(id) ON DELETE CASCADE,
  litter_id INTEGER REFERENCES site_litters(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  width INTEGER, height INTEGER,
  data BYTEA NOT NULL,
  thumb BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS photos_user_idx ON photos(user_id);
CREATE INDEX IF NOT EXISTS photos_animal_idx ON photos(animal_id);
CREATE INDEX IF NOT EXISTS photos_litter_idx ON photos(litter_id);
CREATE TABLE IF NOT EXISTS inquiries (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  city TEXT,
  interest TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inquiries_user_idx ON inquiries(user_id);
ALTER TABLE kennel_sites ADD COLUMN IF NOT EXISTS whatsapp TEXT;
ALTER TABLE kennel_sites ADD COLUMN IF NOT EXISTS max_link TEXT;

-- Малыши помёта (поштучно), анкета и лист ожидания, календарь
CREATE TABLE IF NOT EXISTS offspring (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  litter_id INTEGER NOT NULL REFERENCES site_litters(id) ON DELETE CASCADE,
  name TEXT,
  sex TEXT NOT NULL DEFAULT 'm',
  color TEXT,
  klass TEXT,
  price INTEGER,
  status TEXT NOT NULL DEFAULT 'available',
  inquiry_id INTEGER REFERENCES inquiries(id) ON DELETE SET NULL,
  note TEXT,
  is_public BOOLEAN NOT NULL DEFAULT true,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offspring_litter_idx ON offspring(litter_id);
ALTER TABLE photos ADD COLUMN IF NOT EXISTS offspring_id INTEGER REFERENCES offspring(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS photos_offspring_idx ON photos(offspring_id);
ALTER TABLE site_litters ADD COLUMN IF NOT EXISTS mating_date DATE;
ALTER TABLE site_litters ADD COLUMN IF NOT EXISTS gohome_date DATE;
ALTER TABLE kennel_sites ADD COLUMN IF NOT EXISTS form_fields JSONB;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS answers JSONB;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS want_sex TEXT;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS want_color TEXT;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS want_class TEXT;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS litter_id INTEGER REFERENCES site_litters(id) ON DELETE SET NULL;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS offspring_id INTEGER REFERENCES offspring(id) ON DELETE SET NULL;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS waitlisted_at TIMESTAMPTZ;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'site';
CREATE TABLE IF NOT EXISTS events (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'other',
  title TEXT,
  date DATE NOT NULL,
  animal_id INTEGER REFERENCES animals(id) ON DELETE CASCADE,
  litter_id INTEGER REFERENCES site_litters(id) ON DELETE CASCADE,
  repeat_days INTEGER,
  note TEXT,
  done BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_user_date_idx ON events(user_id, date);
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_chat_id BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_link_code TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_digest_date DATE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_freq TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_hour SMALLINT NOT NULL DEFAULT 9;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_wday SMALLINT NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS users_tg_link_idx ON users(tg_link_code) WHERE tg_link_code IS NOT NULL;
-- Вход в кабинет внутри Telegram (Mini App): какой Telegram привязан ко входу.
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_user_id BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_auto BOOLEAN NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS users_tg_user_idx ON users(tg_user_id) WHERE tg_user_id IS NOT NULL;

-- Несколько питомников у одного заводчика: у питомника свой id, всё содержимое привязано к нему.
ALTER TABLE kennel_sites ADD COLUMN IF NOT EXISTS id SERIAL;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='kennel_sites'::regclass AND contype='p'
             AND pg_get_constraintdef(oid) LIKE '%user_id%') THEN
    ALTER TABLE kennel_sites DROP CONSTRAINT kennel_sites_pkey;
    ALTER TABLE kennel_sites ADD PRIMARY KEY (id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS kennel_sites_user_idx ON kennel_sites(user_id);
ALTER TABLE animals ADD COLUMN IF NOT EXISTS kennel_id INTEGER REFERENCES kennel_sites(id) ON DELETE CASCADE;
ALTER TABLE site_litters ADD COLUMN IF NOT EXISTS kennel_id INTEGER REFERENCES kennel_sites(id) ON DELETE CASCADE;
ALTER TABLE offspring ADD COLUMN IF NOT EXISTS kennel_id INTEGER REFERENCES kennel_sites(id) ON DELETE CASCADE;
ALTER TABLE photos ADD COLUMN IF NOT EXISTS kennel_id INTEGER REFERENCES kennel_sites(id) ON DELETE CASCADE;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS kennel_id INTEGER REFERENCES kennel_sites(id) ON DELETE CASCADE;
ALTER TABLE events ADD COLUMN IF NOT EXISTS kennel_id INTEGER REFERENCES kennel_sites(id) ON DELETE CASCADE;
UPDATE animals x SET kennel_id=k.id FROM kennel_sites k WHERE x.kennel_id IS NULL AND k.user_id=x.user_id;
UPDATE site_litters x SET kennel_id=k.id FROM kennel_sites k WHERE x.kennel_id IS NULL AND k.user_id=x.user_id;
UPDATE offspring x SET kennel_id=k.id FROM kennel_sites k WHERE x.kennel_id IS NULL AND k.user_id=x.user_id;
UPDATE photos x SET kennel_id=k.id FROM kennel_sites k WHERE x.kennel_id IS NULL AND k.user_id=x.user_id;
UPDATE inquiries x SET kennel_id=k.id FROM kennel_sites k WHERE x.kennel_id IS NULL AND k.user_id=x.user_id;
UPDATE events x SET kennel_id=k.id FROM kennel_sites k WHERE x.kennel_id IS NULL AND k.user_id=x.user_id;
CREATE INDEX IF NOT EXISTS animals_kennel_idx ON animals(kennel_id);
CREATE INDEX IF NOT EXISTS site_litters_kennel_idx ON site_litters(kennel_id);
CREATE INDEX IF NOT EXISTS offspring_kennel_idx ON offspring(kennel_id);
CREATE INDEX IF NOT EXISTS photos_kennel_idx ON photos(kennel_id);
CREATE INDEX IF NOT EXISTS inquiries_kennel_idx ON inquiries(kennel_id);
CREATE INDEX IF NOT EXISTS events_kennel_idx ON events(kennel_id, date);
-- Уровни программы лояльности: критерии (все условия уровня должны выполняться) и что даёт уровень.
CREATE TABLE IF NOT EXISTS loyalty_tiers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  min_orders INTEGER NOT NULL DEFAULT 0,
  min_turnover INTEGER NOT NULL DEFAULT 0,
  min_referrals INTEGER NOT NULL DEFAULT 0,
  min_profile INTEGER NOT NULL DEFAULT 0,
  order_pct NUMERIC(5,2) NOT NULL DEFAULT 3,
  max_redeem_pct INTEGER NOT NULL DEFAULT 100,
  perks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO loyalty_tiers (name, sort, min_orders, min_turnover, min_referrals, min_profile, order_pct, max_redeem_pct, perks)
SELECT * FROM (VALUES
  ('Старт', 0, 0, 0, 0, 0, 3.00, 50, NULL),
  ('Серебро', 10, 1, 30000, 0, 80, 4.00, 70, 'Акции для участников уровня'),
  ('Золото', 20, 3, 100000, 2, 100, 5.00, 100, 'Персональные акции и ранний доступ к новинкам')
) v(name, sort, min_orders, min_turnover, min_referrals, min_profile, order_pct, max_redeem_pct, perks)
WHERE NOT EXISTS (SELECT 1 FROM loyalty_tiers);
-- Уровень, закреплённый вручную (иначе считается автоматически).
ALTER TABLE users ADD COLUMN IF NOT EXISTS tier_id INTEGER REFERENCES loyalty_tiers(id) ON DELETE SET NULL;

-- Поиск: документ товара для полнотекстового поиска (русский словарь) и журнал запросов.
ALTER TABLE products ADD COLUMN IF NOT EXISTS search_doc TSVECTOR;
CREATE INDEX IF NOT EXISTS products_search_idx ON products USING GIN (search_doc);
CREATE TABLE IF NOT EXISTS search_log (
  id SERIAL PRIMARY KEY,
  q TEXT NOT NULL,
  found INTEGER NOT NULL,
  user_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS search_log_created_idx ON search_log (created_at);

-- Настройки, которые меняются из админки (например, ссылка на выгрузку каталога).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Акции: для всех, для выбранных уровней или персонально одному участнику.
CREATE TABLE IF NOT EXISTS promotions (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT,
  tier_ids INTEGER[] NOT NULL DEFAULT '{}',
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  starts_on DATE,
  ends_on DATE,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

// Тестовый каталог (товары KLATZ! с kotmatros.ru) — до подключения XML-выгрузки.
// Новые товары добавляются; у существующих обновляются описание, фото и характеристики,
// а цена, название и видимость, заданные в админке, не трогаются.
async function seedTestCatalog() {
  const { petOf, categoryOf } = require('./catalog');
  const list = require('../data/test-catalog.json');
  for (const [i, p] of list.entries()) {
    await pool.query(
      `INSERT INTO products (external_id, sku, brand, name, pack, price, url, image, sort, description, features, images, pet, category)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (external_id) DO UPDATE SET sku=EXCLUDED.sku, url=EXCLUDED.url, image=EXCLUDED.image,
         description=EXCLUDED.description, features=EXCLUDED.features, images=EXCLUDED.images,
         pet=EXCLUDED.pet, category=EXCLUDED.category`,
      [p.external_id, p.sku, p.brand, p.name, p.pack, p.price, p.url, p.image, 10 + i,
       p.description || null, JSON.stringify(p.features || []), JSON.stringify(p.images || []), petOf(p), categoryOf(p)]);
  }
  // Старые товары-заглушки больше не показываем.
  await pool.query(`UPDATE products SET active=false WHERE external_id IS NULL AND name LIKE '%(пример)'`);
}

async function migrate() {
  await pool.query(SCHEMA);
  await pool.query(require('./onec/archive').schema);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS desk_contact_id integer UNIQUE
    REFERENCES archive_contacts(id) ON DELETE SET NULL`);
  await pool.query(require('./phones').schema);
  await pool.query(require('./analytics').schema);
  // Тестовый каталог — только пока не подключена настоящая выгрузка.
  const { rows } = await pool.query("SELECT value FROM settings WHERE key='feed_url'");
  const feed = rows[0] ? rows[0].value : process.env.CATALOG_FEED_URL;
  if (!feed) await seedTestCatalog();
}

module.exports = { pool, migrate };
