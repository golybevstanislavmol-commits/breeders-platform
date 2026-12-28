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

-- Новый способ для остатка до сверки. Реквизиты проведённого документа
-- и версии банковских попыток остаются на месте.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_choice jsonb;

-- Последняя банковская сверка рабочего заказа. Учебные счета сюда не попадают.
CREATE TABLE IF NOT EXISTS order_payment_checks (
  order_id integer PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  bank_id uuid UNIQUE NOT NULL,
  bank_number text UNIQUE NOT NULL,
  edit_revision integer NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
  state text NOT NULL CHECK (state IN ('paid','pending','expired','reversed','refunded','partial','review')),
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- Попытку фиксируем до запроса в банк. Потеря ответа не создаёт второй счёт.
CREATE TABLE IF NOT EXISTS order_payment_links (
  code text PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  bank_number text NOT NULL UNIQUE,
  edit_revision integer NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks>0),
  actor integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  form_url text,
  closed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS order_payment_open ON order_payment_links(order_id)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS order_payment_attempts ON order_payment_links(order_id,created_at);

-- Автоматическая выдача включается при создании заказа, без переноса старых ссылок.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sber_next_try timestamptz;
ALTER TABLE order_payment_links ALTER COLUMN actor DROP NOT NULL;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS managed boolean NOT NULL DEFAULT false;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS next_check timestamptz;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS invalidated_at timestamptz;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS failed_at timestamptz;
-- Одно разрешение на повторную сверку и регистрацию той же операции.
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS retry_started_at timestamptz;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS refused boolean NOT NULL DEFAULT false;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS order_hash text;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS ut_ref uuid;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS decline_attempted_at timestamptz;
CREATE INDEX IF NOT EXISTS order_payment_due ON order_payment_links(next_check) WHERE managed;

-- Одна публичная страница на заказ, отдельные банковские операции под ней.
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS bank_id uuid;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS bank_state text;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS method_changed boolean NOT NULL DEFAULT false;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS bank_checked_at timestamptz;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS refunded_kopecks bigint NOT NULL DEFAULT 0;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS credit_kopecks bigint NOT NULL DEFAULT 0;
ALTER TABLE order_payment_links ADD COLUMN IF NOT EXISTS total_kopecks bigint;
CREATE UNIQUE INDEX IF NOT EXISTS order_attempt_bank_id ON order_payment_links(bank_id) WHERE bank_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS order_payment_pages (
  order_id integer PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  code text NOT NULL UNIQUE REFERENCES order_payment_links(code),
  ut_ref uuid NOT NULL,
  ut_paid bigint, ut_total bigint, ut_checked_at timestamptz,
  ut_ambiguous boolean NOT NULL DEFAULT false,
  settled_revision integer
);

-- У ранее выданных ссылок остаётся только доступ по длинному коду.
ALTER TABLE order_payment_pages ADD COLUMN IF NOT EXISTS by_number boolean NOT NULL DEFAULT false;

-- Только неудачные проверки состава. Телефон и введённые цифры не сохраняем.
CREATE TABLE IF NOT EXISTS order_item_attempts (
  order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  network text NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_item_attempts_created ON order_item_attempts(created);
CREATE INDEX IF NOT EXISTS order_item_attempts_order ON order_item_attempts(order_id,created);
CREATE INDEX IF NOT EXISTS order_item_attempts_network ON order_item_attempts(network,created);

-- При переходе сохраняем адрес последней выданной ссылки. Дальше он неизменен.
INSERT INTO order_payment_pages(order_id,code,ut_ref)
  SELECT DISTINCT ON (order_id) order_id,code,ut_ref FROM order_payment_links
  WHERE managed AND ut_ref IS NOT NULL ORDER BY order_id,created_at DESC,code DESC
  ON CONFLICT (order_id) DO NOTHING;
UPDATE order_payment_links l SET bank_id=p.bank_id,bank_checked_at=p.checked_at,bank_state=p.state,
  total_kopecks=l.amount_kopecks,
  refunded_kopecks=CASE WHEN p.state='refunded' THEN l.amount_kopecks ELSE 0 END
  FROM order_payment_checks p WHERE l.managed AND l.bank_id IS NULL AND l.total_kopecks IS NULL
    AND l.order_id=p.order_id AND l.bank_number=p.bank_number AND l.amount_kopecks=p.amount_kopecks;
UPDATE order_payment_links SET total_kopecks=amount_kopecks,
  bank_state=CASE WHEN closed_at IS NOT NULL THEN 'expired' ELSE bank_state END
  WHERE managed AND total_kopecks IS NULL;

CREATE TABLE IF NOT EXISTS order_payment_sms (
  id bigserial PRIMARY KEY,
  code text NOT NULL REFERENCES order_payment_links(code),
  actor integer NOT NULL REFERENCES users(id),
  recipient text NOT NULL CHECK (recipient IN ('buyer','recipient')),
  phone_hash text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  accepted boolean
);
CREATE INDEX IF NOT EXISTS order_payment_recent ON order_payment_sms(requested_at);

-- Одна активная вкладка на заказ. В очереди виден только публичный lock_id.
CREATE TABLE IF NOT EXISTS order_edit_locks (
  order_id integer PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  editor_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lock_id uuid NOT NULL,
  lease uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE order_edit_locks ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now();

-- Черновики не входят в журнал правок. Писать может только текущая вкладка.
CREATE TABLE IF NOT EXISTS order_edit_drafts (
  order_id integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  editor_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version text NOT NULL, revision text NOT NULL,
  writer uuid NOT NULL, seq integer NOT NULL,
  payload jsonb NOT NULL, saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, editor_id)
);

ALTER TABLE order_events ADD COLUMN IF NOT EXISTS changes jsonb;
ALTER TABLE order_events ADD COLUMN IF NOT EXISTS actor_name text;
ALTER TABLE order_events ADD COLUMN IF NOT EXISTS source text;
-- У старых заданий обмена может не быть инициатора на сайте.
ALTER TABLE order_events ALTER COLUMN actor DROP NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='order_events'::regclass AND conname='order_event_initiator_v2') THEN
    ALTER TABLE order_events DROP CONSTRAINT IF EXISTS order_event_initiator;
    ALTER TABLE order_events ADD CONSTRAINT order_event_initiator_v2
      CHECK (actor IS NOT NULL OR source IS NOT DISTINCT FROM 'onec' OR source IS NOT DISTINCT FROM 'sber');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='order_payment_links'::regclass AND conname='order_payment_actor') THEN
    ALTER TABLE order_payment_links ADD CONSTRAINT order_payment_actor CHECK (actor IS NOT NULL OR managed);
  END IF;
END $$;
