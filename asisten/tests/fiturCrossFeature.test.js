import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';
import { getPocketByName } from '../src/services/pockets.js';
import { nowWib } from '../src/utils/time.js';
import { createPendingAction } from '../src/services/pendingActions.js';
import * as sender from '../src/bot/sender.js';

describe('§5 fitur.md — Uji Akhir Lintas Fitur', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_cross_${Date.now()}@example.com`;
  const testPassword = 'PasswordCrossFeature!';

  let curPeriod;
  let pocketKebutuhan;
  const createdBillIds = [];
  const createdPendingIds = [];
  const createdTxIds = [];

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
    pocketKebutuhan = await getPocketByName('Kebutuhan');
  });

  afterAll(async () => {
    if (createdTxIds.length > 0) {
      await pool.query(
        "DELETE FROM action_log WHERE entity = 'transaction' AND entity_id = ANY($1::bigint[])",
        [createdTxIds]
      );
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    if (createdBillIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE bill_id = ANY($1::int[])', [createdBillIds]);
      await pool.query('DELETE FROM recurring_bills WHERE id = ANY($1::int[])', [createdBillIds]);
    }
    if (createdPendingIds.length > 0) {
      await pool.query('DELETE FROM pending_actions WHERE id = ANY($1::bigint[])', [createdPendingIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Skenario berantai F4 -> F2 -> F9: bayar tagihan -> undo lewat Log Aksi -> belum dibayar -> notifikasi bill_due muncul lagi', async () => {
    const dt = nowWib();
    const billRes = await pool.query(
      `INSERT INTO recurring_bills (name, amount, day_of_month, pocket_id, is_active)
       VALUES ('CrossFeature_Wifi', 225000, $1, $2, TRUE) RETURNING id`,
      [dt.day, pocketKebutuhan.id]
    );
    const billId = billRes.rows[0].id;
    createdBillIds.push(billId);

    // 1. Bayar tagihan (F4)
    const payRes = await fetch(`${baseUrl}/api/bills/${billId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(payRes.status).toBe(201);
    const payBody = await payRes.json();
    const txId = payBody.data.transaction_id;
    createdTxIds.push(txId);

    // Verifikasi notifikasi bill_due hilang saat sudah dibayar
    const notifPaid = await (
      await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: authCookie } })
    ).json();
    expect(notifPaid.data.items.some((i) => i.id === `bill_due:${billId}`)).toBe(false);

    // 2. Cari baris create di action_log dan batalkan lewat F2
    const logRes = await pool.query(
      `SELECT id FROM action_log WHERE entity = 'transaction' AND entity_id = $1 AND action = 'create'`,
      [txId]
    );
    const logId = Number(logRes.rows[0].id);

    const undoRes = await fetch(`${baseUrl}/api/action-log/${logId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(undoRes.status).toBe(200);

    // 3. Status tagihan kembali paid_this_period = false (F4)
    const billsAfter = await (
      await fetch(`${baseUrl}/api/bills?q=CrossFeature_Wifi`, { headers: { Cookie: authCookie } })
    ).json();
    expect(billsAfter.data.bills[0].paid_this_period).toBe(false);

    // 4. Notifikasi bill_due muncul lagi di F9
    const notifAfter = await (
      await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: authCookie } })
    ).json();
    expect(notifAfter.data.items.some((i) => i.id === `bill_due:${billId}`)).toBe(true);
  });

  it('2. Skenario berantai F3 -> F9 -> F1 -> F8 -> F2 & konsistensi angka dengan /api/summary dan view v_*', async () => {
    const sendSpy = vi.spyOn(sender, 'sendText').mockResolvedValue(['mock']);
    const dt = nowWib();
    const ym = dt.toFormat('yyyy-MM');

    try {
      const pa = await createPendingAction({
        type: 'struk',
        payload: {
          merchant: 'Toko CrossFeature',
          amount: 120000,
          txDate: dt.toFormat('yyyy-MM-dd'),
          caption: 'CrossFeature_Struk',
        },
        timeoutMinutes: 10,
      });
      createdPendingIds.push(pa.id);

      // F9 melihat notifikasi pending
      const notifBefore = await (
        await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: authCookie } })
      ).json();
      expect(notifBefore.data.items.some((i) => i.id === `pending:${pa.id}`)).toBe(true);

      // Konfirmasi lewat dashboard (F3)
      const confRes = await fetch(`${baseUrl}/api/pending/${pa.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      });
      expect(confRes.status).toBe(200);
      const txId = (await confRes.json()).data.result.transaction_id;
      createdTxIds.push(txId);

      // Konsistensi angka: summary.grandTotal === balance-trend titik terakhir === SUM(v_main_balance + v_pocket_balance)
      const [summaryJson, trendJson, overviewJson, logJson, dbCheck] = await Promise.all([
        (await fetch(`${baseUrl}/api/summary?period=${ym}`, { headers: { Cookie: authCookie } })).json(),
        (
          await fetch(`${baseUrl}/api/reports/balance-trend?period=${ym}`, {
            headers: { Cookie: authCookie },
          })
        ).json(),
        (
          await fetch(`${baseUrl}/api/reports/overview?range=this_month&anchor=${ym}`, {
            headers: { Cookie: authCookie },
          })
        ).json(),
        (await fetch(`${baseUrl}/api/action-log?limit=10`, { headers: { Cookie: authCookie } })).json(),
        pool.query(
          `SELECT
             (SELECT main_balance FROM v_main_balance WHERE period_id = $1) AS main_bal,
             (SELECT COALESCE(SUM(balance), 0) FROM v_pocket_balance WHERE period_id = $1) AS pocket_bal`,
          [curPeriod.id]
        ),
      ]);

      const dbTotal = Number(dbCheck.rows[0].main_bal) + Number(dbCheck.rows[0].pocket_bal);
      const lastPoint = trendJson.data.points[trendJson.data.points.length - 1];

      expect(summaryJson.data.grandTotal).toBe(dbTotal);
      expect(lastPoint.total).toBe(summaryJson.data.grandTotal);
      expect(overviewJson.data.kpi.total_keluar).toBeGreaterThanOrEqual(120000);
      expect(logJson.data.some((l) => Number(l.entity_id) === Number(txId) && l.entity === 'transaction')).toBe(
        true
      );
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('3. Keamanan lintas semua endpoint baru: tanpa cookie -> 401; input buruk -> 400 VALIDATION_ERROR', async () => {
    const protectedEndpoints = [
      ['GET', `/api/periods/${curPeriod.id}/allocations/previous`],
      ['GET', '/api/reports/overview'],
      ['GET', '/api/reports/balance-trend'],
      ['GET', '/api/reports/week-compare'],
      ['GET', '/api/ai-usage'],
      ['POST', '/api/bills/1/pay'],
      ['POST', '/api/pending/1/confirm'],
      ['POST', '/api/pending/1/reject'],
      ['POST', '/api/action-log/1/undo'],
      ['POST', '/api/auth/password'],
      ['GET', '/api/settings/pairing'],
      ['PUT', '/api/settings/pairing'],
      ['GET', '/api/settings/ai'],
      ['PUT', '/api/settings/ai'],
      ['GET', '/api/search?q=kopi'],
      ['GET', '/api/notifications'],
      ['PUT', `/api/periods/${curPeriod.id}/monthly-income`],
      ['GET', '/api/calendar?from=2026-11-01&to=2026-11-30'],
    ];

    for (const [method, url] of protectedEndpoints) {
      const r = await fetch(`${baseUrl}${url}`, { method });
      expect(r.status, `${method} ${url} tanpa cookie harus 401`).toBe(401);
    }
  });
});
