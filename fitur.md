# Dokumen Pengerjaan: 11 Fitur yang Belum Ada di PRD

> Untuk developer junior maupun AI model lain. Setiap fitur dijelaskan **berurutan**: tujuan, kontrak API, perubahan database, langkah kerja, dan **cek keberhasilan** yang bisa dijalankan.
> Tanggal dokumen: 25 November 2026. Rujukan: `docs/prd.md`, `docs/rules.md`, `docs/ui-ux/svg/*.desktop.svg`.
> **Bila ada hal yang tidak jelas, atau ada tanda `[PERLU PERSETUJUAN]`, tanya pemilik. Jangan memutuskan sendiri.**

---

## 0. Cara membaca dokumen ini

1. Baca bagian 1 (prasyarat dan konvensi) **sekali**. Semua fitur memakai aturan yang sama.
2. Kerjakan fitur **sesuai urutan di bagian 2**, satu per satu. Jangan loncat.
3. Tiap fitur selesai hanya bila **semua kotak "Cek keberhasilan" tercentang**. Setelah itu berhenti dan laporkan ke pemilik.
4. Istilah singkat:
   - **Service**: file di `src/services/` yang berisi logika bisnis. Route dan bot **hanya memanggil service**.
   - **Route**: file di `src/api/routes/` yang menerima permintaan HTTP.
   - **Zod**: pustaka validasi input. Semua input wajib divalidasi.
   - **Migrasi**: berkas SQL bernomor di `src/db/migrations/`.
   - **Soft delete**: data diberi `deleted_at`, tidak dihapus sungguhan.
   - **Periode**: satu bulan kalender (WIB) sebagai wadah transaksi dan alokasi.

---

## 1. Prasyarat dan konvensi

### 1.1 Prasyarat (harus sudah ada sebelum mulai)
| Kebutuhan | Keterangan |
|---|---|
| Fase 1 sampai 4 PRD | Bot, whitelist, keuangan inti (periode, kantong, transaksi, transfer, rollover, undo lewat WhatsApp), agenda |
| Tabel PRD §9.3 | `periods`, `pockets`, `period_pockets`, `categories`, `category_rules`, `transactions`, `pocket_transfers`, `events`, `notes`, `debts`, `recurring_bills`, `savings_goals`, `pending_actions`, `action_log`, `ai_usage_log`, `bot_events`, `settings`, `admin_users` |
| Autentikasi dashboard | Login JWT cookie (PRD §13.1) sudah berjalan, middleware auth sudah ada |
| Fungsi recompute | Fungsi hitung ulang berantai periode (PRD §8.4). Bila belum ada, fitur F2 **tidak boleh dikerjakan** sebelum fungsi ini ada |
| Pengujian | `vitest` terpasang, database uji `asisten_test` tersedia |
| Rujukan penting | Format respons, middleware, dan aturan memori ada di `docs/rules.md` |

### 1.2 Konvensi API (berlaku untuk semua endpoint baru)
- **Respons sukses**: `{ "ok": true, "data": ... }`. **Respons gagal**: `{ "ok": false, "error": { "code": "KODE", "message": "Pesan ramah berbahasa Indonesia" } }`.
- Semua endpoint di bawah `/api` **wajib login** (cookie JWT). Tanpa cookie, hasilnya `401`.
- Input divalidasi Zod di route. Gagal validasi → `400` dengan `code: "VALIDATION_ERROR"`.
- Query SQL **selalu berparameter** (`$1`, `$2`). Nama tabel dan kolom **tidak boleh** berasal dari input pengguna (pakai peta konstanta).
- Uang `BIGINT` rupiah (bilangan bulat). Tanggal memakai zona **Asia/Jakarta**. `CURRENT_DATE` di PostgreSQL sudah WIB karena database disetel `Asia/Jakarta`.
- Data yang dihapus selalu disaring `deleted_at IS NULL`.
- Aksi tulis menulis satu baris `action_log` (kecuali disebutkan lain) dan memakai **satu transaksi database**.

Katalog kode kesalahan:
| Kode | HTTP | Arti |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Input salah |
| `UNAUTHORIZED` | 401 | Belum login atau token tidak berlaku |
| `NOT_FOUND` | 404 | Data tidak ada |
| `ALREADY_PAID` | 409 | Tagihan periode ini sudah dibayar |
| `PENDING_NOT_WAITING` | 409 | Antrean sudah dikonfirmasi atau ditolak |
| `PENDING_EXPIRED` | 409 | Antrean kedaluwarsa |
| `NOT_LATEST_ACTION` | 409 | Ada perubahan yang lebih baru pada data yang sama |
| `ALREADY_UNDONE` | 409 | Aksi sudah dibatalkan |
| `PERIOD_CLOSED` | 409 | Periode tertutup dan hitung ulang tidak dapat dijalankan |
| `UNSUPPORTED_ENTITY` / `UNSUPPORTED_TYPE` | 422 | Jenis data/aksi belum didukung |
| `NO_PREVIOUS_PERIOD` | 404 | Tidak ada periode sebelumnya |
| `RATE_LIMITED` | 429 | Terlalu sering |

### 1.3 Konvensi migrasi
- Satu berkas SQL per perubahan, nomor **berikutnya yang kosong** (`NNNN_nama.sql`). Jangan mengubah migrasi lama.
- Setiap migrasi ditulis **bisa diulang aman** bila mungkin (`IF NOT EXISTS`) dan disertai catatan cara membatalkan (rollback) di komentar.
- Jalankan: `npm run migrate`. Periksa: `\d nama_tabel` di `psql`.

### 1.4 Konvensi pengujian
- Pengujian otomatis di `tests/`. Satu berkas per fitur (`tests/<fitur>.test.js`). Perintah: `npx vitest run tests/<fitur>.test.js`.
- Data uji dibuat dari fungsi bantu (periode November 2026, 4 kantong, beberapa transaksi) di awal tiap berkas, dan dibersihkan di akhir.
- Uji manual memakai `curl` dengan cookie:
```bash
BASE=http://127.0.0.1:3000
curl -s -c cj.txt -H 'Content-Type: application/json' -d '{"email":"EMAIL","password":"SANDI"}' $BASE/api/auth/login
curl -s -b cj.txt "$BASE/api/ENDPOINT" | jq .          # GET
curl -s -b cj.txt -H 'Content-Type: application/json' -H "Origin: $BASE" -d '{...}' $BASE/api/ENDPOINT | jq .   # POST
```

### 1.5 Aturan memori dan keamanan (wajib di setiap endpoint)
STB hanya 2 GB RAM. PM2 me-restart proses di 450 MB.
- **Paginasi wajib**: `limit` default 50, batas keras 100. Tidak ada endpoint yang mengembalikan semua baris.
- Hitung di SQL (agregasi, `GROUP BY`, window), bukan di JavaScript.
- Tidak menyimpan hasil query besar di variabel global atau cache. Cache hanya untuk data kecil (kategori, kantong, pengaturan) dengan TTL 60 detik.
- Pekerjaan berat (laporan, export) lewat antrean `p-queue` concurrency 1.
- Jangan `SELECT *` pada tabel besar. Jangan N+1 query.
- Jangan mencatat password, token, isi pesan, atau data sensitif di log.
- Pengecekan cepat: `process.memoryUsage().rss` sebelum dan sesudah 200 permintaan ke endpoint baru tidak boleh naik terus.

### 1.6 Alur setiap fitur (template)
`1) Migrasi (bila ada) → 2) Service → 3) Route + Zod → 4) Uji otomatis → 5) Uji manual curl → 6) Sambungkan ke UI (hanya bila desainnya sudah ada) → 7) Cek memori → 8) Berhenti dan laporkan.`

---

## 2. Peta 11 fitur dan urutan kerja

