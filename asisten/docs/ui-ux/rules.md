# Rules: Membuat Fitur per Halaman (untuk AI agent)

> Panduan agar tiap halaman dashboard **berjalan, konsisten, dan sesuai PRD**, dikerjakan **satu halaman per langkah**.
> Tampilan: `docs/ui-ux/design-system.md` + `docs/ui-ux/svg/*.desktop.svg`. Fungsi dan data: `docs/prd.md`. Konteks: `docs/00-konteks-aplikasi.md`.
> **Bila ada hal yang tidak jelas, atau PRD dan desain tidak cocok, TANYA pemilik. Jangan memutuskan sendiri.**

---

## 0. Cara memakai

**Lampirkan ke AI setiap kali mengerjakan satu halaman:** `rules.md` (ini) + `00-konteks-aplikasi.md` + `design-system.md` + SVG halaman itu + bagian PRD yang dirujuk di tabel 4.

**Sumber kebenaran (bila bertentangan, atas menang):**
1. Keputusan pemilik (percakapan terbaru)
2. PRD: fungsi, data, API, keamanan
3. `design-system.md`: tampilan
4. SVG halaman: tata letak
5. Dokumen ini: cara kerja

**Larangan utama:** jangan mengerjakan halaman lain, jangan menambah dependensi di luar daftar 3, jangan membuat endpoint/field yang tidak ada di PRD tanpa persetujuan (lihat 5), jangan mengubah desain.

---

## 1. Aturan emas (ringkasan; rujukan: `00-konteks-aplikasi.md` bagian 3)
1. Semua `/api/*` (kecuali `/api/health` dan login) wajib terautentikasi. Route memanggil `services/`, **tanpa logika bisnis di route**.
2. Semua input divalidasi **Zod**. Query SQL **berparameter**. AI tidak menulis SQL.
3. Saldo **dihitung** dari transaksi (view), tidak disimpan. Uang `BIGINT` rupiah. Hapus = **soft delete**.
4. Semua data yang ditampilkan di-escape (anti-XSS). Jangan memakai `innerHTML` dengan data pengguna.
5. Jangan pernah mencatat isi pesan, API key, atau data sensitif di log.
6. Format tampil: `Rp 25.000`, tanggal WIB, bahasa Indonesia. Identifier kode berbahasa Inggris.

---

## 2. Stack dan struktur (sesuai PRD §5.3 dan §14)

| Lapisan | Pilihan |
|---|---|
| Markup/Logika | HTML murni, Vanilla JS (ES Modules), tanpa bundler dan tanpa framework |
| Styling | Tailwind CDN + `public/css/app.css` (token dari design-system 12.1) |
| Grafik | Chart.js (CDN) |
| Router | Hash router buatan sendiri (`#/transaksi`) |
| Tambahan (bagian 3) | View Transitions API (bawaan browser), Lenis (CDN), AutoAnimate (CDN, ES module) |

```
public/
├─ index.html                # kerangka: kapsul atas, rail, <main id="view">
├─ css/app.css               # token, kerangka, kelas komponen, gerak
└─ js/
   ├─ app.js                 # bootstrap: shell, router, smooth scroll
   ├─ router.js              # hash router + View Transitions
   ├─ api.js                 # wrapper fetch ({ok,data|error}, 401 → #/login)
   ├─ state.js               # state kecil + event bus
   ├─ shell.js               # menu pil, submenu, rail, indikator
   ├─ utils/{format.js, dom.js, scroll.js, animate.js}
   ├─ components/            # card, button, tag, status, segmented, field, checkbox, progress, table
   └─ pages/                 # satu modul per route
```
Setiap modul halaman mengekspor `mount(container, ctx)` yang **mengembalikan fungsi `cleanup`** (wajib, lihat 6).

---

## 3. Fitur gerak (wajib dipasang, spesifikasi tampilan: design-system bagian 9)

> Versi acuan hasil pengecekan 24 Nov 2026. **Pin versi eksak** dan cek ulang versi terbaru sebelum memasang.

