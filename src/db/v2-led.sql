-- The first spend remains immutable in level_spending. Each accepted edit
-- releases the previous lots and appends a new debit and its line allocation.
CREATE TABLE IF NOT EXISTS led_amendments (
  order_id integer NOT NULL REFERENCES level_spending(order_id),
  revision integer NOT NULL CHECK(revision>1),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(order_id,revision)
);
CREATE OR REPLACE VIEW led_debits AS
  SELECT order_id,user_id,kind,snapshot,created_at,1 AS revision FROM level_spending
  UNION ALL
  SELECT a.order_id,s.user_id,s.kind,a.snapshot,a.created_at,a.revision
    FROM led_amendments a JOIN level_spending s USING(order_id);
CREATE TABLE IF NOT EXISTS led_cancellations (
  order_id integer PRIMARY KEY REFERENCES level_spending(order_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS led_credits (
  order_id integer PRIMARY KEY REFERENCES level_spending(order_id),
  ref text UNIQUE NOT NULL REFERENCES level_purchases(ref),
  credited_at timestamptz NOT NULL,
  inviter integer REFERENCES users(id),
  rules jsonb,
  earned integer NOT NULL CHECK(earned>=0)
);
-- A quote may include the first-purchase floor for several pending orders.
-- Persist the actual rate for reversals without changing historical snapshots.
ALTER TABLE led_credits ADD COLUMN IF NOT EXISTS rate_bps integer CHECK(rate_bps BETWEEN 0 AND 10000);
-- Remember exactly which pending decision held back the referral. Never infer
-- the recipient of older unlinked purchases from a later pet or invitation.
ALTER TABLE led_credits ADD COLUMN IF NOT EXISTS attribution_case integer REFERENCES iam_attribution_cases(id);
CREATE INDEX IF NOT EXISTS led_credits_pending_case ON led_credits(attribution_case)
  WHERE attribution_case IS NOT NULL AND inviter IS NULL;
CREATE TABLE IF NOT EXISTS led_refunds (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES led_credits(order_id),
  ref text NOT NULL,
  cash bigint NOT NULL CHECK(cash>=0),
  lines jsonb NOT NULL,
  restored integer NOT NULL CHECK(restored>=0),
  reversed integer NOT NULL CHECK(reversed>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(order_id,ref)
);
-- Historical rows have counts only. New ordinal-based corrections keep
-- the exact set of paid items, even if their prices are identical.
ALTER TABLE led_refunds ADD COLUMN IF NOT EXISTS ordinals jsonb;
-- Issued only to a new colleague with an approved application. No retroactive
-- grant to a previously known client or reward for the inviter at this step.
CREATE OR REPLACE FUNCTION led_colleague_welcome() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  terms level_versions;
BEGIN
  IF NEW.kind='breeder' AND NEW.status='approved' AND NEW.basis='application'
     AND (TG_OP='INSERT' OR OLD.status<>'approved')
     AND EXISTS(SELECT FROM users u JOIN iam_memberships m ON m.user_id=u.referred_by
       WHERE u.id=NEW.user_id AND m.user_id<>u.id AND m.kind='breeder' AND m.status='approved')
     AND NOT EXISTS(SELECT FROM level_purchases WHERE user_id=NEW.user_id AND kind=NEW.kind)
     AND NOT EXISTS(SELECT FROM orders WHERE user_id=NEW.user_id) THEN
    SELECT * INTO STRICT terms FROM level_versions WHERE kind='breeder' AND starts_at<=now()
      ORDER BY starts_at DESC LIMIT 1;
    INSERT INTO level_lots(user_id,kind,source,version_id,amount)
      VALUES(NEW.user_id,'breeder','welcome',terms.id,coalesce((terms.policy->>'colleagueWelcome')::integer,500))
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER led_colleague_welcome
AFTER INSERT OR UPDATE OF status ON iam_memberships
FOR EACH ROW EXECUTE FUNCTION led_colleague_welcome();
