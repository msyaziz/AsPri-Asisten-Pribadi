import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { getPreviousAllocations } from '../src/services/periods.js';

describe('Urutan 1 (F6) — Kantong: Salin bulan lalu', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f6_${Date.now()}@example.com`;
  const testPassword = 'PasswordF6Testing!';

  let periodOctId;
  let periodNovId;
  let periodDecId;
  let periodJanId;
  let periodEarliestId;
  let inactivePocketId;
  let newActivePocketId;

  const createdPeriodIds = [];
  const createdPocketIds = [];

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

    // Buat kantong uji: 1 nonaktif, 1 aktif baru yang tidak ada di periode Oktober
    const inactiveRes = await pool.query(
      `INSERT INTO pockets (name, is_active, sort_order, rollover_mode)
       VALUES ($1, FALSE, 98, 'carry') RETURNING id`,
      [`Nonaktif_F6_${Date.now()}`]
    );
    inactivePocketId = inactiveRes.rows[0].id;
    createdPocketIds.push(inactivePocketId);

    const newActiveRes = await pool.query(
      `INSERT INTO pockets (name, is_active, sort_order, rollover_mode)
       VALUES ($1, TRUE, 99, 'carry') RETURNING id`,
      [`BaruAktif_F6_${Date.now()}`]
    );
    newActivePocketId = newActiveRes.rows[0].id;
    createdPocketIds.push(newActivePocketId);

    // Buat periode uji terisolasi (tahun 2087-2089)
    const pEarliest = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2087, 1, 'open', 0) RETURNING id`
    );
    periodEarliestId = pEarliest.rows[0].id;
    createdPeriodIds.push(periodEarliestId);

    const pOct = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2088, 10, 'closed', 0) RETURNING id`
    );
    periodOctId = pOct.rows[0].id;
    createdPeriodIds.push(periodOctId);

    const pNov = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2088, 11, 'open', 0) RETURNING id`
    );
    periodNovId = pNov.rows[0].id;
    createdPeriodIds.push(periodNovId);

    const pDec = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2088, 12, 'closed', 0) RETURNING id`
    );
    periodDecId = pDec.rows[0].id;
    createdPeriodIds.push(periodDecId);

    const pJan = await pool.query(
      `INSERT INTO periods (year, month, status, main_opening) VALUES (2089, 1, 'open', 0) RETURNING id`
    );
    periodJanId = pJan.rows[0].id;
    createdPeriodIds.push(periodJanId);

    // Ambil 4 kantong utama dari seed (Kebutuhan, Tabungan, Hiburan, Darurat)
    const pocketsRes = await pool.query(
      `SELECT id, name FROM pockets WHERE name IN ('Kebutuhan', 'Tabungan', 'Hiburan', 'Darurat') ORDER BY sort_order`
    );
    const pocketMap = Object.fromEntries(pocketsRes.rows.map((r) => [r.name, r.id]));

    // Isi period_pockets untuk Oktober 2088: Kebutuhan 45, Tabungan 20, Hiburan 25, Darurat 10 + kantong nonaktif
    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in) VALUES
       ($1, $2, 45, 0, 0),
       ($1, $3, 20, 0, 0),
       ($1, $4, 25, 0, 0),
       ($1, $5, 10, 0, 0),
       ($1, $6, 5, 0, 0)`,
      [
        periodOctId,
        pocketMap['Kebutuhan'],
        pocketMap['Tabungan'],
        pocketMap['Hiburan'],
        pocketMap['Darurat'],
        inactivePocketId,
      ]
    );

    // Isi period_pockets untuk Desember 2088 (uji pergantian tahun ke Januari 2089)
    await pool.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in) VALUES
       ($1, $2, 50, 1500000, 0),
       ($1, $3, 30, 900000, 0)`,
      [periodDecId, pocketMap['Kebutuhan'], pocketMap['Tabungan']]
    );
  });

  afterAll(async () => {
    if (createdPeriodIds.length > 0) {
      await pool.query('DELETE FROM period_pockets WHERE period_id = ANY($1::int[])', [createdPeriodIds]);
      await pool.query('DELETE FROM periods WHERE id = ANY($1::int[])', [createdPeriodIds]);
    }
    if (createdPocketIds.length > 0) {
      await pool.query('DELETE FROM pockets WHERE id = ANY($1::int[])', [createdPocketIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function getPeriodPocketsChecksum() {
    const res = await pool.query(
      `SELECT COUNT(*)::int AS cnt,
              md5(COALESCE(string_agg(period_id || ':' || pocket_id || ':' || COALESCE(alloc_percent::text,'null') || ':' || alloc_amount, '|' ORDER BY period_id, pocket_id), '')) AS hash
       FROM period_pockets`
    );
    return res.rows[0];
  }

  it('1. Tanpa cookie autentikasi ditolak dengan 401 UNAUTHORIZED', async () => {
    const res = await fetch(`${baseUrl}/api/periods/${periodNovId}/allocations/previous`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('UNAUTHORIZED');
  });

  it('2. ID ngawur ("abc", "0", "-5", "1.5") ditolak dengan 400 VALIDATION_ERROR', async () => {
    for (const badId of ['abc', '0', '-5', '1.5', '12abc']) {
      const res = await fetch(`${baseUrl}/api/periods/${badId}/allocations/previous`, {
        headers: { Cookie: authCookie },
      });
      expect(res.status, `ID ${badId} harus 400`).toBe(400);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('3. Periode tidak ditemukan mengembalikan 404 NOT_FOUND', async () => {
    const res = await fetch(`${baseUrl}/api/periods/99999999/allocations/previous`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('4. Periode paling awal (tanpa bulan sebelumnya) mengembalikan 404 NO_PREVIOUS_PERIOD', async () => {
    const res = await fetch(`${baseUrl}/api/periods/${periodEarliestId}/allocations/previous`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('NO_PREVIOUS_PERIOD');
  });

  it('5. Periode November mengembalikan alokasi Oktober (45/20/25/10), menyaring kantong nonaktif & kantong baru, ukuran < 2KB, dan tidak mengubah period_pockets', async () => {
    const beforeChecksum = await getPeriodPocketsChecksum();

    const res = await fetch(`${baseUrl}/api/periods/${periodNovId}/allocations/previous`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const rawText = await res.text();
    expect(Buffer.byteLength(rawText, 'utf8')).toBeLessThan(2048);

    const body = JSON.parse(rawText);
    expect(body.ok).toBe(true);
    expect(body.data.from_period).toEqual({ id: periodOctId, year: 2088, month: 10 });
    expect(body.data.items).toHaveLength(4);
    expect(body.data.items.map((i) => ({ name: i.name, alloc_percent: i.alloc_percent, alloc_amount: i.alloc_amount }))).toEqual([
      { name: 'Kebutuhan', alloc_percent: 45, alloc_amount: 0 },
      { name: 'Tabungan', alloc_percent: 20, alloc_amount: 0 },
      { name: 'Hiburan', alloc_percent: 25, alloc_amount: 0 },
      { name: 'Darurat', alloc_percent: 10, alloc_amount: 0 },
    ]);
    // Pastikan kantong nonaktif dan kantong baru yang tidak ada di periode sebelumnya tidak muncul
    expect(body.data.items.some((i) => i.pocket_id === inactivePocketId)).toBe(false);
    expect(body.data.items.some((i) => i.pocket_id === newActivePocketId)).toBe(false);

    const afterChecksum = await getPeriodPocketsChecksum();
    expect(afterChecksum).toEqual(beforeChecksum);
  });

  it('6. Pergantian tahun (Januari 2089) mundur ke Desember 2088 dengan benar', async () => {
    const res = await fetch(`${baseUrl}/api/periods/${periodJanId}/allocations/previous`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.from_period).toEqual({ id: periodDecId, year: 2088, month: 12 });
    expect(body.data.items.map((i) => ({ name: i.name, alloc_percent: i.alloc_percent, alloc_amount: i.alloc_amount }))).toEqual([
      { name: 'Kebutuhan', alloc_percent: 50, alloc_amount: 1500000 },
      { name: 'Tabungan', alloc_percent: 30, alloc_amount: 900000 },
    ]);
  });

  it('7. Service getPreviousAllocations hanya mengeksekusi 1 query SQL', async () => {
    let queryCount = 0;
    const fakeClient = {
      query: async (...args) => {
        queryCount += 1;
        return pool.query(...args);
      },
    };
    const data = await getPreviousAllocations(periodNovId, fakeClient);
    expect(queryCount).toBe(1);
    expect(data.items.length).toBe(4);
  });

  it('8. Cek memori: RSS stabil setelah 200 pemanggilan service & permintaan beruntun ke endpoint F6', async () => {
    const rssBefore = process.memoryUsage().rss;
    for (let i = 0; i < 200; i++) {
      const data = await getPreviousAllocations(periodNovId);
      expect(data.items.length).toBe(4);
    }
    for (let i = 0; i < 50; i++) {
      const res = await fetch(`${baseUrl}/api/periods/${periodNovId}/allocations/previous`, {
        headers: { Cookie: authCookie },
      });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    const rssAfter = process.memoryUsage().rss;
    const deltaMb = (rssAfter - rssBefore) / (1024 * 1024);
    expect(deltaMb).toBeLessThan(40);
  });
});
