/**
 * Service Periode & Saldo.
 * Sesuai prd.md §8.2, §8.3, §9.3-9.5 dan 02-fase2-keuangan-inti.md.
 */

import { pool } from '../db/pool.js';
import { nowWib } from '../utils/time.js';
import { getPocketBalances } from './pockets.js';

/**
 * Memastikan baris periode untuk bulan & tahun tertentu ada di database.
 * Jika baru dibuat, secara otomatis menginisialisasi baris di `period_pockets`
 * untuk semua kantong yang aktif.
 * @param {number} year
 * @param {number} month (1-12)
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>} Baris periode
 */
export async function ensurePeriod(year, month, client = pool) {
  // Cek apakah sudah ada
  const findRes = await client.query(
    'SELECT * FROM periods WHERE year = $1 AND month = $2',
    [year, month]
  );
  if (findRes.rows.length > 0) {
    return findRes.rows[0];
  }

  // Buat periode baru
  const insertRes = await client.query(
    `INSERT INTO periods (year, month, status, main_opening)
     VALUES ($1, $2, 'open', 0)
     ON CONFLICT (year, month) DO UPDATE SET status = periods.status
     RETURNING *`,
    [year, month]
  );
  const period = insertRes.rows[0];

  // Inisialisasi period_pockets untuk semua kantong aktif
  // Cek alokasi default atau alokasi dari periode sebelumnya jika ada
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const prevPeriodRes = await client.query(
    'SELECT id FROM periods WHERE year = $1 AND month = $2',
    [prevYear, prevMonth]
  );

  const prevPeriodId = prevPeriodRes.rows[0]?.id;

  const pocketsRes = await client.query(
    'SELECT id FROM pockets WHERE is_active = TRUE ORDER BY sort_order, id'
  );

  for (const pocket of pocketsRes.rows) {
    let allocPercent = null;
    if (prevPeriodId) {
      const prevPp = await client.query(
        'SELECT alloc_percent FROM period_pockets WHERE period_id = $1 AND pocket_id = $2',
        [prevPeriodId, pocket.id]
      );
      if (prevPp.rows.length > 0) {
        allocPercent = prevPp.rows[0].alloc_percent;
      }
    }

    await client.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in)
       VALUES ($1, $2, $3, 0, 0)
       ON CONFLICT (period_id, pocket_id) DO NOTHING`,
      [period.id, pocket.id, allocPercent]
    );
  }

  return period;
}

/**
 * Memastikan periode untuk bulan kalender berjalan (WIB) tersedia.
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function ensureCurrentPeriod(client = pool) {
  const dt = nowWib();
  return ensurePeriod(dt.year, dt.month, client);
}

/**
 * Mendapatkan atau memastikan periode berdasarkan string tanggal YYYY-MM-DD.
 * @param {string} dateStr Format YYYY-MM-DD
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function getPeriodByDate(dateStr, client = pool) {
  const [yearStr, monthStr] = dateStr.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  return ensurePeriod(year, month, client);
}

/**
 * Mendapatkan periode berdasarkan ID.
 * @param {number} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object|null>}
 */
export async function getPeriodById(id, client = pool) {
  const res = await client.query('SELECT * FROM periods WHERE id = $1', [id]);
  return res.rows[0] || null;
}

/**
 * Mendapatkan saldo utama dari view `v_main_balance`.
 * @param {number} periodId
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<bigint>}
 */
export async function getMainBalance(periodId, client = pool) {
  const res = await client.query(
    'SELECT main_balance FROM v_main_balance WHERE period_id = $1',
    [periodId]
  );
  if (res.rows.length === 0) return 0n;
  return BigInt(res.rows[0].main_balance || 0);
}

/**
 * Menghitung total semua uang (saldo utama + seluruh kantong).
 * @param {number} periodId
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ mainBalance: bigint, pocketTotal: bigint, grandTotal: bigint }>}
 */
export async function getTotalMoney(periodId, client = pool) {
  const mainBalance = await getMainBalance(periodId, client);
  const pocketsRes = await client.query(
    'SELECT COALESCE(SUM(balance), 0) AS total FROM v_pocket_balance WHERE period_id = $1',
    [periodId]
  );
  const pocketTotal = BigInt(pocketsRes.rows[0]?.total || 0);
  return {
    mainBalance,
    pocketTotal,
    grandTotal: mainBalance + pocketTotal,
  };
}

/**
 * Mendapatkan daftar semua periode beserta statusnya.
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<Array<object>>}
 */
export async function listPeriods(client = pool) {
  const res = await client.query(
    `SELECT
       p.*,
       COALESCE(tx.monthly_income, 0)::bigint AS monthly_income,
       COALESCE(tx.total_expense, 0)::bigint AS total_expense,
       CASE WHEN p.status = 'closed' THEN COALESCE(ro.carry_total, 0)::bigint ELSE NULL END AS carry_total,
       CASE WHEN p.status = 'closed' THEN COALESCE(ro.return_total, 0)::bigint ELSE NULL END AS return_total
     FROM periods p
     LEFT JOIN LATERAL (
       SELECT
         SUM(t.amount) FILTER (WHERE t.type = 'masuk' AND t.is_monthly_income = TRUE) AS monthly_income,
         SUM(t.amount) FILTER (WHERE t.type = 'keluar') AS total_expense
       FROM transactions t
       WHERE t.period_id = p.id AND t.deleted_at IS NULL
     ) tx ON TRUE
     LEFT JOIN LATERAL (
       SELECT
         SUM(GREATEST(pp.closing_balance, 0)) FILTER (WHERE pk.rollover_mode = 'carry') AS carry_total,
         SUM(GREATEST(pp.closing_balance, 0)) FILTER (WHERE pk.rollover_mode = 'return') AS return_total
       FROM period_pockets pp
       JOIN pockets pk ON pk.id = pp.pocket_id
       WHERE pp.period_id = p.id AND pp.closing_balance IS NOT NULL
     ) ro ON TRUE
     ORDER BY p.year DESC, p.month DESC`
  );
  return res.rows.map((r) => ({
    ...r,
    monthly_income: Number(r.monthly_income || 0),
    total_expense: Number(r.total_expense || 0),
    carry_total: r.carry_total !== null && r.carry_total !== undefined ? Number(r.carry_total) : null,
    return_total: r.return_total !== null && r.return_total !== undefined ? Number(r.return_total) : null,
  }));
}

/**
 * Mendapatkan ringkasan keuangan periode (saldo utama, saldo kantong, total masuk/keluar, jumlah transaksi).
 * @param {string} [periodParam] Format YYYY-MM
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function getPeriodSummary(periodParam, client = pool) {
  let period;
  if (periodParam && /^\d{4}-\d{2}$/.test(periodParam)) {
    const [y, m] = periodParam.split('-').map(Number);
    period = await ensurePeriod(y, m, client);
  } else {
    period = await ensureCurrentPeriod(client);
  }

  const mainBalance = await getMainBalance(period.id, client);
  const pockets = await getPocketBalances(period.id, client);
  const totalMoney = await getTotalMoney(period.id, client);

  const statsRes = await client.query(
    `SELECT
       type,
       COUNT(id)::int AS count,
       COUNT(id) FILTER (WHERE ai_confidence IS NOT NULL)::int AS ai_count,
       COALESCE(SUM(amount), 0)::bigint AS total,
       COALESCE(SUM(amount) FILTER (WHERE type = 'masuk' AND is_monthly_income = TRUE), 0)::bigint AS monthly_income,
       MIN(tx_date) FILTER (WHERE type = 'masuk' AND is_monthly_income = TRUE) AS monthly_income_date
     FROM transactions
     WHERE period_id = $1 AND deleted_at IS NULL
     GROUP BY type`,
    [period.id]
  );

  let totalIncome = 0n;
  let totalExpense = 0n;
  let monthlyIncome = 0n;
  let monthlyIncomeDate = null;
  let txCount = 0;
  let incomeCount = 0;
  let aiCount = 0;

  for (const row of statsRes.rows) {
    txCount += row.count;
    aiCount += row.ai_count || 0;
    if (row.type === 'masuk') {
      totalIncome += BigInt(row.total);
      incomeCount += row.count;
      monthlyIncome += BigInt(row.monthly_income || 0);
      if (row.monthly_income_date) {
        monthlyIncomeDate =
          row.monthly_income_date instanceof Date
            ? row.monthly_income_date.toISOString().slice(0, 10)
            : String(row.monthly_income_date).slice(0, 10);
      }
    }
    if (row.type === 'keluar') totalExpense += BigInt(row.total);
  }

  return {
    period: {
      id: period.id,
      year: period.year,
      month: period.month,
      status: period.status,
      label: `${period.year}-${String(period.month).padStart(2, '0')}`,
    },
    mainBalance: Number(mainBalance),
    grandTotal: Number(totalMoney.grandTotal),
    pocketsTotal: Number(totalMoney.pocketTotal),
    totalIncome: Number(totalIncome),
    totalExpense: Number(totalExpense),
    monthlyIncome: Number(monthlyIncome),
    monthlyIncomeDate,
    transactionCount: txCount,
    incomeCount,
    aiCount,
    pockets: pockets.map((p) => ({
      pocketId: p.pocketId,
      pocketName: p.pocketName,
      balance: Number(p.balance),
      rolloverMode: p.rolloverMode,
      allocPercent:
        p.allocPercent !== null && p.allocPercent !== undefined
          ? Number(p.allocPercent)
          : null,
      allocAmount: Number(p.allocAmount || 0),
    })),
  };
}

/**
 * Mengambil konfigurasi alokasi kantong aktif dari periode bulan sebelumnya (F6).
 * Hanya membaca database (tidak menyimpan atau mengubah tabel period_pockets).
 *
 * @param {number} periodId
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ from_period: { id: number, year: number, month: number }, items: Array<{ pocket_id: number, name: string, alloc_percent: number|null, alloc_amount: number }> }>}
 */
export async function getPreviousAllocations(periodId, client = pool) {
  const res = await client.query(
    `WITH target AS (
       SELECT id,
              CASE WHEN month = 1 THEN year - 1 ELSE year END AS prev_year,
              CASE WHEN month = 1 THEN 12 ELSE month - 1 END AS prev_month
       FROM periods
       WHERE id = $1
     ),
     prev AS (
       SELECT p.id, p.year, p.month
       FROM periods p
       JOIN target t ON p.year = t.prev_year AND p.month = t.prev_month
     ),
     active_items AS (
       SELECT pp.pocket_id, pk.name, pp.alloc_percent, pp.alloc_amount, pk.sort_order
       FROM period_pockets pp
       JOIN prev ON pp.period_id = prev.id
       JOIN pockets pk ON pk.id = pp.pocket_id
       WHERE pk.is_active = TRUE
     )
     SELECT
       (SELECT id FROM target) AS target_id,
       (SELECT id FROM prev) AS prev_id,
       (SELECT year FROM prev) AS prev_year,
       (SELECT month FROM prev) AS prev_month,
       ai.pocket_id,
       ai.name,
       ai.alloc_percent,
       ai.alloc_amount
     FROM (SELECT 1) AS anchor
     LEFT JOIN active_items ai ON TRUE
     ORDER BY ai.sort_order ASC NULLS LAST, ai.pocket_id ASC NULLS LAST`,
    [periodId]
  );

  const first = res.rows[0];
  if (!first || first.target_id === null) {
    const err = new Error(`Periode #${periodId} tidak ditemukan.`);
    err.code = 'NOT_FOUND';
    err.statusCode = 404;
    throw err;
  }

  if (first.prev_id === null) {
    const err = new Error('Tidak ada periode bulan sebelumnya untuk disalin.');
    err.code = 'NO_PREVIOUS_PERIOD';
    err.statusCode = 404;
    throw err;
  }

  const items = res.rows
    .filter((r) => r.pocket_id !== null)
    .map((r) => ({
      pocket_id: Number(r.pocket_id),
      name: r.name,
      alloc_percent: r.alloc_percent !== null ? Number(r.alloc_percent) : 0,
      alloc_amount: Number(r.alloc_amount || 0),
    }));

  return {
    from_period: {
      id: Number(first.prev_id),
      year: Number(first.prev_year),
      month: Number(first.prev_month),
    },
    items,
  };
}



