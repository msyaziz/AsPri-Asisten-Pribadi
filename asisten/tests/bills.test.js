import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { createServer } from '../src/api/server.js';
import { createAdmin } from '../scripts/create-admin.js';
import {
  addBill,
  listBills,
  getBillById,
  updateBill,
  deleteBill,
  getUpcomingBills,
  processRecurringBills,
} from '../src/services/bills.js';
import { getTransactions } from '../src/services/transactions.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';
import { understandMessage } from '../src/ai/understand.js';
import { executeTool } from '../src/tools/index.js';

describe('Checkpoint 6C — Tagihan Berulang (Recurring Bills)', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_bill_${Date.now()}@example.com`;
  const testPassword = 'PasswordBill123!';
  let createdBillId;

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
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    await pool.query("DELETE FROM recurring_bills WHERE name LIKE 'TEST_BILL_%'");
    await pool.query("DELETE FROM transactions WHERE note LIKE '%TEST_BILL_%'");
  });

  it('1. addBill: membuat tagihan berulang dan menyimpannya di recurring_bills', async () => {
    const bill = await addBill({
      name: 'TEST_BILL_Internet',
      amount: 350000,
      dayOfMonth: 15,
      remindDaysBefore: 3,
      autoPost: false,
    });

    createdBillId = bill.id;
    expect(bill.id).toBeDefined();
    expect(bill.name).toBe('TEST_BILL_Internet');
    expect(bill.amount).toBe(350000n);
    expect(bill.day_of_month).toBe(15);
    expect(bill.remind_days_before).toBe(3);
    expect(bill.auto_post).toBe(false);
    expect(bill.is_active).toBe(true);
  });

  it('2. listBills, updateBill, deleteBill', async () => {
    // 2.1 listBills
    const list = await listBills({ q: 'TEST_BILL_Internet' });
    expect(list.bills.length).toBe(1);
    expect(list.bills[0].name).toBe('TEST_BILL_Internet');

    // 2.2 updateBill
    const updated = await updateBill(createdBillId, {
      amount: 375000,
      remindDaysBefore: 5,
    });
    expect(updated.amount).toBe(375000n);
    expect(updated.remind_days_before).toBe(5);

    // 2.3 deleteBill (soft delete)
    await deleteBill(createdBillId);
    const afterDel = await listBills({ q: 'TEST_BILL_Internet' });
    expect(afterDel.bills.length).toBe(0);
  });

  it('3. Auto-Post: membuat transaksi otomatis pada tanggal tagihan bila auto_post = true', async () => {
    const testDate = '2026-11-20'; // hari ke-20
    const day = 20;

    // Buat tagihan dengan auto_post = true pada tgl 20
    const autoBill = await addBill({
      name: 'TEST_BILL_AutoNetflix',
      amount: 186000,
      dayOfMonth: day,
      autoPost: true,
    });

    // Jalankan scheduler processRecurringBills pada tgl 20
    const run1 = await processRecurringBills({ targetDate: testDate });
    expect(run1.posted.length).toBeGreaterThan(0);
    const foundPosted = run1.posted.find((p) => p.bill.id === autoBill.id);
    expect(foundPosted).toBeDefined();
    expect(foundPosted.transaction.type).toBe('keluar');
    expect(foundPosted.transaction.amount).toBe(186000n);
    expect(foundPosted.transaction.source).toBe('recurring');

    // Verifikasi transaksi tercatat di transactions
    const txs = await getTransactions({ q: 'TEST_BILL_AutoNetflix' });
    expect(txs.transactions.length).toBe(1);
    expect(txs.transactions[0].source).toBe('recurring');

    // Uji Idempoten: panggil processRecurringBills kedua kali pada periode yang sama -> TIDAK menduplikasi transaksi
    const run2 = await processRecurringBills({ targetDate: testDate });
    const duplicate = run2.posted.find((p) => p.bill.id === autoBill.id);
    expect(duplicate).toBeUndefined();

    const txsAfter = await getTransactions({ q: 'TEST_BILL_AutoNetflix' });
    expect(txsAfter.transactions.length).toBe(1);

    // Bersihkan
    await pool.query('DELETE FROM recurring_bills WHERE id = $1', [autoBill.id]);
    await pool.query('DELETE FROM transactions WHERE id = $1', [foundPosted.transaction.id]);
  });

  it('4. Pengingat H-N & getUpcomingBills', async () => {
    // Simulasi hari ini tgl 10, tagihan jatuh tempo tgl 12 (H-2)
    const testDate = '2026-11-10';

    const billReminder = await addBill({
      name: 'TEST_BILL_ListrikPLN',
      amount: 500000,
      dayOfMonth: 12,
      remindDaysBefore: 3,
      autoPost: false,
    });

    // getUpcomingBills dalam 7 hari
    const upcoming = await getUpcomingBills(7, testDate);
    const foundUpcoming = upcoming.find((b) => b.id === billReminder.id);
    expect(foundUpcoming).toBeDefined();
    expect(foundUpcoming.daysUntilDue).toBe(2);

    // processRecurringBills harus memasukkan ke daftar pengingat (reminded)
    const res = await processRecurringBills({ targetDate: testDate });
    const foundReminded = res.reminded.find((r) => r.bill.id === billReminder.id);
    expect(foundReminded).toBeDefined();
    expect(foundReminded.daysUntilDue).toBe(2);

    // Idempoten reminder pada hari yang sama
    const resRepeat = await processRecurringBills({ targetDate: testDate });
    const repeatReminded = resRepeat.reminded.find((r) => r.bill.id === billReminder.id);
    expect(repeatReminded).toBeUndefined();

    // Bersihkan
    await pool.query('DELETE FROM recurring_bills WHERE id = $1', [billReminder.id]);
  });

  it('5. AI Intent & Understand: mengenali perintah tagihan berulang', async () => {
    // 5.1 Tambah tagihan
    const u1 = await understandMessage('tagihan wifi 350rb tiap tanggal 10');
    expect(u1.intent).toBe('tagihan_berulang');
    expect(u1.actions[0].tool).toBe('add_recurring_bill');
    expect(u1.actions[0].args.name.toLowerCase()).toBe('wifi');
    expect(u1.actions[0].args.amount).toBe(350000);
    expect(u1.actions[0].args.day_of_month).toBe(10);

    // 5.2 Daftar tagihan
    const u2 = await understandMessage('daftar tagihan');
    expect(u2.intent).toBe('tanya_data');
    expect(u2.actions[0].tool).toBe('list_bills');
  });

  it('6. Tool Execution: executeTool untuk add_recurring_bill dan list_bills', async () => {
    // 6.1 Eksekusi add_recurring_bill
    const addRes = await executeTool({
      tool: 'add_recurring_bill',
      args: {
        name: 'TEST_BILL_SpotifyFamily',
        amount: 86000,
        day_of_month: 25,
      },
    });
    expect(addRes.status).toBe('executed');
    expect(addRes.reply).toContain('TEST_BILL_SpotifyFamily');
    expect(addRes.reply).toContain('Rp 86.000');
    expect(addRes.reply).toContain('25');

    // 6.2 Eksekusi list_bills
    const listRes = await executeTool({
      tool: 'list_bills',
      args: {},
    });
    expect(listRes.status).toBe('executed');
    expect(listRes.data.bills.length).toBeGreaterThan(0);
  });

  it('7. REST API /api/bills: otentikasi & seluruh alur CRUD', async () => {
    // 7.1 Akses unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/bills`);
    expect(unauth.status).toBe(401);

    // 7.2 POST /api/bills (buat tagihan baru)
    const postRes = await fetch(`${baseUrl}/api/bills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({
        name: 'TEST_BILL_AirPDAM',
        amount: 125000,
        dayOfMonth: 18,
        remindDaysBefore: 2,
        autoPost: false,
      }),
    });
    expect(postRes.status).toBe(200);
    const postData = await postRes.json();
    expect(postData.ok).toBe(true);
    const billId = postData.data.id;

    // 7.3 GET /api/bills/:id
    const getById = await fetch(`${baseUrl}/api/bills/${billId}`, {
      headers: { Cookie: authCookie },
    });
    expect(getById.status).toBe(200);
    const byIdData = await getById.json();
    expect(byIdData.data.name).toBe('TEST_BILL_AirPDAM');

    // 7.4 PATCH /api/bills/:id
    const patchRes = await fetch(`${baseUrl}/api/bills/${billId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ amount: 135000 }),
    });
    expect(patchRes.status).toBe(200);
    const patchData = await patchRes.json();
    expect(patchData.data.amount).toBe(135000);

    // 7.5 DELETE /api/bills/:id
    const delRes = await fetch(`${baseUrl}/api/bills/${billId}`, {
      method: 'DELETE',
      headers: { Cookie: authCookie },
    });
    expect(delRes.status).toBe(200);
  });
});
