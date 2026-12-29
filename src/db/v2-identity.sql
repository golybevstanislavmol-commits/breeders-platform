
-- Local SMS sink only. The parent challenge controls lifetime and single use.
CREATE TABLE IF NOT EXISTS iam_sms_outbox (
  challenge_id integer PRIMARY KEY REFERENCES phone_challenges(id) ON DELETE CASCADE,
  purpose text NOT NULL,
  phone text NOT NULL,
  code text NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS iam_otp_failures (
  phone text PRIMARY KEY,
  failures integer NOT NULL,
  last_failure timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS iam_identity_cases (
  id serial PRIMARY KEY,
  reason text NOT NULL CHECK (reason IN ('dispute','lost','archive','assign','sms')),
  phone text NOT NULL,
  old_phone text,
  user_id integer REFERENCES users(id),
  access_epoch integer,
  created timestamptz NOT NULL DEFAULT now(),
  decision text CHECK (decision IN ('retain','release','change','close')),
  evidence text,
  reviewed_by integer REFERENCES users(id),
  reviewed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_identity_open
  ON iam_identity_cases (phone,reason) WHERE decision IS NULL;
CREATE INDEX IF NOT EXISTS iam_phone_history ON iam_identity_cases(phone,decision);

-- A released login may be verified for a fresh account but never reclaims
-- former purchases by a matching phone string.
CREATE TABLE IF NOT EXISTS iam_retired_phones (
  phone text PRIMARY KEY,
  retired_at timestamptz NOT NULL DEFAULT now()
);

-- An approved archive-only request is never a login, recovery channel
-- or messaging address. A missing group revokes access at read time.
ALTER TABLE iam_identity_cases ADD COLUMN IF NOT EXISTS archive_group_id int;
CREATE UNIQUE INDEX IF NOT EXISTS iam_archive_per_phone ON iam_identity_cases(phone)
  WHERE reason='archive' AND archive_group_id IS NOT NULL AND decision='retain';
CREATE INDEX IF NOT EXISTS iam_archive_per_member ON iam_identity_cases(user_id)
  WHERE reason='archive' AND archive_group_id IS NOT NULL;
