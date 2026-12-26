-- 0008_bill_link.sql : Tautan transaksi tagihan berulang + cegah bayar ganda per periode (F4)
-- Rollback: DROP INDEX IF EXISTS uq_bill_period; ALTER TABLE transactions DROP COLUMN IF EXISTS bill_id;

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS bill_id INT REFERENCES recurring_bills(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bill_period
  ON transactions (bill_id, period_id) WHERE bill_id IS NOT NULL AND deleted_at IS NULL;
