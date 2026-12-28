-- Site litter and offspring are shared by invitations, publishing and kits.
CREATE TABLE IF NOT EXISTS kit_litters (
  litter_id integer PRIMARY KEY REFERENCES site_litters(id) ON DELETE CASCADE,
  requested integer NOT NULL DEFAULT 0 CHECK(requested>=0),
  requested_at timestamptz,
  verified_at timestamptz,
  verified_by integer REFERENCES users(id),
  legacy_id integer UNIQUE REFERENCES litters(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS kit_programs (
  id serial PRIMARY KEY,
  species text NOT NULL CHECK(species IN ('dog','cat')),
  tier text NOT NULL,
  policy jsonb NOT NULL,
  actor integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kit_lookup ON kit_programs(species,tier,id);
CREATE TABLE IF NOT EXISTS kit_bookings (
  id serial PRIMARY KEY,
  litter_id integer NOT NULL REFERENCES kit_litters(litter_id),
  order_id integer NOT NULL REFERENCES orders(id),
  program_id integer NOT NULL REFERENCES kit_programs(id),
  revision integer NOT NULL,
  approved integer NOT NULL CHECK(approved>0),
  actor integer NOT NULL REFERENCES users(id),
  warehouse uuid NOT NULL,
  allocation jsonb NOT NULL,
  parts jsonb NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  shipped integer NOT NULL DEFAULT 0 CHECK(shipped>=0 AND shipped<=approved),
  last_revision integer NOT NULL DEFAULT 0,
  issue text
);
CREATE UNIQUE INDEX IF NOT EXISTS kit_once ON kit_bookings(litter_id,order_id) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS kit_order ON kit_bookings(order_id);
CREATE TABLE IF NOT EXISTS kit_shipments (
  kit_id integer NOT NULL REFERENCES kit_bookings(id),
  revision integer NOT NULL CHECK(revision>0),
  lines jsonb NOT NULL,
  complete integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(kit_id,revision)
);
CREATE OR REPLACE FUNCTION kit_release_cancelled() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='cancelled' AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE kit_bookings SET released_at=now() WHERE order_id=NEW.id AND released_at IS NULL AND shipped=0
      AND NOT EXISTS(SELECT FROM kit_shipments s WHERE s.kit_id=kit_bookings.id);
    UPDATE kit_bookings SET issue='cancelled_after_shipment' WHERE order_id=NEW.id AND released_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER kit_release_cancelled AFTER UPDATE OF status ON orders
  FOR EACH ROW EXECUTE FUNCTION kit_release_cancelled();
-- A return cannot turn a shipped gift into a debit. Review the original allocation.
CREATE OR REPLACE FUNCTION kit_check_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE kit_bookings b SET issue='review_return'
    WHERE b.released_at IS NULL AND EXISTS(
      SELECT FROM jsonb_array_elements(b.allocation) a WHERE (a->>'order')::int=NEW.order_id);
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER kit_check_reversal AFTER INSERT ON led_refunds
  FOR EACH ROW EXECUTE FUNCTION kit_check_reversal();
CREATE TABLE IF NOT EXISTS kit_review_log (
  id serial PRIMARY KEY,
  booking integer NOT NULL REFERENCES kit_bookings(id),
  actor integer NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
