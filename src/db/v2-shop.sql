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
