
-- Поиск: документ товара для полнотекстового поиска (русский словарь) и журнал запросов.
ALTER TABLE products ADD COLUMN IF NOT EXISTS search_doc TSVECTOR;
CREATE INDEX IF NOT EXISTS products_search_idx ON products USING GIN (search_doc);
CREATE TABLE IF NOT EXISTS search_log (
  id SERIAL PRIMARY KEY,
  q TEXT NOT NULL,
  found INTEGER NOT NULL,
  user_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS search_log_created_idx ON search_log (created_at);

-- Настройки, которые меняются из админки (например, ссылка на выгрузку каталога).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
