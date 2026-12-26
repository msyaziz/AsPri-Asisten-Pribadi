import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { getPocketByName } from '../src/services/pockets.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';

describe('Urutan 5 (F4) — Tagihan: Catat Bayar', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f4_${Date.now()}@example.com`;
  const testPassword = 'PasswordF4Testing!';

  const createdBillIds = [];
  const createdTxIds = [];
  let pocketKebutuhanId;
  let catTagihanId;
  let curPeriod;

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

    const p = await getPocketByName('Kebutuhan');
    pocketKebutuhanId = p.id;
    const catRes = await pool.query(`SELECT id FROM categories WHERE name = 'Tagihan' LIMIT 1`);
    catTagihanId = catRes.rows[0]?.id || null;
    curPeriod = await ensureCurrentPeriod();
  });

  afterAll(async () => {
    if (createdBillIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE bill_id = ANY($1::int[])', [createdBillIds]);
      await pool.query('DELETE FROM recurring_bills WHERE id = ANY($1::int[])', [createdBillIds]);
    }
    if (createdTxIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; tagihan tidak ada -> 404 NOT_FOUND; input buruk -> 400 VALIDATION_ERROR', async () => {
    expect((await fetch(`${baseUrl}/api/bills/1/pay`, { method: 'POST' })).status).toBe(401);

    const badId = await fetch(`${baseUrl}/api/bills/abc/pay`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(badId.status).toBe(400);

    const notFound = await fetch(`${baseUrl}/api/bills/9999999/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(notFound.status).toBe(404);
    expect((await notFound.json()).error.code).toBe('NOT_FOUND');
  });

  it('2. Bayar Wifi 300.000: transaksi terbuat, paid_this_period=true, bayar ulang -> 409 ALREADY_PAID, soft delete -> false & bisa bayar lagi', async () => {
    const billRes = await pool.query(
      `INSERT INTO recurring_bills (name, amount, day_of_month, category_id, pocket_id, is_active)
       VALUES ($1, 300000, 15, $2, $3, TRUE) RETURNING id`,
      [`TEST_F4_Wifi_${Date.now()}`, catTagihanId, pocketKebutuhanId]
    );
    const billId = billRes.rows[0].id;
    createdBillIds.push(billId);

    // Bayar pertama
    const pay1 = await fetch(`${baseUrl}/api/bills/${billId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(pay1.status).toBe(201);
    const pay1Body = await pay1.json();
    expect(pay1Body.ok).toBe(true);
    expect(pay1Body.data.transaction_id).toBeGreaterThan(0);
    expect(pay1Body.data.period_id).toBe(curPeriod.id);
    createdTxIds.push(pay1Body.data.transaction_id);

    // Cek GET /api/bills memperlihatkan paid_this_period = true
    const listRes = await fetch(`${baseUrl}/api/bills?q=TEST_F4_Wifi`, {
      headers: { Cookie: authCookie },
    });
    const listBody = await listRes.json();
    const item = listBody.data.bills.find((b) => Number(b.id) === Number(billId));
    expect(item.paid_this_period).toBe(true);
    expect(Number(item.paid_transaction_id)).toBe(Number(pay1Body.data.transaction_id));

    // Bayar lagi di bulan sama -> 409 ALREADY_PAID
    const pay2 = await fetch(`${baseUrl}/api/bills/${billId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(pay2.status).toBe(409);
    expect((await pay2.json()).error.code).toBe('ALREADY_PAID');

    const countRes = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM transactions WHERE bill_id = $1 AND deleted_at IS NULL',
      [billId]
    );
    expect(countRes.rows[0].cnt).toBe(1);

    // Soft delete transaksi -> status kembali false dan bisa dibayar lagi
    await pool.query('UPDATE transactions SET deleted_at = now() WHERE id = $1', [
      pay1Body.data.transaction_id,
    ]);

    const listAfterDel = await (
      await fetch(`${baseUrl}/api/bills?q=TEST_F4_Wifi`, { headers: { Cookie: authCookie } })
    ).json();
    const itemAfterDel = listAfterDel.data.bills.find((b) => Number(b.id) === Number(billId));
    expect(itemAfterDel.paid_this_period).toBe(false);

    const payAgain = await fetch(`${baseUrl}/api/bills/${billId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(payAgain.status).toBe(201);
  });

  it('3. Dua permintaan bersamaan (parallel race condition): tepat satu 201 dan satu 409 ALREADY_PAID', async () => {
    const billRes = await pool.query(
      `INSERT INTO recurring_bills (name, amount, day_of_month, category_id, pocket_id, is_active)
       VALUES ($1, 150000, 20, $2, $3, TRUE) RETURNING id`,
      [`TEST_F4_Race_${Date.now()}`, catTagihanId, pocketKebutuhanId]
    );
    const billId = billRes.rows[0].id;
    createdBillIds.push(billId);

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/bills/${billId}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      }),
      fetch(`${baseUrl}/api/bills/${billId}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const cntRes = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM transactions WHERE bill_id = $1 AND deleted_at IS NULL',
      [billId]
    );
    expect(cntRes.rows[0].cnt).toBe(1);
  });

  it('4. Saldo kantong menjadi negatif: pembayaran tetap 201 dengan warning: "POCKET_NEGATIVE"', async () => {
    const billRes = await pool.query(
      `INSERT INTO recurring_bills (name, amount, day_of_month, category_id, pocket_id, is_active)
       VALUES ($1, 999999999, 25, $2, $3, TRUE) RETURNING id`,
      [`TEST_F4_Huge_${Date.now()}`, catTagihanId, pocketKebutuhanId]
    );
    const billId = billRes.rows[0].id;
    createdBillIds.push(billId);

    const res = await fetch(`${baseUrl}/api/bills/${billId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.warning).toBe('POCKET_NEGATIVE');
    expect(body.data.pocket_balance_after).toBeLessThan(0);
  });
});
