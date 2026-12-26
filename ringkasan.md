# Ringkasan Status Terakhir Proyek AsPri (Asisten Pribadi)

**Tanggal pembaruan:** 26 Desember 2026  
**Commit dasar:** `1be2320` (*fiks backend*) + seluruh implementasi backend & migrasi dari `fitur.md`

---

## 1. Gambaran Umum Posisi Saat Ini

Secara keseluruhan, **seluruh lapisan backend, bot WhatsApp, cron job, skema database (migrasi `0001`–`0010`), skrip backup/restore, runbook operasional, serta seluruh 11 fitur tambahan (`fitur.md`) telah selesai dibangun dan terverifikasi**.

Yang **belum dikerjakan** saat ini tinggal dua area besar:
1. **Lapisan Desain / UI Frontend** (`asisten/public/js/pages/*.js`, desain SVG baru di `asisten/docs/ui-ux/`, dan pustaka lokal `public/vendor/`).
2. **Deployment ke Server Target (STB Armbian + aaPanel + Cloudflare Tunnel/Access)** sesuai tahap operasional.

---

## 2. Status Berdasarkan Fase & Dokumen Pengerjaan

### A. Fondasi hingga Hardening (Fase 1 – Fase 7)
- **Fase 1 – 4 (Bot, Keuangan Inti, AI Agent, Agenda & Catatan):** ✅ Selesai (Baileys WA bot + Pairing Code/QR, whitelist pagar ganda, filter sensitif, validasi Zod tool allow-list, periode, kantong, transfer, rollover + `recomputePeriod`, undo, agenda, pengingat, catatan FTS, cron briefing/cleanup).
- **Fase 5 – 6 (API Dashboard & Fitur Lanjutan):** ✅ Backend & Database selesai (`admin_users` auth JWT + Cloudflare Access hook, foto struk Vision, hutang/piutang, tagihan berulang, target tabungan, laporan & ekspor CSV UTF-8 BOM). *Catatan: file modul halaman SPA di `asisten/public/js/pages/` saat ini kosong sejak commit `f1521bc`.*
- **Fase 7 (Hardening & Kesiapan Operasional):** ✅ Selesai & Teruji
  - Skrip backup & restore teruji: `asisten/scripts/backup.sh`, `asisten/scripts/restore.sh`, `asisten/scripts/verify-restore.sh`, `asisten/scripts/verify-restore.sql`.
  - Keamanan kode & privasi: `npm audit --omit=dev` (0 kerentanan), tidak ada `.env` atau `auth_info` terlacak di Git, filter sensitif, anti-injeksi prompt, Helmet + CSP + CSRF Origin check, dan Pino log tanpa isi pesan.
  - Ketahanan & performa: pool DB maks 5, indeks DB terpasang, antrean serial `p-queue` concurrency 1, independensi zona waktu `Asia/Jakarta`, serta diuji batas memori `--max-old-space-size=384`.
  - Dokumentasi operasional (`runbook.md` di `docs/runbook.md` & `asisten/docs/runbook.md`) telah disesuaikan dengan **aaPanel di STB**, koneksi **Pairing Code 8 digit**, dan penjelasan **Free Tier Groq**.

---

### B. 11 Fitur Tambahan (`fitur.md` — 13 Urutan Kerja + Uji Lintas Fitur §5)

Seluruh backend, migrasi SQL, validasi Zod, refactoring lintas kanal (Bot ↔ Dashboard ↔ Cron), serta uji otomatis telah **selesai 100%** (bagian UI ditunda sesuai Gerbang Desain & status folder `pages/`):

