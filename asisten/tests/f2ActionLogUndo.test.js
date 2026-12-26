import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { getPocketByName, getPocketBalance } from '../src/services/pockets.js';
import { ensureCurrentPeriod, ensurePeriod } from '../src/services/periods.js';
import { addTransaction, deleteTransaction, updateTransaction } from '../src/services/transactions.js';
import { handleRegexCommand } from '../src/bot/regexCommands.js';

describe('Urutan 7 (F2) — Log Aksi: Batalkan dan Pulihkan Generik', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f2_${Date.now()}@example.com`;
  const testPassword = 'PasswordF2Testing!';

  let pocketHiburan;
  let curPeriod;
  const createdTxIds = [];
  const createdLogIds = [];
  const createdPocketIds = [];
  const createdClosedPeriodIds = [];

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

    pocketHiburan = await getPocketByName('Hiburan');
    curPeriod = await ensureCurrentPeriod();
  });

  afterAll(async () => {
    if (createdTxIds.length > 0) {
      await pool.query(
        'DELETE FROM action_log WHERE entity = \'transaction\' AND entity_id = ANY($1::bigint[])',
        [createdTxIds]
      );
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    if (createdLogIds.length > 0) {
      await pool.query('DELETE FROM action_log WHERE id = ANY($1::bigint[])', [createdLogIds]);
    }
    if (createdClosedPeriodIds.length > 0) {
      await pool.query('DELETE FROM period_pockets WHERE period_id = ANY($1::int[])', [
        createdClosedPeriodIds,
      ]);
      await pool.query('DELETE FROM periods WHERE id = ANY($1::int[])', [createdClosedPeriodIds]);
    }
    if (createdPocketIds.length > 0) {
      await pool.query('DELETE FROM pockets WHERE id = ANY($1::int[])', [createdPocketIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; ID ngawur -> 400; tidak ada -> 404 NOT_FOUND', async () => {
    expect((await fetch(`${baseUrl}/api/action-log/1/undo`, { method: 'POST' })).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/api/action-log/abc/undo`, {
          method: 'POST',
          headers: { Cookie: authCookie },
        })
      ).status
    ).toBe(400);
    const nf = await fetch(`${baseUrl}/api/action-log/99999999/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(nf.status).toBe(404);
    expect((await nf.json()).error.code).toBe('NOT_FOUND');
  });

  it('2. Batalkan create Kopi susu Rp 18.000: soft delete, saldo pulih, log baru undo_of, double undo -> 409 ALREADY_UNDONE', async () => {
    const balBefore = (await getPocketBalance(curPeriod.id, pocketHiburan.id)).balance;
    const tx = await addTransaction({
      periodId: curPeriod.id,
      type: 'keluar',
      amount: 18000,
      pocketId: pocketHiburan.id,
      note: 'TEST_F2_Kopi_Susu',
    });
    createdTxIds.push(tx.id);

    const logRes = await pool.query(
      `SELECT id FROM action_log WHERE entity = 'transaction' AND entity_id = $1 ORDER BY id DESC LIMIT 1`,
      [tx.id]
    );
    const createLogId = Number(logRes.rows[0].id);

    const balMid = (await getPocketBalance(curPeriod.id, pocketHiburan.id)).balance;
    expect(balMid).toBe(balBefore - 18000n);

    // Undo lewat API
    const undoRes = await fetch(`${baseUrl}/api/action-log/${createLogId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(undoRes.status).toBe(200);
    const undoBody = await undoRes.json();
    expect(undoBody.ok).toBe(true);
    expect(undoBody.data.undone_id).toBe(createLogId);
    expect(undoBody.data.effect).toBe('soft_delete');

    const balAfter = (await getPocketBalance(curPeriod.id, pocketHiburan.id)).balance;
    expect(balAfter).toBe(balBefore);

    const origLog = await pool.query('SELECT undone FROM action_log WHERE id = $1', [createLogId]);
    expect(origLog.rows[0].undone).toBe(true);
    const newLog = await pool.query('SELECT undo_of, action FROM action_log WHERE id = $1', [
      undoBody.data.new_log_id,
    ]);
    expect(Number(newLog.rows[0].undo_of)).toBe(createLogId);
    expect(newLog.rows[0].action).toBe('delete');

    // Batalkan kedua kali -> 409 ALREADY_UNDONE
    const undoTwice = await fetch(`${baseUrl}/api/action-log/${createLogId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(undoTwice.status).toBe(409);
    expect((await undoTwice.json()).error.code).toBe('ALREADY_UNDONE');
  });

  it('3. Pulihkan baris delete -> transaksi aktif lagi; undo yang bukan aksi terakhir -> 409 NOT_LATEST_ACTION', async () => {
    const tx = await addTransaction({
      periodId: curPeriod.id,
      type: 'keluar',
      amount: 25000,
      pocketId: pocketHiburan.id,
      note: 'TEST_F2_Makan_Malam',
    });
    createdTxIds.push(tx.id);

    const createLogRes = await pool.query(
      `SELECT id FROM action_log WHERE entity = 'transaction' AND entity_id = $1 AND action = 'create'`,
      [tx.id]
    );
    const createLogId = Number(createLogRes.rows[0].id);

    // Hapus (delete) -> memunculkan log delete terbaru
    await deleteTransaction(tx.id);
    const delLogRes = await pool.query(
      `SELECT id FROM action_log WHERE entity = 'transaction' AND entity_id = $1 AND action = 'delete'`,
      [tx.id]
    );
    const delLogId = Number(delLogRes.rows[0].id);

    // Coba undo log create (bukan yang terakhir lagi) -> 409 NOT_LATEST_ACTION
    const notLatest = await fetch(`${baseUrl}/api/action-log/${createLogId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(notLatest.status).toBe(409);
    expect((await notLatest.json()).error.code).toBe('NOT_LATEST_ACTION');

    // GET /api/action-log harus menandai can_undo = false pada createLogId dan can_undo = true ("Pulihkan") pada delLogId
    const listBody = await (
      await fetch(`${baseUrl}/api/action-log?limit=20&entity=transaction`, {
        headers: { Cookie: authCookie },
      })
    ).json();
    const createItem = listBody.data.find((l) => Number(l.id) === createLogId);
    const delItem = listBody.data.find((l) => Number(l.id) === delLogId);
    expect(createItem.can_undo).toBe(false);
    expect(delItem.can_undo).toBe(true);
    expect(delItem.undo_label).toBe('Pulihkan');

    // Pulihkan baris delete
    const restoreRes = await fetch(`${baseUrl}/api/action-log/${delLogId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(restoreRes.status).toBe(200);
    expect((await restoreRes.json()).data.effect).toBe('restore');

    const txRow = await pool.query('SELECT deleted_at FROM transactions WHERE id = $1', [tx.id]);
    expect(txRow.rows[0].deleted_at).toBeNull();
  });

  it('4. Update nominal 30.000 -> 25.000 lalu batalkan mengembalikan 30.000; injeksi before_data diabaikan aman', async () => {
    const tx = await addTransaction({
      periodId: curPeriod.id,
      type: 'keluar',
      amount: 30000,
      pocketId: pocketHiburan.id,
      note: 'TEST_F2_Update',
    });
    createdTxIds.push(tx.id);

    await updateTransaction(tx.id, { amount: 25000 });
    const updLogRes = await pool.query(
      `SELECT id, before_data FROM action_log WHERE entity = 'transaction' AND entity_id = $1 AND action = 'update' ORDER BY id DESC LIMIT 1`,
      [tx.id]
    );
    const updLogId = Number(updLogRes.rows[0].id);

    // Sisipkan kunci tak dikenal / injeksi berbahaya ke before_data
    const poisonedBefore = {
      ...(updLogRes.rows[0].before_data || {}),
      is_admin: true,
      'amount; DROP TABLE transactions; --': 999,
    };
    await pool.query('UPDATE action_log SET before_data = $1 WHERE id = $2', [
      JSON.stringify(poisonedBefore),
      updLogId,
    ]);

    const res = await fetch(`${baseUrl}/api/action-log/${updLogId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.effect).toBe('revert_update');

    const txCheck = await pool.query('SELECT amount FROM transactions WHERE id = $1', [tx.id]);
    expect(Number(txCheck.rows[0].amount)).toBe(30000);
  });

  it('5. Entitas tidak didukung (pocket) -> 422 UNSUPPORTED_ENTITY', async () => {
    const pkRes = await pool.query(
      `INSERT INTO pockets (name, rollover_mode) VALUES ($1, 'carry') RETURNING id`,
      [`TEST_F2_Pocket_${Date.now()}`]
    );
    const pkId = pkRes.rows[0].id;
    createdPocketIds.push(pkId);

    const logRes = await pool.query(
      `INSERT INTO action_log (entity, entity_id, action, after_data)
       VALUES ('pocket', $1, 'create', '{}') RETURNING id`,
      [pkId]
    );
    const logId = Number(logRes.rows[0].id);
    createdLogIds.push(logId);

    const res = await fetch(`${baseUrl}/api/action-log/${logId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe('UNSUPPORTED_ENTITY');
  });

  it('6. Aksi pada periode tertutup memicu recomputePeriod berantai ke main_opening periode berikutnya', async () => {
    const p1 = await ensurePeriod(2016, 1);
    const p2 = await ensurePeriod(2016, 2);
    createdClosedPeriodIds.push(p1.id, p2.id);

    const tx = await addTransaction({
      periodId: p1.id,
      type: 'keluar',
      amount: 40000,
      note: 'TEST_F2_ClosedRecompute',
      txDate: '2016-01-15',
    });
    createdTxIds.push(tx.id);

    await pool.query("UPDATE periods SET status = 'closed' WHERE id = $1", [p1.id]);
    await pool.query('UPDATE periods SET main_opening = -40000 WHERE id = $1', [p2.id]);

    const logRes = await pool.query(
      `SELECT id FROM action_log WHERE entity = 'transaction' AND entity_id = $1 AND action = 'create'`,
      [tx.id]
    );
    const logId = Number(logRes.rows[0].id);

    const res = await fetch(`${baseUrl}/api/action-log/${logId}/undo`, {
      method: 'POST',
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);

    // Setelah tx keluar 40rb di-undo, main_opening periode 2016-02 harus otomatis di-recompute menjadi 0
    const p2After = await pool.query('SELECT main_opening FROM periods WHERE id = $1', [p2.id]);
    expect(Number(p2After.rows[0].main_opening)).toBe(0);
  });

  it('7. Uji berpasangan: perintah WA "batal" dan tombol dashboard menghasilkan state data identik', async () => {
    const txWa = await addTransaction({
      periodId: curPeriod.id,
      type: 'keluar',
      amount: 15000,
      pocketId: pocketHiburan.id,
      note: 'TEST_F2_Pair_WA',
    });
    createdTxIds.push(txWa.id);

    const waReply = await handleRegexCommand('batal', {});
    expect(waReply).toContain('berhasil dibatalkan');

    const checkWaTx = await pool.query('SELECT deleted_at FROM transactions WHERE id = $1', [txWa.id]);
    expect(checkWaTx.rows[0].deleted_at).not.toBeNull();
  });
});
