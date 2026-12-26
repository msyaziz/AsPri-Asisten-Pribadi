/**
 * Service Pencarian Global Lintas Tipe Data (F9).
 * Menggunakan escaping ILIKE yang aman (\, %, _) dan membatasi transaksi 12 bulan terakhir.
 */

import { pool } from '../db/pool.js';
import { formatWib, nowWib } from '../utils/time.js';
import { formatRupiah } from '../utils/rupiah.js';

function escapeIlikePattern(raw) {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Mencari data lintas 6 entitas secara paralel: transactions, notes, events, debts, bills, goals.
 * @param {string} q
 * @param {number} [limit=5] 1..10
 * @param {import('pg').PoolClient} [client]
 */
export async function searchGlobal(q, limit = 5, client = pool) {
  const trimmed = String(q || '').trim();
  const numLimit = Math.max(1, Math.min(Number(limit) || 5, 10));
  const pattern = `%${escapeIlikePattern(trimmed)}%`;
  const isDigitsOnly = /^\d+$/.test(trimmed);
  const numericAmount = isDigitsOnly ? trimmed : null;
  const cutoffDateStr = nowWib().minus({ months: 12 }).toFormat('yyyy-MM-dd');

  const txSql = isDigitsOnly
    ? `SELECT t.id, t.note, t.amount, t.tx_date, COALESCE(c.name, 'Tanpa Kategori') AS category
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.deleted_at IS NULL
         AND t.tx_date >= $2::date
         AND (t.note ILIKE $1 ESCAPE '\\' OR c.name ILIKE $1 ESCAPE '\\' OR t.amount = $4::bigint)
       ORDER BY t.tx_date DESC, t.id DESC
       LIMIT $3`
    : `SELECT t.id, t.note, t.amount, t.tx_date, COALESCE(c.name, 'Tanpa Kategori') AS category
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.deleted_at IS NULL
         AND t.tx_date >= $2::date
         AND (t.note ILIKE $1 ESCAPE '\\' OR c.name ILIKE $1 ESCAPE '\\')
       ORDER BY t.tx_date DESC, t.id DESC
       LIMIT $3`;

  const txParams = isDigitsOnly
    ? [pattern, cutoffDateStr, numLimit, numericAmount]
    : [pattern, cutoffDateStr, numLimit];

  const notesSql = `
    SELECT id, content, note_date
    FROM notes
    WHERE deleted_at IS NULL
      AND (content ILIKE $1 ESCAPE '\\' OR array_to_string(tags, ' ') ILIKE $1 ESCAPE '\\')
    ORDER BY note_date DESC, id DESC
    LIMIT $2
  `;

  const eventsSql = `
    SELECT id, title, starts_at, kind, status
    FROM events
    WHERE deleted_at IS NULL
      AND (title ILIKE $1 ESCAPE '\\' OR description ILIKE $1 ESCAPE '\\')
    ORDER BY starts_at DESC, id DESC
    LIMIT $2
  `;

  const debtsSql = isDigitsOnly
    ? `SELECT id, direction, person, amount, paid_amount, status
       FROM debts
       WHERE deleted_at IS NULL
         AND (person ILIKE $1 ESCAPE '\\' OR note ILIKE $1 ESCAPE '\\' OR amount = $3::bigint)
       ORDER BY created_at DESC, id DESC
       LIMIT $2`
    : `SELECT id, direction, person, amount, paid_amount, status
       FROM debts
       WHERE deleted_at IS NULL
         AND (person ILIKE $1 ESCAPE '\\' OR note ILIKE $1 ESCAPE '\\')
       ORDER BY created_at DESC, id DESC
       LIMIT $2`;

  const billsSql = isDigitsOnly
    ? `SELECT id, name, amount, day_of_month
       FROM recurring_bills
       WHERE deleted_at IS NULL AND (name ILIKE $1 ESCAPE '\\' OR amount = $3::bigint)
       ORDER BY day_of_month ASC, id DESC
       LIMIT $2`
    : `SELECT id, name, amount, day_of_month
       FROM recurring_bills
       WHERE deleted_at IS NULL AND name ILIKE $1 ESCAPE '\\'
       ORDER BY day_of_month ASC, id DESC
       LIMIT $2`;

  const goalsSql = isDigitsOnly
    ? `SELECT id, name, target_amount, status
       FROM savings_goals
       WHERE deleted_at IS NULL AND (name ILIKE $1 ESCAPE '\\' OR target_amount = $3::bigint)
       ORDER BY created_at DESC, id DESC
       LIMIT $2`
    : `SELECT id, name, target_amount, status
       FROM savings_goals
       WHERE deleted_at IS NULL AND name ILIKE $1 ESCAPE '\\'
       ORDER BY created_at DESC, id DESC
       LIMIT $2`;

  const amountParams = isDigitsOnly ? [pattern, numLimit, numericAmount] : [pattern, numLimit];

  const [txRes, notesRes, eventsRes, debtsRes, billsRes, goalsRes] = await Promise.all([
    client.query(txSql, txParams),
    client.query(notesSql, [pattern, numLimit]),
    client.query(eventsSql, [pattern, numLimit]),
    client.query(debtsSql, amountParams),
    client.query(billsSql, amountParams),
    client.query(goalsSql, amountParams),
  ]);

  const transactions = txRes.rows.map((r) => ({
    id: Number(r.id),
    title: r.note || r.category,
    sub: `${r.category}, ${formatWib(r.tx_date, 'dd LLL yyyy')}`,
    amount: Number(r.amount),
    route: '#/transaksi',
  }));

  const notes = notesRes.rows.map((r) => ({
    id: Number(r.id),
    title: r.content.length > 80 ? r.content.slice(0, 77) + '...' : r.content,
    sub: r.note_date ? formatWib(r.note_date, 'dd LLL yyyy') : 'Catatan',
    route: '#/catatan',
  }));

  const events = eventsRes.rows.map((r) => ({
    id: Number(r.id),
    title: r.title,
    sub: `${r.kind === 'task' ? 'Tugas' : 'Jadwal'}, ${formatWib(r.starts_at, 'dd LLL yyyy HH:mm')}`,
    route: '#/kalender',
  }));

  const debts = debtsRes.rows.map((r) => ({
    id: Number(r.id),
    title: `${r.direction === 'hutang' ? 'Hutang ke' : 'Piutang'} ${r.person}`,
    sub: `${r.status === 'paid' ? 'Lunas' : 'Belum lunas'} • ${formatRupiah(r.amount)}`,
    amount: Number(r.amount),
    route: '#/hutang',
  }));

  const bills = billsRes.rows.map((r) => ({
    id: Number(r.id),
    title: r.name,
    sub: `Setiap tgl ${r.day_of_month} • ${formatRupiah(r.amount)}`,
    amount: Number(r.amount),
    route: '#/tagihan',
  }));

  const goals = goalsRes.rows.map((r) => ({
    id: Number(r.id),
    title: r.name,
    sub: `Target ${formatRupiah(r.target_amount)}`,
    amount: Number(r.target_amount),
    route: '#/target',
  }));

  const total =
    transactions.length +
    notes.length +
    events.length +
    debts.length +
    bills.length +
    goals.length;

  return {
    transactions,
    notes,
    events,
    debts,
    bills,
    goals,
    total,
  };
}
