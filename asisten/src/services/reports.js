/**
 * Service Laporan Keuangan & Tanya Data.
 * Sesuai prd.md §10, §12.4 dan 03-fase3-ai-agent-lanjutan.md.
 */

import { DateTime } from 'luxon';
import PQueue from 'p-queue';
import { pool } from '../db/pool.js';
import { CONSTANTS } from '../config/constants.js';
import { resolveSymbolicDateRange, nowWib } from '../utils/time.js';
import { ensurePeriod, getMainBalance, getTotalMoney } from './periods.js';
import { getPocketBalances, getPocketByName } from './pockets.js';
import { getCategoryByName } from './categories.js';

const reportQueue = new PQueue({ concurrency: 1 });
export const OVERVIEW_EMPTY_BUCKET_POLICY = 'zero_filled';

/**
 * Mengambil ringkasan pengeluaran berdasarkan rentang waktu, kategori, atau kantong.
 * @param {object} [params]
 * @param {string} [params.range] 'today' | 'yesterday' | 'this_week' | 'last_week' | 'this_month' | 'last_month'
 * @param {string} [params.dateFrom]
 * @param {string} [params.dateTo]
 * @param {string|number} [params.category]
 * @param {string|number} [params.pocket]
 * @returns {Promise<object>}
 */
export async function getSpendingReport(params = {}) {
  const { range, dateFrom, dateTo, category, pocket } = params;
  const { from, to, label } = resolveSymbolicDateRange(range, dateFrom, dateTo);

  let categoryId = null;
  if (category) {
    if (typeof category === 'number') {
      categoryId = category;
    } else {
      const cat = await getCategoryByName(category);
      if (cat) categoryId = cat.id;
    }
  }

  let pocketId = null;
  if (pocket) {
    if (typeof pocket === 'number') {
      pocketId = pocket;
    } else {
      const p = await getPocketByName(pocket);
      if (p) pocketId = p.id;
    }
  }

  // 1. Total per kategori
  const catQuery = `
    SELECT COALESCE(c.name, 'Tanpa Kategori') AS category_name,
           SUM(t.amount)::bigint AS total,
           COUNT(t.id)::int AS count
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.type = 'keluar' AND t.deleted_at IS NULL
      AND t.tx_date BETWEEN $1 AND $2
      AND ($3::int IS NULL OR t.category_id = $3)
      AND ($4::int IS NULL OR t.pocket_id = $4)
    GROUP BY c.name
    ORDER BY total DESC
  `;
  const catRes = await pool.query(catQuery, [from, to, categoryId, pocketId]);

  let totalSpending = 0n;
  const byCategory = catRes.rows.map((r) => {
    const tot = BigInt(r.total);
    totalSpending += tot;
    return {
      category: r.category_name,
      total: Number(tot),
      count: r.count,
    };
  });

  // 2. Daftar transaksi ringkas (maks 10 terbaru)
  const itemsQuery = `
    SELECT t.id, t.amount, t.note, t.tx_date,
           COALESCE(c.name, '-') AS category_name,
           COALESCE(p.name, 'Utama') AS pocket_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN pockets p ON p.id = t.pocket_id
    WHERE t.type = 'keluar' AND t.deleted_at IS NULL
      AND t.tx_date BETWEEN $1 AND $2
      AND ($3::int IS NULL OR t.category_id = $3)
      AND ($4::int IS NULL OR t.pocket_id = $4)
    ORDER BY t.tx_date DESC, t.id DESC
    LIMIT 10
  `;
  const itemsRes = await pool.query(itemsQuery, [from, to, categoryId, pocketId]);
  const items = itemsRes.rows.map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    note: r.note,
    date: r.tx_date,
    category: r.category_name,
    pocket: r.pocket_name,
  }));

  return {
    period: label,
    dateFrom: from,
    dateTo: to,
    totalSpending: Number(totalSpending),
    byCategory,
    recentTransactions: items,
  };
}

/**
 * Mengambil ringkasan pemasukan berdasarkan rentang waktu.
 * @param {object} [params]
 * @param {string} [params.range]
 * @param {string} [params.dateFrom]
 * @param {string} [params.dateTo]
 * @returns {Promise<object>}
 */
