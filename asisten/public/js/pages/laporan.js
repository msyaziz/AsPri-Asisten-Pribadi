/**
 * Halaman Laporan (#/laporan) — mengikuti 10-laporan.desktop.svg, design-system.md, dan rules.md.
 * Tidak menggunakan AutoAnimate (rules.md §3.3).
 * Seluruh teks dinamis dimasukkan lewat textContent (anti-XSS).
 */

import { api } from '../api.js';
import { state, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import {
  formatRupiah,
  formatShortRupiah,
  formatPeriodLabel,
  getShortMonthName,
  shiftPeriod,
  getWibToday,
  formatDayMonthWib,
} from '../utils/format.js';
import { getCategoryMeta } from '../components/categoryMeta.js';

const RANGE_OPTIONS = [
  { key: 'this_month', label: 'Bulan ini' },
  { key: '3m', label: '3 bulan' },
  { key: '6m', label: '6 bulan' },
  { key: 'year', label: 'Tahun' },
];

const SHORT_DAYS_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function getMonthBounds(periodStr) {
  const [y, m] = periodStr.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    year: y,
    month: m,
    lastDay,
    from: `${periodStr}-01`,
    to: `${periodStr}-${String(lastDay).padStart(2, '0')}`,
  };
}

function formatMillionsCompact(value) {
  const num = Number(value || 0);
  if (num === 0) return '0';
  const jt = num / 1_000_000;
  return jt.toFixed(1).replace('.', ',');
}

function formatPct(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '-';
  const abs = Math.abs(Number(value));
  const txt = Number.isInteger(abs) ? String(abs) : abs.toFixed(1).replace('.', ',');
  return `${txt}%`;
}

function formatTopDay(topSpendingDay) {
  if (!topSpendingDay?.date) return '-';
  const dt = new Date(`${topSpendingDay.date}T12:00:00Z`);
  const dayName = SHORT_DAYS_ID[dt.getUTCDay()] || '';
  const dm = formatDayMonthWib(topSpendingDay.date);
  return `${dayName} ${dm}, ${formatRupiah(topSpendingDay.total)}`;
}

function getCompareLabel(rangeKey, anchorPeriod) {
  if (rangeKey === 'this_month') {
    const prev = shiftPeriod(anchorPeriod, -1);
    const [, m] = prev.split('-').map(Number);
    return `vs ${getShortMonthName(m)}`;
  }
  if (rangeKey === 'year') return 'vs thn lalu';
  return 'vs sebelumnya';
}

function getCompareFullLabel(rangeKey, anchorPeriod) {
  if (rangeKey === 'this_month') {
    const prev = shiftPeriod(anchorPeriod, -1);
    const [y, m] = prev.split('-').map(Number);
    return `Dibandingkan dengan ${formatPeriodLabel(y, m)}`;
  }
  if (rangeKey === 'year') {
    const prevYear = Number(anchorPeriod.split('-')[0]) - 1;
    return `Dibandingkan dengan Tahun ${prevYear}`;
  }
  return 'Dibandingkan dengan periode sebelumnya yang sama panjang';
}

function getBarSubtitle(rangeKey, count) {
  if (rangeKey === 'this_month' || rangeKey === '6m') {
    return 'Enam bulan terakhir, dalam jutaan Rupiah';
  }
  if (rangeKey === '3m') {
    return 'Tiga bulan terakhir, dalam jutaan Rupiah';
  }
  return `${count} bulan pada tahun terpilih, dalam jutaan Rupiah`;
}

function groupCategoriesForDonut(byCategory) {
  if (!Array.isArray(byCategory) || byCategory.length === 0) return [];
  if (byCategory.length <= 6) return byCategory;
  const top = byCategory.slice(0, 5);
  const rest = byCategory.slice(5);
  const restTotal = rest.reduce((acc, item) => acc + Number(item.total || 0), 0);
  const restCount = rest.reduce((acc, item) => acc + Number(item.count || 0), 0);
  const restPct = rest.reduce((acc, item) => acc + Number(item.pct || 0), 0);
  return [
    ...top,
    {
      category: 'Lainnya',
      total: restTotal,
      count: restCount,
      pct: Math.round(restPct * 10) / 10,
    },
  ];
}

