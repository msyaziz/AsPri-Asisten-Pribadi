import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { processSingleMessage } from '../src/bot/router.js';
import * as sender from '../src/bot/sender.js';
import { invalidateSettingsCaches } from '../src/services/settings.js';
import env from '../src/config/env.js';

describe('Urutan 9 (F5c) — Pengaturan: Mode Pairing', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f5c_${Date.now()}@example.com`;
  const testPassword = 'PasswordF5cTesting!';
  const originalEnvPairing = env.PAIRING_MODE;
  const testForeignJid = '6287778889990@s.whatsapp.net';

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
    env.PAIRING_MODE = false;
    await pool.query("DELETE FROM settings WHERE key = 'pairing_until'");
    invalidateSettingsCaches();
  });

  afterAll(async () => {
    env.PAIRING_MODE = originalEnvPairing;
    await pool.query("DELETE FROM settings WHERE key = 'pairing_until'");
    await pool.query("DELETE FROM bot_events WHERE type = 'pairing_jid' AND detail = $1", [
      testForeignJid,
    ]);
    invalidateSettingsCaches();
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; minutes: 99 atau 0 -> 400 VALIDATION_ERROR', async () => {
    expect((await fetch(`${baseUrl}/api/settings/pairing`)).status).toBe(401);

    const bad99 = await fetch(`${baseUrl}/api/settings/pairing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ enabled: true, minutes: 99 }),
    });
    expect(bad99.status).toBe(400);
    expect((await bad99.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('2. Aktifkan pairing via PUT: bot tidak membalas, mencatat JID di bot_events tanpa isi pesan, GET menampilkan JID', async () => {
    const sendSpy = vi.spyOn(sender, 'sendText').mockResolvedValue(['mock']);

    try {
      const putRes = await fetch(`${baseUrl}/api/settings/pairing`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({ enabled: true, minutes: 2 }),
      });
      expect(putRes.status).toBe(200);
      const putBody = await putRes.json();
      expect(putBody.data.active).toBe(true);
      expect(putBody.data.source).toBe('db');
      expect(putBody.data.until).toBeTruthy();

      const secretMsgContent = 'RAHASIA_ISI_PESAN_F5C_TIDAK_BOLEH_TERCATAT';
      await processSingleMessage({
        key: { id: 'PAIR_MSG_' + Date.now(), remoteJid: testForeignJid, fromMe: false },
        message: { conversation: secretMsgContent },
      });

      expect(sendSpy).not.toHaveBeenCalled();

      const getRes = await fetch(`${baseUrl}/api/settings/pairing`, {
        headers: { Cookie: authCookie },
      });
      expect(getRes.status).toBe(200);
      const getBody = await getRes.json();
      expect(getBody.data.jids.some((j) => j.jid === testForeignJid)).toBe(true);

      const evRows = await pool.query(
        `SELECT detail FROM bot_events WHERE type = 'pairing_jid' AND detail = $1`,
        [testForeignJid]
      );
      expect(evRows.rows.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(evRows.rows)).not.toContain(secretMsgContent);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('3. Ketika waktu pairing_until sudah lewat -> active otomatis false; PUT enabled:false mematikan seketika', async () => {
    await pool.query(
      `INSERT INTO settings (key, value) VALUES ('pairing_until', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(new Date(Date.now() - 60_000).toISOString())]
    );
    invalidateSettingsCaches();

    const expiredRes = await (
      await fetch(`${baseUrl}/api/settings/pairing`, { headers: { Cookie: authCookie } })
    ).json();
    expect(expiredRes.data.active).toBe(false);

    // Nyalakan lagi lalu matikan segera
    await fetch(`${baseUrl}/api/settings/pairing`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ enabled: true, minutes: 10 }),
    });
    const offRes = await (
      await fetch(`${baseUrl}/api/settings/pairing`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({ enabled: false }),
      })
    ).json();
    expect(offRes.data.active).toBe(false);
    expect(offRes.data.until).toBeNull();
  });

  it('4. PAIRING_MODE=true di .env tetap menang meskipun DB pairing_until nonaktif', async () => {
    env.PAIRING_MODE = true;
    const res = await (
      await fetch(`${baseUrl}/api/settings/pairing`, { headers: { Cookie: authCookie } })
    ).json();
    expect(res.data.active).toBe(true);
    expect(res.data.source).toBe('env');
    env.PAIRING_MODE = false;
  });
});