export async function getIncomeReport(params = {}) {
  const { range, dateFrom, dateTo } = params;
  const { from, to, label } = resolveSymbolicDateRange(range, dateFrom, dateTo);

  const query = `
    SELECT COALESCE(c.name, 'Pemasukan') AS category_name,
           SUM(t.amount)::bigint AS total,
           COUNT(t.id)::int AS count
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.type = 'masuk' AND t.deleted_at IS NULL
      AND t.tx_date BETWEEN $1 AND $2
    GROUP BY c.name
    ORDER BY total DESC
  `;
  const res = await pool.query(query, [from, to]);

  let totalIncome = 0n;
  const byCategory = res.rows.map((r) => {
    const tot = BigInt(r.total);
    totalIncome += tot;
    return {
      category: r.category_name,
      total: Number(tot),
      count: r.count,
    };
  });

  return {
    period: label,
    dateFrom: from,
    dateTo: to,
    totalIncome: Number(totalIncome),
    byCategory,
  };
}

/**
 * Mengambil daftar riwayat transaksi.
 * @param {object} [params]
 * @param {string} [params.range]
 * @param {string} [params.dateFrom]
 * @param {string} [params.dateTo]
 * @param {number} [params.limit=10]
 * @param {string} [params.type] 'masuk' | 'keluar'
 * @param {string|number} [params.pocket]
 * @param {string|number} [params.category]
 * @returns {Promise<object>}
 */
export async function listTransactionsReport(params = {}) {
  const { range, dateFrom, dateTo, limit = 10, type, pocket, category } = params;
  const { from, to, label } = resolveSymbolicDateRange(range, dateFrom, dateTo);

  let categoryId = null;
  if (category) {
    if (typeof category === 'number') categoryId = category;
    else {
      const cat = await getCategoryByName(category);
      if (cat) categoryId = cat.id;
    }
  }

  let pocketId = null;
  if (pocket) {
    if (typeof pocket === 'number') pocketId = pocket;
    else {
      const p = await getPocketByName(pocket);
      if (p) pocketId = p.id;
    }
  }

  const query = `
    SELECT t.id, t.type, t.amount, t.note, t.tx_date,
           COALESCE(c.name, '-') AS category_name,
           COALESCE(p.name, 'Utama') AS pocket_name
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN pockets p ON p.id = t.pocket_id
    WHERE t.deleted_at IS NULL
      AND t.tx_date BETWEEN $1 AND $2
      AND ($3::text IS NULL OR t.type = $3)
      AND ($4::int IS NULL OR t.category_id = $4)
      AND ($5::int IS NULL OR t.pocket_id = $5)
    ORDER BY t.tx_date DESC, t.id DESC
    LIMIT $6
  `;
  const res = await pool.query(query, [from, to, type || null, categoryId, pocketId, limit]);

  const transactions = res.rows.map((r) => ({
    id: r.id,
    type: r.type,
    amount: Number(r.amount),
    note: r.note,
    date: r.tx_date,
    category: r.category_name,
    pocket: r.pocket_name,
  }));

  return {
    period: label,
    dateFrom: from,
    dateTo: to,
    count: transactions.length,
    transactions,
  };
}

/**
 * Mengambil laporan bulanan lengkap.
 * @param {object} [params]
 * @param {number} [params.year]
 * @param {number} [params.month]
 * @returns {Promise<object>}
 */
