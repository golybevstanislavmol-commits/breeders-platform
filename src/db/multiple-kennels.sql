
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