| Urutan | Kode | Fitur | Endpoint / Perubahan | Status Backend & Uji | Status UI |
|---|---|---|---|---|---|
| 1 | **F6** | Kantong: Salin bulan lalu | `GET /api/periods/:id/allocations/previous` | ✅ Selesai (8/8 tes) | ⏳ Menunggu file halaman UI |
| 2 | **F8** | Laporan: Rentang Bulan ini / 3m / 6m / Tahun | `GET /api/reports/overview` (antrean serial, zero-filled bucket) | ✅ Selesai (6/6 tes) | ⏳ Menunggu file halaman UI |
| 3 | **F1** | Dashboard: Tren saldo harian & delta mingguan | `GET /api/reports/balance-trend`, `GET /api/reports/week-compare` | ✅ Selesai (5/5 tes) | ⏳ Menunggu file halaman UI |
| 4 | **F11** | Log Aksi: Tab Pemakaian AI | Migrasi `0007`, `GET /api/ai-usage` (`summary`, `daily`, `by_purpose`, `recent_errors`) | ✅ Selesai (4/4 tes) | 🔒 Gerbang Desain (SVG belum ada) |
| 5 | **F4** | Tagihan: Catat Bayar | Migrasi `0008` (`bill_id`, `uq_bill_period`), `POST /api/bills/:id/pay`, refactor `auto_post` cron | ✅ Selesai (4/4 tes) | ⏳ Menunggu file halaman UI |
| 6 | **F3** | Status Bot: Konfirmasi / Tolak Antrean | `POST /api/pending/:id/confirm` & `reject`, service tunggal bersama WA router + notif WA | ✅ Selesai (6/6 tes) | ⏳ Menunggu file halaman UI |
| 7 | **F2** | Log Aksi: Batalkan & Pulihkan Generik | Migrasi `0009` (`undo_of`), `POST /api/action-log/:id/undo`, keyset cursor & `can_undo`, refactor `batal` WA | ✅ Selesai (7/7 tes) | ⏳ Menunggu file halaman UI |
| 8 | **F5a** | Pengaturan: Ganti Kata Sandi | Migrasi `0010` (`password_changed_at`), `POST /api/auth/password`, invalidasi JWT lama, redaksi log Pino | ✅ Selesai (4/4 tes) | ⏳ Menunggu file halaman UI |
| 9 | **F5c** | Pengaturan: Mode Pairing Dashboard | `GET/PUT /api/settings/pairing`, auto-off, rekam `pairing_jid` di router, cleanup >1 hari di cron | ✅ Selesai (4/4 tes) | ⏳ Menunggu file halaman UI |
| 10 | **F5b** | Pengaturan: Model Teks dan AI | `GET/PUT /api/settings/ai`, baca model `.env`, kunci `sensitive_filter`, `rpm_limit` dinamis di Groq | ✅ Selesai (3/3 tes) | 🔒 Gerbang Desain / persetujuan kartu AI |
| 11 | **F9** | Top Bar: Cari Global & Notifikasi | `GET /api/search` (6 entitas, escape `ILIKE`, 30/menit), `GET /api/notifications` (`count_only=1`, 6 kondisi aktif) | ✅ Selesai (5/5 tes) | 🔒 Gerbang Desain (SVG belum ada) |
| 12 | **F10** | Rail: 4 Aksi Cepat (Uang Bulanan) | `PUT /api/periods/:id/monthly-income` (`dry_run`, `mode`, `409 MODE_REQUIRED`, undo mode `ganti`) | ✅ Selesai (3/3 tes) | 🔒 Gerbang Desain (SVG modal belum ada) |
| 13 | **F7** | Kalender: Mode Minggu & Daftar | `GET /api/calendar` (event, task, notes, ekspansi virtual recurrence & deduplikasi) | ✅ Selesai (3/3 tes) | 🔒 Gerbang Desain (SVG mode Minggu/Daftar) |
| §5 | **Lintas** | Uji Akhir Lintas Fitur | Alur berantai `F4→F2→F9`, `F3→F1→F8→F2`, konsistensi view DB vs API, auth guard `401` | ✅ Selesai (3/3 tes) | — |

**Keputusan usulan `P1`–`P8` yang telah diterapkan (disetujui pemilik):**
- **P1**: Delta mingguan membandingkan Senin–hari ini vs rentang hari sama minggu lalu.
- **P2**: Undo hanya berlaku untuk aksi terakhir per `(entity, entity_id)`, dan periode tertutup otomatis di-`recomputePeriod` dalam 1 transaksi DB (`409 PERIOD_CLOSED` bila gagal).
- **P3**: Konfirmasi pending dari dashboard mengirim 1 pesan WA singkat ke pemilik.
- **P4 & P5**: Model AI dibaca dari `.env` (read-only) dan *filter data sensitif* dikunci selalu aktif.
- **P6**: Mode pairing dari dashboard otomatis mati setelah durasi tertentu (default 10 menit, maks 30 menit).
- **P7**: Notifikasi bersifat kondisi aktif real-time tanpa tabel status baca.
- **P8**: Uang bulanan memperluas `PUT /api/periods/:id/monthly-income` dengan `mode` dan `dry_run`.