### 3.1 Perpindahan halaman: View Transitions API
- **Bawaan browser, 0 KB.** Dukungan same-document: Chrome/Edge 111+, Safari 18+, Firefox 144+. Firefox belum mendukung *view transition types*, jadi **jangan memakai types**.
- Dibungkus ke hash router. **Hanya `<main id="view">`** yang bernama transisi. Kapsul atas dan rail tidak bergerak.
- Fallback wajib: bila `document.startViewTransition` tidak ada, atau pengguna memilih "kurangi gerakan", render langsung tanpa transisi. Muat pertama (`first`) juga tanpa transisi.

```js
// router.js (kerangka)
let vt = null;
export async function navigate() {
  const path = parse(location.hash);
  const swap = async () => {
    current.cleanup?.(); current.cleanup = null;          // bebaskan halaman lama dulu
    view.replaceChildren();
    const page = await loadPage(path);                    // import() dinamis per halaman
    current.cleanup = await page.mount(view, ctx);
    updateShell(path); scrollTop();
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (first || reduced || !document.startViewTransition) { first = false; return swap(); }
  vt?.skipTransition();                                   // jangan menumpuk transisi
  vt = document.startViewTransition(swap);
  try { await vt.finished; } catch {} finally { vt = null; }
}
```
```css
main#view { view-transition-name: page; }
::view-transition-old(root), ::view-transition-new(root) { animation: none; }   /* shell diam */
::view-transition-old(page) { animation: vt-out 120ms ease-out both; }
::view-transition-new(page) { animation: vt-in 200ms cubic-bezier(.2,0,0,1) both; }
@keyframes vt-out { to { opacity: 0; } }
@keyframes vt-in  { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) { ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; } }
```
**Hemat memori:** hanya satu elemen bernama (`page`); jangan memberi `view-transition-name` pada kartu atau baris (tiap nama = satu snapshot bitmap). Panggilan `skipTransition()` sebelum transisi baru.

### 3.2 Smooth scroll: Lenis (CDN)
- Paket `lenis` (npm). Skrip: `<script defer src="https://unpkg.com/lenis@<VERSI>/dist/lenis.min.js" integrity="sha384-…" crossorigin="anonymous"></script>`. Versi terbaru yang ditemukan di README resmi: **1.3.26**. Hitung SRI dari berkas versi yang dipin.
- **Satu instance global**, dibuat sekali di `app.js`. Dilarang membuat instance per halaman.
```js
// utils/scroll.js
let lenis = null;
export function initScroll() {
  if (lenis || !window.Lenis || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  lenis = new window.Lenis({ autoRaf: true });
}
export const scrollTop = () => (lenis ? lenis.scrollTo(0, { immediate: true }) : window.scrollTo(0, 0));
export const lockScroll = () => lenis?.stop();      // saat modal/panel terbuka
export const unlockScroll = () => lenis?.start();
```
- CSS Lenis: **salin dari `lenis.css` versi yang dipin** ke `app.css` (jangan menulis dari ingatan, jangan memuat berkas CSS tambahan dari CDN).
- Wadah yang bisa di-scroll sendiri (tabel melebar, panel, modal) wajib `data-lenis-prevent`.
- Keterbatasan yang diketahui: tidak mendukung CSS scroll-snap (jangan dipakai); posisi `fixed` bisa terasa patah di Safari macOS lama sebelum M1, sehingga bila ada keluhan, sediakan jalur mematikan Lenis (laporkan ke pemilik, jangan diputuskan sendiri).

