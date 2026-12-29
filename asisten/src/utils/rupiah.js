export function formatRupiah(amount) {
  if (amount === null || amount === undefined || amount === '') {
    return 'Rp 0';
  }

  try {
    const num = typeof amount === 'bigint' ? amount : BigInt(Math.round(Number(amount)));
    const isNegative = num < 0n;
    const absNum = isNegative ? -num : num;
    const formatted = absNum.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return isNegative ? `-Rp ${formatted}` : `Rp ${formatted}`;
  } catch {
    return 'Rp 0';
  }
}

export function parseRupiah(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? Math.round(input) : null;
  }
  if (typeof input !== 'string') return null;

  let text = input.trim().toLowerCase();
  if (!text) return null;

  if (/%|persen\b/.test(text)) return null;

  text = text.replace(/^rp\.?\s*/i, '');

  const suffixRegex = /(miliar|milyar|juta|jt|ribu|rb|k|perak|rupiah)\b/i;
  const matchSuffix = text.match(suffixRegex);

  let multiplier = 1;
  let numStr = text;

  if (matchSuffix) {
    const s = matchSuffix[1].toLowerCase();
    numStr = text.slice(0, matchSuffix.index).trim();
    if (s === 'miliar' || s === 'milyar') multiplier = 1_000_000_000;
    else if (s === 'juta' || s === 'jt') multiplier = 1_000_000;
    else if (s === 'ribu' || s === 'rb' || s === 'k') multiplier = 1_000;
    else if (s === 'perak' || s === 'rupiah') multiplier = 1;
  }

  if (multiplier > 1) {

    if (/^\d{1,3}(\.\d{3})+$/.test(numStr)) {
      numStr = numStr.replace(/\./g, '');
    } else {
      numStr = numStr.replace(',', '.');
    }
    const val = parseFloat(numStr);
    if (Number.isNaN(val)) return null;
    return Math.round(val * multiplier);
  }

  if (/^\d{1,3}(\.\d{3})+(\,\d+)?$/.test(numStr)) {
    numStr = numStr.split(',')[0].replace(/\./g, '');
  } else if (/^\d+([.,]\d+)?$/.test(numStr)) {
    numStr = numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/[^\d]/g, '');
  }

  const val = parseInt(numStr, 10);
  return Number.isNaN(val) ? null : val;
}

export function extractRupiah(text) {
  if (!text || typeof text !== 'string') return [];

  const results = [];

  const regex = /(?:rp\.?\s*)?(\d+(?:[.,]\d+)?\s*(?:miliar|milyar|juta|jt|ribu|rb|k|perak|rupiah)\b|\d{1,3}(?:\.\d{3})+(?!\s*(?:%|persen))|(?:rp\.?\s*)\d+(?!\s*(?:%|persen)))/gi;

  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const tail = text.slice(regex.lastIndex, regex.lastIndex + 10);

    if (/^\s*(%|persen\b)/i.test(tail)) continue;

    const val = parseRupiah(raw);
    if (val !== null && !Number.isNaN(val)) {
      results.push(val);
    }
  }

  if (results.length === 0) {
    const plainRegex = /(?:^|\s)(\d{3,9})(?!\s*(?:%|persen|\d|[a-zA-Z]))/g;
    let pMatch;
    while ((pMatch = plainRegex.exec(text)) !== null) {
      const val = parseInt(pMatch[1], 10);
      if (!Number.isNaN(val)) results.push(val);
    }
  }

  return results;
}
