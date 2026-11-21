import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import fs from 'fs/promises';
import sharp from 'sharp';
import { pool } from '../src/db/pool.js';
import { createServer } from '../src/api/server.js';
import { createAdmin } from '../scripts/create-admin.js';
import { createReceipt, getReceiptById, updateReceipt } from '../src/services/receipts.js';
import { processAndSaveReceiptImage } from '../src/bot/media.js';
import { receiptVisionSchema } from '../src/ai/vision.js';
import { createPendingAction, getActivePendingAction, resolvePendingAction } from '../src/services/pendingActions.js';
import { addTransaction, getTransactions } from '../src/services/transactions.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';

describe('Checkpoint 6A — Foto Struk (Receipts & Vision)', () => {
  let server;
  let baseUrl;
  let authCookie;
  let createdReceiptId;
  let testImagePath;
  const testEmail = `test_receipt_${Date.now()}@example.com`;
  const testPassword = 'PasswordReceipt123!';

  beforeAll(async () => {
    // 1. Buat admin untuk pengujian API
    await createAdmin(testEmail, testPassword);

    // 2. Jalankan server
    const app = createServer();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    // 3. Login
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    authCookie = loginRes.headers.get('set-cookie');

    // 4. Buat gambar uji dummy (2000x1500 px) dengan sharp untuk menguji resizing
    const rawBuffer = await sharp({
      create: {
        width: 2000,
        height: 1500,
        channels: 3,
        background: { r: 240, g: 240, b: 240 },
      },
    })
      .jpeg()
      .toBuffer();

    const saved = await processAndSaveReceiptImage(rawBuffer, { filename: `test_receipt_${Date.now()}.jpg` });
    testImagePath = saved.filePath;
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Bersihkan data uji
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    await pool.query("DELETE FROM transactions WHERE note LIKE 'TEST_RECEIPT_%'");
    await pool.query("DELETE FROM pending_actions WHERE type = 'struk'");
    if (createdReceiptId) {
      await pool.query('DELETE FROM receipts WHERE id = $1', [createdReceiptId]);
    }
    if (testImagePath) {
      try {
        await fs.unlink(testImagePath);
      } catch {}
    }
  });

  it('1. Sharp Image Pipeline: kompresi dan resize gambar maksimal 1024px', async () => {
    expect(testImagePath).toBeDefined();
    const metadata = await sharp(testImagePath).metadata();
    expect(metadata.format).toBe('jpeg');
    // Sisi terpanjang tidak boleh melebihi 1024px
    expect(metadata.width).toBeLessThanOrEqual(1024);
    expect(metadata.height).toBeLessThanOrEqual(1024);
    // Orientasi aspect ratio 4:3 -> 1024x768
    expect(metadata.width).toBe(1024);
    expect(metadata.height).toBe(768);
  });

  it('2. Service Receipts: CRUD data struk dan validasi skema vision', async () => {
    // 2.1 Validasi Zod Skema Vision
    const validJson = {
      merchant: 'Indomaret Point',
      total: 58500,
      date: '2026-11-21',
      items: [
        { name: 'Kopi Kenangan Mantan', price: 22000, qty: 1 },
        { name: 'Roti Coklat', price: 14500, qty: 1 },
        { name: 'Air Mineral 600ml', price: 4000, qty: 2 },
      ],
      categorySuggestion: 'Makanan',
    };
    const parsed = receiptVisionSchema.parse(validJson);
    expect(parsed.merchant).toBe('Indomaret Point');
    expect(parsed.total).toBe(58500);
    expect(parsed.items.length).toBe(3);

    // 2.2 Simpan Struk ke Database
    const receipt = await createReceipt({
      filePath: testImagePath,
      merchant: parsed.merchant,
      total: parsed.total,
      receiptDate: parsed.date,
      items: parsed.items,
      rawJson: validJson,
      status: 'pending',
    });
    expect(receipt.id).toBeDefined();
    expect(receipt.status).toBe('pending');
    expect(receipt.merchant).toBe('Indomaret Point');
    expect(BigInt(receipt.total)).toBe(58500n);
    createdReceiptId = receipt.id;

    // 2.3 Ambil Struk dari Database
    const fetched = await getReceiptById(createdReceiptId);
    expect(fetched).not.toBeNull();
    expect(fetched.id).toBe(createdReceiptId);

    // 2.4 Update Status Struk
    const updated = await updateReceipt(createdReceiptId, { status: 'confirmed' });
    expect(updated.status).toBe('confirmed');
  });

  it('3. Alur Konfirmasi Struk: pending_actions struk dikonfirmasi -> transaksi tercatat dengan receipt_id', async () => {
    const period = await ensureCurrentPeriod();

    // 3.1 Buat pending action tipe 'struk'
    const pa = await createPendingAction({
      type: 'struk',
      payload: {
        receiptId: createdReceiptId,
        merchant: 'Alfamart',
        amount: 32000,
        txDate: '2026-11-21',
        caption: 'TEST_RECEIPT_Belanja snack sore',
        categoryName: 'Makanan',
      },
      timeoutMinutes: 10,
    });
    expect(pa.id).toBeDefined();

    // 3.2 Ambil pending action aktif
    const active = await getActivePendingAction();
    expect(active).not.toBeNull();
    expect(active.type).toBe('struk');

    // 3.3 Simulasikan konfirmasi pengguna 'ya'
    await resolvePendingAction(active.id, 'confirmed');
    await updateReceipt(createdReceiptId, { status: 'confirmed' });

    // Catat transaksi dengan source 'struk' dan receipt_id
    const payload = typeof active.payload === 'string' ? JSON.parse(active.payload) : active.payload;
    const tx = await addTransaction({
      periodId: period.id,
      type: 'keluar',
      amount: payload.amount,
      note: payload.caption,
      source: 'struk',
      receiptId: payload.receiptId,
      txDate: payload.txDate,
    });

    expect(tx.id).toBeDefined();
    expect(tx.source).toBe('struk');
    expect(tx.receipt_id).toBe(createdReceiptId);
    expect(tx.amount).toBe(32000n);

    // 3.4 Verifikasi di getTransactions
    const res = await getTransactions({ q: 'TEST_RECEIPT_Belanja' });
    expect(res.transactions.length).toBeGreaterThan(0);
    expect(res.transactions[0].receipt_id).toBe(createdReceiptId);
  });

  it('4. Pembatalan Struk: pending_actions dibatalkan -> struk berstatus rejected & tidak ada transaksi', async () => {
    // Buat receipt kedua untuk pembatalan
    const r2 = await createReceipt({
      filePath: testImagePath,
      merchant: 'Toko Batal',
      total: 99000,
      receiptDate: '2026-11-21',
      status: 'pending',
    });

    const pa = await createPendingAction({
      type: 'struk',
      payload: {
        receiptId: r2.id,
        merchant: 'Toko Batal',
        amount: 99000,
        caption: 'TEST_RECEIPT_Batal',
      },
      timeoutMinutes: 10,
    });

    // Simulasikan pembatalan
    await resolvePendingAction(pa.id, 'rejected');
    const updatedR2 = await updateReceipt(r2.id, { status: 'rejected' });
    expect(updatedR2.status).toBe('rejected');

    // Pastikan tidak ada transaksi yang dibuat untuk r2
    const txs = await getTransactions({ q: 'TEST_RECEIPT_Batal' });
    expect(txs.transactions.length).toBe(0);

    // Bersihkan
    await pool.query('DELETE FROM receipts WHERE id = $1', [r2.id]);
  });

  it('5. REST API: GET /api/receipts/:id dan /api/receipts/:id/image memerlukan otentikasi & mengalirkan berkas', async () => {
    // 5.1 Akses tanpa otentikasi -> 401
    const unauthMeta = await fetch(`${baseUrl}/api/receipts/${createdReceiptId}`);
    expect(unauthMeta.status).toBe(401);

    const unauthImg = await fetch(`${baseUrl}/api/receipts/${createdReceiptId}/image`);
    expect(unauthImg.status).toBe(401);

    // 5.2 Metadata struk dengan otentikasi -> 200
    const metaRes = await fetch(`${baseUrl}/api/receipts/${createdReceiptId}`, {
      headers: { Cookie: authCookie },
    });
    expect(metaRes.status).toBe(200);
    const metaBody = await metaRes.json();
    expect(metaBody.ok).toBe(true);
    expect(metaBody.data.id).toBe(createdReceiptId);
    expect(metaBody.data.merchant).toBe('Indomaret Point');

    // 5.3 Streaming gambar struk dengan otentikasi -> 200 image/jpeg
    const imgRes = await fetch(`${baseUrl}/api/receipts/${createdReceiptId}/image`, {
      headers: { Cookie: authCookie },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/jpeg');
    const imgBuffer = await imgRes.arrayBuffer();
    expect(imgBuffer.byteLength).toBeGreaterThan(0);
  });
});
