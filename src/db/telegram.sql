ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_chat_id BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_link_code TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_digest_date DATE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_freq TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_hour SMALLINT NOT NULL DEFAULT 9;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_wday SMALLINT NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS users_tg_link_idx ON users(tg_link_code) WHERE tg_link_code IS NOT NULL;
-- Вход в кабинет внутри Telegram (Mini App): какой Telegram привязан ко входу.
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_user_id BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_auto BOOLEAN NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS users_tg_user_idx ON users(tg_user_id) WHERE tg_user_id IS NOT NULL;

-- События фиксируются вместе с заказом, отправляются после COMMIT.
-- В очередь не копируем карточку клиента, заметки и содержимое заказа.
CREATE TABLE IF NOT EXISTS tg_admin_orders (
  id bigserial PRIMARY KEY,
  admin_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id bigint NOT NULL, epoch integer NOT NULL,
  order_id integer REFERENCES orders(id) ON DELETE CASCADE,
  batch bigint NOT NULL DEFAULT txid_current(),
  kind text NOT NULL, origin text, parts text[], amount numeric,
  report_day date,
  created timestamptz NOT NULL DEFAULT now(), due timestamptz DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  CHECK ((order_id IS NULL) = (report_day IS NOT NULL)),
  UNIQUE(admin_id,order_id,batch),
  UNIQUE(admin_id,report_day)
);
CREATE INDEX IF NOT EXISTS tg_admin_due ON tg_admin_orders(due,id) WHERE due IS NOT NULL;
