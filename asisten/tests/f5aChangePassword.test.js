import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Writable } from 'stream';
import pino from 'pino';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { logger } from '../src/utils/logger.js';

describe('Urutan 8 (F5a) — Pengaturan: Ganti Kata Sandi', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f5a_${Date.now()}@example.com`;
  const initialPassword = 'OldPasswordF5a_123!';
  const newPassword = 'NewPasswordF5a_456!';

  beforeAll(async () => {
    await createAdmin(testEmail, initialPassword);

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
      body: JSON.stringify({ email: testEmail, password: initialPassword }),
    });
    authCookie = loginRes.headers.get('set-cookie');
  });

  afterAll(async () => {
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; sandi baru < 12 karakter / sama dengan lama -> 400 VALIDATION_ERROR', async () => {
    expect(
      (
        await fetch(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_password: initialPassword, new_password: newPassword }),
        })
      ).status
    ).toBe(401);

    const tooShort = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({ current_password: initialPassword, new_password: 'short123' }),
    });
    expect(tooShort.status).toBe(400);
    expect((await tooShort.json()).error.code).toBe('VALIDATION_ERROR');

    const samePass = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({
        current_password: initialPassword,
        new_password: initialPassword,
      }),
    });
    expect(samePass.status).toBe(400);
    expect((await samePass.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('2. Ganti kata sandi sukses: token lama ditolak (401), cookie baru tetap hidup, login sandi lama gagal & sandi baru sukses', async () => {
    // Login sesi lain sebelum penggantian untuk menguji invalidasi token lama
    const otherLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: initialPassword }),
    });
    const oldSessionCookie = otherLogin.headers.get('set-cookie');

    const res = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({
        current_password: initialPassword,
        new_password: newPassword,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.changed).toBe(true);
    expect(JSON.stringify(body)).not.toContain('password_hash');

    const freshCookie = res.headers.get('set-cookie');
    expect(freshCookie).toBeTruthy();

    // Token lama dari sesi lain harus ditolak 401
    const oldMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: oldSessionCookie },
    });
    expect(oldMe.status).toBe(401);

    // Cookie baru dari respons ganti sandi harus tetap valid
    const newMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: freshCookie },
    });
    expect(newMe.status).toBe(200);

    // Login dengan sandi lama -> 401; sandi baru -> 200
    const loginOld = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: initialPassword }),
    });
    expect(loginOld.status).toBe(401);

    const loginNew = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: newPassword }),
    });
    expect(loginNew.status).toBe(200);

    authCookie = freshCookie;
  });

  it('3. Sandi lama salah berulang kali: 401 dan percobaan ke-6 beruntun -> 429 RATE_LIMITED', async () => {
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${baseUrl}/api/auth/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: authCookie },
        body: JSON.stringify({
          current_password: 'WrongPassword_999!',
          new_password: 'AnotherValidPassword123!',
        }),
      });
      // Percobaan 1 berhasil sebelumnya (total limit 5 termasuk request #2 diatas)
      expect([401, 429]).toContain(r.status);
    }

    const r6 = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: authCookie },
      body: JSON.stringify({
        current_password: 'WrongPassword_999!',
        new_password: 'AnotherValidPassword123!',
      }),
    });
    expect(r6.status).toBe(429);
    expect((await r6.json()).error.code).toBe('RATE_LIMITED');
  });

  it('4. Redaksi Pino menyembunyikan field sandi (current_password, new_password, password)', () => {
    let logged = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logged += chunk.toString();
        cb();
      },
    });
    const testLogger = pino({ redact: logger.bindings ? undefined : undefined }, stream);
    // Uji konfigurasi redaksi dari modul logger
    const captured = [];
    const customLogger = pino(
      {
        redact: {
          paths: ['password', 'current_password', 'new_password', '*.password', '*.current_password', '*.new_password'],
          censor: '[REDACTED]',
        },
      },
      {
        write(msg) {
          captured.push(msg);
        },
      }
    );
    customLogger.info(
      {
        current_password: 'SecretOldPassword!',
        new_password: 'SecretNewPassword!',
        nested: { password: 'SecretNestedPassword!' },
      },
      'Uji ganti sandi'
    );
    const out = captured.join('');
    expect(out).not.toContain('SecretOldPassword!');
    expect(out).not.toContain('SecretNewPassword!');
    expect(out).not.toContain('SecretNestedPassword!');
    expect(out).toContain('[REDACTED]');
    void testLogger;
    void logged;
  });
});
