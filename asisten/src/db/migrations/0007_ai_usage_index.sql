-- 0007_ai_usage_index.sql : Indeks created_at untuk agregasi cepat pemakaian AI (F11)
-- Rollback: DROP INDEX IF EXISTS idx_ai_usage_created;

CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_log (created_at);
