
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

-- Товарные правила существуют отдельно от объявлений в программе лояльности.
-- Старые объявления не могут изменить цену существующих товаров.
CREATE TABLE IF NOT EXISTS product_offers (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  rule JSONB NOT NULL,
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  CHECK (starts_on <= ends_on)
);
CREATE INDEX IF NOT EXISTS product_offers_period ON product_offers(ends_on,starts_on) WHERE enabled;
