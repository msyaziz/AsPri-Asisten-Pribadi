/**
 * Service Target Tabungan (Savings Goals - Checkpoint 6D).
 * Sesuai prd.md §8.13 dan 06-fase6-fitur-lanjutan.md §6D.
 *
 * Skema DB (savings_goals, dari 0002_keuangan.sql):
 *   id, name, target_amount (bigint), deadline (date), status ('active'|'done'|'cancelled'),
 *   deleted_at, created_at.
 * Kontribusi disimpan sebagai transaksi 'keluar' dengan goal_id.
 */

import { pool } from '../db/pool.js';
import { addTransaction } from './transactions.js';
import { ensureCurrentPeriod } from './periods.js';
import { logger } from '../utils/logger.js';

/**
 * Membuat target tabungan baru.
 * @param {object} params
 * @param {string} params.name
 * @param {number|bigint} params.targetAmount
 * @param {string} [params.deadline] Format 'YYYY-MM-DD'
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function addGoal(params, client = pool) {
  const { name, targetAmount, deadline = null } = params;
  if (!name || !name.trim()) throw new Error('Nama target tabungan wajib diisi.');
  const amount = BigInt(targetAmount);
  if (amount <= 0n) throw new Error('Target tabungan harus lebih dari 0.');

  const res = await client.query(
    `INSERT INTO savings_goals (name, target_amount, deadline, status)
     VALUES ($1, $2, $3, 'active')
     RETURNING *`,
    [name.trim(), amount, deadline || null]
  );
  logger.info({ goalId: res.rows[0].id, name }, 'Goal tabungan dibuat');
  return res.rows[0];
}

/**
 * Kontribusi ke target tabungan (membuat transaksi keluar dengan goal_id).
 * @param {object} params
 * @param {number} params.goalId
 * @param {number|bigint} params.amount
 * @param {number} [params.pocketId]
 * @param {number} [params.categoryId]
 * @param {string} [params.note]
 * @param {string} [params.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function contributeGoal(params, client = pool) {
  const {
    goalId,
    amount,
    pocketId = null,
    categoryId = null,
    note = null,
    botReplyId = null,
    source = 'teks',
  } = params;
  if (!goalId) throw new Error('goalId wajib diisi.');

  const goal = await getGoalById(goalId, client);
  if (!goal) throw new Error(`Target tabungan ID ${goalId} tidak ditemukan.`);
  if (goal.status !== 'active') throw new Error(`Target tabungan "${goal.name}" sudah ${goal.status}, tidak bisa kontribusi.`);

  const period = await ensureCurrentPeriod();

  const tx = await addTransaction(
    {
      periodId: period.id,
      type: 'keluar',
      amount: BigInt(amount),
      categoryId,
      pocketId,
      note: note || `Kontribusi target: ${goal.name}`,
      goalId,
      botReplyId,
      source,
    },
    client
  );

  // Cek apakah progress sudah mencapai target
  const progress = await getGoalProgress(goalId, client);
  if (progress.progressAmount >= BigInt(goal.target_amount)) {
    await client.query(
      `UPDATE savings_goals SET status = 'done' WHERE id = $1`,
      [goalId]
    );
    logger.info({ goalId }, 'Target tabungan tercapai, status diubah ke done');
  }

  return { tx, goal, progress };
}

/**
 * Menghitung progress (total kontribusi) untuk sebuah goal.
 * @param {number} goalId
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ progressAmount: bigint, progressPercent: number }>}
 */
export async function getGoalProgress(goalId, client = pool) {
  const res = await client.query(
    `SELECT
       sg.target_amount,
       COALESCE(SUM(t.amount), 0) AS progress_amount
     FROM savings_goals sg
     LEFT JOIN transactions t
       ON t.goal_id = sg.id AND t.deleted_at IS NULL AND t.type = 'keluar'
     WHERE sg.id = $1 AND sg.deleted_at IS NULL
     GROUP BY sg.id, sg.target_amount`,
    [goalId]
  );
  if (res.rowCount === 0) throw new Error(`Target tabungan ID ${goalId} tidak ditemukan.`);
  const row = res.rows[0];
  const progressAmount = BigInt(row.progress_amount);
  const targetAmount = BigInt(row.target_amount);
  const progressPercent = targetAmount > 0n
    ? Math.min(100, Math.round((Number(progressAmount) / Number(targetAmount)) * 100))
    : 0;
  return { progressAmount, progressPercent };
}

/**
 * Mendapatkan satu goal berdasarkan ID.
 * @param {number} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object|null>}
 */
export async function getGoalById(id, client = pool) {
  const res = await client.query(
    `SELECT * FROM savings_goals WHERE id = $1 AND deleted_at IS NULL`,
    [id]
  );
  return res.rows[0] || null;
}

