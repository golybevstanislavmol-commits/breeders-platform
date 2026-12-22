-- Учебные операции изолированы от заказов магазина, балансов и обмена с 1С.
CREATE TABLE IF NOT EXISTS tbank_test_bills (
  id uuid PRIMARY KEY,
  actor_id integer NOT NULL,
  nonce uuid NOT NULL,
  terminal_hash text NOT NULL,
  number text UNIQUE NOT NULL,
  amount integer NOT NULL CHECK (amount BETWEEN 100 AND 1000000),
  state text NOT NULL CHECK (state IN ('starting','pending','authorized','paid','expired',
    'rejected','review','refunded','partial','reversed','failed')),
  payment_id text,
  form_url text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '30 minutes'),
  checked_at timestamptz,
  next_check timestamptz,
  version integer NOT NULL DEFAULT 1,
  UNIQUE(actor_id,nonce),
  UNIQUE(terminal_hash,payment_id)
);
CREATE INDEX IF NOT EXISTS tbank_test_due ON tbank_test_bills(next_check) WHERE next_check IS NOT NULL;
