import { pool } from '../db/pool.js';
import { ensurePeriod } from './periods.js';
import { formatRupiah } from '../utils/rupiah.js';

export async function closePeriod(periodId, opts = {}) {
  const useExternalClient = Boolean(opts.client);
  const client = opts.client || (await pool.connect());

  try {
    if (!useExternalClient) {
      await client.query('BEGIN');
    }

    const pRes = await client.query(
      'SELECT * FROM periods WHERE id = $1 FOR UPDATE',
      [periodId]
    );
    const period = pRes.rows[0];
    if (!period) {
      throw new Error(`Periode dengan ID ${periodId} tidak ditemukan.`);
    }

    if (period.status === 'closed') {
      if (!useExternalClient) await client.query('COMMIT');
      return {
        alreadyClosed: true,
        periodId: period.id,
        year: period.year,
        month: period.month,
      };
    }

    const nextMonth = period.month === 12 ? 1 : period.month + 1;
    const nextYear = period.month === 12 ? period.year + 1 : period.year;

    const nextPeriod = await ensurePeriod(nextYear, nextMonth, client);
    await client.query('SELECT * FROM periods WHERE id = $1 FOR UPDATE', [nextPeriod.id]);

    const mainBalRes = await client.query(
      'SELECT main_balance FROM v_main_balance WHERE period_id = $1',
      [periodId]
    );
    let mainCarry = BigInt(mainBalRes.rows[0]?.main_balance || 0);

    const pocketsRes = await client.query(
      `SELECT
         v.pocket_id,
         v.pocket_name,
         v.balance,
         p.rollover_mode,
         pp.alloc_percent
       FROM v_pocket_balance v
       JOIN pockets p ON p.id = v.pocket_id
       JOIN period_pockets pp ON pp.period_id = v.period_id AND pp.pocket_id = v.pocket_id
       WHERE v.period_id = $1
       ORDER BY p.sort_order, p.id`,
      [periodId]
    );

    const pocketsSummary = [];

    for (const row of pocketsRes.rows) {
      const balance = BigInt(row.balance);
      const mode = row.rollover_mode;
      let rolloverIn = 0n;
      let actionTaken = 'none';

      await client.query(
        'UPDATE period_pockets SET closing_balance = $1 WHERE period_id = $2 AND pocket_id = $3',
        [balance.toString(), periodId, row.pocket_id]
      );

      if (balance > 0n) {
        if (mode === 'carry') {

          rolloverIn = balance;
          actionTaken = 'carry_to_next';
        } else {

          mainCarry += balance;
          rolloverIn = 0n;
          actionTaken = 'return_to_main';
        }
      } else if (balance < 0n) {

        mainCarry += balance;
        rolloverIn = 0n;
        actionTaken = 'deficit_to_main';
      } else {

        rolloverIn = 0n;
        actionTaken = 'zero_balance';
      }

      await client.query(
        `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in)
         VALUES ($1, $2, $3, 0, $4)
         ON CONFLICT (period_id, pocket_id)
         DO UPDATE SET
           alloc_percent = EXCLUDED.alloc_percent,
           rollover_in   = EXCLUDED.rollover_in`,
        [nextPeriod.id, row.pocket_id, row.alloc_percent, rolloverIn.toString()]
      );

      pocketsSummary.push({
        pocketId: row.pocket_id,
        pocketName: row.pocket_name,
        closingBalance: balance,
        rolloverMode: mode,
        rolloverIn,
        actionTaken,
      });
    }

    await client.query(
      'UPDATE periods SET main_opening = $1 WHERE id = $2',
      [mainCarry.toString(), nextPeriod.id]
    );

    await client.query(
      "UPDATE periods SET status = 'closed', closed_at = now() WHERE id = $1",
      [periodId]
    );

    if (!useExternalClient) {
      await client.query('COMMIT');
    }

    return {
      alreadyClosed: false,
      periodId: period.id,
      year: period.year,
      month: period.month,
      nextPeriodId: nextPeriod.id,
      nextYear,
      nextMonth,
      mainCarry,
      pocketsSummary,
    };
  } catch (err) {
    if (!useExternalClient) {
      await client.query('ROLLBACK');
    }
    throw err;
  } finally {
    if (!useExternalClient) {
      client.release();
    }
  }
}

