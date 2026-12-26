import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import env from '../src/config/env.js';
import { CONSTANTS } from '../src/config/constants.js';
import { invalidateSettingsCaches, getAiRpmLimit } from '../src/services/settings.js';
import { chatCompletion, resetRateLimiterForTest } from '../src/ai/groq.js';

describe('Urutan 10 (F5b) — Pengaturan: Model Teks dan AI', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f5b_${Date.now()}@example.com`;
  const testPassword = 'PasswordF5bTesting!';
  let oldRpmVal = null;
  let oldZdrVal = null;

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

    const prev = await pool.query(
      `SELECT key, value FROM settings WHERE key IN ('groq_rpm_limit', 'groq_zdr_confirmed')`
    );
    for (const r of prev.rows) {
      if (r.key === 'groq_rpm_limit') oldRpmVal = r.value;
      if (r.key === 'groq_zdr_confirmed') oldZdrVal = r.value;
    }
  });

  afterAll(async () => {
    if (oldRpmVal !== null) {
      await pool.query(
        `INSERT INTO settings (key, value) VALUES ('groq_rpm_limit', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify(oldRpmVal)]
      );
    }
    if (oldZdrVal !== null) {
      await pool.query(
        `INSERT INTO settings (key, value) VALUES ('groq_zdr_confirmed', $1::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify(oldZdrVal)]
      );
    } else {
      await pool.query(`DELETE FROM settings WHERE key = 'groq_zdr_confirmed'`);
    }
    invalidateSettingsCaches();
    resetRateLimiterForTest();
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; GET /api/settings/ai menampilkan model .env & bebas GROQ_API_KEY', async () => {
    expect((await fetch(`${baseUrl}/api/settings/ai`)).status).toBe(401);

    const res = await fetch(`${baseUrl}/api/settings/ai`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.text_model).toBe(env.GROQ_TEXT_MODEL);
    expect(body.data.model_source).toBe('env');
    expect(body.data.sensitive_filter).toBe(true);
    expect(JSON.stringify(body)).not.toContain(env.GROQ_API_KEY || 'gsk_');
  });

  it('2. PUT menolak perubahan text_model, sensitive_filter: false, atau rpm_limit: 100 dengan 400 VALIDATION_ERROR', async () => {
    const payloads = [
      { text_model: 'x' },
      { sensitive_filter: false },
      { rpm_limit: 100 },
      { rpm_limit: 2 },
      {},
    ];
    for (const p of payloads) {
      const res = await fetch(`${baseUrl}/api/settings/ai`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify(p),
      });
      expect(res.status, `Payload ${JSON.stringify(p)} harus 400`).toBe(400);
      expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('3. PUT zdr_confirmed & rpm_limit tersimpan dan langsung berlaku pada limiter Groq tanpa restart', async () => {
    const putRes = await fetch(`${baseUrl}/api/settings/ai`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ rpm_limit: 10, zdr_confirmed: true }),
    });
    expect(putRes.status).toBe(200);
    const putBody = await putRes.json();
    expect(putBody.data.rpm_limit).toBe(10);
    expect(putBody.data.zdr_confirmed).toBe(true);

    // Uji rate limiter memakai rpm_limit = 10 secara langsung
    expect(await getAiRpmLimit()).toBe(10);
    resetRateLimiterForTest();
    const originalFetch = global.fetch;
    const originalWaitMax = CONSTANTS.GROQ_RATE_LIMIT_WAIT_MS;
    CONSTANTS.GROQ_RATE_LIMIT_WAIT_MS = 50;
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
    });

    try {
      for (let i = 0; i < 10; i++) {
        await chatCompletion({ messages: [{ role: 'user', content: 'hi' }] });
      }
      // Panggilan ke-11 dalam 1 menit langsung tertahan oleh pembatas 10 RPM
      await expect(
        chatCompletion({ messages: [{ role: 'user', content: 'hi 11' }] })
      ).rejects.toThrow(/RATE_LIMITED/);
    } finally {
      CONSTANTS.GROQ_RATE_LIMIT_WAIT_MS = originalWaitMax;
      global.fetch = originalFetch;
      resetRateLimiterForTest();
    }
  });
});
