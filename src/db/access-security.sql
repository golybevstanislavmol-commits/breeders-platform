-- Все способы смены пароля и прав, включая восстановление по SMS, отзывают
-- выданные ранее сеансы в той же транзакции. В users хранятся и связи с ботом.
ALTER TABLE users ADD COLUMN IF NOT EXISTS access_epoch integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_link_until timestamptz;
-- В прежних версиях tg_user_id мог появиться из чата уведомлений без пароля.
-- Только новая явная привязка запоминает версию доступа.
ALTER TABLE users ADD COLUMN IF NOT EXISTS tg_login_epoch integer;

CREATE OR REPLACE FUNCTION revoke_changed_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash
     OR NEW.role IS DISTINCT FROM OLD.role OR NEW.is_admin IS DISTINCT FROM OLD.is_admin
     OR NEW.desk_guest IS DISTINCT FROM OLD.desk_guest OR NEW.phone IS DISTINCT FROM OLD.phone
     OR NEW.staff_epoch IS DISTINCT FROM OLD.staff_epoch THEN
    NEW.access_epoch := OLD.access_epoch + 1;
    NEW.staff_epoch := OLD.staff_epoch + 1;
    NEW.tg_user_id := NULL;
    NEW.tg_login_epoch := NULL;
    NEW.tg_auto := false;
    NEW.tg_chat_id := NULL;
    NEW.tg_link_code := NULL;
    NEW.tg_link_until := NULL;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS users_revoke_changed_access ON users;
CREATE TRIGGER users_revoke_changed_access
  BEFORE UPDATE OF password_hash, role, is_admin, desk_guest, phone, staff_epoch ON users
  FOR EACH ROW EXECUTE FUNCTION revoke_changed_access();