| Urutan | Kode | Fitur | Endpoint | Migrasi | Butuh desain baru? |
|---|---|---|---|---|---|
| 1 | F6 | Kantong: Salin bulan lalu | `GET /periods/:id/allocations/previous` | tidak | tidak |
| 2 | F8 | Laporan: rentang Bulan ini/3/6 bulan/Tahun | `GET /reports/overview` | tidak | tidak |
| 3 | F1 | Dashboard: tren saldo harian + delta mingguan | `GET /reports/balance-trend`, `GET /reports/week-compare` | tidak | tidak |
| 4 | F11 | Log Aksi: tab Pemakaian AI | `GET /ai-usage` (diperluas) | tidak | **ya** (tab belum digambar) |
| 5 | F4 | Tagihan: Catat Bayar | `POST /bills/:id/pay`, `GET /bills` (diperluas) | **ya** | tidak |
| 6 | F3 | Status Bot: Ya simpan / Tolak | `POST /pending/:id/confirm`, `POST /pending/:id/reject` | tidak | tidak |
| 7 | F2 | Log Aksi: Batalkan / Pulihkan | `POST /action-log/:id/undo`, `GET /action-log` (diperluas) | **ya** | tidak |
| 8 | F5a | Pengaturan: Ganti kata sandi | `POST /auth/password` | **ya** | tidak |
| 9 | F5c | Pengaturan: Mode pairing | `GET/PUT /settings/pairing` | tidak | tidak |
| 10 | F5b | Pengaturan: Model teks dan AI | `GET/PUT /settings/ai` | tidak | tidak |
| 11 | F9 | Top bar: Cari global dan Notifikasi | `GET /search`, `GET /notifications` | tidak | **ya** (panel hasil dan notifikasi belum digambar) |
| 12 | F10 | Rail: 4 aksi cepat (Uang bulanan dkk) | `PUT /periods/:id/monthly-income` (diperluas) | tidak | **ya** (form modal belum digambar) |
| 13 | F7 | Kalender: mode Minggu dan Daftar | `GET /calendar` | tidak | **ya** (mode belum digambar) |

F5 memiliki tiga bagian (a, b, c), jadi 13 langkah untuk 11 fitur. Urutan disusun dari yang paling aman (baca saja) ke yang paling berisiko (ubah data, keamanan), lalu yang butuh desain di akhir.

### Aturan "gerbang desain"
Fitur bertanda **ya** pada kolom desain: kerjakan **backend dan pengujiannya lebih dulu**. Bagian UI **tidak boleh dibuat** sebelum pemilik menyetujui desain SVG-nya. Bila belum ada, minta pemilik memberi desain dulu, jangan merancang sendiri.

---

## 3. Keputusan yang diusulkan dokumen ini `[PERLU PERSETUJUAN]`

Pemilik boleh mengubah. Bila belum dijawab, pakai usulan ini dan **tandai di laporan**.

| Kode | Keputusan usulan |
|---|---|
| P1 | F1: delta mingguan membandingkan **Senin sampai hari ini** dengan **rentang hari yang sama minggu lalu** (bukan minggu lalu penuh) |
| P2 | F2: aksi hanya bisa dibatalkan bila **aksi terakhir** pada data itu. Bila periode sudah ditutup, hitung ulang berantai dijalankan otomatis |
| P3 | F3: setelah konfirmasi lewat dashboard, bot mengirim satu pesan singkat ke pemilik agar tidak membalas "ya" lagi |
| P4 | F5b: **Model teks tetap dari `.env` (hanya tampil)**. Mengubahnya lewat dashboard adalah opsi lanjutan (lihat 4.10) |
| P5 | F5b: kotak "Saring data sensitif" **dikunci aktif**, tidak bisa dimatikan |
| P6 | F5c: mode pairing dari dashboard **otomatis mati** setelah waktu tertentu (default 10 menit, maksimum 30) |
| P7 | F9: notifikasi bersifat **kondisi aktif** (tanpa status dibaca/belum): hilang sendiri saat kondisinya selesai |
| P8 | F10: aksi **Uang bulanan** memakai endpoint yang sudah ada, diperluas dengan `mode` dan `dry_run` |

---

## 4. Pengerjaan per fitur

### 4.1 F6: Kantong, "Salin bulan lalu" (urutan 1)

**Tujuan.** Tombol "Salin bulan lalu" mengisi form alokasi dengan pembagian periode sebelumnya. Tidak menyimpan apa pun; penyimpanan tetap lewat tombol "Simpan Alokasi" yang sudah ada.

**Kontrak API**
- `GET /api/periods/:id/allocations/previous`
- Params (Zod): `id` bilangan bulat positif.
- Respons `200`:
```json
{ "ok": true, "data": { "from_period": { "id": 10, "year": 2026, "month": 10 },
  "items": [ { "pocket_id": 1, "name": "Kebutuhan", "alloc_percent": 45, "alloc_amount": 0 } ] } }
```
- Kesalahan: `404 NOT_FOUND` (periode tidak ada), `404 NO_PREVIOUS_PERIOD` (tidak ada bulan sebelumnya).

**Perubahan database:** tidak ada.

**Langkah kerja**
1. Di `services/periods.js` tulis `getPreviousAllocations(periodId)`: cari periode `id` lalu periode bulan sebelumnya (`year`, `month` mundur satu bulan, termasuk pergantian tahun).
2. Ambil `period_pockets` periode sebelumnya digabung `pockets` (hanya `is_active = true`), kolom: `pocket_id`, `name`, `alloc_percent`, `alloc_amount`. Urut `sort_order`.
3. Kantong aktif yang tidak ada di periode sebelumnya tidak dimasukkan (UI mengisi 0).
4. Tulis route dan Zod. Tidak menulis ke database.
5. Tulis uji.

**Cek keberhasilan**
- [ ] Periode November (id=11) mengembalikan data Oktober (Kebutuhan 45, Tabungan 20, Hiburan 25, Darurat 10).
- [ ] Periode paling awal → `404 NO_PREVIOUS_PERIOD`.
- [ ] Id ngawur (`abc`) → `400`. Tanpa cookie → `401`.
- [ ] Setelah dipanggil, tabel `period_pockets` **tidak berubah** (bandingkan hitungan baris dan checksum sebelum dan sesudah).
- [ ] Kantong nonaktif tidak muncul.
- [ ] Respons di bawah 2 KB; satu query SQL.

---

### 4.2 F8: Laporan, rentang Bulan ini / 3 bulan / 6 bulan / Tahun (urutan 2)

**Tujuan.** Satu endpoint memberi seluruh data halaman Laporan untuk rentang yang dipilih, sehingga halaman hanya melakukan satu permintaan.

**Kontrak API**
- `GET /api/reports/overview?range=this_month|3m|6m|year&anchor=YYYY-MM`
- Zod: `range` enum, `anchor` regex `^\d{4}-(0[1-9]|1[0-2])$` (default: bulan berjalan).
- Respons `200`:
```json
{ "ok": true, "data": {
  "range": { "from": "2026-11-01", "to": "2026-11-22", "days": 22, "label": "November 2026" },
  "kpi": { "total_keluar": 1200000, "total_masuk": 3000000, "selisih": 1800000,
           "rata_harian": 54545, "delta_harian_pct": -19.5 },
  "by_category": [ { "category": "Hiburan", "total": 480000, "count": 7, "pct": 40, "avg": 68571 } ],
  "trend": [ { "bucket": "2026-06-01", "masuk": 3000000, "keluar": 1800000 } ] } }
```

