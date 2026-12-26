import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DateTime } from 'luxon';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { getBalanceTrend, getWeekCompare } from '../src/services/reports.js';

describe('Urutan 3 (F1) — Dashboard: tren saldo harian dan delta mingguan', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f1_${Date.now()}@example.com`;
  const testPassword = 'PasswordF1Testing!';

  const createdPeriodIds = [];
  const createdTxIds = [];
  const createdTransferIds = [];

  let periodPastId;
  let periodEmptyId;
  let pocketKebutuhanId;
  let pocketTabunganId;

  beforeAll(async () => {
    await createAdmin(testEmail, testPassword);

    const app = createServer();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    authCookie = loginRes.headers.get('set-cookie');

    const pockRes = await pool.query(
      `SELECT id, name FROM pockets WHERE name IN ('Kebutuhan', 'Tabungan')`
    );
    for (const r of pockRes.rows) {
      if (r.name === 'Kebutuhan') pocketKebutuhanId = r.id;
      if (r.name === 'Tabungan') pocketTabunganId = r.id;
    }

    // Periode uji lampau (2017-11: 30 hari, main_opening = 1.000.000) & periode datar tanpa transaksi (2017-10)
    const pPast = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2017, 11, 'open', 1000000) RETURNING id`
    );
    periodPastId = pPast.rows[0].id;
    createdPeriodIds.push(periodPastId);

    const pEmpty = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2017, 10, 'closed', 500000) RETURNING id`
    );
    periodEmptyId = pEmpty.rows[0].id;
    createdPeriodIds.push(periodEmptyId);

    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in) VALUES
       ($1, $2, 50, 0, 200000),
       ($1, $3, 50, 0, 300000)`,
      [periodPastId, pocketKebutuhanId, pocketTabunganId]
    );
    // Opening total 2017-11 = 1.000.000 + 200.000 + 300.000 = 1.500.000

    const tx1 = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, note, tx_date, source)
       VALUES ($1, 'masuk', 2000000, 'Gaji F1', '2017-11-05', 'dashboard') RETURNING id`,
      [periodPastId]
    );
    createdTxIds.push(tx1.rows[0].id);

    const tx2 = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, pocket_id, note, tx_date, source)
       VALUES ($1, 'keluar', 100000, $2, 'Belanja F1', '2017-11-10', 'dashboard') RETURNING id`,
      [periodPastId, pocketKebutuhanId]
    );
    createdTxIds.push(tx2.rows[0].id);
  });

  afterAll(async () => {
    if (createdTransferIds.length > 0) {
      await pool.query('DELETE FROM pocket_transfers WHERE id = ANY($1::bigint[])', [createdTransferIds]);
    }
    if (createdTxIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    if (createdPeriodIds.length > 0) {
      await pool.query('DELETE FROM period_pockets WHERE period_id = ANY($1::int[])', [createdPeriodIds]);
      await pool.query('DELETE FROM periods WHERE id = ANY($1::int[])', [createdPeriodIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; parameter period tidak valid -> 400 VALIDATION_ERROR', async () => {
    expect((await fetch(`${baseUrl}/api/reports/balance-trend`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/reports/week-compare`)).status).toBe(401);

    const bad = await fetch(`${baseUrl}/api/reports/balance-trend?period=2026-99`, {
      headers: { Cookie: authCookie },
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('2. Titik terakhir balance-trend sama persis dengan grandTotal dari /api/summary, maksimal 31 titik', async () => {
    const [trendRes, summaryRes] = await Promise.all([
      fetch(`${baseUrl}/api/reports/balance-trend?period=2017-11`, {
        headers: { Cookie: authCookie },
      }),
      fetch(`${baseUrl}/api/summary?period=2017-11`, {
        headers: { Cookie: authCookie },
      }),
    ]);

    expect(trendRes.status).toBe(200);
    expect(summaryRes.status).toBe(200);

    const trendBody = await trendRes.json();
    const summaryBody = await summaryRes.json();

    const points = trendBody.data.points;
    expect(points.length).toBe(30); // Nov 2017 = 30 hari (<= 31)
    expect(points[0]).toEqual({ date: '2017-11-01', total: 1500000 });
    expect(points.find((p) => p.date === '2017-11-05').total).toBe(3500000);
    expect(points.find((p) => p.date === '2017-11-10').total).toBe(3400000);

    const lastPoint = points[points.length - 1];
    expect(lastPoint.total).toBe(summaryBody.data.grandTotal);
  });

  it('3. Transaksi keluar Rp 10.000 menurunkan titik tepat 10.000, soft delete mengembalikan angka, transfer netral', async () => {
    const before = await getBalanceTrend('2017-11');
    const day20Before = before.points.find((p) => p.date === '2017-11-20').total;

    // Transfer antar kantong tidak boleh mengubah total
    const tr = await pool.query(
      `INSERT INTO pocket_transfers (period_id, from_pocket_id, to_pocket_id, amount, note)
       VALUES ($1, $2, $3, 50000, 'Transfer netral F1') RETURNING id`,
      [periodPastId, pocketKebutuhanId, pocketTabunganId]
    );
    createdTransferIds.push(tr.rows[0].id);

    const afterTransfer = await getBalanceTrend('2017-11');
    expect(afterTransfer.points.find((p) => p.date === '2017-11-20').total).toBe(day20Before);

    // Tambah transaksi keluar Rp 10.000
    const txDrop = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, note, tx_date, source)
       VALUES ($1, 'keluar', 10000, 'Test Turun 10rb', '2017-11-20', 'dashboard') RETURNING id`,
      [periodPastId]
    );
    const txDropId = txDrop.rows[0].id;
    createdTxIds.push(txDropId);

    const afterDrop = await getBalanceTrend('2017-11');
    expect(afterDrop.points.find((p) => p.date === '2017-11-20').total).toBe(day20Before - 10000);

    // Soft delete -> kembali semula
    await pool.query('UPDATE transactions SET deleted_at = now() WHERE id = $1', [txDropId]);
    const afterRestore = await getBalanceTrend('2017-11');
    expect(afterRestore.points.find((p) => p.date === '2017-11-20').total).toBe(day20Before);
  });

  it('4. Periode tanpa transaksi mengembalikan titik datar bernilai opening', async () => {
    const res = await fetch(`${baseUrl}/api/reports/balance-trend?period=2017-10`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.points).toHaveLength(31);
    expect(body.data.points.every((p) => p.total === 500000)).toBe(true);
  });

  it('5. week-compare membandingkan Senin..hari ini vs rentang sama minggu lalu, previous=0 -> delta_pct: null', async () => {
    // Kasus previous = 0 (pada minggu setelah 2017-11-10 -> minggu 2017-11-13..2017-11-19 vs 2017-11-06..2017-11-12)
    // Di 2017-11-10 ada 100.000, jadi untuk minggu 2017-11-08 (Rabu) previous (2017-10-30..2017-11-01) = 0!
    const nov8 = DateTime.fromISO('2017-11-08T12:00:00+07:00');
    const zeroPrev = await getWeekCompare(nov8);
    expect(zeroPrev.previous).toBe(0);
    expect(zeroPrev.delta_pct).toBeNull();
    expect(zeroPrev.from).toBe('2017-11-06');
    expect(zeroPrev.to).toBe('2017-11-08');

    // Kasus previous > 0: 2017-11-17 (Jumat, minggu 13..17) membandingkan vs 06..10 Nov (keluar 100.000 pada tgl 10)
    const txCurWeek = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, note, tx_date, source)
       VALUES ($1, 'keluar', 80000, 'WeekCompare F1', '2017-11-15', 'dashboard') RETURNING id`,
      [periodPastId]
    );
    createdTxIds.push(txCurWeek.rows[0].id);

    const nov17 = DateTime.fromISO('2017-11-17T12:00:00+07:00');
    const cmp = await getWeekCompare(nov17);
    expect(cmp.current).toBe(80000);
    expect(cmp.previous).toBe(100000);
    expect(cmp.delta_pct).toBe(-20);
    expect(cmp.from).toBe('2017-11-13');
    expect(cmp.to).toBe('2017-11-17');

    // Endpoint HTTP merespons 200 dengan struktur lengkap
    const res = await fetch(`${baseUrl}/api/reports/week-compare`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data).toHaveProperty('current');
    expect(body.data).toHaveProperty('previous');
    expect(body.data).toHaveProperty('delta_pct');
    expect(body.data).toHaveProperty('from');
    expect(body.data).toHaveProperty('to');
  });
});
