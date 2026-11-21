-- 0006_recurring_bills.sql
-- Sesuai prd.md §9.3 & §8.12

CREATE TABLE IF NOT EXISTS recurring_bills (
  id                  SERIAL PRIMARY KEY,
  name                TEXT NOT NULL,
  amount              BIGINT NOT NULL CHECK (amount > 0),
  day_of_month        SMALLINT NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  category_id         INT REFERENCES categories(id) ON DELETE SET NULL,
  pocket_id           INT REFERENCES pockets(id) ON DELETE SET NULL,
  remind_days_before  SMALLINT NOT NULL DEFAULT 3,
  auto_post           BOOLEAN NOT NULL DEFAULT FALSE,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  last_posted_period  INT REFERENCES periods(id) ON DELETE SET NULL,
  last_notified_at    TIMESTAMPTZ,
  deleted_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bills_active ON recurring_bills (is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_bills_day ON recurring_bills (day_of_month) WHERE is_active = TRUE AND deleted_at IS NULL;
