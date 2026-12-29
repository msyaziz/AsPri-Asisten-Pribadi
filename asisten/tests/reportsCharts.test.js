import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { createServer } from '../src/api/server.js';
import { createAdmin } from '../scripts/create-admin.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';
import { addGoal, contributeGoal } from '../src/services/goals.js';

describe('Checkpoint 6E — Grafik & Laporan di Dashboard (Chart.js & Reports API)', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_reports_${Date.now()}@example.com`;
  const testPassword = 'PasswordReports123!';
  let testGoalId;

  beforeAll(async () => {
    await ensureCurrentPeriod();
    await createAdmin(testEmail, testPassword);

    const goal = await addGoal({
      name: 'TEST_REPORTS_6E_GOAL',
      targetAmount: 3_000_000,
    });
    testGoalId = goal.id;
    await contributeGoal({
      goalId: testGoalId,
      amount: 600_000,
      note: 'Kontribusi awal untuk test reports 6E',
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
    await pool.query("DELETE FROM transactions WHERE note LIKE '%test reports 6E%'");
    await pool.query("DELETE FROM savings_goals WHERE name = 'TEST_REPORTS_6E_GOAL'");
  });

  it('1. Seluruh endpoint /api/reports/* menolak akses tanpa login (401)', async () => {
    const endpoints = [
      '/api/reports/by-category',
      '/api/reports/trend',
      '/api/reports/monthly',
      '/api/reports/progress',
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep}`);
      expect(res.status, `Endpoint ${ep} harus 401`).toBe(401);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('2. GET /api/reports/by-category mengembalikan distribusi kategori & total pengeluaran', async () => {
    const res = await fetch(`${baseUrl}/api/reports/by-category?range=this_month`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data).toHaveProperty('byCategory');
    expect(body.data).toHaveProperty('totalSpending');
    expect(body.data).toHaveProperty('period');
    expect(Array.isArray(body.data.byCategory)).toBe(true);
    expect(typeof body.data.totalSpending).toBe('number');
  });

  it('3. GET /api/reports/trend?months=6 mengembalikan data tren pemasukan & pengeluaran', async () => {
    const res = await fetch(`${baseUrl}/api/reports/trend?months=6`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeGreaterThan(0);
    expect(body.data.length).toBeLessThanOrEqual(6);

    const first = body.data[0];
    expect(first).toHaveProperty('period');
    expect(first).toHaveProperty('income');
    expect(first).toHaveProperty('expense');
    expect(typeof first.income).toBe('number');
    expect(typeof first.expense).toBe('number');
  });

  it('4. GET /api/reports/monthly mengembalikan ringkasan keuangan bulanan', async () => {
    const res = await fetch(`${baseUrl}/api/reports/monthly`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data).toHaveProperty('period');
    expect(body.data).toHaveProperty('income');
    expect(body.data).toHaveProperty('spending');
  });

  it('5. GET /api/reports/progress mengembalikan data progres kantong dan target tabungan', async () => {
    const res = await fetch(`${baseUrl}/api/reports/progress`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data).toHaveProperty('pockets');
    expect(body.data).toHaveProperty('goals');
    expect(Array.isArray(body.data.pockets)).toBe(true);
    expect(Array.isArray(body.data.goals)).toBe(true);

    const foundGoal = body.data.goals.find((g) => g.id === testGoalId);
    expect(foundGoal).toBeDefined();
    expect(foundGoal.targetAmount).toBe(3_000_000);
    expect(foundGoal.progressAmount).toBe(600_000);
    expect(foundGoal.progressPercent).toBe(20);
  });

  it('6. index.html memuat Chart.js dari CDN dan memiliki link navigasi #/laporan', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).toContain('cdn.jsdelivr.net/npm/chart.js');

    expect(html).toContain('href="#/laporan"');
    expect(html).toContain('data-route="#/laporan"');
    expect(html).toContain('Laporan & Grafik');
  });

  it('7. Berkas modul SPA /js/pages/laporan.js disajikan statis dengan benar', async () => {
    const res = await fetch(`${baseUrl}/js/pages/laporan.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/javascript/);
    const content = await res.text();
    expect(content).toContain('renderLaporan');
    expect(content).toContain('category-chart');
    expect(content).toContain('trend-chart');
  });
});