**Aturan rentang (usulan teknis, boleh disesuaikan)**
| range | from | to | pembanding delta |
|---|---|---|---|
| `this_month` | tanggal 1 bulan `anchor` | hari ini bila bulan berjalan, selain itu akhir bulan | bulan sebelumnya dengan jumlah hari yang sama |
| `3m` | tanggal 1 (anchor − 2 bulan) | akhir bulan `anchor` (maksimal hari ini) | 3 bulan sebelumnya |
| `6m` | tanggal 1 (anchor − 5 bulan) | sama | 6 bulan sebelumnya |
| `year` | 1 Januari tahun `anchor` | 31 Desember (maksimal hari ini) | tahun sebelumnya |
Rata-rata harian = `total_keluar / days` (hari dihitung dari `from` sampai `to`). `delta_harian_pct` = perubahan rata-rata harian terhadap periode pembanding (negatif = turun = baik). Bila pembanding 0, nilainya `null`.

**Perubahan database:** tidak ada.

**Langkah kerja**
1. Di `services/reports.js` tulis `resolveRange(range, anchor, today)` (murni, tanpa database) dan uji unit lebih dulu (bulan berjalan, bulan lampau, pergantian tahun).
2. Tulis tiga query terparameter, jalankan **paralel** (`Promise.all`):
```sql
-- KPI (satu baris)
SELECT COALESCE(SUM(amount) FILTER (WHERE type='keluar'),0) AS keluar,
       COALESCE(SUM(amount) FILTER (WHERE type='masuk'),0)  AS masuk
FROM transactions WHERE deleted_at IS NULL AND tx_date BETWEEN $1 AND $2;
-- Per kategori
SELECT c.name AS category, SUM(t.amount) AS total, COUNT(*) AS count
FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
WHERE t.type='keluar' AND t.deleted_at IS NULL AND t.tx_date BETWEEN $1 AND $2
GROUP BY c.name ORDER BY total DESC;
-- Tren per bulan
SELECT date_trunc('month', tx_date)::date AS bucket,
       COALESCE(SUM(amount) FILTER (WHERE type='masuk'),0)  AS masuk,
       COALESCE(SUM(amount) FILTER (WHERE type='keluar'),0) AS keluar
FROM transactions WHERE deleted_at IS NULL AND tx_date BETWEEN $1 AND $2
GROUP BY 1 ORDER BY 1;
```
3. Hitung `pct` dan `avg` di service dari hasil kecil (maksimal sekitar 20 kategori, 12 bucket). Pembanding memakai query KPI yang sama dengan rentang pembanding.
4. Bungkus lewat antrean `p-queue` concurrency 1. Tulis route dan Zod. Tulis uji.

**Cek keberhasilan**
- [ ] `this_month` pada data contoh: `total_keluar` 1.200.000, `total_masuk` 3.000.000, `selisih` 1.800.000, `rata_harian` 54.545 (22 hari).
- [ ] **Jumlah semua `by_category.total` sama persis dengan `kpi.total_keluar`**. Jumlah `trend.keluar` juga sama.
- [ ] `6m` menghasilkan 6 bucket, `year` 12 bucket (bucket tanpa data tetap muncul dengan nilai 0, atau disepakati; catat pilihannya).
- [ ] Transaksi yang di-soft-delete **tidak** terhitung.
- [ ] `range=salah` → `400`. `anchor=2026-13` → `400`.
- [ ] Dua permintaan bersamaan tidak berjalan paralel (antrean). RSS stabil setelah 200 permintaan.

---

### 4.3 F1: Dashboard, tren saldo harian dan delta mingguan (urutan 3)

**Tujuan.** Menyediakan data untuk kartu "Tren Saldo Total" (saldo total tiap hari bulan berjalan) dan tag "turun 12,8% vs minggu lalu".

**Kontrak API**
1. `GET /api/reports/balance-trend?period=YYYY-MM` → `{ "ok": true, "data": { "points": [ { "date": "2026-11-01", "total": 3540000 }, ... ] } }`. Satu titik per hari dari tanggal 1 sampai hari ini (atau akhir bulan bila periode lampau). Maksimal 31 titik.
2. `GET /api/reports/week-compare` → `{ "ok": true, "data": { "current": 485000, "previous": 556000, "delta_pct": -12.8, "from": "2026-11-16", "to": "2026-11-22" } }`. `delta_pct` bernilai `null` bila `previous = 0`.

**Rumus (penting)**
`total uang = main_opening + SUM(rollover_in) + SUM(masuk) − SUM(keluar)`. Alokasi dan transfer bersifat netral (hanya memindahkan uang antar saldo utama dan kantong), jadi tidak memengaruhi total.

**Perubahan database:** tidak ada.

**Langkah kerja**
1. `services/reports.js` → `balanceTrend(year, month)`. Query acuan (periksa dan sesuaikan dengan nama kolom sebenarnya):
```sql
WITH p AS (
  SELECT id, main_opening, make_date(year, month, 1) AS d0,
         (make_date(year, month, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date AS d1
  FROM periods WHERE year = $1 AND month = $2),
o AS (
  SELECT p.id, p.d0, LEAST(p.d1, CURRENT_DATE) AS dend,
         p.main_opening + COALESCE((SELECT SUM(rollover_in) FROM period_pockets WHERE period_id = p.id), 0) AS opening
  FROM p),
daily AS (
  SELECT t.tx_date AS d, SUM(CASE WHEN t.type = 'masuk' THEN t.amount ELSE -t.amount END) AS net
  FROM transactions t JOIN o ON t.period_id = o.id
  WHERE t.deleted_at IS NULL GROUP BY t.tx_date)
SELECT g.d::date AS date,
       o.opening + COALESCE(SUM(daily.net) OVER (ORDER BY g.d), 0) AS total
FROM o CROSS JOIN LATERAL generate_series(o.d0, o.dend, INTERVAL '1 day') AS g(d)
LEFT JOIN daily ON daily.d = g.d::date
ORDER BY g.d;
```
2. `weekCompare(today)`: `monday = date_trunc('week', CURRENT_DATE)::date` (PostgreSQL memulai minggu hari Senin).
```sql
SELECT COALESCE(SUM(amount) FILTER (WHERE tx_date BETWEEN $1 AND CURRENT_DATE), 0) AS current,
       COALESCE(SUM(amount) FILTER (WHERE tx_date BETWEEN $1 - 7 AND CURRENT_DATE - 7), 0) AS previous
FROM transactions WHERE type='keluar' AND deleted_at IS NULL AND tx_date BETWEEN $1 - 7 AND CURRENT_DATE;
```
3. Hitung `delta_pct = ROUND((current − previous) / previous * 100, 1)`.
4. Route, Zod (`period` regex), uji.

**Cek keberhasilan**
- [ ] **Titik terakhir `balance-trend` sama dengan `saldo utama + jumlah semua saldo kantong`** dari `/api/summary` (cek konsistensi utama).
- [ ] Buat transaksi keluar Rp 10.000 hari ini: titik hari ini turun tepat 10.000. Hapus (soft delete) lagi: kembali semula.
- [ ] Transfer antar kantong **tidak** mengubah tren.
- [ ] `week-compare` pada data uji: kasus `previous = 0` mengembalikan `delta_pct: null` (tidak error pembagian nol).
- [ ] Periode lampau mengembalikan sampai tanggal terakhir bulan itu; periode tanpa data mengembalikan titik datar.
- [ ] Maksimal 31 titik; satu query tiap endpoint.

---

### 4.4 F11: Log Aksi, tab "Pemakaian AI" (urutan 4)

**Tujuan.** Menyediakan data tab "Pemakaian AI" (tabel pemakaian harian dan ringkasan). Endpoint dasar `GET /api/ai-usage?days=7` sudah ada di PRD (§13.5); dokumen ini **memperluas bentuk respons**.