/**
 * Mendapatkan satu goal berdasarkan nama (case-insensitive).
 * @param {string} name
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object|null>}
 */
export async function getGoalByName(name, client = pool) {
  const res = await client.query(
    `SELECT * FROM savings_goals WHERE LOWER(name) = LOWER($1) AND deleted_at IS NULL LIMIT 1`,
    [name]
  );
  return res.rows[0] || null;
}

/**
 * Daftar semua goals dengan progress terhitung.
 * @param {object} [filter]
 * @param {string} [filter.status] 'active'|'done'|'cancelled'|'all'
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object[]>}
 */
export async function listGoals(filter = {}, client = pool) {
  const { status = 'active' } = filter;

  let whereClause = 'sg.deleted_at IS NULL';
  const values = [];
  if (status && status !== 'all') {
    values.push(status);
    whereClause += ` AND sg.status = $${values.length}`;
  }

  const res = await client.query(
    `SELECT
       sg.*,
       COALESCE(SUM(t.amount), 0) AS progress_amount
     FROM savings_goals sg
     LEFT JOIN transactions t
       ON t.goal_id = sg.id AND t.deleted_at IS NULL AND t.type = 'keluar'
     WHERE ${whereClause}
     GROUP BY sg.id
     ORDER BY sg.created_at DESC`,
    values
  );

  return res.rows.map((row) => {
    const progressAmount = BigInt(row.progress_amount);
    const targetAmount = BigInt(row.target_amount);
    const progressPercent = targetAmount > 0n
      ? Math.min(100, Math.round((Number(progressAmount) / Number(targetAmount)) * 100))
      : 0;
    return {
      ...row,
      progress_amount: progressAmount,
      progress_percent: progressPercent,
    };
  });
}

/**
 * Memperbarui data goal (name, target_amount, deadline, status).
 * @param {number} id
 * @param {object} updates
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function updateGoal(id, updates, client = pool) {
  const allowed = ['name', 'target_amount', 'deadline', 'status'];
  const setClauses = [];
  const values = [];

  for (const key of allowed) {
    if (updates[key] !== undefined) {
      values.push(key === 'target_amount' ? BigInt(updates[key]) : updates[key]);
      setClauses.push(`${key} = $${values.length}`);
    }
  }

  if (setClauses.length === 0) throw new Error('Tidak ada field yang diperbarui.');
  values.push(id);

  const res = await client.query(
    `UPDATE savings_goals SET ${setClauses.join(', ')} WHERE id = $${values.length} AND deleted_at IS NULL RETURNING *`,
    values
  );
  if (res.rowCount === 0) throw new Error(`Target tabungan ID ${id} tidak ditemukan.`);
  return res.rows[0];
}

/**
 * Soft-delete goal.
 * @param {number} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function deleteGoal(id, client = pool) {
  const res = await client.query(
    `UPDATE savings_goals SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
    [id]
  );
  if (res.rowCount === 0) throw new Error(`Target tabungan ID ${id} tidak ditemukan.`);
  logger.info({ goalId: id }, 'Goal tabungan dihapus (soft)');
  return res.rows[0];
}

/**
 * Mengambil daftar riwayat setoran target tabungan beserta ringkasan bulan berjalan.
 * @param {{ limit?: number }} [options]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ contributions: Array<object>, monthlyTotal: number, monthlyCount: number }>}
 */
export async function listGoalContributions({ limit = 50 } = {}, client = pool) {
  const numLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const curPeriod = await ensureCurrentPeriod(client);

  const [listRes, aggRes] = await Promise.all([
    client.query(
      `SELECT
         t.id, t.tx_date, t.amount::bigint AS amount, t.note, t.source, t.created_at,
         sg.id AS goal_id, sg.name AS goal_name,
         p.id AS pocket_id, p.name AS pocket_name
       FROM transactions t
       JOIN savings_goals sg ON sg.id = t.goal_id
       LEFT JOIN pockets p ON p.id = t.pocket_id
       WHERE t.goal_id IS NOT NULL
         AND t.deleted_at IS NULL
         AND t.type = 'keluar'
       ORDER BY t.tx_date DESC, t.id DESC
       LIMIT $1`,
      [numLimit]
    ),
    client.query(
      `SELECT
         COUNT(id)::int AS monthly_count,
         COALESCE(SUM(amount), 0)::bigint AS monthly_total
       FROM transactions
       WHERE goal_id IS NOT NULL
         AND deleted_at IS NULL
         AND type = 'keluar'
         AND period_id = $1`,
      [curPeriod.id]
    ),
  ]);

  const agg = aggRes.rows[0] || {};
  return {
    contributions: listRes.rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
    })),
    monthlyTotal: Number(agg.monthly_total || 0),
    monthlyCount: Number(agg.monthly_count || 0),
  };
}