---

## 3. Status Database & Migrasi

Total **10 migrasi SQL** di `asisten/src/db/migrations/` sudah dieksekusi dan tercatat di tabel `schema_migrations`:
1. `0001_fondasi.sql` — `settings`, `processed_messages`, `chat_history`, `ai_usage_log`, `bot_events`
2. `0002_keuangan.sql` — `periods`, `pockets`, `period_pockets`, `categories`, `category_rules`, `receipts`, `savings_goals`, `transactions`, `pocket_transfers`, `pending_actions`, `action_log`, `v_pocket_balance`, `v_main_balance`
3. `0003_agenda.sql` — `events`, `reminders`, `notes` (+ indeks FTS GIN)
4. `0004_admin.sql` — `admin_users`
5. `0005_debts.sql` — `debts`
6. `0006_recurring_bills.sql` — `recurring_bills`
7. `0007_ai_usage_index.sql` — indeks `idx_ai_usage_created` (F11)
8. `0008_bill_link.sql` — kolom `transactions.bill_id` + indeks unik `uq_bill_period` (F4)
9. `0009_action_log_undo.sql` — kolom `action_log.undo_of` + indeks `idx_actionlog_entity` (F2)
10. `0010_admin_password_changed.sql` — kolom `admin_users.password_changed_at` (F5a)

*Catatan bug lama yang ikut diperbaiki:* penghapusan import `formatWibDate` tak terpakai di `asisten/src/api/routes/reports.js` yang sebelumnya menyebabkan error `SyntaxError` saat boot Express.

---

## 4. Ringkasan Hasil Uji Terakhir

1. **Suite Uji Fitur Baru (`fitur.md`):**  
   `14` berkas uji (`f6`, `f8`, `f1`, `f11`, `f4`, `f3`, `f2`, `f5a`, `f5c`, `f5b`, `f9`, `f10`, `f7`, `fiturCrossFeature`) → **65 / 65 tes lolos** (`0` gagal).
2. **Suite Uji Regresi Backend Lama:**  
   `21` berkas uji backend (`rupiah`, `recurrence`, `financeServices`, `rollover`, `categories`, `undoAndPending`, `lowBalanceAlert`, `agendaMigration`, `agendaService`, `agendaJobs`, `dashboardAuth`, `cloudflareAccess`, `dashboardFinanceAPI`, `dashboardAgendaAPI`, `bills`, `debts`, `goals`, `receipts`, `backupRestore`, `securityHardening`, `resiliencePerf`) → **193 / 193 tes lolos** (`0` gagal).
   - *Catatan cakupan:* uji file halaman SPA (`dashboardFrontend.test.js`, uji `#7` di `reportsCharts.test.js`, uji `#5` di `searchAndPages.test.js`) serta uji live eksternal Groq (`aiContract.test.js`, `e2ePipeline.test.js`) tidak ikut dijalankan dalam batch ini karena halaman SPA masih kosong & uji live Groq bergantung kuota eksternal.
3. **Uji `curl` Manual & Memori:**  
   10 endpoint GET baru diuji dengan cookie login → seluruhnya **HTTP 200** (dan **HTTP 401** tanpa cookie); konsumsi RSS proses Node tercatat **160.14 MB** (stabil jauh di bawah batas 450 MB PM2).

---

## 5. Checklist Lengkap Menuju "Bersih & Berjalan Penuh"

Berikut seluruh pekerjaan yang **belum dilakukan**, disusun urut dari penyempurnaan di laptop hingga aplikasi bersih di Git dan berjalan 24/7 di STB:

