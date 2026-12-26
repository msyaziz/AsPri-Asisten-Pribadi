import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { createPendingAction, confirm as confirmPending } from '../src/services/pendingActions.js';
import { processSingleMessage } from '../src/bot/router.js';
import * as whitelist from '../src/bot/whitelist.js';
import * as sender from '../src/bot/sender.js';
import env from '../src/config/env.js';

describe('Urutan 6 (F3) — Status Bot: Konfirmasi dan Tolak Antrean', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f3_${Date.now()}@example.com`;
  const testPassword = 'PasswordF3Testing!';

  const createdPendingIds = [];
  const createdTxIds = [];
  const createdReceiptIds = [];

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
  });

  afterAll(async () => {
    if (createdTxIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    if (createdPendingIds.length > 0) {
      await pool.query('DELETE FROM pending_actions WHERE id = ANY($1::bigint[])', [createdPendingIds]);
    }
    if (createdReceiptIds.length > 0) {
      await pool.query('DELETE FROM receipts WHERE id = ANY($1::int[])', [createdReceiptIds]);
    }
    await pool.query("DELETE FROM chat_history WHERE content LIKE '%TEST_F3%'");
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; ID tidak ada -> 404 NOT_FOUND; tipe tak dikenal -> 422 UNSUPPORTED_TYPE & tetap waiting', async () => {
    expect((await fetch(`${baseUrl}/api/pending/1/confirm`, { method: 'POST' })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/pending/1/reject`, { method: 'POST' })).status).toBe(401);

    const nf = await fetch(`${baseUrl}/api/pending/9999999/confirm`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(nf.status).toBe(404);
    expect((await nf.json()).error.code).toBe('NOT_FOUND');

    const unsupported = await createPendingAction({
      type: 'tipe_aneh_f3',
      payload: { foo: 'bar' },
      timeoutMinutes: 10,
    });
    createdPendingIds.push(unsupported.id);

    const res422 = await fetch(`${baseUrl}/api/pending/${unsupported.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(res422.status).toBe(422);
    expect((await res422.json()).error.code).toBe('UNSUPPORTED_TYPE');

    const rowAfter = await pool.query('SELECT status FROM pending_actions WHERE id = $1', [
      unsupported.id,
    ]);
    expect(rowAfter.rows[0].status).toBe('waiting');
  });

  it('2. Konfirmasi struk Rp 87.500 via dashboard membuat 1 transaksi (source=struk), status confirmed, dan klik ganda parallel -> 409', async () => {
    const recRes = await pool.query(
      `INSERT INTO receipts (file_path, merchant, total, status)
       VALUES ('/tmp/test_f3.webp', 'Indomaret F3', 87500, 'pending') RETURNING id`
    );
    const receiptId = recRes.rows[0].id;
    createdReceiptIds.push(receiptId);

    const pa = await createPendingAction({
      type: 'struk',
      payload: {
        receiptId,
        merchant: 'Indomaret F3',
        amount: 87500,
        caption: 'TEST_F3_Struk_87500',
        categoryName: 'Belanja',
      },
      timeoutMinutes: 10,
    });
    createdPendingIds.push(pa.id);

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/pending/${pa.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      }),
      fetch(`${baseUrl}/api/pending/${pa.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      }),
    ]);

    const sorted = [r1, r2].sort((a, b) => a.status - b.status);
    expect(sorted[0].status).toBe(200);
    expect(sorted[1].status).toBe(409);

    const b1 = await sorted[0].json();
    const b2 = await sorted[1].json();
    expect(b1.ok).toBe(true);
    expect(b1.data.status).toBe('confirmed');
    expect(b1.data.type).toBe('struk');
    expect(b1.data.result.transaction_id).toBeGreaterThan(0);
    createdTxIds.push(b1.data.result.transaction_id);

    expect(b2.error.code).toBe('PENDING_NOT_WAITING');

    const txRows = await pool.query(
      `SELECT id, source, amount FROM transactions WHERE receipt_id = $1 AND deleted_at IS NULL`,
      [receiptId]
    );
    expect(txRows.rows.length).toBe(1);
    expect(txRows.rows[0].source).toBe('struk');
    expect(Number(txRows.rows[0].amount)).toBe(87500);
  });

  it('3. Antrean kedaluwarsa mengembalikan 409 PENDING_EXPIRED', async () => {
    const exp = await pool.query(
      `INSERT INTO pending_actions (type, payload, status, expires_at)
       VALUES ('transaksi_besar', '{}'::jsonb, 'waiting', now() - interval '5 minutes') RETURNING id`
    );
    const id = exp.rows[0].id;
    createdPendingIds.push(id);

    const res = await fetch(`${baseUrl}/api/pending/${id}/confirm`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('PENDING_EXPIRED');
  });

  it('4. Sinkronisasi WhatsApp <-> Dashboard: tidak ada transaksi ganda antar kanal', async () => {
    const jid = env.WHITELIST_JID || '6281234567890@s.whatsapp.net';
    const allowSpy = vi.spyOn(whitelist, 'isAllowed').mockResolvedValue(true);
    const sendSpy = vi.spyOn(sender, 'sendText').mockResolvedValue(['mock_wa_reply']);

    try {
      // Skenario A: Konfirmasi lewat dashboard lalu balas "ya" di WA
      const paA = await createPendingAction({
        type: 'transaksi_besar',
        payload: {
          action: {
            tool: 'add_transaction',
            args: { type: 'keluar', amount: 1250000, note: 'TEST_F3_Sync_A', category: 'Belanja' },
          },
          context: { messageText: 'TEST_F3_Sync_A 1.25jt', skipConfirmation: true },
        },
        timeoutMinutes: 10,
      });
      createdPendingIds.push(paA.id);

      const dashRes = await fetch(`${baseUrl}/api/pending/${paA.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      });
      expect(dashRes.status).toBe(200);
      const dashBody = await dashRes.json();
      createdTxIds.push(dashBody.data.result.transaction_id);

      // Pastikan balas "ya" di WA tidak membuat transaksi kedua
      await processSingleMessage({
        key: { id: 'WA_SYNC_A_' + Date.now(), remoteJid: jid, fromMe: false },
        message: { conversation: 'ya' },
      });

      const txA = await pool.query(
        `SELECT id FROM transactions WHERE note = 'TEST_F3_Sync_A' AND deleted_at IS NULL`
      );
      expect(txA.rows.length).toBe(1);

      // Skenario B: Konfirmasi lewat WA ("ya") lalu coba tekan di dashboard -> 409 PENDING_NOT_WAITING
      const paB = await createPendingAction({
        type: 'transaksi_besar',
        payload: {
          action: {
            tool: 'add_transaction',
            args: { type: 'keluar', amount: 1350000, note: 'TEST_F3_Sync_B', category: 'Belanja' },
          },
          context: { messageText: 'TEST_F3_Sync_B 1.35jt', skipConfirmation: true },
        },
        timeoutMinutes: 10,
      });
      createdPendingIds.push(paB.id);

      await processSingleMessage({
        key: { id: 'WA_SYNC_B_' + Date.now(), remoteJid: jid, fromMe: false },
        message: { conversation: 'ya' },
      });

      const dashAfterWa = await fetch(`${baseUrl}/api/pending/${paB.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({}),
      });
      expect(dashAfterWa.status).toBe(409);
      expect((await dashAfterWa.json()).error.code).toBe('PENDING_NOT_WAITING');

      const txB = await pool.query(
        `SELECT id FROM transactions WHERE note = 'TEST_F3_Sync_B' AND deleted_at IS NULL`
      );
      expect(txB.rows.length).toBe(1);
      createdTxIds.push(txB.rows[0].id);
    } finally {
      allowSpy.mockRestore();
      sendSpy.mockRestore();
    }
  });

  it('5. Handler gagal melakukan eksekusi -> transaksi di-rollback & antrean tetap waiting', async () => {
    const paFail = await createPendingAction({
      type: 'transaksi_besar',
      payload: {
        action: {
          tool: 'tool_yang_pasti_gagal_f3',
          args: {},
        },
        context: { skipConfirmation: true },
      },
      timeoutMinutes: 10,
    });
    createdPendingIds.push(paFail.id);

    await expect(confirmPending(paFail.id, {}, { source: 'dashboard' })).rejects.toThrow();

    const row = await pool.query('SELECT status FROM pending_actions WHERE id = $1', [paFail.id]);
    expect(row.rows[0].status).toBe('waiting');
  });

  it('6. pilih_kategori tanpa choice -> 400 VALIDATION_ERROR; dengan choice=1 -> 200; reject -> 200 rejected', async () => {
    const catRes = await pool.query(`SELECT id, name, default_pocket_id FROM categories WHERE is_active = TRUE LIMIT 3`);
    const paCat = await createPendingAction({
      type: 'pilih_kategori',
      payload: {
        action: {
          tool: 'add_transaction',
          args: { type: 'keluar', amount: 25000, note: 'TEST_F3_PilihKat' },
        },
        context: { skipConfirmation: true },
        categories: catRes.rows,
      },
      timeoutMinutes: 10,
    });
    createdPendingIds.push(paCat.id);

    const noChoice = await fetch(`${baseUrl}/api/pending/${paCat.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({}),
    });
    expect(noChoice.status).toBe(400);
    expect((await noChoice.json()).error.code).toBe('VALIDATION_ERROR');

    const withChoice = await fetch(`${baseUrl}/api/pending/${paCat.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ choice: 1 }),
    });
    expect(withChoice.status).toBe(200);
    const okBody = await withChoice.json();
    expect(okBody.data.status).toBe('confirmed');
    createdTxIds.push(okBody.data.result.transaction_id);

    const paReject = await createPendingAction({
      type: 'transaksi_besar',
      payload: { action: { tool: 'add_transaction', args: { type: 'keluar', amount: 2000000 } } },
      timeoutMinutes: 10,
    });
    createdPendingIds.push(paReject.id);

    const rejRes = await fetch(`${baseUrl}/api/pending/${paReject.id}/reject`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(rejRes.status).toBe(200);
    const rejBody = await rejRes.json();
    expect(rejBody.data.status).toBe('rejected');
  });
});
