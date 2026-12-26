/**
 * Service Notifikasi Aktif Dashboard (F9) [P7].
 * Kondisi aktif dihitung langsung dari DB tanpa tabel status dibaca/belum dan tanpa cache.
 */

import { pool } from '../db/pool.js';
import { ensureCurrentPeriod } from './periods.js';
import { nowWib } from '../utils/time.js';
import { formatRupiah } from '../utils/rupiah.js';
import { getStatus as getBotStatus } from '../bot/connection.js';

const SEVERITY_ORDER = {
  danger: 0,
  warning: 1,
  info: 2,
};

/**
 * Mengambil seluruh kondisi aktif yang membutuhkan perhatian pengguna (maks 99 item).
 * @param {object} [opts]
 * @param {boolean} [opts.countOnly=false]
 * @param {import('pg').PoolClient} [client]
 */
export async function getNotifications(opts = {}, client = pool) {
  const { countOnly = false } = opts;
  const dt = nowWib();
  const todayStr = dt.toFormat('yyyy-MM-dd');
  const todayDay = dt.day;
  const debtCutoffStr = dt.plus({ days: 7 }).toFormat('yyyy-MM-dd');
  const curPeriod = await ensureCurrentPeriod(client);

  const pocketLowSql = `
    SELECT v.pocket_id, v.pocket_name, v.balance::bigint AS balance,
           (pp.alloc_amount + pp.rollover_in)::bigint AS available_fund
    FROM v_pocket_balance v
    JOIN period_pockets pp ON pp.period_id = v.period_id AND pp.pocket_id = v.pocket_id
    JOIN pockets p ON p.id = v.pocket_id
    WHERE v.period_id = $1
      AND p.is_active = TRUE
      AND (pp.alloc_amount + pp.rollover_in) > 0
      AND v.balance < ((pp.alloc_amount + pp.rollover_in) * 0.2)
    ORDER BY v.balance ASC
  `;

  const pendingSql = `
    SELECT id, type, expires_at
    FROM pending_actions
    WHERE status = 'waiting' AND expires_at > now()
    ORDER BY created_at DESC
    LIMIT 20
  `;

  // Tagihan aktif jatuh tempo <= 3 hari yang belum dibayar di periode berjalan (memakai logika F4)
  const billDueSql = `
    SELECT rb.id, rb.name, rb.amount::bigint AS amount, rb.day_of_month
    FROM recurring_bills rb
    WHERE rb.deleted_at IS NULL
      AND rb.is_active = TRUE
      AND rb.day_of_month >= $2
      AND rb.day_of_month <= ($2 + 3)
      AND NOT EXISTS (
        SELECT 1 FROM transactions t
        WHERE t.bill_id = rb.id
          AND t.period_id = $1
          AND t.deleted_at IS NULL
      )
    ORDER BY rb.day_of_month ASC
  `;

  const debtDueSql = `
    SELECT id, direction, person, (amount - paid_amount)::bigint AS remaining, due_date
    FROM debts
    WHERE deleted_at IS NULL
      AND status = 'open'
      AND due_date IS NOT NULL
      AND due_date <= $1::date
    ORDER BY due_date ASC
    LIMIT 20
  `;

  const taskDueSql = `
    SELECT id, title, starts_at
    FROM events
    WHERE deleted_at IS NULL
      AND kind = 'task'
      AND status = 'open'
      AND DATE(starts_at AT TIME ZONE 'Asia/Jakarta') <= $1::date
    ORDER BY starts_at ASC
    LIMIT 20
  `;

  const [pocketRes, pendingRes, billRes, debtRes, taskRes] = await Promise.all([
    client.query(pocketLowSql, [curPeriod.id]),
    client.query(pendingSql),
    client.query(billDueSql, [curPeriod.id, todayDay]),
    client.query(debtDueSql, [debtCutoffStr]),
    client.query(taskDueSql, [todayStr]),
  ]);

  const items = [];

  // 1. Bot down
  const botStatus = getBotStatus();
  if (botStatus.state !== 'connected') {
    items.push({
      id: 'bot_down',
      type: 'bot_down',
      severity: 'danger',
      title: 'Koneksi bot WhatsApp terputus',
      detail: `Status saat ini: ${botStatus.state}`,
      route: '#/bot',
    });
  }

  // 2. Pending actions menunggu konfirmasi
  for (const p of pendingRes.rows) {
    items.push({
      id: `pending:${p.id}`,
      type: 'pending',
      severity: 'warning',
      title: `Antrean konfirmasi (${p.type})`,
      detail: 'Menunggu persetujuan Ya atau Tolak',
      route: '#/bot',
    });
  }

  // 3. Kantong menipis (< 20%)
  for (const pk of pocketRes.rows) {
    items.push({
      id: `pocket_low:${pk.pocket_id}`,
      type: 'pocket_low',
      severity: Number(pk.balance) < 0 ? 'danger' : 'warning',
      title: `Kantong ${pk.pocket_name} menipis`,
      detail: `Sisa ${formatRupiah(pk.balance)}`,
      route: '#/kantong',
    });
  }

  // 4. Tagihan jatuh tempo <= 3 hari dan belum dibayar
  for (const b of billRes.rows) {
    const diff = Number(b.day_of_month) - todayDay;
    const dueLabel = diff === 0 ? 'hari ini' : `${diff} hari lagi`;
    items.push({
      id: `bill_due:${b.id}`,
      type: 'bill_due',
      severity: diff === 0 ? 'danger' : 'warning',
      title: `Tagihan ${b.name} jatuh tempo ${dueLabel}`,
      detail: `Nominal ${formatRupiah(b.amount)}`,
      route: '#/tagihan',
    });
  }

  // 5. Hutang/piutang jatuh tempo <= 7 hari
  for (const d of debtRes.rows) {
    items.push({
      id: `debt_due:${d.id}`,
      type: 'debt_due',
      severity: 'warning',
      title: `${d.direction === 'hutang' ? 'Hutang ke' : 'Piutang'} ${d.person} segera jatuh tempo`,
      detail: `Sisa ${formatRupiah(d.remaining)}`,
      route: '#/hutang',
    });
  }

  // 6. Tugas hari ini belum selesai
  for (const t of taskRes.rows) {
    items.push({
      id: `task_due:${t.id}`,
      type: 'task_due',
      severity: 'info',
      title: `Tugas belum selesai: ${t.title}`,
      detail: 'Jatuh tempo hari ini atau tertunda',
      route: '#/kalender',
    });
  }

  items.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
  const cappedItems = items.slice(0, 99);
  const count = cappedItems.length;

  if (countOnly) {
    return { count };
  }
  return { count, items: cappedItems };
}
