-- Policy versions are append-only. The seed freezes the V1 test examples. Zero welcome days means no expiry.
CREATE TABLE IF NOT EXISTS level_versions (
  id serial PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('owner','breeder')),
  starts_at timestamptz NOT NULL,
  policy jsonb NOT NULL,
  actor integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(kind,starts_at)
);
INSERT INTO level_versions(kind,starts_at,policy) VALUES
('owner','2000-01-01 00:00:00Z','{"kind":"owner","months":12,"metric":"turnover","welcome":500,"welcomeDays":90,"firstBps":0,"reviewText":150,"reviewVideo":200,"tiers":[{"name":"Старт","rateBps":300,"limitBps":1000,"offers":[],"referralBps":0,"kits":"","all":{"turnover":0,"orders":0},"any":[],"required":[]},{"name":"Серебро","rateBps":400,"limitBps":1500,"offers":[],"referralBps":0,"kits":"","all":{"turnover":1000000,"orders":5},"any":[],"required":[]},{"name":"Золото","rateBps":500,"limitBps":2000,"offers":[],"referralBps":0,"kits":"","all":{"turnover":2000000,"orders":10},"any":[],"required":[]}]}'::jsonb),
('breeder','2000-01-01 00:00:00Z','{"kind":"breeder","months":12,"metric":"turnover","welcome":0,"welcomeDays":0,"firstBps":500,"reviewText":150,"reviewVideo":200,"tiers":[{"name":"Старт","rateBps":300,"limitBps":1000,"offers":[],"referralBps":100,"kits":"","all":{"turnover":0},"any":[],"required":[]},{"name":"Серебро","rateBps":400,"limitBps":1500,"offers":[],"referralBps":125,"kits":"","all":{"turnover":5000000},"any":[],"required":[]},{"name":"Золото","rateBps":500,"limitBps":2000,"offers":[],"referralBps":150,"kits":"","all":{"orders":3},"any":[{"turnover":10000000,"colleagues":2,"families":4}],"required":["breed","proof"]}]}'::jsonb)
ON CONFLICT DO NOTHING;

-- LED may append purchase and correction lots with distinct stable sources.
-- A negative balance remains visible but is never made available to spend.
CREATE TABLE IF NOT EXISTS level_lots (
  id serial PRIMARY KEY,
  user_id integer NOT NULL,
  kind text NOT NULL,
  source text NOT NULL,
  amount integer NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  version_id integer REFERENCES level_versions(id),
  UNIQUE(user_id,kind,source),
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind),
  CHECK(expires_at IS NULL OR amount>0 AND expires_at>issued_at)
);
-- One entry even for a disabled (zero) welcome, preventing a later regrant.
CREATE OR REPLACE FUNCTION level_owner_welcome() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  terms level_versions;
  days integer;
  amount_due integer;
BEGIN
  IF NEW.kind='owner' AND NEW.status='approved' THEN
    SELECT * INTO STRICT terms FROM level_versions WHERE kind='owner' AND starts_at<=now()
      ORDER BY starts_at DESC LIMIT 1;
    days:=(terms.policy->>'welcomeDays')::integer;
    amount_due:=(terms.policy->>'welcome')::integer;
    INSERT INTO level_lots(user_id,kind,source,version_id,amount,expires_at)
      VALUES(NEW.user_id,'owner','welcome',terms.id,amount_due,
        CASE WHEN days>0 AND amount_due>0 THEN now()+make_interval(hours=>days*24) END)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER level_owner_welcome
AFTER INSERT OR UPDATE OF status ON iam_memberships
FOR EACH ROW EXECUTE FUNCTION level_owner_welcome();

-- One revisioned projection per UT order, independent of the import source.
-- The trusted adapter requires a verified buyer, full shipment and full UT payment.
CREATE TABLE IF NOT EXISTS level_purchases (
  ref text PRIMARY KEY,
  user_id integer NOT NULL,
  kind text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  credited_at timestamptz NOT NULL,
  archive boolean NOT NULL,
  cash bigint NOT NULL CHECK(cash>0),
  returned bigint NOT NULL CHECK(returned BETWEEN 0 AND cash),
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind)
);
CREATE INDEX IF NOT EXISTS level_purchases_owner ON level_purchases(user_id,kind,credited_at);

-- A proof is per kennel. It is not inferred from a public webpage or link.
CREATE TABLE IF NOT EXISTS level_kennel_proofs (
  kennel_id integer PRIMARY KEY REFERENCES kennel_sites(id) ON DELETE CASCADE,
  checked_by integer NOT NULL REFERENCES users(id),
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS level_spending (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  user_id integer NOT NULL,
  kind text NOT NULL,
  version_id integer NOT NULL REFERENCES level_versions(id),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind)
);
CREATE INDEX IF NOT EXISTS level_spending_owner ON level_spending(user_id,kind);
