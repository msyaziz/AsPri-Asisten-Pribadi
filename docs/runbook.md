# Runbook Operasional — AsPri (Asisten Pribadi)

Dokumen ini berisi panduan prosedur standar operasional (SOP) untuk pemeliharaan, penanganan kendala (*troubleshooting*), pencadangan, pemulihan, dan migrasi server asisten pribadi **AsPri** pada lingkungan STB yang dikelola dengan **aaPanel**.

---

## 1. Arsitektur Lingkungan aaPanel di STB

Di STB (Armbian), manajemen layanan dipermudah melalui antarmuka **aaPanel**:
- **Nginx (aaPanel)**: Berfungsi sebagai *reverse proxy* dari port `80`/`443` lokal ke Node.js di port `127.0.0.1:3000`.
- **Node.js Project Manager (aaPanel)** atau **PM2 CLI**: Mengelola satu proses Node.js aplikasi `asisten` (`src/index.js`).
- **PostgreSQL**: Berjalan sebagai service Linux atau container Docker di `127.0.0.1:5432`.
- **Path Standar aaPanel**: `/www/wwwroot/asisten/asisten` (proyek Node) dan `/www/wwwroot/asisten/data` (penyimpanan data).

### Konfigurasi Reverse Proxy Nginx di aaPanel
Pada menu **Website** > Pilih Domain > **Reverse Proxy** > **Add Reverse Proxy**:
```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection 'upgrade';
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 10m;
}
```

---

## 2. Monitoring & Perintah Dasar

Aplikasi dikelola menggunakan **PM2** (bisa lewat Terminal aaPanel atau SSH).

### Perintah Rutin PM2
```bash
# Cek status proses, PID, uptime, dan penggunaan memori (RSS)
pm2 status

# Pantau resource secara real-time
pm2 monit

# Lihat log aplikasi (50 baris terakhir)
pm2 logs asisten --lines 50

# Restart aplikasi
pm2 restart asisten

# Reload zero-downtime aplikasi (bila ada pembaruan .env atau config)
pm2 reload asisten

# Hentikan aplikasi
pm2 stop asisten
```

### Cek Kesehatan Sistem (Healthcheck)
```bash
curl -s http://127.0.0.1:3000/api/health | jq .
```
Respons sehat:
```json
{
  "ok": true,
  "service": "asisten-api",
  "db": true,
  "bot": {
    "status": "connected",
    "uptimeSeconds": 1420
  },
  "timestamp": "2026-11-22T10:15:00+07:00"
}
```

---

## 3. Penautan WhatsApp via Pairing Code (Tanpa Scan Kamera)

Untuk menghindari kendala kamera buram atau error timeout saat scan QR, AsPri dikonfigurasi menggunakan **Pairing Code 8 Digit** langsung ke WhatsApp HP bot.

### Kapan Dibutuhkan?
- Penautan awal bot ke nomor WhatsApp cadangan.
- Sesi WhatsApp terputus atau kedaluwarsa (`401 DisconnectReason.loggedOut`).
- Ingin memindahkan bot ke nomor WhatsApp lain.

### Prosedur Tautkan via Kode (Pairing Code):
1. **Pastikan konfigurasi nomor bot di `.env`**:
   Buka file `.env` (bisa lewat menu **Files** di aaPanel atau terminal):
   ```env
   BOT_PHONE_NUMBER=628xxxxxxxxxx
   ```
   > Format nomor memakai kode negara tanpa tanda `+` (contoh: `628123456789`).
2. **Bersihkan folder kredensial lama** (jika ingin tautkan ulang dari awal):
   ```bash
   cd /www/wwwroot/asisten/asisten
   pm2 stop asisten
   rm -rf data/auth_info/*
   pm2 start asisten
   ```
