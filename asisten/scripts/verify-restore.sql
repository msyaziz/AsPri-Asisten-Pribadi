-- ==============================================================================
-- Query Verifikasi Restore Database (Fase 7 - Checkpoint 7A)
-- Sesuai 07-fase7-hardening-ops.md.
--
-- Menghitung jumlah baris setiap tabel inti dan saldo agregat.
-- Output dari database sumber dan database hasil restore harus identik.
-- ==============================================================================

SELECT 'action_log' AS metric, count(*)::bigint AS val FROM action_log
UNION ALL SELECT 'admin_users', count(*)::bigint FROM admin_users
UNION ALL SELECT 'categories', count(*)::bigint FROM categories
UNION ALL SELECT 'category_rules', count(*)::bigint FROM category_rules
UNION ALL SELECT 'debts', count(*)::bigint FROM debts
UNION ALL SELECT 'events', count(*)::bigint FROM events
UNION ALL SELECT 'notes', count(*)::bigint FROM notes
UNION ALL SELECT 'period_pockets', count(*)::bigint FROM period_pockets
UNION ALL SELECT 'periods', count(*)::bigint FROM periods
UNION ALL SELECT 'pocket_transfers', count(*)::bigint FROM pocket_transfers
UNION ALL SELECT 'pockets', count(*)::bigint FROM pockets
UNION ALL SELECT 'receipts', count(*)::bigint FROM receipts
UNION ALL SELECT 'recurring_bills', count(*)::bigint FROM recurring_bills
UNION ALL SELECT 'reminders', count(*)::bigint FROM reminders
UNION ALL SELECT 'savings_goals', count(*)::bigint FROM savings_goals
UNION ALL SELECT 'settings', count(*)::bigint FROM settings
UNION ALL SELECT 'transactions', count(*)::bigint FROM transactions
UNION ALL SELECT 'v_main_balance', COALESCE(SUM(main_balance), 0)::bigint FROM v_main_balance
UNION ALL SELECT 'v_pocket_balance', COALESCE(SUM(balance), 0)::bigint FROM v_pocket_balance
ORDER BY metric;
