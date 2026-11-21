/**
 * Test Checkpoint 6F — Pencarian (Full-Text) & Halaman Dashboard (Hutang, Tagihan, Target).
 * Sesuai 06-fase6-fitur-lanjutan.md §6F.
 *
 * Cakupan:
 *   1. Auth Guard: GET /api/search menolak tanpa token (401)
 *   2. Full-Text Search Notes: pencarian catatan via /api/search & /api/notes?q=
 *   3. Full-Text Search Events: pencarian agenda/tugas via /api/search & /api/events?q=
 *   4. Unified Search: /api/search menggabungkan catatan dan agenda secara rapi
 *   5. Frontend Dashboard Pages: /js/pages/hutang.js, tagihan.js, target.js disajikan statis (200)
 *   6. Frontend Sidebar: index.html memuat rute navigasi #/hutang, #/tagihan, #/target
 *   7. Integritas Formula: transaksi goal/hutang/tagihan tidak merusak formula v_main_balance & v_pocket_balance
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { createServer } from '../src/api/server.js';
import { createAdmin } from '../scripts/create-admin.js';
import { ensureCurrentPeriod, getMainBalance, getTotalMoney } from '../src/services/periods.js';
import { addNote } from '../src/services/notes.js';
import { addEvent } from '../src/services/events.js';

describe('Checkpoint 6F — Pencarian & Peningkatan Dashboard', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_search_${Date.now()}@example.com`;
  const testPassword = 'PasswordSearch123!';
  let testNoteId;
  let testEventId;

  beforeAll(async () => {
    const period = await ensureCurrentPeriod();
    await createAdmin(testEmail, testPassword);

    // Siapkan data catatan dan agenda untuk pencarian
    testNoteId = await addNote({
      content: 'Kucing belang tiga suka makan ikan kembung bakar',
      tags: ['kucing', 'hewan'],
    });

    testEventId = await addEvent({
      kind: 'task',
      title: 'Membeli kalung lonceng emas untuk kucing',
      startsAt: new Date(Date.now() + 86400000).toISOString(),
    });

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
    if (testNoteId) await pool.query('DELETE FROM notes WHERE id = $1', [testNoteId]);
    if (testEventId) await pool.query('DELETE FROM events WHERE id = $1', [testEventId]);
  });

  // ─────────────────────────────────────────────
  // 1. Keamanan: 401 tanpa autentikasi
  // ─────────────────────────────────────────────
  it('1. GET /api/search menolak akses tanpa token (401)', async () => {
    const res = await fetch(`${baseUrl}/api/search?q=kucing`);
    expect(res.status).toBe(401);
  });

  // ─────────────────────────────────────────────
  // 2. Full-Text Search: Notes
  // ─────────────────────────────────────────────
  it('2. Pencarian catatan menemukan konten berdasarkan kata kunci FTS', async () => {
    const res = await fetch(`${baseUrl}/api/notes?q=kembung`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.data.some((n) => Number(n.id) === Number(testNoteId))).toBe(true);
  });

  // ─────────────────────────────────────────────
  // 3. Full-Text Search: Events / Agenda
  // ─────────────────────────────────────────────
  it('3. Pencarian agenda/tugas menemukan judul berdasarkan kata kunci', async () => {
    const res = await fetch(`${baseUrl}/api/events?q=lonceng`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.data.some((e) => Number(e.id) === Number(testEventId))).toBe(true);
  });

  // ─────────────────────────────────────────────
  // 4. Unified Search: /api/search
  // ─────────────────────────────────────────────
  it('4. GET /api/search?q=kucing mengembalikan catatan dan agenda sekaligus', async () => {
    const res = await fetch(`${baseUrl}/api/search?q=kucing`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data).toHaveProperty('notes');
    expect(body.data).toHaveProperty('events');
    expect(body.data.total).toBeGreaterThanOrEqual(2);

    expect(body.data.notes.some((n) => Number(n.id) === Number(testNoteId))).toBe(true);
    expect(body.data.events.some((e) => Number(e.id) === Number(testEventId))).toBe(true);
  });

  // ─────────────────────────────────────────────
  // 5. Berkas Halaman Dashboard Baru (Statis)
  // ─────────────────────────────────────────────
  it('5. Berkas modul SPA hutang.js, tagihan.js, target.js disajikan statis (200)', async () => {
    const pages = [
      '/js/pages/hutang.js',
      '/js/pages/tagihan.js',
      '/js/pages/target.js',
    ];

    for (const page of pages) {
      const res = await fetch(`${baseUrl}${page}`);
      expect(res.status, `Berkas ${page} harus 200`).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/javascript/);
      const text = await res.text();
      expect(text.length).toBeGreaterThan(100);
    }
  });

  // ─────────────────────────────────────────────
  // 6. Navigasi Sidebar di index.html
  // ─────────────────────────────────────────────
  it('6. index.html memuat rute navigasi untuk #/hutang, #/tagihan, #/target', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).toContain('href="#/hutang"');
    expect(html).toContain('href="#/tagihan"');
    expect(html).toContain('href="#/target"');
  });

  // ─────────────────────────────────────────────
  // 7. Integritas Formula Saldo
  // ─────────────────────────────────────────────
  it('7. Integritas formula saldo tetap terjaga setelah fitur lanjutan aktif', async () => {
    const period = await ensureCurrentPeriod();
    const mainBal = await getMainBalance(period.id);
    const totalMoney = await getTotalMoney(period.id);

    expect(typeof mainBal).toBe('bigint');
    expect(typeof totalMoney.grandTotal).toBe('bigint');
    expect(totalMoney.grandTotal).toBe(mainBal + totalMoney.pocketTotal);
  });
});
