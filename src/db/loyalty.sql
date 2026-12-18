-- Уровни программы лояльности: критерии (все условия уровня должны выполняться) и что даёт уровень.
CREATE TABLE IF NOT EXISTS loyalty_tiers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  min_orders INTEGER NOT NULL DEFAULT 0,
  min_turnover INTEGER NOT NULL DEFAULT 0,
  min_referrals INTEGER NOT NULL DEFAULT 0,
  min_profile INTEGER NOT NULL DEFAULT 0,
  order_pct NUMERIC(5,2) NOT NULL DEFAULT 3,
  max_redeem_pct INTEGER NOT NULL DEFAULT 100,
  perks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO loyalty_tiers (name, sort, min_orders, min_turnover, min_referrals, min_profile, order_pct, max_redeem_pct, perks)
SELECT * FROM (VALUES
  ('Старт', 0, 0, 0, 0, 0, 3.00, 50, NULL),
  ('Серебро', 10, 1, 30000, 0, 80, 4.00, 70, 'Акции для участников уровня'),
  ('Золото', 20, 3, 100000, 2, 100, 5.00, 100, 'Персональные акции и ранний доступ к новинкам')
) v(name, sort, min_orders, min_turnover, min_referrals, min_profile, order_pct, max_redeem_pct, perks)
WHERE NOT EXISTS (SELECT 1 FROM loyalty_tiers);
-- Уровень, закреплённый вручную (иначе считается автоматически).
ALTER TABLE users ADD COLUMN IF NOT EXISTS tier_id INTEGER REFERENCES loyalty_tiers(id) ON DELETE SET NULL;
