
-- Family invitations are independent of permanent colleague referral codes.
CREATE TABLE IF NOT EXISTS iam_invitations (
  id serial PRIMARY KEY,
  token_hash bytea UNIQUE NOT NULL,
  breeder_id integer NOT NULL REFERENCES users(id),
  offspring_id integer REFERENCES offspring(id) ON DELETE SET NULL,
  kennel_id integer REFERENCES kennel_sites(id) ON DELETE SET NULL,
  species text NOT NULL CHECK (species IN ('cat','dog')),
  pet text, breed text, born_on date, color text, sex text,
  feed text, product_id integer REFERENCES products(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '336 hours',
  revoked_at timestamptz,
  accepted_at timestamptz, accepted_by integer REFERENCES users(id),
  CHECK (accepted_by IS DISTINCT FROM breeder_id),
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL)),
  CHECK (accepted_at IS NULL OR (revoked_at IS NULL AND accepted_at < expires_at))
);
CREATE INDEX IF NOT EXISTS iam_invitations_breeder ON iam_invitations(breeder_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS iam_invited_offspring ON iam_invitations(offspring_id)
  WHERE revoked_at IS NULL AND offspring_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS iam_pets (
  id serial PRIMARY KEY,
  owner_id integer NOT NULL REFERENCES users(id),
  invitation_id integer UNIQUE REFERENCES iam_invitations(id),
  breeder_id integer REFERENCES users(id),
  claimed_kennel text,
  species text, pet text, breed text, age text,
  revision integer NOT NULL DEFAULT 1,
  CHECK (owner_id <> breeder_id),
  UNIQUE (owner_id,id,breeder_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_application_pet ON iam_pets(owner_id) WHERE invitation_id IS NULL;

-- One recipient per family. A corrected link is still the same family for the loyalty ledger.
CREATE TABLE IF NOT EXISTS iam_attribution (
  owner_id integer PRIMARY KEY,
  pet_id integer NOT NULL,
  breeder_id integer NOT NULL,
  FOREIGN KEY (owner_id,pet_id,breeder_id) REFERENCES iam_pets(owner_id,id,breeder_id)
    ON UPDATE CASCADE
);
CREATE TABLE IF NOT EXISTS iam_attribution_cases (
  id serial PRIMARY KEY,
  pet_id integer NOT NULL REFERENCES iam_pets(id),
  reason text NOT NULL CHECK (length(trim(reason))>0),
  previous_breeder integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by integer REFERENCES users(id),
  decision text,
  new_breeder integer REFERENCES users(id),
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL)),
  CHECK (resolved_at IS NULL OR (decision IS NOT NULL AND length(trim(decision))>0))
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_open_case ON iam_attribution_cases(pet_id) WHERE resolved_at IS NULL;