### Tahap A — Penyelesaian UI & Desain Dashboard (Di Laptop)
1. **Memulihkan / membangun ulang modul halaman SPA dasar** di `asisten/public/js/pages/` (saat ini folder kosong sejak commit `f1521bc` — terdiri dari `login.js`, `beranda.js`, `transaksi.js`, `kantong.js`, `target.js`, `tagihan.js`, `hutang.js`, `kalender.js`, `catatan.js`, `kategori.js`, `laporan.js`, `bot.js`, `log.js`, `pengaturan.js`).
2. **Menyediakan & menyetujui desain SVG baru (*Gerbang Desain*)** di `asisten/docs/ui-ux/` sebelum kode UI fitur baru dibuat:
   - Tab **Pemakaian AI** pada halaman Log (**F11**)
   - Panel hasil **Cari Global** dan panel **Notifikasi** di top bar (**F9**)
   - 4 **form modal Aksi Cepat** (Catat transaksi, Transfer, Tambah kantong, Uang bulanan) beserta aturan rail 3 tingkat layar pendek (**F10**, Lampiran C `fitur.md`)
   - Mode tampilan **Minggu** dan **Daftar** pada halaman Kalender (**F7**)
   - Persetujuan perubahan kartu **AI dan Privasi** (model teks read-only tanpa dropdown, kotak saring data terkunci aktif, status ZDR mengikuti `zdr_confirmed`) (**F5b**)
3. **Menyambungkan seluruh endpoint baru `fitur.md` ke komponen & halaman UI:**
   - **F6**: Tombol *"Salin bulan lalu"* di `kantong.js` → `GET /api/periods/:id/allocations/previous`
   - **F8**: Selector rentang `Bulan ini / 3m / 6m / Tahun` di `laporan.js` → `GET /api/reports/overview`
   - **F1**: Grafik tren saldo harian & badge delta mingguan di `beranda.js` → `GET /api/reports/balance-trend` & `week-compare`
   - **F11**: Tab Pemakaian AI di `log.js` → `GET /api/ai-usage`
   - **F4**: Tombol *"Catat Bayar"* & badge lunas di `tagihan.js` (+ panel Jatuh Tempo) → `POST /api/bills/:id/pay`
   - **F3**: Tombol *"Ya, simpan"* & *"Tolak"* + refresh counter header di `bot.js` → `POST /api/pending/:id/confirm` & `reject`
   - **F2**: Tombol *"Batalkan"* / *"Pulihkan"* (tampil hanya saat `can_undo: true`) & keyset cursor di `log.js` → `POST /api/action-log/:id/undo`
   - **F5a, F5c, F5b**: Form *"Ganti Kata Sandi"*, toggle *"Mode Pairing"* (countdown + daftar JID terdeteksi), & pengaturan *"AI dan Privasi"* di `pengaturan.js`
   - **F9**: Debounce search bar (250 ms, `AbortController`) & polling lonceng notifikasi (`count_only=1` tiap 60 detik hanya saat tab terlihat)
   - **F10 & F7**: Komponen modal aksi cepat (`data:changed` event) dan switch mode Bulan/Minggu/Daftar kalender
4. **Pustaka Lokal & Pengetatan CSP** *(Lampiran C `fitur.md`)*:
   - Salin `Chart.js`, `Lenis`, dan `AutoAnimate` ke `asisten/public/vendor/`.
   - Ubah `asisten/public/index.html` memakai aset lokal tersebut dan perketat header `scriptSrc` Helmet di `asisten/src/api/server.js` menjadi `'self'` (tanpa CDN eksternal).

### Tahap B — Pembersihan Uji, Kode & Git (Di Laptop)
5. **Menjalankan seluruh uji yang belum sempat lolos / dilewati:**
   - Jalankan kembali `dashboardFrontend.test.js`, `reportsCharts.test.js`, dan `searchAndPages.test.js` setelah UI selesai → pastikan 100% lolos (termasuk memastikan tidak ada sisa error di `searchAndPages.test.js` dan halaman `.js` ter-serve `200`).
   - Jalankan uji kontrak AI live ke Groq (`npx vitest run tests/aiContract.test.js tests/e2ePipeline.test.js`) saat kuota RPM Groq longgar.
   - Uji `npm test` penuh (seluruh suite `tests/*.test.js` lulus 0 gagal).
6. **Membersihkan data uji & menjaga kebersihan Git:**
   - Bersihkan sisa file backup percobaan / data uji di database lokal atau buat fresh database migrasi bersih sebelum snapshot produksi.
   - Periksa kembali rahasia & file sensitif: pastikan `git ls-files | grep -E "(\.env$|auth_info|receipts|backups)"` **kosong** dan `npm audit --omit=dev` **0 kerentanan**.
   - **Commit seluruh perubahan yang masih tertunda** (`22` file termodifikasi & `29` file baru di `git status`) ke repository Git agar riwayat versi bersih sebelum pindah ke STB.

