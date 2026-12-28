CREATE TABLE IF NOT EXISTS ret_policy (
  singleton bool PRIMARY KEY DEFAULT true CHECK(singleton),
  hours integer NOT NULL CHECK(hours BETWEEN 1 AND 2160),
  actor integer REFERENCES users(id), changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ret_policy(hours) VALUES (72) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS ret_claims (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES led_credits(order_id),
  parent integer REFERENCES ret_claims(id),
  kind text NOT NULL CHECK(kind IN ('shortage','physical')),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','denied','approved','closed')),
  actor integer REFERENCES users(id),
  reason text NOT NULL,
  method text,
  place text,
  hours text,
  planned timestamptz,
  total bigint NOT NULL CHECK(total>=0),
  approved_by integer REFERENCES users(id),
  approved_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ret_order ON ret_claims(order_id,id);
CREATE TABLE IF NOT EXISTS ret_events (
  id serial PRIMARY KEY,
  claim_id integer NOT NULL REFERENCES ret_claims(id),
  actor integer REFERENCES users(id),
  action text NOT NULL,
  info jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ret_case_events ON ret_events(claim_id,id);
-- One indivisible paid unit is the smallest possible warehouse tranche.
CREATE TABLE IF NOT EXISTS ret_units (
  id serial PRIMARY KEY,
  claim_id integer NOT NULL REFERENCES ret_claims(id),
  order_id integer NOT NULL REFERENCES led_credits(order_id),
  product integer NOT NULL,
  ordinal integer NOT NULL CHECK(ordinal>0),
  title text NOT NULL,
  cash bigint NOT NULL CHECK(cash>=0),
  points_share bigint NOT NULL CHECK(points_share>=0),
  discount bigint NOT NULL CHECK(discount>=0),
  manual jsonb, external jsonb,
  accepted_at timestamptz, due_at timestamptz,
  kept text, voided boolean NOT NULL DEFAULT false,
  issue text, corrected_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS ret_once ON ret_units(order_id,product,ordinal) WHERE NOT voided AND kept IS NULL;
CREATE INDEX IF NOT EXISTS ret_claim_units ON ret_units(claim_id,id);
CREATE TABLE IF NOT EXISTS ret_sources (
  source text NOT NULL CHECK(source IN ('warehouse','onec','sber')),
  event text NOT NULL,
  order_id integer NOT NULL REFERENCES led_credits(order_id),
  unit_id integer REFERENCES ret_units(id),
  data jsonb NOT NULL,
  PRIMARY KEY(source,event)
);
CREATE TABLE IF NOT EXISTS ret_payouts (
  id serial PRIMARY KEY,
  unit_id integer NOT NULL REFERENCES ret_units(id),
  origin text NOT NULL, operation text NOT NULL, amount bigint NOT NULL CHECK(amount>0),
  paid_at timestamptz NOT NULL, UNIQUE(origin,operation)
);
CREATE INDEX IF NOT EXISTS ret_paid_item ON ret_payouts(unit_id);
CREATE TABLE IF NOT EXISTS ret_alerts (
  unit_id integer PRIMARY KEY REFERENCES ret_units(id),
  created_at timestamptz NOT NULL DEFAULT now(),cleared_at timestamptz
);
CREATE OR REPLACE VIEW ret_control AS
  SELECT u.*,p.paid,
    CASE WHEN u.kept IS NULL AND u.accepted_at IS NOT NULL AND NOT u.voided
      THEN greatest(0,u.cash-p.paid)::bigint ELSE 0::bigint END AS due
  FROM ret_units u LEFT JOIN LATERAL (
    SELECT coalesce(sum(amount),0)::bigint AS paid FROM ret_payouts WHERE unit_id=u.id
  ) p ON true;

-- A pickup point is not a return desk until its hours are checked separately.
-- Preserve each decision so reopening a point cannot revive an earlier promise.
CREATE TABLE IF NOT EXISTS ret_points (
 id serial PRIMARY KEY,
 point text NOT NULL REFERENCES ship_points(point),
 generation integer NOT NULL,
 hours text NOT NULL,
 enabled boolean NOT NULL,
 actor integer NOT NULL REFERENCES users(id),
 changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ret_point_versions ON ret_points(point,id);
ALTER TABLE ret_claims ADD COLUMN IF NOT EXISTS return_point integer REFERENCES ret_points(id);
