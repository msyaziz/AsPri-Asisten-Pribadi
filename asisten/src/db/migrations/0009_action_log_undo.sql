-- 0009_action_log_undo.sql : Kolom undo_of & indeks entitas untuk pembatalan generik (F2)
-- Rollback: DROP INDEX IF EXISTS idx_actionlog_entity; ALTER TABLE action_log DROP COLUMN IF EXISTS undo_of;

ALTER TABLE action_log ADD COLUMN IF NOT EXISTS undo_of BIGINT REFERENCES action_log(id);
CREATE INDEX IF NOT EXISTS idx_actionlog_entity ON action_log (entity, entity_id, id DESC);
