-- Session-bound previews, distinct from a posted order. Successful attempts
-- can replay the receipt even when all selected rows have left the basket.
CREATE TABLE IF NOT EXISTS ord_attempts(
 token uuid PRIMARY KEY, actor integer NOT NULL REFERENCES users(id), buyer integer NOT NULL REFERENCES users(id),
 kind text NOT NULL CHECK(kind IN ('breeder','owner')), scope text NOT NULL,
 base_id int REFERENCES orders(id), base_revision int, quote jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),result int REFERENCES orders(id),
 proposed jsonb, sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS ord_attempts_time ON ord_attempts(created_at) WHERE result IS NULL;
CREATE INDEX IF NOT EXISTS ord_proposals ON ord_attempts(base_id) WHERE sent_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS ord_events(
 id bigserial PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id),
 actor integer NOT NULL REFERENCES users(id), revision int NOT NULL, event text NOT NULL,
 snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(order_id,revision,event)
);
-- The sole local hand-off to UT. A matching approved revision and current
-- confirmed order are both required. No export on INSERT into orders.
CREATE TABLE IF NOT EXISTS ord_approval(
 order_id integer PRIMARY KEY REFERENCES orders(id), revision int NOT NULL CHECK(revision>0),
 actor integer NOT NULL REFERENCES users(id),name text NOT NULL,agreed boolean NOT NULL,
 created timestamptz NOT NULL DEFAULT now(),snapshot jsonb NOT NULL
);