export async function getMonthlyFinancialReport(params = {}) {
  const dt = nowWib();
  const year = params.year || dt.year;
  const month = params.month || dt.month;

  const period = await ensurePeriod(year, month);
  const totalMoney = await getTotalMoney(period.id);
  const pockets = await getPocketBalances(period.id);

  // Pemasukan & pengeluaran di periode ini
  const flowQuery = `
    SELECT type,
           SUM(amount)::bigint AS total,
           COUNT(id)::int AS count,
           COUNT(id) FILTER (WHERE ai_confidence IS NOT NULL)::int AS ai_count,
           COALESCE(SUM(amount) FILTER (WHERE type = 'masuk' AND is_monthly_income = TRUE), 0)::bigint AS monthly_income
    FROM transactions
    WHERE period_id = $1 AND deleted_at IS NULL
    GROUP BY type
  `;
  const flowRes = await pool.query(flowQuery, [period.id]);
  let income = 0;
  let spending = 0;
  let monthlyIncome = 0;
  let txCount = 0;
  let aiCount = 0;
  for (const r of flowRes.rows) {
    txCount += Number(r.count || 0);
    aiCount += Number(r.ai_count || 0);
    if (r.type === 'masuk') {
      income = Number(r.total);
      monthlyIncome = Number(r.monthly_income || 0);
    }
    if (r.type === 'keluar') spending = Number(r.total);
  }

  // Hari terboros (pengeluaran terbesar dalam 1 tanggal pada periode ini)
  const topDayQuery = `
    SELECT to_char(tx_date, 'YYYY-MM-DD') AS date,
           SUM(amount)::bigint AS total
    FROM transactions
    WHERE period_id = $1 AND type = 'keluar' AND deleted_at IS NULL
    GROUP BY tx_date
    ORDER BY total DESC, tx_date DESC
    LIMIT 1
  `;
  const topDayRes = await pool.query(topDayQuery, [period.id]);
  const topSpendingDay = topDayRes.rows[0]
    ? { date: topDayRes.rows[0].date, total: Number(topDayRes.rows[0].total) }
    : null;

  // Pengeluaran per kategori
  const catQuery = `
    SELECT COALESCE(c.name, 'Lainnya') AS category_name, SUM(t.amount)::bigint AS total
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.period_id = $1 AND t.type = 'keluar' AND t.deleted_at IS NULL
    GROUP BY c.name
    ORDER BY total DESC
  `;
  const catRes = await pool.query(catQuery, [period.id]);
  const spendingByCategory = catRes.rows.map((r) => ({
    category: r.category_name,
    total: Number(r.total),
  }));

  return {
    period: `${year}-${String(month).padStart(2, '0')}`,
    status: period.status || 'open',
    grandTotal: Number(totalMoney.grandTotal),
    mainBalance: Number(totalMoney.mainBalance),
    pocketsTotal: Number(totalMoney.pocketsTotal),
    income,
    monthlyIncome,
    spending,
    txCount,
    aiCount,
    topSpendingDay,
    pockets: pockets.map((p) => ({
      name: p.pocketName ?? p.name,
      balance: Number(p.balance ?? p.currentBalance ?? 0),
      allocAmount: Number(p.allocAmount ?? 0),
      rolloverIn: Number(p.rolloverIn ?? 0),
      rolloverMode: p.rolloverMode,
    })),
    spendingByCategory,
  };
}