### Tahap C — Penyiapan Lingkungan & Akun Produksi (Di STB + aaPanel)
7. **Menyiapkan STB Armbian + aaPanel** sesuai [docs/runbook.md](file:///home/aku/Documents/PROJEK/GITHUB/AsPri-Asisten%20Pribadi/docs/runbook.md):
   - Pasang **Nginx** (aaPanel App Store), **Node.js v20 LTS**, **PostgreSQL 16** (tuning ringan STB), dan **PM2** (`npm install -g pm2`).
   - Konfigurasikan PostgreSQL dengan zona waktu `Asia/Jakarta` dan salin kode + `npm ci --omit=dev` ke `/www/wwwroot/asisten/asisten`.
8. **Melengkapi `.env` Produksi & Akun Admin Nyata:**
   - Set `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=3000`, `TZ=Asia/Jakarta`, `DATABASE_URL` produksi, `JWT_SECRET` acak panjang baru, `GROQ_API_KEY`, `GROQ_TEXT_MODEL`, `GROQ_VISION_MODEL`, `BACKUP_DIR`, serta opsional `RCLONE_REMOTE` (untuk salinan cloud backup).
   - Untuk koneksi WA bebas error kamera: isi `BOT_PHONE_NUMBER=628xxxxxxxxxx` (Pairing Code 8 digit), lalu setelah `WHITELIST_JID` terisi pastikan `PAIRING_MODE=false`.
   - Aktifkan flag produksi keamanan HTTPS: `COOKIE_SECURE=true` dan isi `CF_ACCESS_ENABLED=true`, `CF_ACCESS_TEAM_DOMAIN`, serta `CF_ACCESS_AUD`.
   - Jalankan `npm run migrate` dan buat akun admin login sungguhan via `node scripts/create-admin.js` (lalu hapus akun uji jika memindahkan DB dari laptop).
9. **Verifikasi Privasi & Konsol Groq:**
   - Login ke console Groq, aktifkan **Zero Data Retention (ZDR)** pada Organization Settings > Data & Privacy, lalu centang konfirmasi ZDR di pengaturan **F5b** dashboard agar status tidak lagi *"ZDR belum dikonfirmasi"*.

### Tahap D — Reverse Proxy, Cloudflare, Proses 24/7 & Uji Operasi Nyata
10. **Memasang Reverse Proxy Nginx (aaPanel) & Cloudflare:**
    - Tambahkan konfigurasi Reverse Proxy di aaPanel (`http://127.0.0.1:3000`) + blokir akses langsung ke port `3000` dari luar melalui firewall (UFW).
    - Pasang **Cloudflare Tunnel (`cloudflared`)** sebagai service systemd mengarah ke Nginx lokal, lalu lindungi domain dashboard dengan **Cloudflare Access** (policy *Allow* hanya email Anda + OTP) dan aktifkan **Always Use HTTPS**.
11. **Menjalankan Layanan 24/7 & Backup Terjadwal:**
    - Jalankan bot + API + cron melalui PM2: `pm2 start ecosystem.config.cjs`, lalu `pm2 save` dan `pm2 startup` agar otomatis hidup saat STB mati lampu / reboot.
    - Pasang `pm2-logrotate` (maks 10MB, simpan 7 file) agar disk HDD/eMMC STB tidak penuh oleh log.
    - Tambahkan jadwal **Cron di aaPanel** setiap hari pukul `02:00` untuk menjalankan `bash scripts/backup.sh` (+ `rclone` bila diisi).
12. **Uji Penerimaan Akhir di STB Nyata** *(Fase 8 / Produksi)*:
    - Uji tautkan WhatsApp via Pairing Code 8 digit (atau restore `data/auth_info/`), kirim `ping` → dibalas `pong`, catat transaksi + foto struk dari WA, dan cek di web dashboard via domain Cloudflare.
    - Uji ketahanan nyata di STB: pantau RAM via `pm2 monit` (< 300 MB idle, < 450 MB restart limit), uji reboot STB (bot menyambung otomatis tanpa tautkan ulang), dan uji `restore.sh` + `verify-restore.sh` dari hasil backup STB.