### 3.3 Animasi daftar/tabel: AutoAnimate (ES module CDN), opsional per halaman
- Paket `@formkit/auto-animate` (±3 KB). Versi acuan **0.9.0** (rilis terbaru yang ditemukan; verifikasi di npm). Otomatis menghormati "kurangi gerakan" (jangan dimatikan).
- **Dimuat malas** hanya di halaman yang memakainya (`import()` dinamis), agar halaman lain tidak membayar memori dan jaringan.
```js
// utils/animate.js
let lib;
export async function animateList(el, opts = {}) {
  if (!el || el.children.length > 50 || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  lib ??= (await import('https://cdn.jsdelivr.net/npm/@formkit/auto-animate@<VERSI>/+esm')).default;  // uji URL saat memasang
  return lib(el, { duration: 200, easing: 'ease-in-out', ...opts });   // pengendali: .enable() / .disable()
}
```
- **Kriteria "cocok"** (semua harus terpenuhi): (1) wadah punya ≤ 50 anak langsung; (2) item stabil dan punya `data-id` unik; (3) perubahan berupa tambah, hapus, atau urut ulang satu atau beberapa item; (4) bukan grid padat atau grafik.
- **Keputusan per halaman (diserahkan pemilik pada penilaian ini; pemilik boleh mengubah):**
| Halaman | Wadah | Pasang? |
|---|---|---|
| Transaksi | `tbody` (hapus, pulihkan, tambah) | **Ya** |
| Kategori | daftar aturan kata kunci (tambah, hapus) | **Ya** |
| Hutang & Piutang | `tbody` | **Ya** |
| Tagihan | `tbody` dan panel jatuh tempo | **Ya** |
| Target Tabungan | kartu target | **Ya** |
| Catatan | grid kartu (filter, hapus) | **Ya** (≤ 50 per halaman) |
| Status Bot | antrean konfirmasi | **Ya** |
| Kalender | daftar agenda hari terpilih | **Ya** (panel kanan saja) |
| Dashboard | tabel 4 baris statis | Tidak |
| Kalender grid 42 sel, Laporan, Kantong (kartu tetap), Log Aksi, Pengaturan, Login | n/a | **Tidak** |
- Aturan pemakaian: render ulang seluruh daftar (ganti filter, pindah halaman data) **tanpa animasi**: `ctl.disable()` → ganti isi → `requestAnimationFrame(() => ctl.enable())`. Animasi hanya untuk perubahan item tunggal. Gunakan helper `patchList()` (kunci `data-id`) alih-alih `innerHTML` ulang.
- Bila elemen yang dihapus menimpa konten saat animasi, atur `z-index` elemen yang keluar (rujuk isu di repo formkit/auto-animate).
- Saat `cleanup` halaman: `ctl?.disable()` dan lepas referensi.

---

## 4. Peta halaman (rute, desain, API, rujukan PRD)

Semua rute hash. Grup = pil header yang aktif dan ikon pasangannya di rail (indikator).

| Halaman | Rute | SVG | Grup | Endpoint PRD §13 | Rujukan PRD |
|---|---|---|---|---|---|
| Login | `#/login` | 14 | tanpa | `POST /auth/login`, `GET /auth/me` | §13.1, §16 |
| Dashboard | `#/` | 01 | 0 | `/summary`, `/pockets`, `/transactions?limit=4`, `/events`, `/reports/trend`, `/pending` | §7 G2, §14 |
| Transaksi | `#/transaksi` | 02 | 1 | `/transactions` (CRUD, restore), `/categories`, `/pockets`, `/receipts/:id/image`, `/export/transactions.csv` | §7 B3 B7 B9, §8.8 |
| Kantong | `#/kantong` | 03 | 1 | `/pockets`, `/periods`, `/periods/:id/allocations`, `/periods/:id/monthly-income`, `/transfers` | §8.2 sampai 8.5 |
| Kategori | `#/kategori` | 04 | 1 | `/categories`, `/category-rules` | §8.9 |
| Hutang & Piutang | `#/hutang` | 05 | 1 | `/debts`, `/debts/:id/pay` | §8.12 |
| Tagihan | `#/tagihan` | 06 | 1 | `/bills` | §8.12 |
| Target Tabungan | `#/target` | 07 | 1 | `/goals`, `/goals/:id/contribute` | §8.12 |
| Kalender | `#/kalender` | 08 | 2 | `/events` (+ restore) | §8.11 |
| Catatan | `#/catatan` | 09 | 2 | `/notes` | §8.11 |
| Laporan | `#/laporan` | 10 | 3 | `/reports/by-category`, `/reports/trend`, `/reports/monthly`, `/export/transactions.csv` | §7 Modul E |
| Status Bot | `#/bot` | 11 | 4 | `/bot/status`, `/bot/qr`, `/bot/restart`, `/pending`, `/ai-usage`, `/health` | §7 A, G9 |
| Log Aksi | `#/log` | 12 | 4 | `/action-log`, `/ai-usage` | §7 G11 |
| Pengaturan | `#/pengaturan` | 13 | 4 | `/settings`, `/auth/*` | §7 G10 |

