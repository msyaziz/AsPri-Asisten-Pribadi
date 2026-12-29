/**
 * Utility Formatting (id-ID, WIB, Anti-XSS).
 * Sesuai prd.md §14 dan design-system.md §3.
 */

const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

const MONTHS_SHORT_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

const DAYS_ID = [
  'Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu',
];

const rupiahFormatter = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const numberFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
});

/**
 * Format angka ke Rupiah (contoh: Rp 50.000).
 * @param {number|string|bigint} val
 * @returns {string}
 */
export function formatRupiah(val) {
  if (val === null || val === undefined || isNaN(Number(val))) return 'Rp 0';
  return rupiahFormatter.format(Number(val));
}

/**
 * Format Rupiah ringkas untuk tooltip / grafik (contoh: Rp 1,2 jt atau Rp 500 rb).
 * @param {number} val
 * @returns {string}
 */
export function formatShortRupiah(val) {
  const num = Number(val) || 0;
  const abs = Math.abs(num);
  const sign = num < 0 ? '−' : '';
  if (abs >= 1_000_000) {
    const jt = abs / 1_000_000;
    const formatted = jt % 1 === 0 ? String(jt) : jt.toFixed(1).replace('.', ',');
    return `${sign}Rp ${formatted} jt`;
  }
  if (abs >= 1_000) {
    return `${sign}Rp ${Math.round(abs / 1_000)} rb`;
  }
  return `${sign}Rp ${numberFormatter.format(abs)}`;
}

/**
 * Pisahkan angka besar menjadi bagian utama dan ekor ".000" agar bisa ditampilkan pudar.
 * Contoh: 2340000 -> { head: "Rp 2.340", tail: ".000" }
 * @param {number} val
 * @returns {{ head: string, tail: string }}
 */
export function splitTrailingZeroes(val) {
  const num = Math.round(Number(val) || 0);
  const sign = num < 0 ? '−' : '';
  const absStr = numberFormatter.format(Math.abs(num));
  if (Math.abs(num) >= 1000 && absStr.endsWith('.000')) {
    return {
      head: `${sign}Rp ${absStr.slice(0, -4)}`,
      tail: '.000',
    };
  }
  return {
    head: `${sign}Rp ${absStr}`,
    tail: '',
  };
}

/**
 * Format label periode YYYY-MM menjadi "November 2026" (atau pendek "Nov 2026").
 * @param {number} year
 * @param {number} month 1-12
 * @param {boolean} [short=false]
 * @returns {string}
 */
export function formatPeriodLabel(year, month, short = false) {
  const list = short ? MONTHS_SHORT_ID : MONTHS_ID;
  const mName = list[Math.max(0, Math.min(11, Number(month) - 1))] || '';
  return `${mName} ${year}`;
}

/**
 * Nama bulan pendek Indonesia dari indeks 1-12.
 * @param {number} month
 * @returns {string}
 */
export function getShortMonthName(month) {
  return MONTHS_SHORT_ID[Math.max(0, Math.min(11, Number(month) - 1))] || '';
}

/**
 * Geser string periode YYYY-MM sebanyak delta bulan.
 * @param {string} periodStr
 * @param {number} delta
 * @returns {string}
 */
export function shiftPeriod(periodStr, delta) {
  const [y, m] = String(periodStr).split('-').map(Number);
  const total = (y * 12 + (m - 1)) + delta;
  const nextY = Math.floor(total / 12);
  const nextM = (total % 12) + 1;
  return `${nextY}-${String(nextM).padStart(2, '0')}`;
}

/**
 * Ambil tanggal hari ini dalam zona Asia/Jakarta (format YYYY-MM-DD).
 * @returns {string}
 */
export function getWibToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

/**
 * Format tanggal YYYY-MM-DD menjadi "Minggu, 22 November 2026".
 * @param {string} dateStr
 * @returns {string}
 */
export function formatDateIndo(dateStr) {
  if (!dateStr) return '-';
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
  const dayName = DAYS_ID[dt.getUTCDay()];
  const monthName = MONTHS_ID[m - 1];
  return `${dayName}, ${d} ${monthName} ${y}`;
}

/**
 * Format tanggal YYYY-MM-DD menjadi "22 Nov 2026".
 * @param {string|Date} dateVal
 * @returns {string}
 */
export function formatDayMonthWib(dateVal) {
  if (!dateVal) return '-';
  if (typeof dateVal === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateVal)) {
    const [y, m, d] = dateVal.slice(0, 10).split('-').map(Number);
    return `${d} ${MONTHS_SHORT_ID[m - 1]} ${y}`;
  }
  const dt = new Date(dateVal);
  if (isNaN(dt.getTime())) return String(dateVal);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dt);
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  return `${d} ${MONTHS_SHORT_ID[m - 1]} ${y}`;
}

/**
 * Format jam WIB HH:mm dari timestamp.
 * @param {string|Date} dateVal
 * @returns {string}
 */
export function formatTimeWib(dateVal) {
  if (!dateVal) return '-';
  const dt = new Date(dateVal);
  if (isNaN(dt.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt).replace('.', ':');
}

/**
 * Format string tanggal / timestamp ke tanggal WIB (Asia/Jakarta).
 * @param {string|Date} dateVal
 * @param {boolean} [includeTime=false]
 * @returns {string}
 */
export function formatDateWib(dateVal, includeTime = false) {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);

  const options = {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(includeTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  };

  return new Intl.DateTimeFormat('id-ID', options).format(d);
}

/**
 * Escape teks ke string aman HTML untuk mencegah serangan XSS.
 * @param {any} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