function capitalizeFirst(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Fungsi murni menghitung rentang tanggal laporan F8 dan rentang pembandingnya.
 * @param {'this_month'|'3m'|'6m'|'year'} range
 * @param {string} [anchor] Format YYYY-MM
 * @param {DateTime} [today] DateTime dalam zona Asia/Jakarta
 * @returns {{
 *   from: string, to: string, days: number, label: string,
 *   bucketFrom: string, bucketTo: string,
 *   compareFrom: string, compareTo: string, compareDays: number
 * }}
 */
export function resolveRange(range = 'this_month', anchor = null, today = nowWib()) {
  const todayWib = today.setZone(CONSTANTS.TIMEZONE).startOf('day');
  let year = todayWib.year;
  let month = todayWib.month;

  if (anchor && /^\d{4}-(0[1-9]|1[0-2])$/.test(anchor)) {
    const [y, m] = anchor.split('-').map(Number);
    year = y;
    month = m;
  }

  const anchorStart = DateTime.fromObject({ year, month, day: 1 }, { zone: CONSTANTS.TIMEZONE }).startOf('day');
  const anchorEnd = anchorStart.endOf('month').startOf('day');
  const capEnd = (dt) => (dt > todayWib ? todayWib : dt);

  let fromDt;
  let toDt;
  let bucketStartDt;
  let bucketEndDt;
  let compareFromDt;
  let compareToDt;
  let label;

  if (range === 'this_month') {
    fromDt = anchorStart;
    toDt = year === todayWib.year && month === todayWib.month ? todayWib : capEnd(anchorEnd);
    bucketStartDt = anchorStart;
    bucketEndDt = anchorStart;

    const spanDays = toDt >= fromDt ? Math.floor(toDt.diff(fromDt, 'days').days) + 1 : 0;
    const prevMonthStart = anchorStart.minus({ months: 1 });
    const prevEndDay = Math.max(1, Math.min(spanDays || 1, prevMonthStart.daysInMonth));
    compareFromDt = prevMonthStart;
    compareToDt = spanDays > 0 ? prevMonthStart.set({ day: prevEndDay }) : prevMonthStart.minus({ days: 1 });

    label = capitalizeFirst(anchorStart.setLocale('id-ID').toFormat('LLLL yyyy'));
  } else if (range === '3m' || range === '6m') {
    const spanMonths = range === '3m' ? 3 : 6;
    fromDt = anchorStart.minus({ months: spanMonths - 1 });
    toDt = capEnd(anchorEnd);
    bucketStartDt = fromDt;
    bucketEndDt = anchorStart;

    compareFromDt = fromDt.minus({ months: spanMonths });
    compareToDt = fromDt.minus({ days: 1 });

    const fromLabel = capitalizeFirst(fromDt.setLocale('id-ID').toFormat('LLL yyyy'));
    const toLabel = capitalizeFirst(anchorStart.setLocale('id-ID').toFormat('LLL yyyy'));
    label = `${fromLabel} - ${toLabel}`;
  } else if (range === 'year') {
    fromDt = DateTime.fromObject({ year, month: 1, day: 1 }, { zone: CONSTANTS.TIMEZONE }).startOf('day');
    const yearEnd = DateTime.fromObject({ year, month: 12, day: 31 }, { zone: CONSTANTS.TIMEZONE }).startOf('day');
    toDt = capEnd(yearEnd);
    bucketStartDt = fromDt;
    bucketEndDt = DateTime.fromObject({ year, month: 12, day: 1 }, { zone: CONSTANTS.TIMEZONE }).startOf('day');

    compareFromDt = DateTime.fromObject({ year: year - 1, month: 1, day: 1 }, { zone: CONSTANTS.TIMEZONE }).startOf('day');
    compareToDt = DateTime.fromObject({ year: year - 1, month: 12, day: 31 }, { zone: CONSTANTS.TIMEZONE }).startOf('day');

    label = `Tahun ${year}`;
  } else {
    throw new Error(`Rentang tidak valid: ${range}`);
  }

  const days = toDt >= fromDt ? Math.floor(toDt.diff(fromDt, 'days').days) + 1 : 0;
  const compareDays =
    compareToDt >= compareFromDt ? Math.floor(compareToDt.diff(compareFromDt, 'days').days) + 1 : 0;

  return {
    from: fromDt.toFormat('yyyy-MM-dd'),
    to: toDt.toFormat('yyyy-MM-dd'),
    days,
    label,
    bucketFrom: bucketStartDt.toFormat('yyyy-MM-dd'),
    bucketTo: bucketEndDt.toFormat('yyyy-MM-dd'),
    compareFrom: compareFromDt.toFormat('yyyy-MM-dd'),
    compareTo: compareToDt.toFormat('yyyy-MM-dd'),
    compareDays,
  };
}

/**
 * Laporan overview F8 (KPI, breakdown kategori, dan tren bulanan) dibungkus antrean serial.
 * @param {object} [params]
 * @param {'this_month'|'3m'|'6m'|'year'} [params.range='this_month']
 * @param {string} [params.anchor]
 * @param {DateTime} [params.today]
 * @param {import('pg').PoolClient} [params.client]
 */
export async function getReportsOverview(params = {}) {
  const { range = 'this_month', anchor = null, today = nowWib(), client = pool } = params;
  const resolved = resolveRange(range, anchor, today);

  return reportQueue.add(async () => {
    const hasValidWindow = resolved.days > 0;
    const queryFrom = hasValidWindow ? resolved.from : '9999-12-31';
    const queryTo = hasValidWindow ? resolved.to : '9999-12-30';

    const kpiSql = `
      SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'keluar'), 0)::bigint AS keluar,
             COALESCE(SUM(amount) FILTER (WHERE type = 'masuk'), 0)::bigint AS masuk
      FROM transactions
      WHERE deleted_at IS NULL AND tx_date BETWEEN $1 AND $2
    `;
    const catSql = `
      SELECT COALESCE(c.name, 'Tanpa Kategori') AS category,
             COALESCE(SUM(t.amount), 0)::bigint AS total,
             COUNT(*)::int AS count
      FROM transactions t
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.type = 'keluar' AND t.deleted_at IS NULL AND t.tx_date BETWEEN $1 AND $2
      GROUP BY COALESCE(c.name, 'Tanpa Kategori')
      ORDER BY total DESC, category ASC
    `;
    const trendSql = `
      WITH buckets AS (
        SELECT gs::date AS bucket
        FROM generate_series($3::date, $4::date, INTERVAL '1 month') AS gs
      ),
      agg AS (
        SELECT date_trunc('month', tx_date)::date AS bucket,
               COALESCE(SUM(amount) FILTER (WHERE type = 'masuk'), 0)::bigint AS masuk,
               COALESCE(SUM(amount) FILTER (WHERE type = 'keluar'), 0)::bigint AS keluar
        FROM transactions
        WHERE deleted_at IS NULL AND tx_date BETWEEN $1 AND $2
        GROUP BY 1
      )
      SELECT to_char(b.bucket, 'YYYY-MM-DD') AS bucket,
             COALESCE(a.masuk, 0)::bigint AS masuk,
             COALESCE(a.keluar, 0)::bigint AS keluar
      FROM buckets b
      LEFT JOIN agg a ON a.bucket = b.bucket
      ORDER BY b.bucket ASC
    `;
    const compareSql = `
      SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'keluar'), 0)::bigint AS keluar
      FROM transactions
      WHERE deleted_at IS NULL AND tx_date BETWEEN $1 AND $2
    `;
    const compareCatSql = `
      SELECT COALESCE(c.name, 'Tanpa Kategori') AS category,
             COALESCE(SUM(t.amount), 0)::bigint AS total
      FROM transactions t
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.type = 'keluar' AND t.deleted_at IS NULL AND t.tx_date BETWEEN $1 AND $2
      GROUP BY COALESCE(c.name, 'Tanpa Kategori')
    `;

    const [kpiRes, catRes, trendRes, compareRes, compareCatRes] = await Promise.all([
      client.query(kpiSql, [queryFrom, queryTo]),
      client.query(catSql, [queryFrom, queryTo]),
      client.query(trendSql, [queryFrom, queryTo, resolved.bucketFrom, resolved.bucketTo]),
      client.query(compareSql, [resolved.compareFrom, resolved.compareTo]),
      client.query(compareCatSql, [resolved.compareFrom, resolved.compareTo]),
    ]);

    const prevCatMap = new Map();
    for (const r of compareCatRes.rows) {
      prevCatMap.set(r.category, Number(r.total));
    }

    const totalKeluar = Number(kpiRes.rows[0]?.keluar || 0);
    const totalMasuk = Number(kpiRes.rows[0]?.masuk || 0);
    const selisih = totalMasuk - totalKeluar;
    const rataHarianExact = resolved.days > 0 ? totalKeluar / resolved.days : 0;
    const rataHarian = Math.round(rataHarianExact);

    const compareKeluar = Number(compareRes.rows[0]?.keluar || 0);
    const compareRataHarian = resolved.compareDays > 0 ? compareKeluar / resolved.compareDays : 0;
    const deltaHarianPct =
      compareRataHarian > 0
        ? Math.round(((rataHarianExact - compareRataHarian) / compareRataHarian) * 1000) / 10
        : null;

    const byCategory = catRes.rows.map((r) => {
      const total = Number(r.total);
      const count = Number(r.count);
      const prevTotal = prevCatMap.get(r.category) || 0;
      const deltaPct =
        prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 1000) / 10 : null;
      return {
        category: r.category,
        total,
        count,
        pct: totalKeluar > 0 ? Math.round((total / totalKeluar) * 1000) / 10 : 0,
        avg: count > 0 ? Math.round(total / count) : 0,
        prev_total: prevTotal,
        delta_pct: deltaPct,
      };
    });

    const trend = trendRes.rows.map((r) => ({
      bucket: r.bucket,
      masuk: Number(r.masuk),
      keluar: Number(r.keluar),
    }));

    return {
      range: {
        from: resolved.from,
        to: resolved.to,
        days: resolved.days,
        label: resolved.label,
      },
      kpi: {
        total_keluar: totalKeluar,
        total_masuk: totalMasuk,
        selisih,
        rata_harian: rataHarian,
        delta_harian_pct: deltaHarianPct,
      },
      by_category: byCategory,
      trend,
    };
  });
}

