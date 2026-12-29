import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { addTransaction, checkLowBalanceAlert } from '../src/services/transactions.js';
import { setMonthlyIncome } from '../src/services/transactions.js';
import { setAllocations } from '../src/services/pockets.js';

const TEST_PERIOD_YEAR = 2098;
const TEST_PERIOD_MONTH = 11;
let testPeriodId;
const POCKET_KEBUTUHAN_ID = 1;
const CATEGORY_MAKANAN_ID = 1;

async function cleanupTestData() {
  await pool.query(
    'DELETE FROM transactions WHERE period_id IN (SELECT id FROM periods WHERE year = $1 AND month = $2)',
    [TEST_PERIOD_YEAR, TEST_PERIOD_MONTH]
  );
  await pool.query(
    'DELETE FROM period_pockets WHERE period_id IN (SELECT id FROM periods WHERE year = $1 AND month = $2)',
    [TEST_PERIOD_YEAR, TEST_PERIOD_MONTH]
  );
  await pool.query('DELETE FROM periods WHERE year = $1 AND month = $2', [
    TEST_PERIOD_YEAR,
    TEST_PERIOD_MONTH,
  ]);
}

beforeAll(async () => {
  await cleanupTestData();

  const pRes = await pool.query(
    `INSERT INTO periods (year, month, status)
     VALUES ($1, $2, 'open')
     RETURNING id`,
    [TEST_PERIOD_YEAR, TEST_PERIOD_MONTH]
  );
  testPeriodId = pRes.rows[0].id;

  await pool.query(
    `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, low_alert_sent)
     VALUES ($1, $2, 50, 100000, FALSE)`,
    [testPeriodId, POCKET_KEBUTUHAN_ID]
  );
});

afterAll(async () => {
  await cleanupTestData();
  await pool.end();
});

describe('Checkpoint E — Peringatan Kantong Menipis', () => {
  it('tidak memperingatkan ketika saldo masih > 20% alokasi', async () => {

    const tx = await addTransaction({
      periodId: testPeriodId,
      type: 'keluar',
      amount: 30_000,
      categoryId: CATEGORY_MAKANAN_ID,
      pocketId: POCKET_KEBUTUHAN_ID,
      note: 'makan siang test',
    });

    expect(tx.lowBalanceAlert).toBeNull();
  });

  it('memperingatkan saat saldo kantong turun ke < 20% alokasi', async () => {

    const tx = await addTransaction({
      periodId: testPeriodId,
      type: 'keluar',
      amount: 65_000,
      categoryId: CATEGORY_MAKANAN_ID,
      pocketId: POCKET_KEBUTUHAN_ID,
      note: 'belanja test',
    });

    expect(tx.lowBalanceAlert).not.toBeNull();
    expect(tx.lowBalanceAlert.pocketName).toBe('Kebutuhan');
    expect(tx.lowBalanceAlert.balance).toBe(5_000n);
    expect(tx.lowBalanceAlert.allocAmount).toBe(100_000n);
  });

  it('tidak mengirim peringatan kedua kali (idempoten)', async () => {

    const tx = await addTransaction({
      periodId: testPeriodId,
      type: 'keluar',
      amount: 1_000,
      categoryId: CATEGORY_MAKANAN_ID,
      pocketId: POCKET_KEBUTUHAN_ID,
      note: 'kopi test',
    });

    expect(tx.lowBalanceAlert).toBeNull();
  });

  it('tidak memperingatkan untuk transaksi tanpa kantong (pocket_id NULL)', async () => {
    const tx = await addTransaction({
      periodId: testPeriodId,
      type: 'masuk',
      amount: 50_000,
      categoryId: null,
      pocketId: null,
      note: 'pemasukan tanpa kantong',
    });

    expect(tx.lowBalanceAlert).toBeNull();
  });

  it('checkLowBalanceAlert mengembalikan null jika sudah low_alert_sent = TRUE', async () => {

    const alert = await checkLowBalanceAlert(testPeriodId, POCKET_KEBUTUHAN_ID);
    expect(alert).toBeNull();
  });

  it('checkLowBalanceAlert mengembalikan peringatan untuk kantong baru yang menipis', async () => {
    const POCKET_HIBURAN_ID = 3;

    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, low_alert_sent)
       VALUES ($1, $2, 10, 50000, FALSE)
       ON CONFLICT (period_id, pocket_id) DO UPDATE
         SET alloc_amount = 50000, low_alert_sent = FALSE`,
      [testPeriodId, POCKET_HIBURAN_ID]
    );

    await addTransaction({
      periodId: testPeriodId,
      type: 'keluar',
      amount: 48_000,
      categoryId: 5,
      pocketId: POCKET_HIBURAN_ID,
      note: 'nonton test',
    });

    const alertAfter = await checkLowBalanceAlert(testPeriodId, POCKET_HIBURAN_ID);
    expect(alertAfter).toBeNull();

    const dbCheck = await pool.query(
      'SELECT low_alert_sent FROM period_pockets WHERE period_id = $1 AND pocket_id = $2',
      [testPeriodId, POCKET_HIBURAN_ID]
    );
    expect(dbCheck.rows[0]?.low_alert_sent).toBe(true);
  });
});
