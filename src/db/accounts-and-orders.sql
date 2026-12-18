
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