function findLowestPocket(pockets) {
  if (!Array.isArray(pockets) || pockets.length === 0) return null;
  let lowest = null;
  for (const p of pockets) {
    const cap = Number(p.allocAmount || 0) + Number(p.rolloverIn || 0);
    if (cap <= 0) continue;
    const bal = Number(p.balance || 0);
    const pct = Math.max(0, Math.round((bal / cap) * 100));
    if (!lowest || pct < lowest.pct) {
      lowest = { name: p.name, pct, balance: bal };
    }
  }
  return lowest;
}

function buildSkeletonView() {
  const cardSkel = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px`, padding: '20px' } },
      el('div', { className: 'skel', style: { width: '40%', height: '16px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(36, h - 72)}px` } })
    );

  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Laporan' },
    el(
      'div',
      { className: 'lap-header' },
      el(
        'div',
        {},
        el('div', { className: 'skel', style: { width: '180px', height: '36px' } }),
        el('div', { className: 'skel', style: { width: '260px', height: '14px', marginTop: '8px' } })
      ),
      el(
        'div',
        { className: 'lap-controls' },
        el('div', { className: 'skel', style: { width: '200px', height: '40px' } }),
        el('div', { className: 'skel', style: { width: '352px', height: '40px' } }),
        el('div', { className: 'skel', style: { width: '144px', height: '40px' } })
      )
    ),
    el(
      'div',
      { className: 'lap-kpi-grid' },
      cardSkel(96),
      cardSkel(96),
      cardSkel(96),
      cardSkel(96)
    ),
    el('div', { className: 'lap-row-grid' }, cardSkel(472), cardSkel(472)),
    el('div', { className: 'lap-row-grid' }, cardSkel(440), cardSkel(440))
  );
}

/**
 * Plugin Chart.js untuk menggambar label nilai di atas setiap batang (dalam jutaan).
 */
const barValueLabelPlugin = {
  id: 'lapBarValueLabels',
  afterDatasetsDraw(chart) {
    const { ctx } = chart;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';

    chart.data.datasets.forEach((ds, dsIdx) => {
      const meta = chart.getDatasetMeta(dsIdx);
      if (meta.hidden) return;
      ctx.fillStyle = dsIdx === 0 ? '#647470' : '#13201C';
      meta.data.forEach((bar, idx) => {
        const val = Number(ds.data[idx] || 0);
        if (val <= 0) return;
        ctx.fillText(formatMillionsCompact(val), bar.x, bar.y - 6);
      });
    });

    ctx.restore();
  },
};

