ALTER TABLE action_log ADD COLUMN IF NOT EXISTS undo_of BIGINT REFERENCES action_log(id);
CREATE INDEX IF NOT EXISTS idx_actionlog_entity ON action_log (entity, entity_id, id DESC);
