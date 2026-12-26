import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { getUsage } from '../src/services/aiUsage.js';

describe('Urutan 4 (F11) — Log Aksi: tab Pemakaian AI', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f11_${Date.now()}@example.com`;
  const testPassword = 'PasswordF11Testing!';
  const createdIds = [];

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
    if (createdIds.length > 0) {
      await pool.query('DELETE FROM ai_usage_log WHERE id = ANY($1::bigint[])', [createdIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; days=31 / 0 / abc -> 400 VALIDATION_ERROR', async () => {
    expect((await fetch(`${baseUrl}/api/ai-usage?days=7`)).status).toBe(401);

    for (const badDays of ['31', '0', '-1', 'abc']) {
      const res = await fetch(`${baseUrl}/api/ai-usage?days=${badDays}`, {
        headers: { Cookie: authCookie },
      });
      expect(res.status, `days=${badDays} harus 400`).toBe(400);
      expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('2. Bila tabel ai_usage_log kosong (uji pada transaksi terisolasi), angka 0 dan array kosong tanpa error', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM ai_usage_log');
      const data = await getUsage(7, client);
      expect(data.summary).toEqual({
        calls: 0,
        tokens_in: 0,
        tokens_out: 0,
        errors: 0,
        avg_latency_ms: 0,
      });
      expect(data.daily).toEqual([]);
      expect(data.by_purpose).toEqual([]);
      expect(data.recent_errors).toEqual([]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('3. Penambahan 3 panggilan AI menambah summary.calls tepat 3; daily maks 7 baris; error terpotong 120 karakter; bebas rahasia', async () => {
    const before = await (
      await fetch(`${baseUrl}/api/ai-usage?days=7`, { headers: { Cookie: authCookie } })
    ).json();

    const longErr = 'X'.repeat(200) + '_TAIL_SHOULD_BE_CUT';
    const ins = await pool.query(
      `INSERT INTO ai_usage_log (model, purpose, tokens_in, tokens_out, latency_ms, ok, error) VALUES
       ('qwen-test', 'intent', 1000, 200, 1200, TRUE, NULL),
       ('qwen-test', 'chat', 1500, 300, 1800, TRUE, NULL),
       ('qwen-test', 'chat', 500, 0, 2400, FALSE, $1)
       RETURNING id`,
      [longErr]
    );
    for (const r of ins.rows) createdIds.push(r.id);

    const res = await fetch(`${baseUrl}/api/ai-usage?days=7`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const d = body.data;
    expect(d.summary.calls).toBe(before.data.summary.calls + 3);
    expect(d.summary.tokens_in).toBe(before.data.summary.tokens_in + 3000);
    expect(d.summary.tokens_out).toBe(before.data.summary.tokens_out + 500);
    expect(d.summary.errors).toBe(before.data.summary.errors + 1);
    expect(d.daily.length).toBeLessThanOrEqual(7);
    expect(d.recent_errors.length).toBeLessThanOrEqual(10);
    expect(d.recent_errors[0].error.length).toBeLessThanOrEqual(120);
    expect(d.recent_errors[0].error).not.toContain('_TAIL_SHOULD_BE_CUT');

    const jsonText = JSON.stringify(body);
    expect(jsonText).not.toContain('gsk_');
    expect(jsonText).not.toContain('prompt');
  });

  it('4. Performa respons di bawah 200 ms pada 90 hari / ratusan baris simulasi', async () => {
    const bulkValues = [];
    for (let i = 0; i < 120; i++) {
      bulkValues.push(`('qwen-test', 'intent', 100, 50, 900, TRUE, NULL, now() - interval '${i % 90} days')`);
    }
    const bulkRes = await pool.query(
      `INSERT INTO ai_usage_log (model, purpose, tokens_in, tokens_out, latency_ms, ok, error, created_at)
       VALUES ${bulkValues.join(',')} RETURNING id`
    );
    for (const r of bulkRes.rows) createdIds.push(r.id);

    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/api/ai-usage?days=30`, {
      headers: { Cookie: authCookie },
    });
    const elapsedMs = performance.now() - t0;
    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(200);
  });
});
