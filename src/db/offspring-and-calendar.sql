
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
