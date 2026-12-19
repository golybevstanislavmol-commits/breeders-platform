ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS orders_checkout_key_idx ON orders(user_id, checkout_key)
  WHERE checkout_key IS NOT NULL;

-- Гостевые контакты не имеют логина и не подтверждают владение номером.
ALTER TABLE users ADD COLUMN IF NOT EXISTS desk_guest boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by integer REFERENCES users(id);
CREATE UNIQUE INDEX IF NOT EXISTS desk_checkout_once ON orders(created_by,checkout_key)
  WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_customer ON orders(user_id,id DESC);
CREATE TABLE IF NOT EXISTS order_events (
  id bigserial PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor integer NOT NULL REFERENCES users(id), created timestamptz NOT NULL DEFAULT now(),
  from_status text, status text NOT NULL, note text
);
CREATE INDEX IF NOT EXISTS order_history ON order_events(order_id,id DESC);
-- Номер события с причиной запроса. Решение принимает администратор по этой версии.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_request_id bigint;
-- Защита старых форм подтверждения от правки состава без смены статуса.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS edit_revision integer NOT NULL DEFAULT 0;

-- Одна активная вкладка на заказ. В очереди виден только публичный lock_id.
CREATE TABLE IF NOT EXISTS order_edit_locks (
  order_id integer PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  editor_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lock_id uuid NOT NULL,
  lease uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE order_edit_locks ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now();