**Kontrak API**
- `GET /api/ai-usage?days=7` (Zod: `days` bilangan bulat 1 sampai 30, default 7).
- Respons `200`:
```json
{ "ok": true, "data": {
  "summary": { "calls": 294, "tokens_in": 112000, "tokens_out": 40500, "errors": 2, "avg_latency_ms": 1800 },
  "daily": [ { "date": "2026-11-22", "calls": 42, "tokens_in": 15000, "tokens_out": 3420, "errors": 0, "avg_latency_ms": 1750 } ],
  "by_purpose": [ { "purpose": "intent", "calls": 180 } ],
  "recent_errors": [ { "at": "2026-11-21T10:12:00+07:00", "purpose": "chat", "error": "timeout" } ] } }
```
`recent_errors` maksimal 10 baris. Pesan error dipotong 120 karakter. **Tidak ada isi prompt atau jawaban** di respons.

**Perubahan database:** tidak ada (memakai `ai_usage_log`).

**Langkah kerja**
1. `services/aiUsage.js` → `getUsage(days)`: tiga query agregasi atas `ai_usage_log` dengan `created_at >= CURRENT_DATE - ($1 || ' days')::interval`.
```sql
SELECT created_at::date AS date, COUNT(*) AS calls, COALESCE(SUM(tokens_in),0) AS tokens_in,
       COALESCE(SUM(tokens_out),0) AS tokens_out, COUNT(*) FILTER (WHERE NOT ok) AS errors,
       ROUND(AVG(latency_ms)) AS avg_latency_ms
FROM ai_usage_log WHERE created_at >= CURRENT_DATE - ($1 || ' days')::interval
GROUP BY 1 ORDER BY 1 DESC;
```
2. Tambahkan indeks bila belum ada: `CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_log (created_at);` (di migrasi kecil bila perlu).
3. Route dan Zod. Uji.
4. **UI**: gerbang desain (bagian 2). Jangan membuat tab sebelum desainnya disetujui.

**Cek keberhasilan**
- [ ] Setelah mengirim 3 pesan ke bot, `summary.calls` bertambah 3 (atau sesuai jumlah panggilan AI).
- [ ] `days=31` → `400`; `days=7` mengembalikan maksimal 7 baris `daily`.
- [ ] Respons **tidak mengandung** teks pesan, prompt, atau kunci API (cari manual pada JSON).
- [ ] Bila tabel kosong, semua angka `0` dan array kosong (tidak error).
- [ ] Waktu respons di bawah 200 ms pada 90 hari data.

---

### 4.5 F4: Tagihan, "Catat Bayar" (urutan 5)

**Tujuan.** Tombol "Catat Bayar" membuat transaksi pengeluaran dari tagihan berulang dan menandai tagihan **Dibayar** untuk periode berjalan. Status "dibayar" **diturunkan dari data transaksi** (bukan flag manual), sehingga pembatalan (undo) otomatis mengembalikan statusnya.

**Perubahan database (migrasi)**
```sql
-- NNNN_bill_link.sql  (rollback: DROP INDEX uq_bill_period; ALTER TABLE transactions DROP COLUMN bill_id;)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS bill_id INT REFERENCES recurring_bills(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bill_period
  ON transactions (bill_id, period_id) WHERE bill_id IS NOT NULL AND deleted_at IS NULL;
```
Indeks unik ini **mencegah bayar ganda** di tingkat database, termasuk bila tombol ditekan dua kali berbarengan.

**Kontrak API**
- `POST /api/bills/:id/pay`. Body (Zod, semua opsional): `{ "amount": 200000, "date": "2026-11-20", "pocket_id": 1 }`. Bila kosong: jumlah, kategori, dan kantong dari tagihan, tanggal hari ini.
- Respons `201`: `{ "ok": true, "data": { "transaction_id": 123, "period_id": 11, "pocket_balance_after": 590000, "warning": null } }`. `warning` bernilai `"POCKET_NEGATIVE"` bila saldo kantong menjadi negatif (pembayaran **tetap berhasil**, sesuai PRD yang tidak memblokir pengeluaran).
- `GET /api/bills` diperluas: setiap item mendapat `paid_this_period` (boolean) dan `paid_transaction_id`.
- Kesalahan: `404 NOT_FOUND`, `409 ALREADY_PAID`.

**Langkah kerja**
1. Jalankan migrasi.
2. `services/bills.js` → `payBill(billId, input)` dalam **satu transaksi database**: ambil tagihan; tentukan `tx_date` dan `period_id` (buat periode bila belum ada, memakai fungsi periode yang sudah ada); sisipkan transaksi (`type='keluar'`, `source='dashboard'`, `bill_id`, `category_id`, `pocket_id`); tulis `action_log` (`entity='transaction'`, `action='create'`).
3. Tangkap pelanggaran indeks unik `uq_bill_period` dan ubah menjadi `409 ALREADY_PAID`.
4. Hitung `pocket_balance_after` dari view `v_pocket_balance`.
5. Perluas `GET /api/bills` (gabungkan `EXISTS` ke `transactions` untuk periode berjalan).
6. Job `auto_post` tagihan (PRD §15) **harus memakai fungsi `payBill` yang sama**, bukan kode terpisah.
7. Route, Zod, uji. Sambungkan tombol "Catat Bayar" di halaman Tagihan dan panel "Mendekati Jatuh Tempo".

**Cek keberhasilan**
- [ ] Bayar Wifi (Rp 300.000): transaksi baru terbentuk, saldo Kebutuhan turun 300.000, `paid_this_period` menjadi `true`.
- [ ] Bayar lagi bulan yang sama → `409 ALREADY_PAID`; tidak ada transaksi kedua (cek `SELECT count(*) FROM transactions WHERE bill_id = X AND deleted_at IS NULL` = 1).
- [ ] **Dua permintaan bersamaan** (jalankan dua `curl` berbarengan): tepat satu `201`, satu `409`.
- [ ] Soft delete transaksi itu (lewat dashboard atau `batal`): `paid_this_period` kembali `false`, tagihan bisa dibayar lagi.
- [ ] Saldo kantong tidak cukup: tetap `201` dengan `warning: "POCKET_NEGATIVE"`.
- [ ] `auto_post` memakai `payBill` (cek di kode: tidak ada `INSERT` transaksi tagihan di tempat lain).

---

### 4.6 F3: Status Bot, konfirmasi dan tolak antrean (urutan 6)

**Tujuan.** Tombol "Ya, simpan" dan "Tolak" pada antrean konfirmasi bekerja sama persis seperti membalas "ya" atau "tidak" di WhatsApp.

**Kontrak API**
- `POST /api/pending/:id/confirm`. Body (opsional): `{ "choice": 3 }` hanya untuk tipe `pilih_kategori`.
- `POST /api/pending/:id/reject`.
- Respons `200`: `{ "ok": true, "data": { "id": 7, "type": "struk", "status": "confirmed", "result": { "transaction_id": 124 } } }`.
- Kesalahan: `404 NOT_FOUND`, `409 PENDING_NOT_WAITING`, `409 PENDING_EXPIRED`, `422 UNSUPPORTED_TYPE`.

**Perubahan database:** tidak ada.