/**
 * F1: Tren saldo harian dalam satu periode bulan kalender (1 query window CTE).
 * @param {string} [periodStr] Format YYYY-MM, default bulan WIB berjalan
 * @param {DateTime} [today]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ points: Array<{ date: string, total: number }> }>}
 */
export async function getBalanceTrend(periodStr = null, today = nowWib(), client = pool) {
  const todayWib = today.setZone(CONSTANTS.TIMEZONE).startOf('day');
  let year = todayWib.year;
  let month = todayWib.month;

  if (periodStr && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodStr)) {
    const [y, m] = periodStr.split('-').map(Number);
    year = y;
    month = m;
  }

  const todaySqlStr = todayWib.toFormat('yyyy-MM-dd');

  const sql = `
    WITH meta AS (
      SELECT make_date($1::int, $2::int, 1) AS d0,
             (make_date($1::int, $2::int, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date AS d1
    ),
    p AS (
      SELECT pr.id, pr.main_opening, m.d0, LEAST(m.d1, $3::date) AS dend
      FROM meta m
      LEFT JOIN periods pr ON pr.year = $1::int AND pr.month = $2::int
    ),
    o AS (
      SELECT p.id, p.d0, p.dend,
             COALESCE(p.main_opening, 0) + COALESCE((SELECT SUM(rollover_in) FROM period_pockets WHERE period_id = p.id), 0) AS opening
      FROM p
    ),
    daily AS (
      SELECT t.tx_date AS d,
             SUM(CASE WHEN t.type = 'masuk' THEN t.amount ELSE -t.amount END) AS net
      FROM transactions t
      JOIN o ON t.period_id = o.id
      WHERE t.deleted_at IS NULL
      GROUP BY t.tx_date
    )
    SELECT to_char(g.d::date, 'YYYY-MM-DD') AS date,
           (o.opening + COALESCE(SUM(daily.net) OVER (ORDER BY g.d), 0))::bigint AS total
    FROM o
    CROSS JOIN LATERAL generate_series(o.d0, o.dend, INTERVAL '1 day') AS g(d)
    LEFT JOIN daily ON daily.d = g.d::date
    ORDER BY g.d ASC
  `;

  const res = await client.query(sql, [year, month, todaySqlStr]);
  return {
    points: res.rows.map((r) => ({
      date: r.date,
      total: Number(r.total),
    })),
  };
}