3. **Lihat Kode 8 Digit di Log**:
   Buka log melalui terminal atau menu log PM2 di aaPanel:
   ```bash
   pm2 logs asisten --lines 30
   ```
   Akan muncul tampilan kode:
   ```text
   ======================================================
   📱 KODE TAUTKAN WHATSAPP (8 DIGIT):

              👉  ABC1-23XY  👈

   Cara masukkan di HP nomor cadangan:
   1. Buka WhatsApp > Perangkat Tertaut > Tautkan Perangkat
   2. Di bagian bawah layar scan kamera, klik:
      "Tautkan dengan nomor telepon saja" (Link with phone number)
   3. Masukkan kode: ABC1-23XY
   ======================================================
   ```
4. **Masukkan Kode di WhatsApp HP Bot**:
   - Buka WhatsApp di HP nomor bot cadangan.
   - Pilih menu **Titik Tiga (Kanan Atas)** > **Perangkat Tertaut (Linked Devices)**.
   - Klik **Tautkan Perangkat (Link a device)**.
   - Pada layar pemindai QR kamera, klik teks di bagian bawah: **"Tautkan dengan nomor telepon saja"** (*Link with phone number instead*).
   - Masukkan 8 karakter kode yang tampil di log tadi.
5. **Verifikasi**:
   Dalam beberapa detik, log PM2 akan menampilkan:
   `WhatsApp terhubung!`
   Sesi kredensial tersimpan permanen di `data/auth_info/`.

---

## 4. Ganti Model AI Groq

### Kapan Dibutuhkan?
- Ingin meng-upgrade model kecerdasan buatan ke varian terbaru (misal: `llama-3.3-70b-versatile` atau `llama-3.1-8b-instant`).
- Model lama mengalami depresiasi (*deprecated*) oleh Groq.
- Ingin beralih model untuk optimasi kecepatan atau penyesuaian *rate-limit* (RPM/TPM).

### Prosedur Penggantian Model:
1. **Ubah variabel lingkungan di `.env`**:
   Buka menu **Files** di aaPanel atau terminal:
   ```bash
   nano /www/wwwroot/asisten/asisten/.env
   ```
   Perbarui baris:
   ```env
   GROQ_TEXT_MODEL=llama-3.3-70b-versatile
   GROQ_VISION_MODEL=llama-3.2-11b-vision-preview
   ```
2. **Reload aplikasi**:
   ```bash
   pm2 reload asisten
   ```
3. **Verifikasi**:
   Kirim pesan uji coba ke bot WhatsApp: *"halo asisten"* atau *"catat makan siang 25rb"*. Pastikan pesan dipahami dan dibalas sesuai persona.

---

## 5. Prosedur Backup & Restore

### A. Konfigurasi Cron Backup Otomatis di aaPanel
Di aaPanel, buka menu **Cron**:
- **Type**: Shell Script
- **Name**: Backup AsPri Harian
- **Period**: Setiap hari pukul `02:00`
- **Script content**:
  ```bash
  cd /www/wwwroot/asisten/asisten && bash scripts/backup.sh >> /www/wwwroot/asisten/asisten/logs/backup.log 2>&1
  ```

Skrip `scripts/backup.sh` mencadangkan:
1. Dump binary PostgreSQL (`pg_dump -Fc`)
2. Arsip sesi Baileys WhatsApp (`data/auth_info`)
3. Arsip foto struk belanja (`data/receipts`)
4. Berkas metadata JSON

- Berkas disimpan di `data/backups/daily/asisten_backup_YYYY-MM-DD_HHMMSS.tar.gz`.
- Rotasi otomatis: menyimpan 7 harian dan 4 mingguan.
- Jika `RCLONE_REMOTE` diatur di `.env`, arsip otomatis diselaraskan ke Google Drive / Cloud Storage.

### B. Prosedur Restore ke Database Uji (Verifikasi Bulanan)
```bash
cd /www/wwwroot/asisten/asisten

# 1. Restore ke database uji coba (asisten_restore_test)
RESTORE_DB=asisten_restore_test bash scripts/restore.sh data/backups/daily/asisten_backup_YYYY-MM-DD_HHMMSS.tar.gz

# 2. Bandingkan jumlah baris dan saldo kantong antara DB utama vs DB uji
bash scripts/verify-restore.sh asisten asisten_restore_test
```
Hasil verifikasi sukses: `VERIFIKASI RESTORE BERHASIL: Seluruh metrik database utama dan restore identik!`

