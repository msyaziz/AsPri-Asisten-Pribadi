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

export function formatRupiah(val) {
  if (val === null || val === undefined || isNaN(Number(val))) return 'Rp 0';
  return rupiahFormatter.format(Number(val));
}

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

export function formatPeriodLabel(year, month, short = false) {
  const list = short ? MONTHS_SHORT_ID : MONTHS_ID;
  const mName = list[Math.max(0, Math.min(11, Number(month) - 1))] || '';
  return `${mName} ${year}`;
}

export function getShortMonthName(month) {
  return MONTHS_SHORT_ID[Math.max(0, Math.min(11, Number(month) - 1))] || '';
}

export function shiftPeriod(periodStr, delta) {
  const [y, m] = String(periodStr).split('-').map(Number);
  const total = (y * 12 + (m - 1)) + delta;
  const nextY = Math.floor(total / 12);
  const nextM = (total % 12) + 1;
  return `${nextY}-${String(nextM).padStart(2, '0')}`;
}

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

export function formatDateIndo(dateStr) {
  if (!dateStr) return '-';
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
  const dayName = DAYS_ID[dt.getUTCDay()];
  const monthName = MONTHS_ID[m - 1];
  return `${dayName}, ${d} ${monthName} ${y}`;
}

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

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
