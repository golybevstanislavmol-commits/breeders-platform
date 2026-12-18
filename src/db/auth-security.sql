-- Храним только HMAC номера и адреса сети. Успешные попытки удаляются сразу.
CREATE TABLE IF NOT EXISTS login_attempts (
  id bigserial PRIMARY KEY,
  account text NOT NULL,
  network text NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_created ON login_attempts(created);
CREATE INDEX IF NOT EXISTS login_attempts_account ON login_attempts(account);
CREATE INDEX IF NOT EXISTS login_attempts_network ON login_attempts(network);