**Langkah kerja**
1. **Refactor dulu**: pastikan logika konfirmasi WhatsApp ada di satu service `services/pendingActions.js` → `confirm(id, input)` dan `reject(id)`. Handler WhatsApp memanggil fungsi yang sama. Dilarang menulis logika konfirmasi kedua untuk dashboard.
2. Di dalam `confirm`, **dalam satu transaksi database**, ambil dan kunci baris secara atomik:
```sql
UPDATE pending_actions SET status = 'confirmed'
WHERE id = $1 AND status = 'waiting' AND expires_at > now() RETURNING *;
```
Bila tidak ada baris: periksa apakah masih ada tapi `status` lain (`PENDING_NOT_WAITING`) atau kedaluwarsa (`PENDING_EXPIRED`, sekaligus set `status='expired'`).
3. Jalankan handler per tipe lewat **peta handler** (`struk`, `transaksi_besar`, `uang_bulanan`, `hapus_kantong`, `pilih_kategori`). Tipe tanpa handler → `422 UNSUPPORTED_TYPE` dan status dikembalikan `waiting` (transaksi dibatalkan).
4. Bila handler gagal, **seluruh transaksi di-rollback** sehingga antrean tetap `waiting`.
5. `[P3]` Setelah sukses, kirim satu pesan singkat ke pemilik lewat `sender` (pagar whitelist tetap berlaku): "Dikonfirmasi lewat dashboard: ...".
6. Tulis `action_log` dengan sumber `dashboard`.
7. Route, Zod, uji. Sambungkan tombol di halaman Status Bot; setelah sukses, perbarui hitungan "menunggu konfirmasi" di header.

**Cek keberhasilan**
- [ ] Antrean struk Rp 87.500: konfirmasi dari dashboard membuat transaksi (`source='struk'`), status `confirmed`.
- [ ] Tekan dua kali cepat: satu `200`, satu `409 PENDING_NOT_WAITING`; **hanya satu transaksi** terbentuk.
- [ ] Antrean yang `expires_at`-nya lewat → `409 PENDING_EXPIRED`.
- [ ] Setelah dikonfirmasi lewat dashboard, membalas "ya" di WhatsApp dijawab "tidak ada yang menunggu" dan tidak menggandakan transaksi.
- [ ] Sebaliknya: konfirmasi lewat WhatsApp lalu dashboard → `409`.
- [ ] Handler dipaksa gagal (uji): antrean tetap `waiting`, tidak ada transaksi tersisa.
- [ ] Tipe `pilih_kategori` tanpa `choice` → `400`.

---

### 4.7 F2: Log Aksi, Batalkan dan Pulihkan generik (urutan 7)

**Tujuan.** Tombol "Batalkan" dan "Pulihkan" di Log Aksi membalik aksi tercatat. Logika **dibagi** dengan perintah `batal` di WhatsApp supaya perilakunya sama.

**Prasyarat khusus:** fungsi hitung ulang berantai periode (PRD §8.4) harus sudah ada. Bila belum, **berhenti dan tanya pemilik**.

**Perubahan database (migrasi)**
```sql
-- NNNN_action_log_undo.sql  (rollback: DROP INDEX ...; ALTER TABLE action_log DROP COLUMN undo_of;)
ALTER TABLE action_log ADD COLUMN IF NOT EXISTS undo_of BIGINT REFERENCES action_log(id);
CREATE INDEX IF NOT EXISTS idx_actionlog_entity ON action_log (entity, entity_id, id DESC);
```

**Aturan inti**
- Aksi **bisa dibatalkan** bila: `undone = false` **dan** merupakan baris **terakhir** untuk pasangan `(entity, entity_id)`. Selain itu → `409 NOT_LATEST_ACTION` (atau `ALREADY_UNDONE`).
- Efek pembatalan:
| Aksi tercatat | Efek |
|---|---|
| `create` | soft delete entitas (catat baris `delete`) |
| `delete` | pulihkan (`deleted_at = NULL`, catat `restore`) |
| `restore` | soft delete lagi |
| `update` | kembalikan kolom dari `before_data` (catat `update`) |
- Entitas yang didukung (peta konstanta, bukan dari input): `transaction → transactions`, `transfer → pocket_transfers`, `event → events`, `note → notes`, `debt → debts`. Lainnya → `422 UNSUPPORTED_ENTITY`.
- **Daftar kolom yang boleh dikembalikan** per entitas ditentukan di kode (allowlist). **Dilarang** menyalin kunci JSON dari `before_data` langsung ke SQL.
- Bila entitas milik **periode tertutup** (`transaction`, `transfer`): setelah perubahan, jalankan hitung ulang berantai di transaksi database yang sama. Bila gagal → rollback dan `409 PERIOD_CLOSED` `[P2]`.

**Kontrak API**
- `POST /api/action-log/:id/undo` (tanpa body). Respons `200`: `{ "ok": true, "data": { "undone_id": 55, "new_log_id": 61, "entity": "transaction", "entity_id": 120, "effect": "soft_delete" } }`.
- `GET /api/action-log?limit=50&cursor=` diperluas: tiap baris mendapat `can_undo` (boolean) dan `undo_label` (`"Batalkan"` untuk create/update/restore, `"Pulihkan"` untuk delete).
```sql
-- can_undo (ringkas)
NOT l.undone AND NOT EXISTS (SELECT 1 FROM action_log l2 WHERE l2.entity = l.entity AND l2.entity_id = l.entity_id AND l2.id > l.id)
```

**Langkah kerja**
1. Jalankan migrasi.
2. `services/undo.js` → `undoLogEntry(logId)` dalam **satu transaksi database** dengan `SELECT ... FOR UPDATE` pada baris `action_log`. Cek aturan inti, jalankan efek lewat peta handler per entitas, tandai baris asal `undone = true`, sisipkan baris baru dengan `undo_of = logId`.
3. **Refactor**: perintah WhatsApp `batal` dan "reply + batal" memanggil `undoLogEntry` (bukan kode sendiri).
4. Perluas `GET /api/action-log` dengan `can_undo` dan paginasi (keyset pada `id`).
5. Route, Zod, uji. Sambungkan tombol di Log Aksi (hanya tampil bila `can_undo`).

**Cek keberhasilan**
- [ ] Batalkan "Kopi susu Rp 18.000" (create): transaksi ter-soft-delete, saldo kantong kembali, baris log baru muncul, baris lama `undone = true`.
- [ ] Pulihkan baris `delete` "Makan malam": transaksi kembali, saldo turun lagi.
- [ ] `update` nominal 30.000 → 25.000, lalu batalkan: nominal kembali 30.000.
- [ ] Batalkan aksi yang bukan terakhir pada entitas yang sama → `409 NOT_LATEST_ACTION`. Batalkan dua kali → `409 ALREADY_UNDONE`.
- [ ] Aksi pada periode tertutup: hasil hitung ulang benar (cek `main_opening` periode berikutnya), atau `409 PERIOD_CLOSED` bila hitung ulang gagal dan **tidak ada data berubah**.
- [ ] Entitas `pocket` → `422 UNSUPPORTED_ENTITY`.
- [ ] `batal` di WhatsApp dan tombol dashboard menghasilkan keadaan data yang sama (uji berpasangan).
- [ ] Uji keamanan: `before_data` berisi kunci tak dikenal (`"is_admin": true`, `"amount; DROP TABLE"`) → diabaikan, tidak dieksekusi.

---

### 4.8 F5a: Pengaturan, ganti kata sandi (urutan 8)

**Perubahan database (migrasi)**
```sql
-- NNNN_admin_password_changed.sql  (rollback: ALTER TABLE admin_users DROP COLUMN password_changed_at;)
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
```

