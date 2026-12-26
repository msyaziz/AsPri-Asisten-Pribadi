import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { expandVirtualRecurrences } from '../src/services/calendar.js';

describe('Urutan 13 (F7) — Kalender: Mode Minggu dan Daftar (Virtual Recurrence)', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f7_${Date.now()}@example.com`;
  const testPassword = 'PasswordF7Testing!';

  const createdEventIds = [];
  const createdNoteIds = [];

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

    // Event berulang "Olahraga F7" tiap Minggu mulai 1 Nov 2026 (Minggu 08:00 WIB)
    const eRecur = await pool.query(
      `INSERT INTO events (kind, title, starts_at, status, recurrence)
       VALUES ('event', 'Olahraga F7', '2026-11-01T08:00:00+07:00', 'open', 'weekly:SUN') RETURNING id`
    );
    createdEventIds.push(eRecur.rows[0].id);

    // Kemunculan nyata di 22 Nov 2026 (untuk uji deduplikasi agar tidak ganda)
    const eRealDup = await pool.query(
      `INSERT INTO events (kind, title, starts_at, status, recurrence)
       VALUES ('event', 'Olahraga F7', '2026-11-22T08:00:00+07:00', 'open', NULL) RETURNING id`
    );
    createdEventIds.push(eRealDup.rows[0].id);

    // Task dan soft-deleted event
    const tNov = await pool.query(
      `INSERT INTO events (kind, title, starts_at, status)
       VALUES ('task', 'Kirim laporan F7', '2026-11-15T17:00:00+07:00', 'open') RETURNING id`
    );
    createdEventIds.push(tNov.rows[0].id);

    const eDel = await pool.query(
      `INSERT INTO events (kind, title, starts_at, status, deleted_at)
       VALUES ('event', 'Acara Terhapus F7', '2026-11-18T10:00:00+07:00', 'open', now()) RETURNING id`
    );
    createdEventIds.push(eDel.rows[0].id);

    // Notes November 2026
    const n1 = await pool.query(
      `INSERT INTO notes (content, note_date) VALUES ('Beli galon F7', '2026-11-12') RETURNING id`
    );
    createdNoteIds.push(n1.rows[0].id);

    const nDel = await pool.query(
      `INSERT INTO notes (content, note_date, deleted_at) VALUES ('Catatan Terhapus F7', '2026-11-12', now()) RETURNING id`
    );
    createdNoteIds.push(nDel.rows[0].id);
  });

  afterAll(async () => {
    if (createdEventIds.length > 0) {
      await pool.query('DELETE FROM events WHERE id = ANY($1::bigint[])', [createdEventIds]);
    }
    if (createdNoteIds.length > 0) {
      await pool.query('DELETE FROM notes WHERE id = ANY($1::bigint[])', [createdNoteIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Tanpa cookie -> 401; rentang 90 hari atau to < from -> 400 VALIDATION_ERROR', async () => {
    expect((await fetch(`${baseUrl}/api/calendar?from=2026-11-01&to=2026-11-30`)).status).toBe(401);

    const r90 = await fetch(`${baseUrl}/api/calendar?from=2026-01-01&to=2026-04-01`, {
      headers: { Cookie: authCookie },
    });
    expect(r90.status).toBe(400);
    expect((await r90.json()).error.code).toBe('VALIDATION_ERROR');

    const rRev = await fetch(`${baseUrl}/api/calendar?from=2026-11-15&to=2026-11-01`, {
      headers: { Cookie: authCookie },
    });
    expect(rRev.status).toBe(400);
    expect((await rRev.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('2. Rentang 1-30 Nov: memuat event, task, note terurut waktu; Olahraga muncul 5 Minggu (virtual & nyata tanpa ganda); DB tidak bertambah', async () => {
    const cntBefore = (await pool.query('SELECT COUNT(*)::int AS cnt FROM events')).rows[0].cnt;

    const res = await fetch(`${baseUrl}/api/calendar?from=2026-11-01&to=2026-11-30`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const items = body.data.items;
    expect(body.data.truncated).toBe(false);

    // Olahraga F7 pada hari Minggu Nov 2026: 1, 8, 15, 22 (nyata), 29 -> tepat 5 item (tidak ganda pada tgl 22)
    const olahraga = items.filter((i) => i.title === 'Olahraga F7');
    expect(olahraga).toHaveLength(5);
    expect(olahraga.map((o) => o.starts_at.slice(0, 10))).toEqual([
      '2026-11-01',
      '2026-11-08',
      '2026-11-15',
      '2026-11-22',
      '2026-11-29',
    ]);
    expect(olahraga.find((o) => o.starts_at.startsWith('2026-11-08')).virtual).toBe(true);
    expect(olahraga.find((o) => o.starts_at.startsWith('2026-11-22')).virtual).toBe(false);

    // Pastikan catatan & task hadir, item terhapus tidak muncul
    expect(items.some((i) => i.kind === 'task' && i.title === 'Kirim laporan F7')).toBe(true);
    expect(items.some((i) => i.kind === 'note' && i.title === 'Beli galon F7')).toBe(true);
    expect(items.some((i) => i.title.includes('Terhapus F7'))).toBe(false);

    // Cek urutan waktu menaik
    for (let i = 1; i < items.length; i++) {
      const prevT = new Date(items[i - 1].starts_at || `${items[i - 1].date}T00:00:00+07:00`).getTime();
      const curT = new Date(items[i].starts_at || `${items[i].date}T00:00:00+07:00`).getTime();
      expect(curT).toBeGreaterThanOrEqual(prevT);
    }

    // Tidak ada baris baru di events setelah pemanggilan endpoint
    const cntAfter = (await pool.query('SELECT COUNT(*)::int AS cnt FROM events')).rows[0].cnt;
    expect(cntAfter).toBe(cntBefore);
  });

  it('3. Unit murni expandVirtualRecurrences: monthly:31 pada bulan 30 hari, tahun kabisat (2024), & non-kabisat (2026)', () => {
    const baseEvent = [
      {
        id: 1,
        kind: 'event',
        title: 'Gajian Akhir Bulan',
        starts_at: new Date('2024-01-31T09:00:00+07:00'),
        status: 'open',
        recurrence: 'monthly:31',
      },
    ];

    // Tahun kabisat 2024: Feb = 29, Apr = 30
    const leap = expandVirtualRecurrences(baseEvent, '2024-02-01', '2024-04-30');
    expect(leap.map((o) => o.starts_at.slice(0, 10))).toEqual([
      '2024-02-29',
      '2024-03-31',
      '2024-04-30',
    ]);

    // Tahun non-kabisat 2026: Feb = 28
    const nonLeap = expandVirtualRecurrences(baseEvent, '2026-02-01', '2026-03-31');
    expect(nonLeap.map((o) => o.starts_at.slice(0, 10))).toEqual(['2026-02-28', '2026-03-31']);
  });
});
