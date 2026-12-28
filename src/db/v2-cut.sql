-- Only row fingerprints and an audit trail. No customer records or URLs.
CREATE TABLE IF NOT EXISTS cut_checkpoints(
  id serial PRIMARY KEY,
  cycle text NOT NULL UNIQUE,
  actor integer NOT NULL REFERENCES users(id),
  saved_at timestamptz NOT NULL DEFAULT now(),
  manifest jsonb NOT NULL
);
