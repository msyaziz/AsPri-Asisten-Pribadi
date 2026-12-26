/**
 * Service Analitik Pemakaian AI (F11).
 * Hanya membaca agregasi dari ai_usage_log tanpa mengekspos isi prompt, balasan, atau kunci API.
 */

import { pool } from '../db/pool.js';
import { nowWib, formatWib } from '../utils/time.js';
import { CONSTANTS } from '../config/constants.js';

/**
 * Mengambil ringkasan, breakdown harian, breakdown purpose, dan error terbaru pemakaian AI.
 * @param {number} [days=7] Jumlah hari (1..30)
 * @param {import('pg').PoolClient} [client]
 */
export async function getUsage(days = 7, client = pool) {
  const numDays = Math.min(Math.max(Number(days) || 7, 1), 30);
  // Mulai dari awal hari WIB (numDays - 1 hari ke belakang) agar baris daily maksimal numDays baris
  const startDt = nowWib()
    .setZone(CONSTANTS.TIMEZONE)
    .startOf('day')
    .minus({ days: numDays - 1 });
  const sinceIso = startDt.toISO();

  const summarySql = `
    SELECT COUNT(*)::int AS calls,
           COALESCE(SUM(tokens_in), 0)::bigint AS tokens_in,
           COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out,
           COUNT(*) FILTER (WHERE NOT ok)::int AS errors,
           COALESCE(ROUND(AVG(latency_ms)), 0)::int AS avg_latency_ms
    FROM ai_usage_log
    WHERE created_at >= $1
  `;

  const dailySql = `
    SELECT to_char((created_at AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS date,
           COUNT(*)::int AS calls,
           COALESCE(SUM(tokens_in), 0)::bigint AS tokens_in,
           COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out,
           COUNT(*) FILTER (WHERE NOT ok)::int AS errors,
           COALESCE(ROUND(AVG(latency_ms)), 0)::int AS avg_latency_ms
    FROM ai_usage_log
    WHERE created_at >= $1
    GROUP BY 1
    ORDER BY 1 DESC
  `;

  const purposeSql = `
    SELECT purpose,
           COUNT(*)::int AS calls
    FROM ai_usage_log
    WHERE created_at >= $1
    GROUP BY purpose
    ORDER BY calls DESC, purpose ASC
  `;

  const errorsSql = `
    SELECT created_at AS at,
           purpose,
           LEFT(COALESCE(error, 'Error tidak diketahui'), 120) AS error
    FROM ai_usage_log
    WHERE created_at >= $1 AND NOT ok
    ORDER BY created_at DESC
    LIMIT 10
  `;

  const [summaryRes, dailyRes, purposeRes, errorsRes] = await Promise.all([
    client.query(summarySql, [sinceIso]),
    client.query(dailySql, [sinceIso]),
    client.query(purposeSql, [sinceIso]),
    client.query(errorsSql, [sinceIso]),
  ]);

  const s = summaryRes.rows[0] || {};
  const summary = {
    calls: Number(s.calls || 0),
    tokens_in: Number(s.tokens_in || 0),
    tokens_out: Number(s.tokens_out || 0),
    errors: Number(s.errors || 0),
    avg_latency_ms: Number(s.avg_latency_ms || 0),
  };

  const daily = dailyRes.rows.map((r) => ({
    date: r.date,
    calls: Number(r.calls || 0),
    tokens_in: Number(r.tokens_in || 0),
    tokens_out: Number(r.tokens_out || 0),
    errors: Number(r.errors || 0),
    avg_latency_ms: Number(r.avg_latency_ms || 0),
  }));

  const by_purpose = purposeRes.rows.map((r) => ({
    purpose: r.purpose,
    calls: Number(r.calls || 0),
  }));

  const recent_errors = errorsRes.rows.map((r) => ({
    at: formatWib(r.at, "yyyy-MM-dd'T'HH:mm:ssZZ"),
    purpose: r.purpose,
    error: r.error,
  }));

  return {
    summary,
    daily,
    by_purpose,
    recent_errors,
  };
}