/**
 * F1: Delta mingguan [P1] membandingkan Senin s.d. hari ini vs rentang hari sama minggu lalu.
 * @param {DateTime} [today]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ current: number, previous: number, delta_pct: number|null, from: string, to: string }>}
 */
export async function getWeekCompare(today = nowWib(), client = pool) {
  const todayWib = today.setZone(CONSTANTS.TIMEZONE).startOf('day');
  const monday = todayWib.startOf('week'); // Luxon: Senin = hari pertama minggu
  const prevMonday = monday.minus({ days: 7 });
  const prevToday = todayWib.minus({ days: 7 });

  const fromStr = monday.toFormat('yyyy-MM-dd');
  const toStr = todayWib.toFormat('yyyy-MM-dd');
  const prevFromStr = prevMonday.toFormat('yyyy-MM-dd');
  const prevToStr = prevToday.toFormat('yyyy-MM-dd');

  const sql = `
    SELECT COALESCE(SUM(amount) FILTER (WHERE tx_date BETWEEN $1 AND $2), 0)::bigint AS current,
           COALESCE(SUM(amount) FILTER (WHERE tx_date BETWEEN $3 AND $4), 0)::bigint AS previous
    FROM transactions
    WHERE type = 'keluar' AND deleted_at IS NULL AND tx_date BETWEEN $3 AND $2
  `;

  const res = await client.query(sql, [fromStr, toStr, prevFromStr, prevToStr]);
  const current = Number(res.rows[0]?.current || 0);
  const previous = Number(res.rows[0]?.previous || 0);
  const deltaPct =
    previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

  return {
    current,
    previous,
    delta_pct: deltaPct,
    from: fromStr,
    to: toStr,
  };
}