Catatan: **Export CSV** pada submenu Laporan adalah aksi unduh (mengarah ke `/api/export/transactions.csv`), bukan halaman.

---

## 5. Celah desain vs PRD (WAJIB tanya pemilik sebelum membuat bagian terkait)

Desain memuat fitur yang endpoint atau aturannya **belum ada** di PRD §13. Jangan mengarang. Ajukan usulan, tunggu persetujuan.

| # | Halaman | Yang diminta desain | Yang belum ada di PRD |
|---|---|---|---|
| 1 | Dashboard | Tren saldo harian bulan berjalan dan delta pengeluaran mingguan | Endpoint/field untuk saldo harian dan perbandingan minggu |
| 2 | Log Aksi | Tombol **Batalkan** dan **Pulihkan** dari log | Endpoint undo generik dari `action_log` |
| 3 | Status Bot | **Ya, simpan** dan **Tolak** untuk antrean konfirmasi | Endpoint konfirmasi/tolak `pending_actions` dari dashboard |
| 4 | Tagihan | **Catat Bayar** | Endpoint membuat transaksi dari tagihan |
| 5 | Pengaturan | Ganti kata sandi; **Model teks** dapat dipilih; **Mode pairing** | Endpoint ganti sandi; model berasal dari `.env`; mode pairing berasal dari `.env` |
| 6 | Kantong | **Salin bulan lalu** | Aturan/endpoint pengambilan alokasi periode sebelumnya |
| 7 | Kalender | Mode **Minggu** dan **Daftar** | PRD hanya memuat tampilan bulanan; hanya mode Bulan yang didesain |
| 8 | Laporan | Rentang Bulan ini / 3 / 6 bulan / Tahun | PRD hanya memiliki `trend?months=` |
| 9 | Top bar | **Cari global** dan **notifikasi** | Tidak ada endpoint pencarian global atau notifikasi |
| 10 | Rail | Panel 4 aksi (Catat transaksi, Transfer, Tambah kantong, Uang bulanan) | Aksi **Uang bulanan** belum punya form di desain |
| 11 | Log Aksi | Tab **Pemakaian AI** | Belum didesain |

---

## 6. Alur kerja per halaman (urut; berhenti di tiap ✅)

**Tahap K (kerangka, dikerjakan sekali sebelum halaman pertama):** `index.html`, kapsul atas + menu pil + submenu, rail (indikator, fixed, grup 3 dasar layar, ringkasan layar pendek), router + View Transitions, Lenis, `api.js`, `format.js`, `dom.js`, halaman Login. Tidak ada halaman lain.

**Untuk setiap halaman:**
1. **Baca**: SVG halaman, bagian PRD di tabel 4, bagian 5 (celah). Daftar semua celah yang menyentuh halaman ini dan **tanya pemilik** bila ada. ✅ *laporkan hasil baca dan pertanyaan*
2. **API dulu**: lengkapi service, route, skema Zod, otorisasi untuk endpoint halaman. Uji: tanpa cookie → 401; input buruk → 400 dengan pesan Zod; data benar → bentuk `{ok,data}`. ✅
3. **Modul halaman**: `pages/<nama>.js` dengan `mount()` dan `cleanup()`. Susun dari komponen design-system 6; tata letak mengikuti zona SVG (`<g id>` jadi nama fungsi render). ✅
4. **Kondisi**: kosong, memuat (skeleton statis), error (banner + coba lagi), konfirmasi hapus (modal), toast sukses/gagal. ✅
5. **Interaksi**: filter, paginasi (server-side), form, undo/pulihkan. Aksi tulis memperbarui tampilan tanpa muat ulang penuh. ✅
6. **Gerak**: terapkan 3.3 hanya bila halaman ada di tabel "Ya". Transisi halaman otomatis dari router. ✅
7. **Cek desain**: bandingkan dengan SVG pada 1440 x 1080 (zona, jarak, radius, warna, teks). Jalankan checklist design-system 10.3 untuk elemen yang dibuat. ✅
8. **Cek memori dan keamanan**: bagian 7 dan 8. ✅
9. **Berhenti**: laporkan ringkasan, daftar perubahan berkas, dan hal yang perlu keputusan pemilik. **Tunggu persetujuan sebelum halaman berikutnya.**