### C. Prosedur Restore Darurat (Disaster Recovery ke DB Utama)
Jika terjadi kerusakan sistem:
1. Hentikan aplikasi: `pm2 stop asisten`.
2. Jalankan pemulihan langsung ke database utama:
   ```bash
   bash scripts/restore.sh data/backups/daily/asisten_backup_TERBARU.tar.gz
   ```
3. Nyalakan kembali aplikasi:
   ```bash
   pm2 start asisten
   ```

---

## 6. Prosedur Migrasi Server (Pindah ke STB Baru via aaPanel)

### Tahap 1: Persiapan di Server Lama
1. Hentikan aplikasi: `pm2 stop asisten`.
2. Buat berkas backup final: `bash scripts/backup.sh`.
3. Unduh berkas backup `.tar.gz` dan file `.env` dari menu **Files** aaPanel.

### Tahap 2: Penyiapan di STB Baru
1. Pasang **aaPanel** di STB Armbian:
   - Install **Nginx** dari App Store aaPanel.
   - Install **Node.js Version Manager** (pilih Node.js v20 LTS).
   - Install **PostgreSQL** (via App Store aaPanel atau Docker).
2. Salin kode sumber proyek ke `/www/wwwroot/asisten/asisten`.
3. Pasang dependensi:
   ```bash
   cd /www/wwwroot/asisten/asisten
   npm ci --omit=dev
   ```
4. Salin file `.env` ke direktori tersebut.
5. Jalankan restore backup:
   ```bash
   bash scripts/restore.sh /path/to/asisten_backup_*.tar.gz
   ```
   > **Catatan**: Karena sesi WhatsApp (`data/auth_info`) ikut direstore, bot akan **langsung terhubung** tanpa perlu memasukkan kode pairing ulang!
6. Jalankan migrasi database:
   ```bash
   node src/db/migrate.js
   ```
7. Jalankan aplikasi via PM2:
   ```bash
   pm2 start ecosystem.config.cjs
   pm2 save
   pm2 startup
   ```
8. Pasang Reverse Proxy Nginx di aaPanel sesuai konfigurasi Bagian 1.

---

## 7. Kebijakan & Penjelasan Biaya AI Groq

### Apakah Groq Gratis?
**Ya, Groq menyediakan Free Tier (gratis)** yang sangat memadai untuk kebutuhan asisten pribadi:
- Untuk penggunaan pribadi satu orang (puluhan hingga ratusan transaksi per hari), **Free Tier Groq sudah lebih dari cukup dan tidak memerlukan pembayaran**.
- Kuota Free Tier mencakup hingga **30 RPM (Requests Per Minute)** dan puluhan ribu token per menit (TPM) tergantung model (misal `llama-3.1-8b-instant` atau `llama-3.3-70b-versatile`).
- Proyek AsPri sudah menerapkan pembatas `GROQ_RPM_LIMIT=20` di `.env` dan antrean serial agar pemakaian selalu aman di dalam batas Free Tier.

### Kapan Fitur Billing / Spend Limit Relevan?
- Pengaturan spending limit di Groq console hanyalah langkah pengaman tambahan (*safety guardrail*) bagi pengguna yang mendaftarkan kartu kredit untuk paket *Pay-as-you-go*.
- **Jika Anda menggunakan akun gratis (Free Tier tanpa kartu kredit), Anda tidak akan ditagih biaya apa pun.** Jika kuota harian habis, Groq hanya akan mengembalikan respon rate-limit (429) dan AsPri akan menggunakan fallback pesan dengan aman.

### Pengaturan Privasi di Groq Console:
1. Masuk ke [Groq Console](https://console.groq.com/).
2. Buka menu **Organization Settings** > **Data & Privacy**.
3. Pastikan opsi **Zero Data Retention (ZDR)** aktif sehingga isi pesan atau catatan pengeluaran tidak pernah disimpan atau dipakai melatih model Groq.
4. **Rotasi API Key**: Lakukan rotasi API Key Groq setiap 90 hari sekali untuk keamanan maksimal.
