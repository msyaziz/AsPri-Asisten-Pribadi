import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';
import { nowWib } from '../src/utils/time.js';
import { createPendingAction, confirm as confirmPending } from '../src/services/pendingActions.js';
import { payBill } from '../src/services/bills.js';

describe('Urutan 11 (F9) — Top Bar: Cari Global dan Notifikasi', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f9_${Date.now()}@example.com`;
  const testPassword = 'PasswordF9Testing!';

  let curPeriod;
  const createdTxIds = [];
  const createdNoteIds = [];
  const createdEventIds = [];
  const createdDebtIds = [];
  const createdBillIds = [];
  const createdGoalIds = [];
  const createdPendingIds = [];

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

    curPeriod = await ensureCurrentPeriod();
    const dt = nowWib();
    const todayStr = dt.toFormat('yyyy-MM-dd');
    const oldDateStr = dt.minus({ months: 14 }).toFormat('yyyy-MM-dd');

    // Data F9 pencarian
    const t1 = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, note, tx_date, source)
       VALUES ($1, 'keluar', 18000, 'Kopi susu spesial F9', $2, 'dashboard') RETURNING id`,
      [curPeriod.id, todayStr]
    );
    createdTxIds.push(t1.rows[0].id);

    const tOld = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, note, tx_date, source)
       VALUES ($1, 'keluar', 18000, 'Kopi lama 14 bulan lalu F9', $2, 'dashboard') RETURNING id`,
      [curPeriod.id, oldDateStr]
    );
    createdTxIds.push(tOld.rows[0].id);

    const tDel = await pool.query(
      `INSERT INTO transactions (period_id, type, amount, note, tx_date, source, deleted_at)
       VALUES ($1, 'keluar', 18000, 'Kopi terhapus F9', $2, 'dashboard', now()) RETURNING id`,
      [curPeriod.id, todayStr]
    );
    createdTxIds.push(tDel.rows[0].id);

    const n1 = await pool.query(
      `INSERT INTO notes (content, note_date) VALUES ('Catatan kopi arabika F9', $1) RETURNING id`,
      [todayStr]
    );
    createdNoteIds.push(n1.rows[0].id);

    const e1 = await pool.query(
      `INSERT INTO events (kind, title, starts_at, status)
       VALUES ('task', 'Tugas F9 beli kopi', now(), 'open') RETURNING id`
    );
    createdEventIds.push(e1.rows[0].id);

    const d1 = await pool.query(
      `INSERT INTO debts (direction, person, amount, due_date, status)
       VALUES ('hutang', 'Budi Kopi F9', 75000, CURRENT_DATE + 2, 'open') RETURNING id`
    );
    createdDebtIds.push(d1.rows[0].id);

    const b1 = await pool.query(
      `INSERT INTO recurring_bills (name, amount, day_of_month, is_active)
       VALUES ('Langganan Kopi F9', 99000, $1, TRUE) RETURNING id`,
      [dt.day]
    );
    createdBillIds.push(b1.rows[0].id);

    const g1 = await pool.query(
      `INSERT INTO savings_goals (name, target_amount, status)
       VALUES ('Mesin Kopi F9', 2500000, 'active') RETURNING id`
    );
    createdGoalIds.push(g1.rows[0].id);
  });

  afterAll(async () => {
    if (createdTxIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    if (createdNoteIds.length > 0) {
      await pool.query('DELETE FROM notes WHERE id = ANY($1::bigint[])', [createdNoteIds]);
    }
    if (createdEventIds.length > 0) {
      await pool.query('DELETE FROM events WHERE id = ANY($1::bigint[])', [createdEventIds]);
    }
    if (createdDebtIds.length > 0) {
      await pool.query('DELETE FROM debts WHERE id = ANY($1::int[])', [createdDebtIds]);
    }
    if (createdBillIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE bill_id = ANY($1::int[])', [createdBillIds]);
      await pool.query('DELETE FROM recurring_bills WHERE id = ANY($1::int[])', [createdBillIds]);
    }
    if (createdGoalIds.length > 0) {
      await pool.query('DELETE FROM savings_goals WHERE id = ANY($1::int[])', [createdGoalIds]);
    }
    if (createdPendingIds.length > 0) {
      await pool.query('DELETE FROM pending_actions WHERE id = ANY($1::bigint[])', [createdPendingIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; q=k (1 huruf) -> 400 VALIDATION_ERROR', async () => {
    expect((await fetch(`${baseUrl}/api/search?q=kopi`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/notifications`)).status).toBe(401);

    const shortQ = await fetch(`${baseUrl}/api/search?q=k`, {
      headers: { Cookie: authCookie },
    });
    expect(shortQ.status).toBe(400);
    expect((await shortQ.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('2. q=kopi menemukan lintas entitas; transaksi lama (>12 bln) & soft-delete tersembunyi; q=18000 temukan nominal', async () => {
    const res = await fetch(`${baseUrl}/api/search?q=kopi&limit=10`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const d = body.data;

    expect(d.transactions.some((t) => t.title === 'Kopi susu spesial F9')).toBe(true);
    expect(d.transactions.some((t) => t.title.includes('14 bulan lalu'))).toBe(false);
    expect(d.transactions.some((t) => t.title.includes('terhapus'))).toBe(false);
    expect(d.notes.some((n) => n.title.includes('arabika'))).toBe(true);
    expect(d.events.some((e) => e.title.includes('beli kopi'))).toBe(true);
    expect(d.debts.some((x) => x.title.includes('Budi Kopi F9'))).toBe(true);
    expect(d.bills.some((b) => b.title === 'Langganan Kopi F9')).toBe(true);
    expect(d.goals.some((g) => g.title === 'Mesin Kopi F9')).toBe(true);

    const resNum = await fetch(`${baseUrl}/api/search?q=18000`, {
      headers: { Cookie: authCookie },
    });
    expect(resNum.status).toBe(200);
    const numBody = await resNum.json();
    expect(numBody.data.transactions.some((t) => t.amount === 18000)).toBe(true);
  });

  it('3. Karakter khusus % dan _ ter-escape sehingga %% atau __ tidak membocorkan semua data', async () => {
    const resPct = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent('%%')}`, {
      headers: { Cookie: authCookie },
    });
    expect(resPct.status).toBe(200);
    const pctBody = await resPct.json();
    expect(pctBody.data.transactions).toEqual([]);
    expect(pctBody.data.notes).toEqual([]);

    const resUnder = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent('__')}`, {
      headers: { Cookie: authCookie },
    });
    expect(resUnder.status).toBe(200);
    const underBody = await resUnder.json();
    expect(underBody.data.transactions).toEqual([]);
  });

  it('4. Notifikasi kondisi aktif: pending, bill_due, debt_due, task_due muncul & hilang otomatis saat selesai; count_only=1', async () => {
    const pa = await createPendingAction({
      type: 'transaksi_besar',
      payload: {
        action: { tool: 'add_transaction', args: { type: 'keluar', amount: 1100000, note: 'TEST_F9_Pending' } },
        context: { skipConfirmation: true },
      },
      timeoutMinutes: 10,
    });
    createdPendingIds.push(pa.id);

    const res = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.count).toBeLessThanOrEqual(99);
    expect(body.data.items.some((i) => i.id === `pending:${pa.id}`)).toBe(true);
    expect(body.data.items.some((i) => i.id === `bill_due:${createdBillIds[0]}`)).toBe(true);
    expect(body.data.items.some((i) => i.id === `debt_due:${createdDebtIds[0]}`)).toBe(true);
    expect(body.data.items.some((i) => i.id === `task_due:${createdEventIds[0]}`)).toBe(true);

    // count_only=1 hanya mengembalikan count
    const countOnlyBody = await (
      await fetch(`${baseUrl}/api/notifications?count_only=1`, { headers: { Cookie: authCookie } })
    ).json();
    expect(countOnlyBody.data).toEqual({ count: body.data.count });

    // Konfirmasi pending & bayar bill -> notifikasi pending & bill_due hilang otomatis
    const conf = await confirmPending(pa.id, {}, { source: 'dashboard' });
    if (conf.result?.transaction_id) createdTxIds.push(conf.result.transaction_id);

    const paid = await payBill(createdBillIds[0], {}, { source: 'dashboard' });
    createdTxIds.push(paid.transaction_id);

    const afterBody = await (
      await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: authCookie } })
    ).json();
    expect(afterBody.data.items.some((i) => i.id === `pending:${pa.id}`)).toBe(false);
    expect(afterBody.data.items.some((i) => i.id === `bill_due:${createdBillIds[0]}`)).toBe(false);
  });

  it('5. Rate limit pencarian: permintaan ke-31 dalam semenit -> 429 RATE_LIMITED', async () => {
    // Beberapa request sudah dilakukan di test 1-3, lanjutkan sampai kena 429
    let got429 = false;
    for (let i = 0; i < 32; i++) {
      const r = await fetch(`${baseUrl}/api/search?q=kopi`, {
        headers: { Cookie: authCookie },
      });
      if (r.status === 429) {
        got429 = true;
        expect((await r.json()).error.code).toBe('RATE_LIMITED');
        break;
      }
      expect(r.status).toBe(200);
    }
    expect(got429).toBe(true);
  });
});
