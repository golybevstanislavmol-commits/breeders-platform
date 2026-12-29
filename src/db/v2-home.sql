ALTER TABLE users ADD COLUMN IF NOT EXISTS home_closed_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS home_opt_out boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS home_preferences(
  user_id integer NOT NULL REFERENCES users(id), kind text NOT NULL,
  start_page text NOT NULL DEFAULT 'home', blocks text[],
  visits integer NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,kind)
);
ALTER TABLE iam_pets ADD COLUMN IF NOT EXISTS weight_grams integer CHECK(weight_grams>0);
ALTER TABLE iam_pets ADD COLUMN IF NOT EXISTS diet text;
ALTER TABLE iam_pets ADD COLUMN IF NOT EXISTS food_id integer REFERENCES products(id);
ALTER TABLE iam_pets ADD COLUMN IF NOT EXISTS born date;
-- Backfill previously accepted invitations only once. An owner may later
-- correct or remove the date without having it restored at the next startup.
WITH first_run AS (
  INSERT INTO settings(key,value) VALUES('v2_pet_birth_from_invitation','1')
    ON CONFLICT DO NOTHING RETURNING key
)
UPDATE iam_pets p SET born=i.born_on FROM iam_invitations i
 WHERE EXISTS(SELECT FROM first_run) AND p.invitation_id=i.id AND p.owner_id=i.accepted_by
   AND p.born IS NULL AND i.born_on IS NOT NULL;
ALTER TABLE iam_pets ADD COLUMN IF NOT EXISTS archived timestamptz;
ALTER TABLE iam_pets ADD COLUMN IF NOT EXISTS photo bytea;
-- Одна запись из заявки и любое количество дополнительных карточек.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='iam_pets'::regclass AND attname='home_extra') THEN
   ALTER TABLE iam_pets ADD COLUMN home_extra boolean NOT NULL DEFAULT false;
   DROP INDEX IF EXISTS iam_application_pet;
   CREATE UNIQUE INDEX iam_application_pet ON iam_pets(owner_id) WHERE invitation_id IS NULL AND NOT home_extra;
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS home_events(
  id serial PRIMARY KEY, pet_id integer NOT NULL REFERENCES iam_pets(id),
  title text NOT NULL, day date NOT NULL, lead_days integer NOT NULL CHECK (lead_days BETWEEN 0 AND 365),
  channels text[] NOT NULL DEFAULT '{}', done boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS home_pet_events ON home_events(pet_id,day);
CREATE TABLE IF NOT EXISTS home_pages(
  kennel_id integer PRIMARY KEY REFERENCES kennel_sites(id) ON DELETE CASCADE,
  draft jsonb NOT NULL DEFAULT '{}', published jsonb, image bytea, published_image bytea
);
CREATE TABLE IF NOT EXISTS home_babies(
  baby_id integer PRIMARY KEY REFERENCES offspring(id) ON DELETE CASCADE,
  kennel_id integer NOT NULL REFERENCES kennel_sites(id) ON DELETE CASCADE,
  visible boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS home_inquiries(
  id serial PRIMARY KEY, kennel_id integer NOT NULL REFERENCES kennel_sites(id),
  baby_id integer REFERENCES offspring(id) ON DELETE SET NULL,
  contact text NOT NULL, message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
-- Keep a single working queue, including enquiries from before the switch.
-- Contact is free text, never turn it into a telephone or mail link.
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS home_id INTEGER REFERENCES home_inquiries(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS inquiries_home ON inquiries(home_id) WHERE home_id IS NOT NULL;
INSERT INTO inquiries(home_id,kennel_id,user_id,offspring_id,litter_id,name,message,created_at,source)
  SELECT h.id,k.id,k.user_id,o.id,o.litter_id,h.contact,h.message,h.created_at,'club'
  FROM home_inquiries h JOIN kennel_sites k ON k.id=h.kennel_id
  LEFT JOIN offspring o ON o.id=h.baby_id AND o.kennel_id=k.id AND o.user_id=k.user_id
  WHERE NOT EXISTS (SELECT FROM inquiries i WHERE i.home_id=h.id)
  ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS home_reviews(
  id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id), kind text NOT NULL,
  product_id integer NOT NULL REFERENCES products(id), rating integer NOT NULL CHECK(rating BETWEEN 1 AND 5),
  body text NOT NULL, media bytea, mime text, status text NOT NULL DEFAULT 'pending',
  reason text, purchased boolean NOT NULL DEFAULT false, reward integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS home_product_reviews ON home_reviews(product_id,status);
CREATE TABLE IF NOT EXISTS home_reports(
  id serial PRIMARY KEY, review_id integer NOT NULL REFERENCES home_reviews(id),
  reporter integer NOT NULL REFERENCES users(id), reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz
);
CREATE TABLE IF NOT EXISTS home_requests(
  id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id),
  action text NOT NULL, note text, status text NOT NULL DEFAULT 'pending',
  actor integer REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz, restored_at timestamptz
);
CREATE TABLE IF NOT EXISTS home_history(
  id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id),actor integer NOT NULL REFERENCES users(id),
  action text NOT NULL, entity integer, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS home_transfers (
  secret text PRIMARY KEY,
  pet_id integer NOT NULL REFERENCES iam_pets(id) ON DELETE CASCADE,
  share_food boolean NOT NULL, share_photo boolean NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '48 hours'
);
