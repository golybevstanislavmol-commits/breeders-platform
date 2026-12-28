CREATE TABLE IF NOT EXISTS iam_memberships (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('breeder','owner')),
  status text NOT NULL CHECK (status IN ('pending','clarify','denied','approved')),
  basis text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY(user_id,kind)
);
CREATE TABLE IF NOT EXISTS iam_active (
  user_id integer PRIMARY KEY, kind text NOT NULL, epoch integer NOT NULL DEFAULT 1,
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS iam_applications (
  id serial PRIMARY KEY, user_id integer NOT NULL, kind text NOT NULL,
  details jsonb NOT NULL, assigned_to integer REFERENCES users(id),
  reason text, submitted timestamptz NOT NULL DEFAULT now(),
  updated timestamptz NOT NULL DEFAULT now(), target text,
  UNIQUE(user_id,kind),
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS iam_application_events (
  id serial PRIMARY KEY, application_id integer NOT NULL REFERENCES iam_applications(id) ON DELETE CASCADE,
  actor integer NOT NULL REFERENCES users(id), action text NOT NULL, revision integer NOT NULL,
  data jsonb NOT NULL DEFAULT '{}', created timestamptz NOT NULL DEFAULT now(),
  UNIQUE(application_id, revision)
);
CREATE TABLE IF NOT EXISTS iam_approval_notices (
  user_id integer NOT NULL, kind text NOT NULL,
  channel text NOT NULL CHECK(channel IN ('telegram','sms')),
  message text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,kind), FOREIGN KEY (user_id,kind) REFERENCES iam_memberships(user_id,kind)
);
CREATE TABLE IF NOT EXISTS iam_questions (
  id serial PRIMARY KEY, user_id integer REFERENCES users(id), contact text,
  question text NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS iam_absences (
  manager_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  until_at timestamptz NOT NULL
);
ALTER TABLE iam_applications ADD COLUMN IF NOT EXISTS due_at timestamptz;
