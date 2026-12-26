import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DateTime } from 'luxon';
import { createServer } from '../src/api/server.js';
import { pool } from '../src/db/pool.js';
import { createAdmin } from '../scripts/create-admin.js';
import { resolveRange, getReportsOverview } from '../src/services/reports.js';

describe('Urutan 2 (F8) — Laporan: rentang Bulan ini / 3 bulan / 6 bulan / Tahun', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_f8_${Date.now()}@example.com`;
  const testPassword = 'PasswordF8Testing!';

  const createdPeriodIds = [];
  const createdTxIds = [];
  let hiburanCatId;
  let makananCatId;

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

    const catRes = await pool.query(
      `SELECT id, name FROM categories WHERE name IN ('Hiburan', 'Makanan')`
    );
    for (const r of catRes.rows) {
      if (r.name === 'Hiburan') hiburanCatId = r.id;
      if (r.name === 'Makanan') makananCatId = r.id;
    }

    // Buat periode terisolasi pada tahun 2018-2019 agar tidak bertabrakan dengan data nyata
    const monthsToCreate = [
      [2018, 10],
      [2018, 11],
      [2019, 6],
      [2019, 10],
      [2019, 11],
    ];
    const periodMap = {};
    for (const [y, m] of monthsToCreate) {
      const pRes = await pool.query(
        `INSERT INTO periods (year, month, status, main_opening) VALUES ($1, $2, 'closed', 0) RETURNING id`,
        [y, m]
      );
      periodMap[`${y}-${m}`] = pRes.rows[0].id;
      createdPeriodIds.push(pRes.rows[0].id);
    }

    // Transaksi November 2019: keluar total 1.200.000 (Hiburan 480.000 [7x], Makanan 720.000), masuk 3.000.000
    const insertTx = async (periodId, type, amount, catId, txDate, note, deletedAt = null) => {
      const r = await pool.query(
        `INSERT INTO transactions (period_id, type, amount, category_id, note, tx_date, source, deleted_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'dashboard', $7) RETURNING id`,
        [periodId, type, amount, catId, note, txDate, deletedAt]
      );
      createdTxIds.push(r.rows[0].id);
    };

    await insertTx(periodMap['2019-11'], 'masuk', 3000000, null, '2019-11-01', 'Gaji F8');
    // 7 transaksi Hiburan = 480.000
    const hiburanAmounts = [80000, 70000, 70000, 60000, 60000, 70000, 70000];
    for (let i = 0; i < hiburanAmounts.length; i++) {
      await insertTx(
        periodMap['2019-11'],
        'keluar',
        hiburanAmounts[i],
        hiburanCatId,
        `2019-11-${String(i + 2).padStart(2, '0')}`,
        `Hiburan F8 #${i + 1}`
      );
    }
    // Makanan = 720.000
    await insertTx(periodMap['2019-11'], 'keluar', 720000, makananCatId, '2019-11-15', 'Makanan F8');
    // Transaksi soft-deleted (tidak boleh terhitung)
    await insertTx(
      periodMap['2019-11'],
      'keluar',
      999000,
      makananCatId,
      '2019-11-16',
      'Deleted F8',
      new Date().toISOString()
    );

    // Pembanding Oktober 2019 (keluar 2.000.000) & Juni 2019 (untuk 6m)
    await insertTx(periodMap['2019-10'], 'keluar', 2000000, makananCatId, '2019-10-10', 'Okt F8');
    await insertTx(periodMap['2019-6'], 'masuk', 1000000, null, '2019-06-05', 'Jun F8');
  });

  afterAll(async () => {
    if (createdTxIds.length > 0) {
      await pool.query('DELETE FROM transactions WHERE id = ANY($1::bigint[])', [createdTxIds]);
    }
    if (createdPeriodIds.length > 0) {
      await pool.query('DELETE FROM periods WHERE id = ANY($1::int[])', [createdPeriodIds]);
    }
    await pool.query('DELETE FROM admin_users WHERE email = $1', [testEmail]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('1. Unit murni resolveRange: bulan berjalan, bulan lampau, 3m/6m/year lintas tahun', () => {
    const todayMock = DateTime.fromISO('2026-11-22T10:00:00+07:00');

    const curMonth = resolveRange('this_month', '2026-11', todayMock);
    expect(curMonth.from).toBe('2026-11-01');
    expect(curMonth.to).toBe('2026-11-22');
    expect(curMonth.days).toBe(22);
    expect(curMonth.compareFrom).toBe('2026-10-01');
    expect(curMonth.compareTo).toBe('2026-10-22');

    const pastMonth = resolveRange('this_month', '2026-02', todayMock);
    expect(pastMonth.from).toBe('2026-02-01');
    expect(pastMonth.to).toBe('2026-02-28');
    expect(pastMonth.days).toBe(28);

    const crossYear3m = resolveRange('3m', '2026-02', todayMock);
    expect(crossYear3m.from).toBe('2025-12-01');
    expect(crossYear3m.to).toBe('2026-02-28');
    expect(crossYear3m.bucketFrom).toBe('2025-12-01');
    expect(crossYear3m.bucketTo).toBe('2026-02-01');

    const yearCur = resolveRange('year', '2026-11', todayMock);
    expect(yearCur.from).toBe('2026-01-01');
    expect(yearCur.to).toBe('2026-11-22');
  });

  it('2. Tanpa cookie -> 401; validasi Zod range=salah & anchor=2026-13 -> 400 VALIDATION_ERROR', async () => {
    const unauth = await fetch(`${baseUrl}/api/reports/overview`);
    expect(unauth.status).toBe(401);

    const badRange = await fetch(`${baseUrl}/api/reports/overview?range=salah`, {
      headers: { Cookie: authCookie },
    });
    expect(badRange.status).toBe(400);
    expect((await badRange.json()).error.code).toBe('VALIDATION_ERROR');

    const badAnchor = await fetch(`${baseUrl}/api/reports/overview?range=this_month&anchor=2026-13`, {
      headers: { Cookie: authCookie },
    });
    expect(badAnchor.status).toBe(400);
    expect((await badAnchor.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('3. this_month pada data uji Nov 2019: KPI akurat, SUM(by_category) === total_keluar, soft-delete terabaikan', async () => {
    const res = await fetch(`${baseUrl}/api/reports/overview?range=this_month&anchor=2019-11`, {
      headers: { Cookie: authCookie },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    const d = body.data;

    expect(d.range.from).toBe('2019-11-01');
    expect(d.range.to).toBe('2019-11-30');
    expect(d.range.days).toBe(30);

    expect(d.kpi.total_keluar).toBe(1200000);
    expect(d.kpi.total_masuk).toBe(3000000);
    expect(d.kpi.selisih).toBe(1800000);
    expect(d.kpi.rata_harian).toBe(Math.round(1200000 / 30));
    expect(d.kpi.delta_harian_pct).toBeLessThan(0);

    const sumCat = d.by_category.reduce((acc, c) => acc + c.total, 0);
    expect(sumCat).toBe(d.kpi.total_keluar);

    const sumTrendKeluar = d.trend.reduce((acc, b) => acc + b.keluar, 0);
    expect(sumTrendKeluar).toBe(d.kpi.total_keluar);

    const hib = d.by_category.find((c) => c.category === 'Hiburan');
    expect(hib.total).toBe(480000);
    expect(hib.count).toBe(7);
    expect(hib.pct).toBe(40);
    expect(hib.avg).toBe(68571);
  });

  it('4. this_month 22 hari menghasilkan rata_harian 54545', async () => {
    const today22 = DateTime.fromISO('2019-11-22T12:00:00+07:00');
    const data = await getReportsOverview({
      range: 'this_month',
      anchor: '2019-11',
      today: today22,
    });
    expect(data.range.days).toBe(22);
    expect(data.kpi.total_keluar).toBe(1200000);
    expect(data.kpi.rata_harian).toBe(54545);
  });

  it('5. 6m menghasilkan tepat 6 bucket & year menghasilkan tepat 12 bucket (zero-filled)', async () => {
    const res6m = await fetch(`${baseUrl}/api/reports/overview?range=6m&anchor=2019-11`, {
      headers: { Cookie: authCookie },
    });
    expect(res6m.status).toBe(200);
    const body6m = await res6m.json();
    expect(body6m.data.trend).toHaveLength(6);
    expect(body6m.data.trend[0].bucket).toBe('2019-06-01');
    expect(body6m.data.trend[5].bucket).toBe('2019-11-01');
    expect(body6m.data.trend.reduce((s, b) => s + b.keluar, 0)).toBe(body6m.data.kpi.total_keluar);

    const resYear = await fetch(`${baseUrl}/api/reports/overview?range=year&anchor=2019-11`, {
      headers: { Cookie: authCookie },
    });
    expect(resYear.status).toBe(200);
    const bodyYear = await resYear.json();
    expect(bodyYear.data.trend).toHaveLength(12);
    expect(bodyYear.data.trend[0].bucket).toBe('2019-01-01');
    expect(bodyYear.data.trend[11].bucket).toBe('2019-12-01');
  });

  it('6. Antrean serial & stabilitas memori RSS setelah 200 panggilan service', async () => {
    const [a, b] = await Promise.all([
      getReportsOverview({ range: 'this_month', anchor: '2019-11' }),
      getReportsOverview({ range: '6m', anchor: '2019-11' }),
    ]);
    expect(a.kpi.total_keluar).toBe(1200000);
    expect(b.trend).toHaveLength(6);

    const rssBefore = process.memoryUsage().rss;
    for (let i = 0; i < 200; i++) {
      await getReportsOverview({ range: 'this_month', anchor: '2019-11' });
    }
    const rssAfter = process.memoryUsage().rss;
    const deltaMb = (rssAfter - rssBefore) / (1024 * 1024);
    expect(deltaMb).toBeLessThan(50);
  });
});