**Kontrak API**
- `POST /api/auth/password`. Body (Zod): `{ "current_password": "string", "new_password": "string(min 12, maks 128)" }`. Aturan: sandi baru **tidak boleh sama** dengan sandi lama.
- Respons `200`: `{ "ok": true, "data": { "changed": true } }` dan cookie JWT **baru**.
- Kesalahan: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` (sandi lama salah), `429 RATE_LIMITED`.
- Pembatas laju: sama dengan login (5 percobaan per 15 menit).

**Langkah kerja**
1. Jalankan migrasi.
2. `services/auth.js` → `changePassword(userId, current, next)`: bandingkan sandi lama dengan bcrypt, hash sandi baru dengan **cost yang sama dengan skrip `create-admin`** (jangan lebih rendah), simpan, isi `password_changed_at = now()`.
3. Middleware auth: tolak token yang `iat` (waktu terbit)-nya **lebih lama** dari `password_changed_at` → `401`. Dengan begitu semua sesi lama berakhir.
4. Setelah sukses, terbitkan cookie JWT baru (httpOnly, SameSite=Strict, Secure di produksi).
5. **Jangan pernah** mencatat sandi di log; pastikan redaksi log mencakup field `current_password` dan `new_password`.
6. Route, Zod, pembatas laju, uji. Sambungkan tombol "Ganti Kata Sandi" (tiga field; bidang kosong setelah sukses).

**Cek keberhasilan**
- [ ] Sandi lama benar dan sandi baru valid → `200`; login dengan sandi lama gagal, sandi baru berhasil.
- [ ] Sandi lama salah → `401`. Sandi baru 8 karakter → `400`. Sandi baru sama dengan lama → `400`.
- [ ] Token (cookie) lama dari sesi lain **ditolak** setelah penggantian; sesi saat ini tetap hidup lewat cookie baru.
- [ ] Enam percobaan salah beruntun → `429`.
- [ ] Cari di log aplikasi: tidak ada sandi (jalankan `grep` pada keluaran log setelah uji).
- [ ] Respons tidak memuat hash.

---

### 4.9 F5c: Pengaturan, mode pairing (urutan 9)

**Tujuan.** Menyalakan mode pairing dari dashboard (untuk mengetahui JID nomor pemilik) dan menampilkan JID yang tertangkap, tanpa membuka terminal.

**Penting.** Saat mode pairing aktif, bot **hanya mencatat JID dan tidak membalas siapa pun, termasuk pemilik** (PRD A7). Karena itu mode ini harus **mati otomatis** `[P6]`.

**Kontrak API**
- `GET /api/settings/pairing` → `{ "ok": true, "data": { "active": true, "until": "2026-11-25T10:20:00+07:00", "jids": [ { "jid": "628xxx@s.whatsapp.net", "last_seen": "..." } ] } }`. `jids` maksimal 5 terbaru.
- `PUT /api/settings/pairing`. Body (Zod): `{ "enabled": true, "minutes": 10 }` (`minutes` 1 sampai 30, default 10). `enabled:false` mematikan segera.

**Perubahan database:** tidak ada. Memakai `settings` (kunci `pairing_until`, nilai ISO atau `null`) dan `bot_events` (tipe `pairing_jid`, `detail` = JID ternormalisasi).

**Langkah kerja**
1. `services/settings.js` → `isPairingActive()` = `PAIRING_MODE` di `.env` bernilai true **atau** `pairing_until > now()`. Cache 15 detik (kecil).
2. Ubah router bot: pemeriksaan pairing memanggil `isPairingActive()` (bukan hanya env).
3. Saat pairing aktif dan pesan masuk dari JID baru: sisipkan `bot_events` (`pairing_jid`) hanya bila JID itu belum tercatat dalam 1 jam terakhir. **Jangan menyimpan isi pesan.** Hapus baris `pairing_jid` yang lebih tua dari 1 hari lewat job `cleanup`.
4. Route `GET` dan `PUT`, Zod, uji.
5. Sambungkan toggle di Pengaturan: tampilkan peringatan "Bot berhenti membalas selama mode ini aktif" dan hitung mundur. Pengisian whitelist dari daftar `jids` memakai `PUT /api/settings` yang sudah ada (PRD §13.1).

**Cek keberhasilan**
- [ ] `PUT enabled:true, minutes:2`: kirim pesan dari nomor lain; bot **tidak membalas**; `GET` menampilkan JID itu.
- [ ] Setelah 2 menit, `active` menjadi `false` dan bot kembali membalas pemilik (tanpa restart).
- [ ] `minutes: 99` → `400`.
- [ ] `bot_events` tidak memuat isi pesan (cek `SELECT detail FROM bot_events WHERE type='pairing_jid'`: hanya JID).
- [ ] `PUT enabled:false` mematikan seketika.
- [ ] `PAIRING_MODE=true` di `.env` tetap menang (aktif walau pengaturan mati), dan UI menampilkan sumbernya.

---

### 4.10 F5b: Pengaturan, model teks dan AI (urutan 10)

**Tujuan.** Kartu "AI dan Privasi" menampilkan konfigurasi AI yang **sebenarnya**, bukan angka karangan.

**Keputusan `[P4][P5]`:** model dan nilai privasi tidak dapat diubah sembarangan lewat dashboard.

**Kontrak API**
- `GET /api/settings/ai` → `{ "ok": true, "data": { "text_model": "qwen/qwen3.6-27b", "vision_model": "qwen/qwen3.6-27b", "model_source": "env", "rpm_limit": 20, "sensitive_filter": true, "zdr_confirmed": false } }`.
- `PUT /api/settings/ai`. Body (Zod, semua opsional): `{ "rpm_limit": 5..60, "zdr_confirmed": true|false }`. Field lain **ditolak** (`400`). `text_model` dan `sensitive_filter` **tidak dapat diubah** di versi ini.

**Aturan**
- `text_model` dan `vision_model` dibaca dari `.env` (`GROQ_TEXT_MODEL`, `GROQ_VISION_MODEL`). UI menampilkannya sebagai teks baca-saja.
- `rpm_limit` disimpan di `settings` dan **langsung berlaku** pada pembatas laju Groq (tanpa restart).
- **Tag "ZDR aktif" tidak boleh ditampilkan berdasarkan dugaan.** Status Zero Data Retention tidak dapat dibaca lewat API. Tag bergantung pada `zdr_confirmed` yang dicentang pemilik setelah memeriksa console Groq (Data Controls). Bila `false`, UI menampilkan "ZDR belum dikonfirmasi".
- `sensitive_filter` selalu `true` (aturan emas PRD: data sensitif tidak dikirim ke AI).

**Perubahan database:** tidak ada (kunci `groq_rpm_limit` sudah ada di seed `settings`; tambahkan `groq_zdr_confirmed`).

**Langkah kerja**
1. `services/settings.js` → `getAiSettings()` dan `updateAiSettings(input)`.
2. Pembatas laju Groq membaca `groq_rpm_limit` dari pengaturan (cache pendek 15 detik).
3. Route, Zod (`.strict()` agar field tak dikenal ditolak), uji.
4. Sesuaikan kartu di UI: model sebagai teks (tanpa chevron), tag ZDR mengikuti `zdr_confirmed`, kotak saring data **centang dan terkunci**. Perubahan tampilan ini **harus disetujui pemilik** karena desain SVG saat ini menampilkan pilihan (chevron) dan tag "aktif".

**Opsi lanjutan `[PERLU PERSETUJUAN]`, jangan dikerjakan sebelum disetujui:** mengubah `text_model` lewat dashboard. Bila diminta: simpan di `settings.groq_text_model` (menimpa `.env`), validasi terhadap daftar model Groq (`GET /openai/v1/models`, cache 10 menit), dan lakukan satu panggilan uji sebelum menyimpan. Model berstatus Preview dapat dihentikan sewaktu-waktu.

**Cek keberhasilan**
- [ ] `GET` menampilkan model yang sama dengan `.env`.
- [ ] `PUT { "rpm_limit": 10 }` → bot membatasi 10 panggilan per menit tanpa restart (kirim 12 pesan cepat; yang ke-11 antre atau dibatasi).
- [ ] `PUT { "text_model": "x" }` → `400`. `PUT { "sensitive_filter": false }` → `400`.
- [ ] `rpm_limit: 100` → `400`.
- [ ] `zdr_confirmed` tersimpan; tag di UI mengikuti nilainya.
- [ ] Respons tidak memuat `GROQ_API_KEY`.

---

### 4.11 F9: Top bar, cari global dan notifikasi (urutan 11)

**Tujuan.** Tombol cari menemukan data lintas jenis; ikon lonceng menampilkan jumlah hal yang perlu perhatian.

**Kontrak API**
1. `GET /api/search?q=kopi&limit=5`: Zod `q` panjang 2 sampai 60, `limit` 1 sampai 10 (default 5 per jenis). Respons:
```json
{ "ok": true, "data": { "transactions": [ { "id": 1, "title": "Kopi susu", "sub": "Hiburan, 22 Nov 2026", "amount": 18000, "route": "#/transaksi" } ],
  "notes": [], "events": [], "debts": [], "bills": [], "goals": [] } }