### Definition of Done (per halaman)
- [ ] Semua endpoint halaman: auth, Zod, berparameter, uji 401/400/200
- [ ] Tampilan sama dengan SVG (zona, ukuran, radius, warna, tipografi); data contoh baku hanya untuk mock, data asli dari API
- [ ] Kondisi kosong, memuat, error, hapus, toast tersedia
- [ ] Aksi destruktif memakai modal konfirmasi dan soft delete
- [ ] Tidak ada `innerHTML` dengan data pengguna; semua teks di-escape
- [ ] `cleanup()` melepas listener, timer, chart, controller animasi, dan fetch yang berjalan
- [ ] Anggaran memori (bagian 7) terpenuhi dan diukur
- [ ] Tidak ada dependensi baru; tidak ada celah (bagian 5) yang diisi tanpa persetujuan

---

## 7. Aturan memori dan performa (STB RAM 2 GB)

Server berbagi 2 GB dengan PostgreSQL, Nginx, aaPanel, dan cloudflared. PM2 me-restart proses di 450 MB. Target Node idle di bawah 300 MB.

### 7.1 Server (Node)
| Aturan | Rincian |
|---|---|
| Paginasi wajib | `limit` default 50 (PRD), batas keras 100 (usulan, ubah bila perlu). Tidak ada endpoint yang mengembalikan semua baris |
| Kolom seperlunya | Dilarang `SELECT *` pada tabel besar. Agregasi dihitung di SQL (view `v_pocket_balance`, `v_main_balance`), bukan di JS |
| Streaming | Export CSV dan gambar struk **di-stream** (`fs.createReadStream`, kirim per bagian 500 baris dengan keyset pagination). Dilarang menampung seluruh hasil di memori |
| Cache | Hanya cache kecil (daftar kategori, kantong, pengaturan) dengan TTL 60 dtk, total di bawah 50 KB. Dilarang menyimpan transaksi atau hasil laporan |
| Pekerjaan berat | Laporan dan export lewat `p-queue` concurrency 1. Tolak/antri bila sudah berjalan |
| Koneksi DB | Pool maksimal 5. Tutup cursor. Hindari N+1 (gabungkan lewat JOIN atau satu query) |
| Body | `express.json({limit:'100kb'})`. Gambar struk tidak lewat REST ini |
| Kompresi/statis | Gzip dan cache statis ditangani Nginx. Express memberi `ETag` dan `Cache-Control` untuk berkas statis |
| Real-time | **Tanpa WebSocket/SSE.** Pakai polling ringan (7.2) |
| Timer | Tidak ada `setInterval` per permintaan. Job terjadwal hanya lewat `node-cron` yang sudah ada |
| Pemantauan | `/api/health` menyertakan `rss` dan `heapUsed`; catat bila rss melewati 350 MB |

