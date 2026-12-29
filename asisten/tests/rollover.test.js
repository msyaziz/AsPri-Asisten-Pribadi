import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { ensurePeriod, getMainBalance } from '../src/services/periods.js';
import {
  getPocketByName,
  getPocketBalance,
  setRolloverMode,
} from '../src/services/pockets.js';
import { addTransaction, setMonthlyIncome } from '../src/services/transactions.js';
import {
  closePeriod,
  ensurePreviousPeriodsClosed,
  formatRolloverSummary,
} from '../src/services/rollover.js';

describe('Fase 2 - Rollover & Penutupan Periode (Checkpoint D)', () => {
  let periodJan;
  let pocketKebutuhan;
  let pocketHiburan;
  let pocketDarurat;
  let pocketTabungan;

  beforeAll(async () => {

    periodJan = await ensurePeriod(2097, 1);

    await setRolloverMode('Kebutuhan', 'carry');
    await setRolloverMode('Hiburan', 'return');
    await setRolloverMode('Darurat', 'carry');
    await setRolloverMode('Tabungan', 'carry');

    pocketKebutuhan = await getPocketByName('Kebutuhan');
    pocketHiburan = await getPocketByName('Hiburan');
    pocketDarurat = await getPocketByName('Darurat');
    pocketTabungan = await getPocketByName('Tabungan');

    await pool.query(
      `DELETE FROM pocket_transfers WHERE period_id IN (SELECT id FROM periods WHERE year = 2097)`
    );
    await pool.query(
      `DELETE FROM transactions WHERE period_id IN (SELECT id FROM periods WHERE year = 2097)`
    );
    await pool.query(
      `DELETE FROM period_pockets WHERE period_id IN (SELECT id FROM periods WHERE year = 2097)`
    );
    await pool.query(`DELETE FROM periods WHERE year = 2097 AND id != $1`, [periodJan.id]);

    await pool.query("UPDATE periods SET status = 'open', main_opening = 0 WHERE id = $1", [
      periodJan.id,
    ]);

    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in)
       VALUES
         ($1, $2, 50, 1000000, 0),
         ($1, $3, 25, 500000, 0),
         ($1, $4, 5, 100000, 0),
         ($1, $5, 0, 0, 0)`,
      [
        periodJan.id,
        pocketKebutuhan.id,
        pocketHiburan.id,
        pocketDarurat.id,
        pocketTabungan.id,
      ]
    );

    await addTransaction({
      periodId: periodJan.id,
      type: 'masuk',
      amount: 2000000,
      isMonthlyIncome: true,
      txDate: '2097-01-01',
    });

    await addTransaction({
      periodId: periodJan.id,
      type: 'keluar',
      amount: 800000,
      pocketId: pocketKebutuhan.id,
      txDate: '2097-01-05',
    });

    await addTransaction({
      periodId: periodJan.id,
      type: 'keluar',
      amount: 200000,
      pocketId: pocketHiburan.id,
      txDate: '2097-01-10',
    });

    await addTransaction({
      periodId: periodJan.id,
      type: 'keluar',
      amount: 150000,
      pocketId: pocketDarurat.id,
      txDate: '2097-01-15',
    });
  });

  afterAll(async () => {
    await pool.query(
      `DELETE FROM pocket_transfers WHERE period_id IN (SELECT id FROM periods WHERE year = 2097)`
    );
    await pool.query(
      `DELETE FROM transactions WHERE period_id IN (SELECT id FROM periods WHERE year = 2097)`
    );
    await pool.query(
      `DELETE FROM period_pockets WHERE period_id IN (SELECT id FROM periods WHERE year = 2097)`
    );
    await pool.query(`DELETE FROM periods WHERE year = 2097`);
  });

  it('memverifikasi kondisi saldo sebelum tutup bulan', async () => {

    const mainBal = await getMainBalance(periodJan.id);
    expect(mainBal).toBe(400000n);

    const balKeb = await getPocketBalance(periodJan.id, pocketKebutuhan.id);
    expect(balKeb.balance).toBe(200000n);

    const balHib = await getPocketBalance(periodJan.id, pocketHiburan.id);
    expect(balHib.balance).toBe(300000n);

    const balDar = await getPocketBalance(periodJan.id, pocketDarurat.id);
    expect(balDar.balance).toBe(-50000n);
  });

  it('menutup periode dan memverifikasi semua aturan rollover', async () => {
    const summary = await closePeriod(periodJan.id);

    expect(summary.alreadyClosed).toBe(false);
    expect(summary.periodId).toBe(periodJan.id);
    expect(summary.nextYear).toBe(2097);
    expect(summary.nextMonth).toBe(2);

    expect(summary.mainCarry).toBe(650000n);

    const pFebRes = await pool.query(
      'SELECT * FROM periods WHERE year = 2097 AND month = 2'
    );
    expect(pFebRes.rows.length).toBe(1);
    const periodFeb = pFebRes.rows[0];
    expect(BigInt(periodFeb.main_opening)).toBe(650000n);

    const febKeb = await getPocketBalance(periodFeb.id, pocketKebutuhan.id);
    expect(febKeb.rolloverIn).toBe(200000n);
    expect(febKeb.balance).toBe(200000n);

    const febHib = await getPocketBalance(periodFeb.id, pocketHiburan.id);
    expect(febHib.rolloverIn).toBe(0n);
    expect(febHib.balance).toBe(0n);

    const febDar = await getPocketBalance(periodFeb.id, pocketDarurat.id);
    expect(febDar.rolloverIn).toBe(0n);
    expect(febDar.balance).toBe(0n);

    const mainBalFeb = await getMainBalance(periodFeb.id);
    expect(mainBalFeb).toBe(650000n);

    const msg = formatRolloverSummary(summary);
    expect(msg).toContain('Tutup Buku & Rollover: 1/2097');
    expect(msg).toContain('Rp 650.000');
  });

  it('(e) pemanggilan closePeriod kedua kali bersifat idempoten (hasil identik)', async () => {
    const summary2 = await closePeriod(periodJan.id);
    expect(summary2.alreadyClosed).toBe(true);

    const pFebRes = await pool.query(
      'SELECT main_opening FROM periods WHERE year = 2097 AND month = 2'
    );
    expect(BigInt(pFebRes.rows[0].main_opening)).toBe(650000n);
  });

  it('(f) penutupan bulan tanpa transaksi berjalan bersih dengan saldo 0', async () => {

    const periodMay = await ensurePeriod(2097, 5);

    const summaryMay = await closePeriod(periodMay.id);
    expect(summaryMay.alreadyClosed).toBe(false);
    expect(summaryMay.mainCarry).toBe(0n);

    const pJunRes = await pool.query(
      'SELECT main_opening FROM periods WHERE year = 2097 AND month = 6'
    );
    expect(BigInt(pJunRes.rows[0].main_opening)).toBe(0n);
  });

  it('lazy closure: memastikan periode terbuka masa lalu tertutup otomatis', async () => {

    const p3 = await ensurePeriod(2097, 3);
    const p4 = await ensurePeriod(2097, 4);

    expect(p3.status).toBe('open');
    expect(p4.status).toBe('open');

    const closedList = await ensurePreviousPeriodsClosed(2097, 5);
    expect(closedList.length).toBeGreaterThanOrEqual(2);

    const checkP3 = await pool.query('SELECT status FROM periods WHERE id = $1', [p3.id]);
    const checkP4 = await pool.query('SELECT status FROM periods WHERE id = $1', [p4.id]);
    expect(checkP3.rows[0].status).toBe('closed');
    expect(checkP4.rows[0].status).toBe('closed');
  });
});
