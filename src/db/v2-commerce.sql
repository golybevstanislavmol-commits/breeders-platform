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
