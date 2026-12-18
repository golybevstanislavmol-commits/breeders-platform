-- Стенд эквайринга изолирован от orders, журнала баллов и очереди обмена.
CREATE TABLE IF NOT EXISTS sber_test_bills (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  actor_id integer NOT NULL,
  nonce uuid NOT NULL,
  number text UNIQUE NOT NULL,
  snapshot jsonb NOT NULL,
  state text NOT NULL DEFAULT 'draft',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  order_id uuid UNIQUE,
  form_url text,
  cancelled boolean NOT NULL DEFAULT false,
  reason text,
  cash integer NOT NULL DEFAULT 0,
  bonus integer NOT NULL DEFAULT 0,
  refunded integer NOT NULL DEFAULT 0,
  restored integer NOT NULL DEFAULT 0,
  operation text,
  refund_part text CHECK (refund_part IN ('all','goods','delivery')),
  requested integer CHECK (requested>0),
  approved_by integer,
  approved_at timestamptz,
  settlement_at timestamptz,
  receipt_status jsonb NOT NULL DEFAULT '[]',
  error text,
  shape jsonb NOT NULL DEFAULT '[]',
  next_check timestamptz,
  last_check timestamptz,
  UNIQUE (actor_id,nonce),
  CHECK (cash>=0 AND bonus>=0 AND refunded>=0 AND restored>=0),
  CHECK (approved_by IS NULL OR (cancelled AND approved_at IS NOT NULL AND operation IN ('reverse','refund','autoRefund'))),
  CHECK (restored=0 OR (approved_by IS NOT NULL AND state IN ('refunded','reversed','partial')))
);
CREATE INDEX IF NOT EXISTS sber_test_check ON sber_test_bills(next_check) WHERE next_check IS NOT NULL;
CREATE INDEX IF NOT EXISTS sber_test_group ON sber_test_bills(group_id);
CREATE TABLE IF NOT EXISTS sber_test_events (
  id bigserial PRIMARY KEY,
  bill_id uuid NOT NULL REFERENCES sber_test_bills(id),
  actor_id integer,
  action text NOT NULL,
  state text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sber_test_history ON sber_test_events(bill_id, id);