export async function mount(container) {
  const todayStr = getWibToday();
  const currentMonthStr = todayStr.slice(0, 7);

  let anchor = state.selectedPeriod || currentMonthStr;
  let range = 'this_month'; // 'this_month' | '3m' | '6m' | 'year'
  let aborted = false;
  let activeAbort = null;
  let barChart = null;
  let donutChart = null;
  let hasError = false;
  let errorMessage = '';

  let overview = null;
  let barTrend = [];
  let monthly = null;

  function destroyCharts() {
    if (barChart) {
      barChart.destroy();
      barChart = null;
    }
    if (donutChart) {
      donutChart.destroy();
      donutChart = null;
    }
  }

  function newAbortSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  async function loadData() {
    const signal = newAbortSignal();
    hasError = false;
    errorMessage = '';

    const requests = [
      api.get(`/api/reports/overview?range=${range}&anchor=${anchor}`, { signal }),
      api.get(`/api/reports/monthly?period=${anchor}`, { signal }),
    ];

    // Saat 'Bulan ini' dipilih, grafik batang tetap menampilkan 6 bulan terakhir (keputusan pemilik: 1a)
    const needSixMonthTrend = range === 'this_month';
    if (needSixMonthTrend) {
      requests.push(api.get(`/api/reports/overview?range=6m&anchor=${anchor}`, { signal }));
    }

    const results = await Promise.allSettled(requests);
    if (aborted || signal.aborted) return false;

    const overviewRes = results[0];
    const monthlyRes = results[1];
    const sixRes = needSixMonthTrend ? results[2] : null;

    if (overviewRes.status === 'fulfilled' && overviewRes.value?.ok) {
      overview = overviewRes.value.data;
    } else {
      hasError = true;
      errorMessage =
        overviewRes.status === 'fulfilled'
          ? overviewRes.value?.error?.message || 'Gagal memuat laporan.'
          : 'Koneksi gagal saat memuat laporan.';
      overview = null;
    }

    if (monthlyRes.status === 'fulfilled' && monthlyRes.value?.ok) {
      monthly = monthlyRes.value.data;
    } else {
      monthly = null;
    }

    if (needSixMonthTrend) {
      barTrend =
        sixRes?.status === 'fulfilled' && sixRes.value?.ok && Array.isArray(sixRes.value.data?.trend)
          ? sixRes.value.data.trend
          : [];
    } else {
      barTrend = Array.isArray(overview?.trend) ? overview.trend : [];
    }

    return true;
  }

  function renderHeader() {
    const [y, m] = anchor.split('-').map(Number);
    const periodLabel = formatPeriodLabel(y, m);
    const subtitleText = overview?.range?.label
      ? `Ringkasan keuangan, ${overview.range.label}`
      : `Ringkasan keuangan, ${periodLabel}`;

    const exportFrom = overview?.range?.from || `${anchor}-01`;
    const exportTo = overview?.range?.to || getMonthBounds(anchor).to;
    const exportUrl = `/api/export/transactions.csv?from=${encodeURIComponent(exportFrom)}&to=${encodeURIComponent(exportTo)}`;

    return el(
      'div',
      { className: 'lap-header' },
      el(
        'div',
        {},
        el('h1', { className: 'lap-title', text: 'Laporan' }),
        el('p', { className: 'lap-subtitle', text: subtitleText })
      ),
      el(
        'div',
        { className: 'lap-controls' },
        el(
          'div',
          { className: 'lap-period-nav' },
          el(
            'button',
            {
              type: 'button',
              className: 'lap-period-btn',
              'aria-label': 'Bulan sebelumnya',
              onClick: () => changeAnchor(-1),
            },
            icon('chev-left', 16, 'currentColor')
          ),
          el('span', { className: 'lap-period-label', text: periodLabel }),
          el(
            'button',
            {
              type: 'button',
              className: 'lap-period-btn',
              'aria-label': 'Bulan berikutnya',
              onClick: () => changeAnchor(1),
            },
            icon('chev-right', 16, 'currentColor')
          )
        ),
        el(
          'div',
          { className: 'lap-range-seg', role: 'tablist', 'aria-label': 'Rentang laporan' },
          ...RANGE_OPTIONS.map((opt) =>
            el('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': String(range === opt.key),
              className: `lap-range-btn${range === opt.key ? ' is-active' : ''}`,
              text: opt.label,
              onClick: () => changeRange(opt.key),
            })
          )
        ),
        el(
          'a',
          {
            className: 'lap-export-btn',
            href: exportUrl,
            download: '',
          },
          icon('download', 16, '#13201C'),
          el('span', { text: 'Export CSV' })
        )
      )
    );
  }

  function renderKpi() {
    const kpi = overview?.kpi || {
      total_keluar: 0,
      total_masuk: 0,
      selisih: 0,
      rata_harian: 0,
      delta_harian_pct: null,
    };
    const days = Number(overview?.range?.days || 0);
    const compareText = `harian ${getCompareLabel(range, anchor)}`;

    const delta = kpi.delta_harian_pct;
    let deltaBadge = el('span', { className: 'lap-delta-badge is-neutral', text: '-' });
    if (delta !== null && delta !== undefined) {
      const isUp = Number(delta) > 0;
      const isDown = Number(delta) < 0;
      const cls = isUp ? 'is-bad' : isDown ? 'is-good' : 'is-neutral';
      const arrowName = isUp ? 'arrow-up' : 'arrow-down';
      const iconColor = isUp || isDown ? '#FFFFFF' : '#647470';
      deltaBadge = el(
        'span',
        { className: `lap-delta-badge ${cls}` },
        isUp || isDown ? icon(arrowName, 12, iconColor) : null,
        el('span', { text: formatPct(delta) })
      );
    }

    const selisihVal = Number(kpi.selisih || 0);
    const selisihPrefix = selisihVal > 0 ? '+' : '';
    const selisihPct =
      Number(kpi.total_masuk || 0) > 0
        ? `${Math.round((selisihVal / Number(kpi.total_masuk)) * 100)}% tersisa`
        : 'belum ada pemasukan';

    return el(
      'section',
      { className: 'lap-kpi-grid', 'aria-label': 'Ringkasan KPI laporan' },
      el(
        'div',
        { className: 'lap-kpi-card' },
        el(
          'div',
          { className: 'lap-kpi-top' },
          el('span', { className: 'lap-kpi-label', text: 'Total pengeluaran' }),
          deltaBadge
        ),
        el(
          'div',
          { className: 'lap-kpi-bottom' },
          el('span', { className: 'lap-kpi-value', text: formatRupiah(kpi.total_keluar) }),
          el('span', { className: 'lap-kpi-sub', text: compareText })
        )
      ),
      el(
        'div',
        { className: 'lap-kpi-card' },
        el('div', { className: 'lap-kpi-top' }, el('span', { className: 'lap-kpi-label', text: 'Total pemasukan' })),
        el(
          'div',
          { className: 'lap-kpi-bottom' },
          el('span', { className: 'lap-kpi-value', text: formatRupiah(kpi.total_masuk) }),
          el('span', { className: 'lap-kpi-sub', text: 'pemasukan tercatat' })
        )
      ),
      el(
        'div',
        { className: 'lap-kpi-card' },
        el('div', { className: 'lap-kpi-top' }, el('span', { className: 'lap-kpi-label', text: 'Selisih bersih' })),
        el(
          'div',
          { className: 'lap-kpi-bottom' },
          el('span', {
            className: `lap-kpi-value${selisihVal > 0 ? ' is-positive' : selisihVal < 0 ? ' is-negative' : ''}`,
            text: `${selisihPrefix}${formatRupiah(selisihVal)}`,
          }),
          el('span', { className: 'lap-kpi-sub', text: selisihPct })
        )
      ),
      el(
        'div',
        { className: 'lap-kpi-card' },
        el('div', { className: 'lap-kpi-top' }, el('span', { className: 'lap-kpi-label', text: 'Rata-rata harian' })),
        el(
          'div',
          { className: 'lap-kpi-bottom' },
          el('span', { className: 'lap-kpi-value', text: formatRupiah(kpi.rata_harian) }),
          el('span', { className: 'lap-kpi-sub', text: `${days} hari berjalan` })
        )
      )
    );
  }

  function renderBarCard() {
    const canvas = el('canvas', { 'aria-label': 'Grafik Pemasukan vs Pengeluaran' });
    const hasCurrentMonth = barTrend.some((b) => String(b.bucket || '').slice(0, 7) === currentMonthStr);
    const currentMonthShort = getShortMonthName(Number(currentMonthStr.split('-')[1]));

    const card = el(
      'section',
      { className: 'lap-card', 'aria-label': 'Pemasukan vs Pengeluaran' },
      el(
        'div',
        { className: 'lap-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'lap-card-title', text: 'Pemasukan vs Pengeluaran' }),
          el('p', { className: 'lap-card-sub', text: getBarSubtitle(range, barTrend.length) })
        ),
        el(
          'div',
          { className: 'lap-legend' },
          el(
            'span',
            { className: 'lap-legend-item' },
            el('span', { className: 'lap-legend-swatch', style: { backgroundColor: '#27A583' } }),
            el('span', { text: 'Pemasukan' })
          ),
          el(
            'span',
            { className: 'lap-legend-item' },
            el('span', { className: 'lap-legend-swatch', style: { backgroundColor: '#145343' } }),
            el('span', { text: 'Pengeluaran' })
          )
        )
      ),
      barTrend.length > 0
        ? el('div', { className: 'lap-bar-wrap' }, canvas)
        : el(
            'div',
            { className: 'empty-state', style: { flex: '1' } },
            el('span', { className: 'empty-state-chip' }, icon('bars', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Belum ada data tren' }),
            el('div', { className: 'empty-state-text', text: 'Transaksi yang tercatat akan muncul di grafik ini.' })
          ),
      hasCurrentMonth
        ? el('div', {
            className: 'lap-chart-note',
            text: `* ${currentMonthShort} adalah bulan berjalan dan belum selesai`,
          })
        : null
    );

    return { card, canvas: barTrend.length > 0 ? canvas : null };
  }

  function renderDonutCard() {
    const totalKeluar = Number(overview?.kpi?.total_keluar || 0);
    const items = groupCategoriesForDonut(overview?.by_category || []);
    const canvas = el('canvas', { 'aria-label': 'Grafik Pengeluaran per Kategori' });

    const legendNodes = items.map((item) => {
      const meta = getCategoryMeta(item.category);
      const pctTxt = `${Math.round(Number(item.pct || 0))}%`;
      return el(
        'div',
        { className: 'lap-donut-row' },
        iconChip(meta.icon, 28, meta.bg, meta.color),
        el('span', { className: 'lap-donut-name', text: item.category }),
        el('span', { className: 'lap-donut-pct', text: pctTxt }),
        el('span', { className: 'lap-donut-amt', text: formatRupiah(item.total) })
      );
    });

    const card = el(
      'section',
      { className: 'lap-card', 'aria-label': 'Pengeluaran per Kategori' },
      el(
        'div',
        { className: 'lap-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'lap-card-title', text: 'Pengeluaran per Kategori' }),
          el('p', { className: 'lap-card-sub', text: `Total ${formatRupiah(totalKeluar)}` })
        ),
        el(
          'a',
          {
            href: '#/transaksi',
            className: 'lap-icon-link',
            'aria-label': 'Lihat semua transaksi',
            title: 'Lihat transaksi',
          },
          icon('arrow-ur', 16, '#13201C')
        )
      ),
      items.length > 0 && totalKeluar > 0
        ? el(
            'div',
            {},
            el(
              'div',
              { className: 'lap-donut-wrap' },
              canvas,
              el(
                'div',
                { className: 'lap-donut-center' },
                el('span', { className: 'lap-donut-total', text: formatShortRupiah(totalKeluar) }),
                el('span', { className: 'lap-donut-caption', text: 'total keluar' })
              )
            ),
            el('div', { className: 'lap-donut-list' }, ...legendNodes)
          )
        : el(
            'div',
            { className: 'empty-state', style: { flex: '1' } },
            el('span', { className: 'empty-state-chip' }, icon('tag', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Belum ada pengeluaran' }),
            el('div', { className: 'empty-state-text', text: 'Belum ada pengeluaran tercatat pada rentang ini.' })
          )
    );

    return { card, canvas: items.length > 0 && totalKeluar > 0 ? canvas : null, donutItems: items };
  }

  function renderCategoryTable() {
    const rows = overview?.by_category || [];
    const maxTotal = rows.reduce((mx, r) => Math.max(mx, Number(r.total || 0)), 0);
    const compareShort = getCompareLabel(range, anchor);

    const bodyRows = rows.map((row) => {
      const meta = getCategoryMeta(row.category);
      const barWidth = maxTotal > 0 ? Math.max(4, Math.round((Number(row.total || 0) / maxTotal) * 100)) : 0;
      const pctLabel = `${Math.round(Number(row.pct || 0))}%`;

      let deltaEl = el('span', { className: 'lap-delta-badge is-neutral', text: '-' });
      if (row.delta_pct !== null && row.delta_pct !== undefined) {
        const up = Number(row.delta_pct) > 0;
        const down = Number(row.delta_pct) < 0;
        const cls = up ? 'is-bad' : down ? 'is-good' : 'is-neutral';
        deltaEl = el(
          'span',
          { className: `lap-delta-badge ${cls}` },
          up || down ? icon(up ? 'arrow-up' : 'arrow-down', 12, '#FFFFFF') : null,
          el('span', { text: formatPct(row.delta_pct) })
        );
      }

      return el(
        'tr',
        {},
        el(
          'td',
          {},
          el('div', { className: 'lap-cat-cell' }, iconChip(meta.icon, 32, meta.bg, meta.color), el('span', { className: 'lap-cat-name', text: row.category }))
        ),
        el('td', { className: 'is-right', text: String(row.count || 0) }),
        el('td', { className: 'is-right', style: { fontWeight: '600' }, text: formatRupiah(row.total) }),
        el('td', { className: 'is-right', text: formatRupiah(row.avg) }),
        el(
          'td',
          {},
          el(
            'div',
            { className: 'lap-portion-cell' },
            el(
              'div',
              { className: 'lap-portion-track' },
              el('div', {
                className: 'lap-portion-fill',
                style: { width: `${barWidth}%`, backgroundColor: meta.color },
              })
            ),
            el('span', { className: 'lap-portion-pct', text: pctLabel })
          )
        ),
        el('td', { className: 'is-right' }, deltaEl)
      );
    });

    return el(
      'section',
      { className: 'lap-card', 'aria-label': 'Rincian per Kategori' },
      el(
        'div',
        { className: 'lap-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'lap-card-title', text: 'Rincian per Kategori' }),
          el('p', { className: 'lap-card-sub', text: getCompareFullLabel(range, anchor) })
        )
      ),
      rows.length > 0
        ? el(
            'div',
            { className: 'lap-table-wrap', 'data-lenis-prevent': '' },
            el(
              'table',
              { className: 'lap-table' },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', { text: 'Kategori' }),
                  el('th', { className: 'is-right', text: 'Transaksi' }),
                  el('th', { className: 'is-right', text: 'Total' }),
                  el('th', { className: 'is-right', text: 'Rata-rata' }),
                  el('th', { text: 'Porsi' }),
                  el('th', { className: 'is-right', text: compareShort })
                )
              ),
              el('tbody', {}, ...bodyRows)
            )
          )
        : el(
            'div',
            { className: 'empty-state', style: { flex: '1' } },
            el('span', { className: 'empty-state-chip' }, icon('list', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Tidak ada rincian kategori' }),
            el('div', { className: 'empty-state-text', text: 'Catat pengeluaran untuk melihat rincian per kategori.' })
          )
    );
  }

  function renderMonthlyCard() {
    const bounds = getMonthBounds(anchor);
    const periodLabel = formatPeriodLabel(bounds.year, bounds.month);
    const isClosed = monthly?.status === 'closed';
    const statusText = isClosed ? 'Ditutup' : 'Berjalan';
    const subText = isClosed ? `${periodLabel}, periode ditutup` : `${periodLabel}, periode berjalan`;

    const monthlyIncomeVal = Number(monthly?.monthlyIncome || monthly?.income || 0);
    const spendingVal = Number(monthly?.spending || 0);
    const topCat = monthly?.spendingByCategory?.[0];
    const topCatText = topCat ? `${topCat.category}, ${formatRupiah(topCat.total)}` : '-';
    const topDayText = formatTopDay(monthly?.topSpendingDay);
    const lowestPocket = findLowestPocket(monthly?.pockets);
    const lowestPocketText = lowestPocket ? `${lowestPocket.name}, sisa ${lowestPocket.pct}%` : '-';
    const aiText =
      monthly && Number(monthly.txCount || 0) > 0
        ? `${monthly.aiCount || 0} dari ${monthly.txCount}`
        : '0 dari 0';

    const monthlyCsvUrl = `/api/export/transactions.csv?from=${encodeURIComponent(bounds.from)}&to=${encodeURIComponent(bounds.to)}`;

    const rows = [
      ['Uang bulanan', formatRupiah(monthlyIncomeVal)],
      ['Total pengeluaran', formatRupiah(spendingVal)],
      ['Kategori terbesar', topCatText],
      ['Hari terboros', topDayText],
      ['Kantong menipis', lowestPocketText],
      ['Transaksi ditebak AI', aiText],
    ];

    return el(
      'section',
      { className: 'lap-card', 'aria-label': 'Laporan Bulanan' },
      el(
        'div',
        { className: 'lap-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'lap-card-title', text: 'Laporan Bulanan' }),
          el('p', { className: 'lap-card-sub', text: subText })
        ),
        el('span', { className: `lap-status-pill${isClosed ? ' is-closed' : ''}`, text: statusText })
      ),
      el(
        'div',
        { className: 'lap-summary-list' },
        ...rows.map(([label, val]) =>
          el(
            'div',
            { className: 'lap-summary-row' },
            el('span', { className: 'lap-summary-label', text: label }),
            el('span', { className: 'lap-summary-value', text: val })
          )
        )
      ),
      el(
        'a',
        { className: 'lap-monthly-export', href: monthlyCsvUrl, download: '' },
        icon('download', 16, '#13201C'),
        el('span', { text: 'Unduh laporan CSV' })
      )
    );
  }

  function initCharts(barCanvas, donutCanvas, donutItems) {
    destroyCharts();
    const ChartLib = window.Chart;
    if (!ChartLib) return;

    if (barCanvas && barTrend.length > 0) {
      const labels = barTrend.map((b) => {
        const ym = String(b.bucket || '').slice(0, 7);
        const mNum = Number(ym.split('-')[1] || 1);
        const shortName = getShortMonthName(mNum);
        return ym === currentMonthStr ? `${shortName}*` : shortName;
      });
      const incomes = barTrend.map((b) => Number(b.masuk || 0));
      const expenses = barTrend.map((b) => Number(b.keluar || 0));
      const maxVal = Math.max(1_000_000, ...incomes, ...expenses);
      const suggestedMax = Math.ceil(maxVal / 1_000_000) * 1_000_000;

      barChart = new ChartLib(barCanvas, {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Pemasukan',
              data: incomes,
              backgroundColor: '#27A583',
              borderRadius: { topLeft: 6, topRight: 6, bottomLeft: 0, bottomRight: 0 },
              borderSkipped: 'bottom',
              maxBarThickness: 40,
              categoryPercentage: 0.72,
              barPercentage: 0.88,
            },
            {
              label: 'Pengeluaran',
              data: expenses,
              backgroundColor: '#145343',
              borderRadius: { topLeft: 6, topRight: 6, bottomLeft: 0, bottomRight: 0 },
              borderSkipped: 'bottom',
              maxBarThickness: 40,
              categoryPercentage: 0.72,
              barPercentage: 0.88,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          layout: { padding: { top: 22 } },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (ctx) => `${ctx.dataset.label}: ${formatRupiah(ctx.parsed.y)}`,
              },
            },
          },
          scales: {
            x: {
              grid: { display: false },
              border: { display: false },
              ticks: {
                font: (ctx) => ({
                  family: '"Plus Jakarta Sans", sans-serif',
                  size: 11,
                  weight: labels[ctx.index]?.endsWith('*') ? '600' : '400',
                }),
                color: (ctx) => (labels[ctx.index]?.endsWith('*') ? '#13201C' : '#647470'),
              },
            },
            y: {
              beginAtZero: true,
              suggestedMax,
              border: { display: false },
              grid: { color: '#E2E8E6' },
              ticks: {
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 11 },
                color: '#647470',
                maxTicksLimit: 5,
                callback: (val) => {
                  const n = Number(val);
                  if (n === 0) return '0';
                  return `${(n / 1_000_000).toFixed(0)}jt`;
                },
              },
            },
          },
        },
        plugins: [barValueLabelPlugin],
      });
    }

    if (donutCanvas && donutItems.length > 0) {
      const colors = donutItems.map((item) => getCategoryMeta(item.category).color);
      donutChart = new ChartLib(donutCanvas, {
        type: 'doughnut',
        data: {
          labels: donutItems.map((i) => i.category),
          datasets: [
            {
              data: donutItems.map((i) => Number(i.total || 0)),
              backgroundColor: colors,
              borderColor: '#FFFFFF',
              borderWidth: 2,
              hoverOffset: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          cutout: '64%',
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (ctx) => `${ctx.label}: ${formatRupiah(ctx.parsed)}`,
              },
            },
          },
        },
      });
    }
  }

  function renderView() {
    if (aborted) return;

    if (hasError) {
      container.replaceChildren(
        renderHeader(),
        el(
          'div',
          { className: 'card empty-state', style: { padding: '48px 24px' } },
          el('span', { className: 'empty-state-chip' }, icon('info', 20, '#F26444')),
          el('div', { className: 'empty-state-title', text: 'Gagal memuat laporan' }),
          el('div', { className: 'empty-state-text', text: errorMessage }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'Coba lagi',
            onClick: () => refresh(),
          })
        )
      );
      return;
    }

    const { card: barCard, canvas: barCanvas } = renderBarCard();
    const { card: donutCard, canvas: donutCanvas, donutItems } = renderDonutCard();

    container.replaceChildren(
      renderHeader(),
      renderKpi(),
      el('div', { className: 'lap-row-grid' }, barCard, donutCard),
      el('div', { className: 'lap-row-grid' }, renderCategoryTable(), renderMonthlyCard())
    );

    initCharts(barCanvas, donutCanvas, donutItems);
  }

  async function refresh() {
    try {
      const ok = await loadData();
      if (ok) renderView();
    } catch (err) {
      if (!aborted && err?.name !== 'AbortError') {
        hasError = true;
        errorMessage = err.message || 'Gagal memuat laporan.';
        renderView();
        showToast(errorMessage, 'error');
      }
    }
  }

  function changeAnchor(deltaMonths) {
    anchor = shiftPeriod(anchor, deltaMonths);
    refresh();
  }

  function changeRange(nextRange) {
    if (nextRange === range) return;
    range = nextRange;
    refresh();
  }

  container.replaceChildren(buildSkeletonView());
  await refresh();

  return () => {
    aborted = true;
    activeAbort?.abort();
    activeAbort = null;
    destroyCharts();
  };
}