### 7.2 Klien (browser)
| Aturan | Rincian |
|---|---|
| Satu halaman = satu pembersihan | `cleanup()` wajib: `AbortController.abort()` untuk fetch yang berjalan, lepas listener, hentikan timer, `chart.destroy()`, `ctl.disable()` |
| Anggaran DOM | Tabel maksimal 50 baris, kartu catatan maksimal 50, kalender 42 sel + chip. Total node per tampilan sebaiknya di bawah 1.500 |
| Delegasi event | Satu listener pada wadah, bukan satu per baris |
| Tanpa cache global besar | `state.js` hanya menyimpan data tampilan saat ini dan ringkasan kecil (periode, daftar kantong dan kategori) |
| Polling | Status bot (top bar): tiap 60 dtk. Halaman Status Bot: tiap 15 dtk. **Berhenti saat tab tersembunyi** (`visibilitychange`) dan saat halaman lain terbuka |
| Chart.js | Satu instance per grafik, `destroy()` sebelum membuat ulang. Matikan animasi bawaan Chart.js (`animation:false`) agar tidak berebut dengan gerak desain |
| Library | Lenis satu instance; AutoAnimate dimuat malas per halaman; View Transitions hanya `page` |
| Gambar | Struk dimuat malas (`loading="lazy"`), thumbnail bila ada |
| Jangan | menyimpan seluruh respons di variabel global, memegang referensi ke DOM lama, membuat banyak `IntersectionObserver`/`MutationObserver` manual |

### 7.3 Pengukuran (masuk Definition of Done)
- Server: catat `process.memoryUsage().rss` sebelum dan sesudah 200 permintaan ke endpoint halaman. **Tidak boleh naik terus** (kenaikan yang tersisa setelah GC harus kecil dan stabil).
- Klien: buka halaman, pindah ke halaman lain 20 kali bolak-balik; ukuran heap di DevTools tidak boleh naik terus dan jumlah listener tidak boleh bertambah.

---

## 8. Keamanan antarmuka

- **CSP (helmet)**: izinkan hanya yang dipakai: `cdn.tailwindcss.com`, `cdn.jsdelivr.net`, `unpkg.com`, `fonts.googleapis.com` (style), `fonts.gstatic.com` (font). Tidak ada `unsafe-inline` untuk skrip. Tailwind CDN menyuntikkan `<style>`: izinkan lewat nonce atau `style-src 'unsafe-inline'` **hanya untuk style**.
- **SRI** pada skrip klasik (Lenis, Chart.js, Tailwind bila didukung). `import()` ES module tidak mendukung SRI: risiko ini diterima sesuai pilihan CDN; keputusan menyalin pustaka ke `public/vendor/` ada di bagian 10.
- **Cookie**: httpOnly, SameSite=Strict, Secure di produksi (`COOKIE_SECURE`). Header `Origin` dicek untuk metode ubah-data. CF Access sesuai PRD §16.
- **Tidak ada** rahasia, QR, atau isi pesan pada respons yang tidak terautentikasi. QR hanya terautentikasi dan hanya saat pairing.
- Semua tautan unduh (`Export CSV`) memakai cookie yang sama; tidak ada token di URL.

---

## 9. Perilaku kerangka (shell)

| Komponen | Perilaku |
|---|---|
| Menu pil | `Dashboard` = tautan `#/`. Empat grup lain = **tombol** (`aria-haspopup="menu"`, `aria-expanded`). **Klik** membuka submenu (bukan hover). Pil grup halaman saat ini selalu aktif (`aria-current`). Satu submenu terbuka pada satu waktu |
| Submenu | `role="menu"`, item `role="menuitem"` (tautan hash). Tutup saat klik luar, Esc, atau pindah halaman. Panah atas/bawah, Home/End, Enter. Fokus kembali ke pil saat ditutup. Muncul 120 ms (opasitas + geser −4 px), mati bila "kurangi gerakan" |
| Rail grup 1 | **Indikator, bukan tombol**: `aria-hidden="true"`, tanpa fokus/klik/hover. Mengikuti grup aktif (`GROUP_OF`). Urutan dan ikon sama dengan 5 pil |
| Rail grup 2 | Tombol 4 aksi cepat. Layar tinggi di bawah 820 px: diringkas menjadi satu tombol `+` yang membuka panel 4 aksi (`@media (max-height:819px)`; panel memakai komponen yang sama dengan submenu) |
| Rail grup 3 | `Pengaturan` (tautan `#/pengaturan`, menyala di halaman itu) dan `Keluar akun` (`POST /auth/logout` lalu `#/login`) |
| Posisi rail | `position:fixed`; grup 1 dan 2 `top:196px`; grup 3 `bottom:24px`. Tidak ikut scroll |
| Status bot | Titik indikator + teks; polling 60 dtk; ubah warna/teks sesuai status |
| Ikon aksi cepat | Catat transaksi, Transfer, Tambah kantong, Uang bulanan membuka modal/form sesuai bagian 5 (celah 10) |

