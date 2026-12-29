/**
 * Pemetaan baku ikon & warna kategori/kantong (design-system.md §2.5).
 * Warna hanya dari token yang diizinkan.
 */

const ROTATION = [
  { color: '#3B7DED', bg: '#E8F0FD' }, // Cobalt
  { color: '#8B5CF6', bg: '#EDE9FE' }, // Violet
  { color: '#EC4899', bg: '#FCE7F3' }, // Rose
  { color: '#F59E0B', bg: '#FEF3C7' }, // Amber
  { color: '#F26444', bg: '#FDECE8' }, // Coral
];

const CATEGORY_MAP = {
  makanan: { icon: 'utensils', color: '#F26444', bg: '#FDECE8' },
  transport: { icon: 'fuel', color: '#3B7DED', bg: '#E8F0FD' },
  belanja: { icon: 'shopping', color: '#F59E0B', bg: '#FEF3C7' },
  kesehatan: { icon: 'heart', color: '#EC4899', bg: '#FCE7F3' },
  hiburan: { icon: 'play', color: '#8B5CF6', bg: '#EDE9FE' },
  tagihan: { icon: 'zap', color: '#1D7A62', bg: '#E3F4EE' },
  tabungan: { icon: 'target', color: '#27A583', bg: '#E3F4EE' },
  lainnya: { icon: 'more', color: '#647470', bg: '#E2E8E6' },
  gaji: { icon: 'banknote', color: '#1D7A62', bg: '#E3F4EE' },
  'lain-lain': { icon: 'banknote', color: '#1D7A62', bg: '#E3F4EE' },
};

const POCKET_MAP = {
  kebutuhan: { icon: 'home', color: '#1D7A62', bg: '#E3F4EE' },
  tabungan: { icon: 'target', color: '#27A583', bg: '#E3F4EE' },
  hiburan: { icon: 'play', color: '#8B5CF6', bg: '#EDE9FE' },
  darurat: { icon: 'shield', color: '#F59E0B', bg: '#FEF3C7' },
};

function hashIndex(name) {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return h % ROTATION.length;
}

export function getCategoryMeta(name, type = 'keluar') {
  const key = String(name || '').trim().toLowerCase();
  if (CATEGORY_MAP[key]) return CATEGORY_MAP[key];
  if (type === 'masuk') return { icon: 'banknote', color: '#1D7A62', bg: '#E3F4EE' };
  if (!key) return CATEGORY_MAP.lainnya;
  const rot = ROTATION[hashIndex(key)];
  return { icon: 'more', ...rot };
}

export function getPocketMeta(name) {
  const key = String(name || '').trim().toLowerCase();
  if (POCKET_MAP[key]) return POCKET_MAP[key];
  const rot = ROTATION[hashIndex(key)];
  return { icon: 'wallet', ...rot };
}
