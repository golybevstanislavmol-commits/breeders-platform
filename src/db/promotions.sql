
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