```js
const GROUP_OF = { '': 0, transaksi: 1, kantong: 1, kategori: 1, hutang: 1, tagihan: 1, target: 1,
                   kalender: 2, catatan: 2, laporan: 3, bot: 4, log: 4, pengaturan: 4 };
function updateShell(path) {
  const g = GROUP_OF[path];
  pills.forEach((el, i) => { el.classList.toggle('is-active', i === g); i === g ? el.setAttribute('aria-current', 'page') : el.removeAttribute('aria-current'); });
  railInd.forEach((el, i) => el.classList.toggle('is-current', i === g));
  railSettings.classList.toggle('is-current', path === 'pengaturan');
}
```

---

## 10. Keputusan terbuka (tanya pemilik)
1. **Layar di bawah ±676 px**: cara menangani grup 3 yang menyentuh grup 2 yang sudah diringkas (lihat design-system 13).
2. **Menyalin pustaka CDN ke `public/vendor/`** (Lenis, AutoAnimate, Chart.js) untuk menghindari risiko CDN dan SRI pada ES module, atau tetap CDN.
3. Semua celah di bagian 5.
4. Batas keras `limit` API (usulan 100).
5. Bila Lenis menimbulkan keluhan (Safari lama), apakah disediakan sakelar untuk mematikannya.

---

## 11. Larangan
1. Mengerjakan lebih dari satu halaman per langkah.
2. Menambah dependensi di luar: Tailwind CDN, Chart.js, Lenis, AutoAnimate (dan yang sudah ada di PRD).
3. Framework frontend atau bundler.
4. Mengisi celah bagian 5 tanpa persetujuan; mengubah desain tanpa instruksi.
5. `innerHTML` dengan data pengguna; `eval`; skrip inline.
6. Instance Lenis lebih dari satu; AutoAnimate pada wadah lebih dari 50 anak atau grid padat; `view-transition-name` pada banyak elemen.
7. Polling saat tab tersembunyi; WebSocket/SSE; cache hasil transaksi atau laporan di server.
8. Memuat semua baris tanpa paginasi; membangun seluruh CSV di memori.
9. Mencatat isi pesan, kunci, atau data sensitif di log.
10. Membuat rail grup 1 menjadi tombol, atau membuat rail ikut scroll.

---

## 12. Prompt siap pakai per halaman
```
Baca rules.md, 00-konteks-aplikasi.md, design-system.md, dan svg/<NN-nama>.desktop.svg.
Kerjakan HANYA halaman <Nama> (rute <#/rute>) mengikuti "Alur kerja per halaman" di rules.md.
Bagian PRD yang dirujuk: <§...>. Cek bagian 5 (celah) dan tanyakan dulu sebelum membuat bagian yang belum ada di PRD.
Patuhi aturan memori (bagian 7). Berhenti di tiap tanda centang dan laporkan sebelum lanjut.
Jangan mengubah desain, jangan menambah dependensi, jangan mengerjakan halaman lain.
```
Baca rules.md, 00-konteks-aplikasi.md, design-system.md, dan svg/13-pengaturan.desktop.svg. dan update fitur terakhir di ringkasan.md
Kerjakan HANYA halaman pengaturan (rute <#/pengaturan>) mengikuti "Alur kerja per halaman" di rules.md.
Bagian PRD yang dirujuk: <§...>. Cek bagian 5 (celah) dan tanyakan dulu sebelum membuat bagian yang belum ada di PRD.
Patuhi aturan memori (bagian 7). Berhenti di tiap tanda centang dan laporkan sebelum lanjut.
Jangan mengubah desain, jangan menambah dependensi, jangan mengerjakan halaman lain.
