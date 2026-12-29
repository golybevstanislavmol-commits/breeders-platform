CREATE TABLE IF NOT EXISTS v2_campaigns (
  id serial PRIMARY KEY, title text NOT NULL, params jsonb NOT NULL,
  starts date NOT NULL, ends date NOT NULL CHECK(ends>=starts), enabled boolean NOT NULL DEFAULT true,
  version int NOT NULL DEFAULT 1, actor integer NOT NULL REFERENCES users(id),
  created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS v2_views (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  viewed timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,product_id)
);
CREATE TABLE IF NOT EXISTS v2_favorites (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  added timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,product_id)
);
CREATE TABLE IF NOT EXISTS v2_baskets (
  user_id integer NOT NULL, kind text NOT NULL, version integer NOT NULL DEFAULT 1,
  held jsonb NOT NULL DEFAULT '{}', intent text NOT NULL DEFAULT '0', preferred int,
  undo jsonb, notice text, changed timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,kind),
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind) ON DELETE CASCADE
);

-- The comparison belongs to an approved role, independently of the basket
-- quantities. Losing access must erase the previous price even without a visit.
ALTER TABLE v2_baskets ADD COLUMN IF NOT EXISTS seen jsonb;
-- Declining a free SKU never changes the customer's paid quantity.
ALTER TABLE v2_baskets ADD COLUMN IF NOT EXISTS declined_gifts integer[] NOT NULL DEFAULT '{}';
CREATE OR REPLACE FUNCTION v2_forget_cart_prices() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE v2_baskets SET seen=NULL WHERE user_id=NEW.user_id AND kind=NEW.kind AND seen IS NOT NULL;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER v2_forget_cart_prices
AFTER UPDATE OF status,revision ON iam_memberships
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.revision IS DISTINCT FROM NEW.revision)
EXECUTE FUNCTION v2_forget_cart_prices();

-- Closing the account revokes sessions without necessarily changing membership.
CREATE OR REPLACE FUNCTION v2_forget_user_prices() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE v2_baskets SET seen=NULL WHERE user_id=NEW.id AND seen IS NOT NULL;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER v2_forget_user_prices
AFTER UPDATE ON users
FOR EACH ROW WHEN (OLD.access_epoch IS DISTINCT FROM NEW.access_epoch)
EXECUTE FUNCTION v2_forget_user_prices();
