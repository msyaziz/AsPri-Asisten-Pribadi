-- 0005_debts.sql
-- Sesuai prd.md §9.3 & §8.12

CREATE TABLE IF NOT EXISTS debts (
  id             BIGSERIAL PRIMARY KEY,
  person         TEXT NOT NULL,
  direction      TEXT NOT NULL CHECK (direction IN ('hutang','piutang')),  -- hutang = saya berhutang, piutang = orang berhutang ke saya
  amount         BIGINT NOT NULL CHECK (amount > 0),
  paid_amount    BIGINT NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  due_date       DATE,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid')),
  affect_balance BOOLEAN NOT NULL DEFAULT FALSE,
  note           TEXT,
  bot_reply_id   TEXT,
  deleted_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_debts_status ON debts (status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_debts_due_date ON debts (due_date) WHERE status = 'open' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_debts_person ON debts (person) WHERE deleted_at IS NULL;
