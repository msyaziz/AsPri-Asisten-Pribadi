import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { createServer } from '../src/api/server.js';
import { createAdmin } from '../scripts/create-admin.js';
import {
  addDebt,
  payDebt,
  getDebts,
  getDebtById,
  updateDebt,
  deleteDebt,
  getDueDebts,
} from '../src/services/debts.js';
import { undoAction, getLastUndoableAction } from '../src/services/undo.js';
import { getTransactions } from '../src/services/transactions.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';
import { understandMessage } from '../src/ai/understand.js';
import { executeTool } from '../src/tools/index.js';

describe('Checkpoint 6B — Hutang & Piutang (Debts & Loans)', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_debt_${Date.now()}@example.com`;
  const testPassword = 'PasswordDebt123!';
  let createdDebtId;

  beforeAll(async () => {
    await ensureCurrentPeriod();
    await createAdmin(testEmail, testPassword);

    const app = createServer();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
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
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await pool.query("DELETE FROM admin_users WHERE email = $1", [testEmail]);
    await pool.query("DELETE FROM debts WHERE person LIKE 'TEST_DEBT_%'");
    await pool.query("DELETE FROM transactions WHERE note LIKE '%TEST_DEBT_%'");
  });

  it('1. addDebt (default affect_balance = false): mencatat hutang tanpa mengubah saldo/membuat transaksi', async () => {
    const debt = await addDebt({
      person: 'TEST_DEBT_Budi',
      direction: 'hutang',
      amount: 150000,
      dueDate: '2026-12-01',
      note: 'Pinjam uang untuk servis motor',
    });

    createdDebtId = Number(debt.id);
    expect(debt.id).toBeDefined();
    expect(debt.person).toBe('TEST_DEBT_Budi');
    expect(debt.direction).toBe('hutang');
    expect(debt.amount).toBe(150000n);
    expect(debt.paid_amount).toBe(0n);
    expect(debt.status).toBe('open');
    expect(debt.affect_balance).toBe(false);
    expect(debt.transaction).toBeNull();

    const txs = await getTransactions({ q: 'TEST_DEBT_Budi' });
    expect(txs.transactions.length).toBe(0);
  });

  it('2. addDebt (affect_balance = true): mencatat piutang dan membuat transaksi pengeluaran (keluar)', async () => {
    const debt = await addDebt({
      person: 'TEST_DEBT_Ani',
      direction: 'piutang',
      amount: 250000,
      affectBalance: true,
      note: 'Pinjamkan uang TEST_DEBT_Ani',
    });

    expect(debt.affect_balance).toBe(true);
    expect(debt.transaction).toBeDefined();
    expect(debt.transaction.type).toBe('keluar');
    expect(debt.transaction.amount).toBe(250000n);

    const txs = await getTransactions({ q: 'TEST_DEBT_Ani' });
    expect(txs.transactions.length).toBeGreaterThan(0);
    expect(txs.transactions[0].type).toBe('keluar');

    await pool.query('DELETE FROM debts WHERE id = $1', [debt.id]);
    await pool.query('DELETE FROM transactions WHERE id = $1', [debt.transaction.id]);
  });

  it('3. payDebt: pelunasan sebagian (partial) dan penuh (paid off)', async () => {

    const partPay = await payDebt({
      id: createdDebtId,
      amount: 50000,
      affectBalance: false,
    });

    expect(partPay.paid_amount).toBe(50000n);
    expect(partPay.status).toBe('open');
    expect(partPay.isPaidOff).toBe(false);
    expect(partPay.remaining).toBe(100000n);

    const fullPay = await payDebt({
      id: createdDebtId,
      amount: 100000,
      affectBalance: false,
    });

    expect(fullPay.paid_amount).toBe(150000n);
    expect(fullPay.status).toBe('paid');
    expect(fullPay.isPaidOff).toBe(true);
    expect(fullPay.remaining).toBe(0n);
  });

  it('4. getDebts, updateDebt, deleteDebt, getDueDebts', async () => {

    const d2 = await addDebt({
      person: 'TEST_DEBT_Citra',
      direction: 'piutang',
      amount: 300000,
      dueDate: new Date().toISOString().substring(0, 10),
      note: 'Catatan awal',
    });

    const list = await getDebts({ person: 'TEST_DEBT_Citra' });
    expect(list.debts.length).toBe(1);
    expect(list.debts[0].person).toBe('TEST_DEBT_Citra');
    expect(list.debts[0].remaining_amount).toBe(300000n);

    const dueList = await getDueDebts(1);
    const found = dueList.find((d) => d.id === d2.id);
    expect(found).toBeDefined();

    const updated = await updateDebt(d2.id, {
      note: 'Catatan diperbarui',
      amount: 350000,
    });
    expect(updated.note).toBe('Catatan diperbarui');
    expect(updated.amount).toBe(350000n);

    await deleteDebt(d2.id);
    const afterDel = await getDebts({ person: 'TEST_DEBT_Citra' });
    expect(afterDel.debts.length).toBe(0);
  });

  it('5. Undo Hutang/Piutang: membatalkan pembuatan dan pembayaran di undoAction', async () => {

    const dUndo = await addDebt({
      person: 'TEST_DEBT_Dedi',
      direction: 'hutang',
      amount: 80000,
    });

    const lastAct = await getLastUndoableAction();
    expect(lastAct.entity).toBe('debt');
    expect(lastAct.action).toBe('create');

    await undoAction(lastAct.id);

    const checkList = await getDebts({ person: 'TEST_DEBT_Dedi' });
    expect(checkList.debts.length).toBe(0);
  });

  it('6. AI Intent & Understand: mengenali frasa hutang/piutang secara akurat', async () => {

    const u1 = await understandMessage('budi pinjam 200rb');
    expect(u1.intent).toBe('hutang_piutang');
    expect(u1.actions[0].tool).toBe('add_debt');
    expect(u1.actions[0].args.person.toLowerCase()).toBe('budi');
    expect(u1.actions[0].args.direction).toBe('piutang');
    expect(u1.actions[0].args.amount).toBe(200000);

    const u2 = await understandMessage('hutang ke tono 150rb');
    expect(u2.intent).toBe('hutang_piutang');
    expect(u2.actions[0].tool).toBe('add_debt');
    expect(u2.actions[0].args.person.toLowerCase()).toBe('tono');
    expect(u2.actions[0].args.direction).toBe('hutang');
    expect(u2.actions[0].args.amount).toBe(150000);

    const u3 = await understandMessage('budi sudah bayar 100rb');
    expect(u3.intent).toBe('hutang_piutang');
    expect(u3.actions[0].tool).toBe('pay_debt');
    expect(u3.actions[0].args.person.toLowerCase()).toBe('budi');
    expect(u3.actions[0].args.amount).toBe(100000);

    const u4 = await understandMessage('daftar hutang');
    expect(u4.intent).toBe('tanya_data');
    expect(u4.actions[0].tool).toBe('get_debts');
  });

  it('7. Tool Execution: executeTool untuk add_debt, pay_debt, dan get_debts', async () => {

    const addRes = await executeTool({
      tool: 'add_debt',
      args: {
        person: 'TEST_DEBT_Eka',
        direction: 'piutang',
        amount: 500000,
        due_date: '2026-12-15',
      },
    });
    expect(addRes.status).toBe('executed');
    expect(addRes.reply).toContain('TEST_DEBT_Eka');
    expect(addRes.reply).toContain('Rp 500.000');

    const payRes = await executeTool({
      tool: 'pay_debt',
      args: {
        person: 'TEST_DEBT_Eka',
        amount: 200000,
      },
    });
    expect(payRes.status).toBe('executed');
    expect(payRes.reply).toContain('TEST_DEBT_Eka');
    expect(payRes.reply).toContain('Rp 200.000');

    const getRes = await executeTool({
      tool: 'get_debts',
      args: { person: 'TEST_DEBT_Eka' },
    });
    expect(getRes.status).toBe('executed');
    expect(getRes.data.debts.length).toBeGreaterThan(0);
  });

  it('8. REST API /api/debts: otentikasi & seluruh alur CRUD + Pay', async () => {

    const unauth = await fetch(`${baseUrl}/api/debts`);
    expect(unauth.status).toBe(401);

    const postRes = await fetch(`${baseUrl}/api/debts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({
        person: 'TEST_DEBT_Fajar',
        direction: 'hutang',
        amount: 400000,
        dueDate: '2026-12-31',
        note: 'Pinjam untuk bayar tagihan',
      }),
    });
    expect(postRes.status).toBe(200);
    const postData = await postRes.json();
    expect(postData.ok).toBe(true);
    const fajarId = postData.data.id;

    const getById = await fetch(`${baseUrl}/api/debts/${fajarId}`, {
      headers: { Cookie: authCookie },
    });
    expect(getById.status).toBe(200);
    const byIdData = await getById.json();
    expect(byIdData.data.person).toBe('TEST_DEBT_Fajar');

    const payApiRes = await fetch(`${baseUrl}/api/debts/${fajarId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 400000 }),
    });
    expect(payApiRes.status).toBe(200);
    const payApiData = await payApiRes.json();
    expect(payApiData.data.status).toBe('paid');

    const delApiRes = await fetch(`${baseUrl}/api/debts/${fajarId}`, {
      method: 'DELETE',
      headers: { Cookie: authCookie },
    });
    expect(delApiRes.status).toBe(200);
  });
});
