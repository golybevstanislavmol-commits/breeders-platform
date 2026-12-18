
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
