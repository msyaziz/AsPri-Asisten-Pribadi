-- 0010_admin_password_changed.sql : Catat waktu penggantian kata sandi admin untuk invalidasi JWT lama (F5a)
-- Rollback: ALTER TABLE admin_users DROP COLUMN IF EXISTS password_changed_at;

ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
