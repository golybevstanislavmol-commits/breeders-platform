-- Временная проекция цен владельца до импорта отдельных прайсов SKU.
CREATE TABLE IF NOT EXISTS iam_owner_prices (
  product_id integer PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  price numeric(14,2) NOT NULL CHECK (price>0 AND price<>'NaN')
);

CREATE TABLE IF NOT EXISTS iam_cart_items (
  user_id integer NOT NULL,
  kind text NOT NULL,
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty integer NOT NULL CHECK (qty BETWEEN 1 AND 999),
  selected boolean NOT NULL DEFAULT true,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,kind,product_id),
  FOREIGN KEY(user_id,kind) REFERENCES iam_memberships(user_id,kind) ON DELETE CASCADE
);

-- Не восстанавливаем удалённую пользователем строку при следующем запуске.
CREATE TABLE IF NOT EXISTS iam_cart_imports (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
);
-- A breeder can first gain basket access long after startup, including while
-- an application is pending. Import once, before their first edit in the club.
CREATE OR REPLACE FUNCTION iam_import_cart() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind='breeder' AND NEW.status IN ('pending','clarify','approved')
     AND EXISTS(SELECT FROM cart_items WHERE user_id=NEW.user_id) THEN
    INSERT INTO iam_cart_imports(user_id) VALUES (NEW.user_id) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected,added_at)
        SELECT user_id,'breeder',product_id,qty,selected,added_at FROM cart_items WHERE user_id=NEW.user_id
        ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER iam_first_cart AFTER INSERT OR UPDATE OF status ON iam_memberships
  FOR EACH ROW EXECUTE FUNCTION iam_import_cart();
WITH imported AS (
  INSERT INTO iam_cart_imports(user_id)
  SELECT DISTINCT c.user_id FROM cart_items c JOIN iam_memberships m USING(user_id)
  WHERE m.kind='breeder'
  ON CONFLICT DO NOTHING RETURNING user_id
)
INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected,added_at)
SELECT c.user_id,'breeder',c.product_id,c.qty,c.selected,c.added_at
FROM imported JOIN cart_items c USING(user_id)
ON CONFLICT DO NOTHING;