```
2. `GET /api/notifications` (dan `?count_only=1`). Respons: `{ "ok": true, "data": { "count": 3, "items": [ { "id": "pocket_low:3", "type": "pocket_low", "severity": "warning", "title": "Kantong Hiburan menipis", "detail": "Sisa Rp 110.000", "route": "#/kantong" } ] } }`.

**Sumber notifikasi `[P7]`** (kondisi aktif, dihitung saat diminta, tanpa tabel baru):
| Tipe | Kondisi | Rute |
|---|---|---|
| `pocket_low` | sisa kantong < 20% dari dana tersedia | `#/kantong` |
| `pending` | ada `pending_actions` berstatus waiting | `#/bot` |
| `bill_due` | tagihan jatuh tempo ≤ 3 hari dan belum dibayar (memakai `paid_this_period` dari F4) | `#/tagihan` |
| `debt_due` | hutang atau piutang jatuh tempo ≤ 7 hari dan belum lunas | `#/hutang` |
| `task_due` | tugas hari ini belum selesai | `#/kalender` |
| `bot_down` | koneksi bot tidak `connected` | `#/bot` |
`count` dibatasi 99.

**Perubahan database:** tidak ada.

**Langkah kerja**
1. `services/search.js` → `search(q, limit)`: **escape** karakter `\`, `%`, `_` pada `q` sebelum dipakai di `ILIKE`. Jalankan enam query kecil paralel, masing-masing `LIMIT`. Transaksi dibatasi **12 bulan terakhir**. Bila `q` hanya angka, cocokkan juga `amount = $n`.
```sql
SELECT t.id, t.note, t.amount, t.tx_date, c.name AS category
FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
WHERE t.deleted_at IS NULL AND t.tx_date >= CURRENT_DATE - INTERVAL '12 months'
  AND (t.note ILIKE $1 ESCAPE '\' OR c.name ILIKE $1 ESCAPE '\')
ORDER BY t.tx_date DESC LIMIT $2;
```
2. `services/notifications.js` → `getNotifications()`: tiap tipe satu query ringan, `Promise.all`, gabungkan, urutkan menurut `severity`, potong 99. Tanpa cache.
3. Pembatas laju pencarian 30 permintaan per menit.
4. Route, Zod, uji.
5. **UI**: gerbang desain. Panel hasil pencarian dan panel notifikasi **belum digambar**. Setelah disetujui: debounce 250 ms, `AbortController` untuk membatalkan permintaan lama, polling `count_only` tiap 60 detik **hanya saat tab terlihat**.

**Cek keberhasilan**
- [ ] `q=kopi` menemukan transaksi "Kopi susu" dan kategori yang cocok; `q=k` → `400`.
- [ ] `q=%` dan `q=_` **tidak** mengembalikan semua data (karakter khusus ter-escape).
- [ ] `q=18000` menemukan transaksi bernilai Rp 18.000.
- [ ] Transaksi yang di-soft-delete tidak muncul. Transaksi lebih dari 12 bulan lalu tidak muncul.
- [ ] Notifikasi: pada data contoh muncul `pocket_low` (Hiburan) dan `pending` (bila ada antrean). Setelah antrean dikonfirmasi, `pending` hilang tanpa tindakan lain.
- [ ] `count_only=1` mengembalikan angka saja.
- [ ] 31 pencarian dalam semenit → `429`. Waktu respons pencarian di bawah 300 ms pada 50.000 transaksi uji.

---

### 4.12 F10: Rail, empat aksi cepat (urutan 12)

**Tujuan.** Empat tombol di rail (dan panel "+" di layar pendek) membuka form modal. Tiga aksi memakai endpoint yang sudah ada; **Uang bulanan** memakai endpoint yang diperluas.

**Gerbang desain.** Form modal belum digambar. Spesifikasi komponen modal ada di design-system (bagian 6.5), tetapi **isi form harus disetujui pemilik** sebelum UI dibuat. Backend dikerjakan lebih dulu.

| Aksi | Endpoint (sudah ada di PRD) | Isi form yang diusulkan |
|---|---|---|
| Catat transaksi | `POST /api/transactions` | Tipe (Keluar/Masuk), Jumlah, Kategori, Kantong (default dari kategori), Tanggal (default hari ini), Catatan |
| Transfer | `POST /api/transfers` | Dari, Ke (termasuk Saldo utama), Jumlah (tidak boleh melebihi saldo sumber, divalidasi server), Catatan |
| Tambah kantong | `POST /api/pockets` (+ `PUT /api/periods/:id/allocations` bila mengisi persen) | Nama (unik), Rollover (Dibawa/Dikembalikan), Alokasi persen (opsional) |
| Uang bulanan | `PUT /api/periods/:id/monthly-income` **(diperluas)** | Jumlah, Periode (default berjalan), Mode bila sudah ada: Tambah atau Ganti |

**Perluasan kontrak (satu-satunya perubahan backend)** `[P8]`
- `PUT /api/periods/:id/monthly-income`. Body (Zod): `{ "amount": 3000000, "mode": "tambah" | "ganti", "dry_run": false }`.
  - `mode` **wajib** bila periode sudah memiliki uang bulanan (aturan PRD §8.3); bila belum ada, `mode` diabaikan.
  - `dry_run: true` **tidak menulis apa pun**; mengembalikan pratinjau.
- Respons `200`:
```json
{ "ok": true, "data": { "dry_run": true, "monthly_income_after": 3000000,
  "allocations": [ { "pocket_id": 1, "name": "Kebutuhan", "alloc_amount": 1350000 } ],
  "main_balance_after": 140000, "needs_mode": false } }
```
- Kesalahan: `400` bila total persen alokasi lebih dari 100; `409` bila `mode` kosong padahal sudah ada (`code: "MODE_REQUIRED"`).

**Langkah kerja**
1. Di service uang bulanan (PRD §8.3), pisahkan **penghitungan** (murni) dari **penulisan**. `dry_run` hanya memanggil penghitungan. Alokasi dihitung `FLOOR(persen/100 x jumlah)`; sisa pembulatan tetap di saldo utama.
2. Aksi `ganti` bersifat destruktif: server menulis `action_log` dengan `before_data` agar bisa dibatalkan (F2). UI wajib memakai modal konfirmasi.
3. Route, Zod, uji.
4. Setelah desain disetujui: bangun satu komponen modal yang dipakai empat form. Setelah sukses, kirim peristiwa `data:changed` agar halaman yang terbuka memuat ulang datanya.
5. Panel "+" di layar pendek memakai komponen submenu yang sama (aturan layar pendek dicatat pemilik, lihat lampiran C).

**Cek keberhasilan**
- [ ] `dry_run` pada periode kosong: pratinjau alokasi benar (45/20/25/10 persen dari Rp 3.000.000 = 1.350.000 / 600.000 / 750.000 / 300.000) dan **tidak ada baris baru** di `transactions` maupun `period_pockets` berubah.
- [ ] Input kedua pada periode yang sama tanpa `mode` → `409 MODE_REQUIRED`. Dengan `tambah`: jumlah bertambah. Dengan `ganti`: jumlah diganti, alokasi dihitung ulang, `action_log` memuat `before_data`.
- [ ] Total persen 110 → `400`.
- [ ] Setelah `ganti`, tombol "Batalkan" di Log Aksi (F2) mengembalikan nilai lama.
- [ ] Rumus tetap benar: `saldo utama + total kantong` = total uang sebelum dan sesudah perubahan alokasi (alokasi bersifat netral).
- [ ] Tiga aksi lain berhasil memakai endpoint PRD tanpa mengubah kontraknya.

---

### 4.13 F7: Kalender, mode Minggu dan Daftar (urutan 13)

**Tujuan.** Menyediakan data untuk tiga mode tampilan kalender (Bulan, Minggu, Daftar) lewat satu endpoint gabungan.

**Gerbang desain.** Hanya mode **Bulan** yang digambar. Mode **Minggu** dan **Daftar** harus didesain dan disetujui pemilik sebelum UI-nya dibuat. Backend dikerjakan lebih dulu.

**Kontrak API**
- `GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD`
- Zod: `to >= from`, rentang maksimal **62 hari**.
- Respons `200`:
```json
{ "ok": true, "data": { "items": [
  { "kind": "event", "id": 5, "title": "Rapat dengan klien", "starts_at": "2026-11-22T14:00:00+07:00", "ends_at": "2026-11-22T15:00:00+07:00", "status": "open", "recurring": false, "virtual": false },
  { "kind": "task", "id": 6, "title": "Kirim laporan", "starts_at": "2026-11-22T17:00:00+07:00", "status": "open", "recurring": false, "virtual": false },
  { "kind": "note", "id": 9, "title": "Beli galon", "date": "2026-11-22" } ] } }
```
Urut menurut waktu. **Maksimal 500 item**; bila lebih, `truncated: true`.

**Perubahan database:** tidak ada.

**Langkah kerja**
1. `services/calendar.js` → `getCalendar(from, to)`: ambil `events` dan `notes` pada rentang (hanya `deleted_at IS NULL`), dua query paralel.
2. **Pengulangan** (`recurrence`: `daily`, `weekly:MON`, `monthly:15`): untuk rentang yang diminta, buat kemunculan **virtual** (`virtual: true`) dari aturan, **tanpa menulis ke database**. Jangan menggandakan kemunculan yang sudah ada sebagai baris nyata (cek pasangan judul dan `starts_at`). Fungsi pembuat kemunculan harus murni dan diuji sendiri.
3. Batasi 500 item dan tandai `truncated`.
4. Route, Zod, uji.
5. Setelah desain Minggu dan Daftar disetujui: mode Bulan memakai `from/to` satu bulan, Minggu satu pekan (Senin sampai Minggu), Daftar 30 hari ke depan. Satu permintaan per perpindahan tampilan; batalkan permintaan lama dengan `AbortController`.

**Cek keberhasilan**
- [ ] Rentang 1 sampai 30 November memuat event, tugas, dan catatan data contoh, terurut menurut waktu.
- [ ] Event berulang "Olahraga" tiap Minggu muncul pada 1, 8, 15, 22, 29 November sebagai kemunculan virtual; **tidak ada baris baru** di `events` setelah memanggil endpoint.
- [ ] Bila kemunculan 22 November sudah ada sebagai baris nyata, tidak muncul dua kali.
- [ ] Rentang 90 hari → `400`. `to` sebelum `from` → `400`.
- [ ] Item yang di-soft-delete tidak muncul.
- [ ] Fungsi pembuat kemunculan lolos uji untuk pergantian bulan, `monthly:31` pada bulan 30 hari (aturan: pakai hari terakhir bulan), dan tahun kabisat.

---

## 5. Uji akhir lintas fitur

Jalankan setelah semua fitur yang diminta selesai.
- [ ] Semua uji otomatis lulus: `npx vitest run`.
- [ ] Skenario berantai: bayar tagihan (F4) → batalkan lewat Log Aksi (F2) → status tagihan kembali "belum dibayar" (F4) → notifikasi `bill_due` muncul lagi (F9).
- [ ] Skenario berantai: bot membuat antrean struk → dashboard menampilkan notifikasi `pending` (F9) → konfirmasi dari dashboard (F3) → transaksi muncul di tren saldo (F1) dan laporan (F8) → log aksi mencatatnya (F2).
- [ ] Konsistensi angka: total uang di `/api/summary`, titik terakhir F1, dan hasil query `v_*` identik.
- [ ] Semua endpoint baru: tanpa cookie → `401`; input buruk → `400` dengan `VALIDATION_ERROR`.
- [ ] Memori: RSS proses Node setelah 200 permintaan ke tiap endpoint baru tidak naik terus; `pm2 monit` di bawah 300 MB saat idle.
- [ ] Log aplikasi tidak memuat sandi, token, isi pesan, atau kunci API.

---

## Lampiran

### A. Daftar endpoint baru atau diperluas
| Endpoint | Fitur |
|---|---|
| `GET /api/periods/:id/allocations/previous` | F6 |
| `GET /api/reports/overview` | F8 |
| `GET /api/reports/balance-trend`, `GET /api/reports/week-compare` | F1 |
| `GET /api/ai-usage` (diperluas) | F11 |
| `POST /api/bills/:id/pay`, `GET /api/bills` (diperluas) | F4 |
| `POST /api/pending/:id/confirm`, `POST /api/pending/:id/reject` | F3 |
| `POST /api/action-log/:id/undo`, `GET /api/action-log` (diperluas) | F2 |
| `POST /api/auth/password` | F5a |
| `GET/PUT /api/settings/pairing` | F5c |
| `GET/PUT /api/settings/ai` | F5b |
| `GET /api/search`, `GET /api/notifications` | F9 |
| `PUT /api/periods/:id/monthly-income` (diperluas) | F10 |
| `GET /api/calendar` | F7 |

### B. Daftar migrasi baru
| Migrasi | Fitur | Isi |
|---|---|---|
| `NNNN_bill_link.sql` | F4 | `transactions.bill_id` + indeks unik `uq_bill_period` |
| `NNNN_action_log_undo.sql` | F2 | `action_log.undo_of` + indeks `idx_actionlog_entity` |
| `NNNN_admin_password_changed.sql` | F5a | `admin_users.password_changed_at` |
| (opsional) `NNNN_ai_usage_index.sql` | F11 | indeks `idx_ai_usage_created` |

### C. Keputusan pemilik terbaru yang dicatat (belum masuk dokumen desain)
1. **Layar pendek, tiga tingkat.** Tinggi layar ≥ 820 px: rail seperti gambar. 676 sampai 819 px: grup aksi cepat diringkas jadi satu tombol "+" yang membuka panel 4 aksi. 584 sampai 675 px: rail dimulai lebih ke atas (y=104). Di bawah 584 px: grup indikator (5 ikon) disembunyikan; tersisa tombol "+", Pengaturan, dan Keluar. Dokumen desain akan direvisi atas permintaan pemilik; **untuk sementara ikuti aturan ini** saat membuat panel aksi (F10).
2. **Pustaka disalin ke `public/vendor/`** (Lenis, AutoAnimate, Chart.js), bukan CDN. Dengan begitu CSP dapat memakai `script-src 'self'` untuk pustaka tersebut. Berlaku saat bagian UI fitur-fitur di atas dibangun.

### D. Hal yang tidak termasuk dokumen ini
Revisi `design-system.md` dan `rules.md`, desain SVG baru (panel pencarian, panel notifikasi, form modal aksi cepat, mode Minggu/Daftar, tab Pemakaian AI), versi HP, dan penanganan layar di bawah 584 px selain yang tercantum di Lampiran C.