export async function ensurePreviousPeriodsClosed(currentYear, currentMonth, client = pool) {
  const openRes = await client.query(
    `SELECT id, year, month FROM periods
     WHERE status = 'open'
       AND (year < $1 OR (year = $1 AND month < $2))
     ORDER BY year ASC, month ASC`,
    [currentYear, currentMonth]
  );

  const results = [];
  for (const pr of openRes.rows) {
    const res = await closePeriod(pr.id);
    results.push(res);
  }
  return results;
}

export function formatRolloverSummary(summary) {
  if (summary.alreadyClosed) {
    return `Periode ${summary.month}/${summary.year} sudah ditutup sebelumnya.`;
  }

  const lines = [
    `📊 *Tutup Buku & Rollover: ${summary.month}/${summary.year}*`,
    `Tutup buku berhasil diproses ke periode ${summary.nextMonth}/${summary.nextYear}.`,
    '',
    `🏦 *Saldo Utama Dibawa (main_opening):* ${formatRupiah(summary.mainCarry)}`,
    '',
    '*Rincian Kantong:*',
  ];

  for (const p of summary.pocketsSummary) {
    let note = '';
    if (p.actionTaken === 'carry_to_next') {
      note = `➡️ Dibawa ke bulan depan (${formatRupiah(p.rolloverIn)})`;
    } else if (p.actionTaken === 'return_to_main') {
      note = '↩️ Masuk ke Saldo Utama';
    } else if (p.actionTaken === 'deficit_to_main') {
      note = '⚠️ Defisit dibebankan ke Saldo Utama, kantong reset ke 0';
    } else {
      note = 'Saldo Rp 0';
    }

    lines.push(`• *${p.pocketName}*: ${formatRupiah(p.closingBalance)} [${p.rolloverMode}] ${note}`);
  }

  return lines.join('\n');
}

export async function recomputePeriod(periodId, client = pool) {
  const pRes = await client.query('SELECT * FROM periods WHERE id = $1', [periodId]);
  const startPeriod = pRes.rows[0];
  if (!startPeriod) {
    throw new Error(`Periode #${periodId} tidak ditemukan.`);
  }

  const forwardRes = await client.query(
    `SELECT * FROM periods
     WHERE (year > $1) OR (year = $1 AND month >= $2)
     ORDER BY year ASC, month ASC`,
    [startPeriod.year, startPeriod.month]
  );
  const periods = forwardRes.rows;
  const recomputed = [];

  for (let i = 0; i < periods.length - 1; i++) {
    const cur = periods[i];
    const nxt = periods[i + 1];

    if (cur.status !== 'closed') {
      break;
    }

    const mbRes = await client.query(
      'SELECT main_balance FROM v_main_balance WHERE period_id = $1',
      [cur.id]
    );
    let mainCarry = BigInt(mbRes.rows[0]?.main_balance || 0);

    const pbRes = await client.query(
      `SELECT
         v.pocket_id,
         v.balance,
         p.rollover_mode,
         pp.alloc_percent
       FROM v_pocket_balance v
       JOIN pockets p ON p.id = v.pocket_id
       JOIN period_pockets pp ON pp.period_id = v.period_id AND pp.pocket_id = v.pocket_id
       WHERE v.period_id = $1
       ORDER BY p.sort_order, p.id`,
      [cur.id]
    );

    for (const row of pbRes.rows) {
      const balance = BigInt(row.balance);
      const mode = row.rollover_mode;
      let rolloverIn = 0n;

      await client.query(
        'UPDATE period_pockets SET closing_balance = $1 WHERE period_id = $2 AND pocket_id = $3',
        [balance.toString(), cur.id, row.pocket_id]
      );

      if (balance > 0n) {
        if (mode === 'carry') {
          rolloverIn = balance;
        } else {
          mainCarry += balance;
        }
      } else if (balance < 0n) {
        mainCarry += balance;
      }

      await client.query(
        `UPDATE period_pockets
         SET rollover_in = $1
         WHERE period_id = $2 AND pocket_id = $3`,
        [rolloverIn.toString(), nxt.id, row.pocket_id]
      );
    }

    await client.query(
      'UPDATE periods SET main_opening = $1 WHERE id = $2',
      [mainCarry.toString(), nxt.id]
    );

    recomputed.push(cur.id);
  }

  return { ok: true, recomputedPeriods: recomputed };
}
