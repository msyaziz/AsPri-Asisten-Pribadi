import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { getTotalMoney } from '../src/services/periods.js';

describe('Urutan 12 (F10) — Rail: Uang Bulanan (dry_run, mode, undo ganti)', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f10_${Date.now()}@example.com`;
  const testPassword = 'PasswordF10Testing!';

  let periodId;
  let pocketMap = {};
  const createdPeriodIds = [];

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

    const pRes = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2015, 5, 'open', 0) RETURNING id`
    );
    periodId = pRes.rows[0].id;
    createdPeriodIds.push(periodId);

    const pkRes = await pool.query(
      `SELECT id, name FROM pockets WHERE name IN ('Kebutuhan', 'Tabungan', 'Hiburan', 'Darurat')`
    );
    pocketMap = Object.fromEntries(pkRes.rows.map((r) => [r.name, r.id]));

    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in) VALUES
       ($1, $2, 45, 0, 0),
       ($1, $3, 20, 0, 0),
       ($1, $4, 25, 0, 0),
       ($1, $5, 10, 0, 0)`,
      [periodId, pocketMap['Kebutuhan'], pocketMap['Tabungan'], pocketMap['Hiburan'], pocketMap['Darurat']]
    );
  });

  afterAll(async () => {
    if (createdPeriodIds.length > 0) {
      await pool.query(
        `DELETE FROM action_log WHERE entity = 'transaction' AND entity_id IN (SELECT id FROM transactions WHERE period_id = ANY($1::int[]))`,
        [createdPeriodIds]
      );
      await pool.query('DELETE FROM transactions WHERE period_id = ANY($1::int[])', [createdPeriodIds]);
      await pool.query('DELETE FROM period_pockets WHERE period_id = ANY($1::int[])', [createdPeriodIds]);
      await pool.query('DELETE FROM periods WHERE id = ANY($1::int[])', [createdPeriodIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. dry_run: true pada periode kosong menghitung 45/20/25/10% dari 3.000.000 tanpa menulis ke DB', async () => {
    const res = await fetch(`${baseUrl}/api/periods/${periodId}/monthly-income`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 3000000, dry_run: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.dry_run).toBe(true);
    expect(body.data.needs_mode).toBe(false);
    expect(body.data.monthly_income_after).toBe(3000000);
    expect(body.data.main_balance_after).toBe(0);

    const byName = Object.fromEntries(body.data.allocations.map((a) => [a.name, a.alloc_amount]));
    expect(byName['Kebutuhan']).toBe(1350000);
    expect(byName['Tabungan']).toBe(600000);
    expect(byName['Hiburan']).toBe(750000);
    expect(byName['Darurat']).toBe(300000);

    // Pastikan DB tetap kosong
    const txCnt = await pool.query('SELECT COUNT(*)::int AS cnt FROM transactions WHERE period_id = $1', [
      periodId,
    ]);
    expect(txCnt.rows[0].cnt).toBe(0);
  });

  it('2. Input kedua tanpa mode -> 409 MODE_REQUIRED; tambah menjumlahkan; ganti mengganti + F2 undo mengembalikan nilai lama', async () => {
    // Input pertama (periode masih kosong, mode boleh diabaikan)
    const firstRes = await fetch(`${baseUrl}/api/periods/${periodId}/monthly-income`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 3000000, date: '2015-05-01' }),
    });
    expect(firstRes.status).toBe(200);
    expect((await firstRes.json()).data.monthly_income_after).toBe(3000000);

    // Input kedua tanpa mode -> 409 MODE_REQUIRED
    const noModeRes = await fetch(`${baseUrl}/api/periods/${periodId}/monthly-income`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 1000000, date: '2015-05-02' }),
    });
    expect(noModeRes.status).toBe(409);
    expect((await noModeRes.json()).error.code).toBe('MODE_REQUIRED');

    // Mode tambah (+ 1.000.000 -> total 4.000.000)
    const addRes = await fetch(`${baseUrl}/api/periods/${periodId}/monthly-income`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 1000000, mode: 'tambah', date: '2015-05-02' }),
    });
    expect(addRes.status).toBe(200);
    expect((await addRes.json()).data.monthly_income_after).toBe(4000000);

    const totalBeforeReplace = await getTotalMoney(periodId);
    expect(totalBeforeReplace.grandTotal).toBe(4000000n);
    expect(totalBeforeReplace.mainBalance + totalBeforeReplace.pocketTotal).toBe(4000000n);

    // Mode ganti (menjadi 5.000.000)
    const replaceRes = await fetch(`${baseUrl}/api/periods/${periodId}/monthly-income`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 5000000, mode: 'ganti', date: '2015-05-03' }),
    });
    expect(replaceRes.status).toBe(200);
    const replaceBody = await replaceRes.json();
    expect(replaceBody.data.monthly_income_after).toBe(5000000);

    const totalAfterReplace = await getTotalMoney(periodId);
    expect(totalAfterReplace.grandTotal).toBe(5000000n);

    // Batalkan aksi ganti lewat F2 (POST /api/action-log/:id/undo) -> mengembalikan total 4.000.000 dan alokasi lama
    const logRes = await pool.query(
      `SELECT id FROM action_log WHERE entity = 'transaction' AND entity_id = $1 AND action = 'create'`,
      [replaceBody.data.transaction_id]
    );
    const logId = Number(logRes.rows[0].id);

    const undoRes = await fetch(`${baseUrl}/api/action-log/${logId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(undoRes.status).toBe(200);

    const totalAfterUndo = await getTotalMoney(periodId);
    expect(totalAfterUndo.grandTotal).toBe(4000000n);
  });

  it('3. Total persentase alokasi > 100 -> 400 VALIDATION_ERROR', async () => {
    const pBad = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2015, 6, 'open', 0) RETURNING id`
    );
    const badPid = pBad.rows[0].id;
    createdPeriodIds.push(badPid);

    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in) VALUES
       ($1, $2, 60, 0, 0),
       ($1, $3, 50, 0, 0)`,
      [badPid, pocketMap['Kebutuhan'], pocketMap['Tabungan']]
    );

    const res = await fetch(`${baseUrl}/api/periods/${badPid}/monthly-income`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 3000000, dry_run: true }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
  });
});
