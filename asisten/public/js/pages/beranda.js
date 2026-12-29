/**
 * Halaman Dashboard (#/) — mengikuti 01-dashboard.desktop.svg, design-system.md, dan rules.md.
 * Tidak menggunakan AutoAnimate (rules.md §3.3: tabel 4 baris statis).
 * Seluruh teks dinamis dimasukkan lewat textContent (anti-XSS).
 */

import { api } from '../api.js';
import { state, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import {
  formatRupiah,
  formatShortRupiah,
  splitTrailingZeroes,
  formatPeriodLabel,
  getShortMonthName,
  shiftPeriod,
  getWibToday,
  formatDateIndo,
  formatDayMonthWib,
  formatTimeWib,
} from '../utils/format.js';
import { getCategoryMeta, getPocketMeta } from '../components/categoryMeta.js';

const DOW_LABELS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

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

function getItemDateStr(item) {
  if (item.date) return String(item.date).slice(0, 10);
  if (item.starts_at) return String(item.starts_at).slice(0, 10);
  return '';
}

function formatAgendaTime(item) {
  if (item.kind === 'note') return 'Seharian';
  if (!item.starts_at) return '-';
  const start = String(item.starts_at).slice(11, 16);
  if (item.ends_at) {
    const end = String(item.ends_at).slice(11, 16);
    return `${start} – ${end}`;
  }
  return start || '-';
}

/**
 * Buat CanvasPattern arsir diagonal 45° persis dari <defs> 01-dashboard.desktop.svg.
 * Isi opak agar batang dengan sudut atas R6 dan dasar rata tidak terlihat berlapis.
 */
function createHatchPattern(ctx, bgColor, stripeColor) {
  const size = 12;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d');
  if (!tctx) return bgColor;

  tctx.fillStyle = bgColor;
  tctx.fillRect(0, 0, size, size);
  tctx.strokeStyle = stripeColor;
  tctx.lineWidth = 2.6;
  tctx.beginPath();
  tctx.moveTo(-2, size + 2);
  tctx.lineTo(size + 2, -2);
  tctx.moveTo(-size, size + 2);
  tctx.lineTo(2, -2);
  tctx.moveTo(size - 2, size + 2);
  tctx.lineTo(size * 2, -2);
  tctx.stroke();

  return ctx.createPattern(tile, 'repeat') || bgColor;
}

function buildSkeletonView() {
  const skelBox = (h, cls = '') => el('div', { className: `card ${cls}`, style: { height: `${h}px` } }, el('div', { className: 'skel', style: { width: '40%', height: '16px', marginBottom: '12px' } }), el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(40, h - 72)}px` } }));

  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Dashboard' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '320px', height: '36px' } }), el('div', { className: 'skel', style: { width: '420px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '200px', height: '40px' } }), el('div', { className: 'skel', style: { width: '176px', height: '40px' } }), el('div', { className: 'skel', style: { width: '176px', height: '40px' } }))
    ),
    el(
      'div',
      { className: 'dash-main-grid' },
      el(
        'div',
        { className: 'dash-left-col' },
        el('div', { className: 'dash-top-subgrid' }, el('div', { className: 'dash-z12-stack' }, skelBox(256), skelBox(96)), skelBox(376)),
        skelBox(320)
      ),
      el('div', { className: 'dash-right-col' }, skelBox(304), skelBox(392))
    ),
    el('div', { className: 'dash-bottom-grid' }, skelBox(336), skelBox(336))
  );
}

function buildEmptyState(iconName, title, text, ctaLabel, ctaHref) {
  const nodes = [
    el('span', { className: 'empty-state-chip' }, icon(iconName, 20, '#1D7A62')),
    el('div', { className: 'empty-state-title', text: title }),
    el('div', { className: 'empty-state-text', text: text }),
  ];
  if (ctaLabel && ctaHref) {
    nodes.push(el('a', { href: ctaHref, className: 'btn btn-primary btn-sm', text: ctaLabel }));
  }
  return el('div', { className: 'empty-state' }, ...nodes);
}

function getGreetingName() {
  const email = state.user?.email;
  if (!email) return 'Nama';
  const local = String(email).split('@')[0]?.trim();
  if (!local) return 'Nama';
  return local.charAt(0).toUpperCase() + local.slice(1);
}

function formatSubtitleRange(points, periodStr) {
  const { year, month } = getMonthBounds(periodStr);
  const periodLabel = formatPeriodLabel(year, month);
  if (!Array.isArray(points) || points.length === 0) return periodLabel;
  const firstDay = Number(String(points[0].date).slice(8, 10));
  const lastDay = Number(String(points[points.length - 1].date).slice(8, 10));
  return `${firstDay} sampai ${lastDay} ${periodLabel}`;
}

export async function mount(container) {
  const todayStr = getWibToday();
  const initialPeriod = state.selectedPeriod || todayStr.slice(0, 7);

  let selectedPeriod = initialPeriod;
  let calMonth = initialPeriod;
  let selectedDate = todayStr;
  let agendaFilter = 'all';
  let barMode = 'monthly'; // 'monthly' | 'yearly'
  let aborted = false;
  let activeAbort = null;
  let barChart = null;
  let areaChart = null;

  const data = {
    summary: null,
    pockets: [],
    transactions: [],
    trendMonthly: [],
    trendYearly: [],
    balanceTrend: [],
    weekCompare: null,
    calendarItems: [],
    pendingCount: 0,
    errors: [],
  };

  function destroyCharts() {
    if (barChart) {
      barChart.destroy();
      barChart = null;
    }
    if (areaChart) {
      areaChart.destroy();
      areaChart = null;
    }
  }

  function newAbortSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  async function fetchAll() {
    const signal = newAbortSignal();
    data.errors = [];
    const bounds = getMonthBounds(calMonth);

    const reqs = await Promise.allSettled([
      api.get(`/api/summary?period=${selectedPeriod}`, { signal }),
      api.get(`/api/pockets?period=${selectedPeriod}`, { signal }),
      api.get(`/api/transactions?period=${selectedPeriod}&limit=4`, { signal }),
      api.get('/api/reports/trend?months=6', { signal }),
      api.get(`/api/reports/balance-trend?period=${selectedPeriod}`, { signal }),
      api.get('/api/reports/week-compare', { signal }),
      api.get(`/api/calendar?from=${bounds.from}&to=${bounds.to}`, { signal }),
      api.get('/api/pending', { signal }),
    ]);

    if (aborted || signal.aborted) return false;

    const unwrap = (res, label) => {
      if (res.status === 'fulfilled' && res.value?.ok) return res.value.data;
      data.errors.push(label);
      return null;
    };

    data.summary = unwrap(reqs[0], 'ringkasan');
    const pocketsVal = unwrap(reqs[1], 'kantong');
    data.pockets = Array.isArray(pocketsVal) ? pocketsVal : [];
    const txVal = unwrap(reqs[2], 'transaksi');
    data.transactions = Array.isArray(txVal?.transactions) ? txVal.transactions : [];
    const trendVal = unwrap(reqs[3], 'tren bulanan');
    data.trendMonthly = Array.isArray(trendVal) ? trendVal : [];
    const balVal = unwrap(reqs[4], 'tren saldo');
    data.balanceTrend = Array.isArray(balVal?.points) ? balVal.points : [];
    data.weekCompare = unwrap(reqs[5], 'perbandingan mingguan');
    const calVal = unwrap(reqs[6], 'kalender');
    data.calendarItems = Array.isArray(calVal?.items) ? calVal.items : [];
    const pendingVal = unwrap(reqs[7], 'konfirmasi pending');
    data.pendingCount = Array.isArray(pendingVal) ? pendingVal.length : 0;

    return true;
  }

  async function fetchYearlyTrend() {
    if (data.trendYearly.length > 0) return;
    const signal = newAbortSignal();
    try {
      const res = await api.get(`/api/reports/overview?range=year&anchor=${selectedPeriod}`, { signal });
      if (!aborted && res?.ok && Array.isArray(res.data?.trend)) {
        data.trendYearly = res.data.trend;
      }
    } catch {
      if (!aborted) showToast('Gagal memuat data tahunan.', 'error');
    }
  }

  async function fetchCalendarMonth(nextMonth) {
    calMonth = nextMonth;
    const bounds = getMonthBounds(calMonth);
    const signal = newAbortSignal();
    try {
      const res = await api.get(`/api/calendar?from=${bounds.from}&to=${bounds.to}`, { signal });
      if (!aborted && res?.ok) {
        data.calendarItems = Array.isArray(res.data?.items) ? res.data.items : [];
        selectedDate = nextMonth === todayStr.slice(0, 7) ? todayStr : `${nextMonth}-01`;
        renderBottomRowOnly();
      }
    } catch (err) {
      if (!aborted && err?.name !== 'AbortError') {
        showToast('Gagal memuat kalender bulan ini.', 'error');
      }
    }
  }

  function renderHeader() {
    const { year, month } = getMonthBounds(selectedPeriod);
    const needPocket = data.pockets.find((p) => String(p.pocketName || '').toLowerCase() === 'kebutuhan');
    const tasksToday = data.calendarItems.filter(
      (it) => getItemDateStr(it) === todayStr && it.kind === 'task' && it.status !== 'done'
    ).length;

    const summaryChildren = [];
    if (needPocket) {
      summaryChildren.push(
        'Sisa Kebutuhan ',
        el('strong', { style: { color: '#13201C', fontWeight: '600' }, text: formatRupiah(needPocket.balance) }),
        ', '
      );
    } else if (data.summary) {
      summaryChildren.push(
        'Saldo utama ',
        el('strong', { style: { color: '#13201C', fontWeight: '600' }, text: formatRupiah(data.summary.mainBalance) }),
        ', '
      );
    }
    summaryChildren.push(
      el('strong', { style: { color: '#13201C', fontWeight: '600' }, text: `${tasksToday} tugas` }),
      ' hari ini, ',
      el('strong', { style: { color: '#1D7A62', fontWeight: '600' }, text: `${data.pendingCount} menunggu konfirmasi` })
    );

    return el(
      'header',
      { id: 'header', className: 'dash-header' },
      el(
        'div',
        {},
        el(
          'h1',
          { className: 'dash-greeting num' },
          'Selamat datang, ',
          el('span', { className: 'dash-greeting-name', text: getGreetingName() })
        ),
        el('p', { className: 'dash-summary num' }, ...summaryChildren)
      ),
      el(
        'div',
        { className: 'dash-header-controls' },
        el(
          'div',
          { className: 'period-nav', role: 'group', 'aria-label': 'Pilih periode bulan' },
          el(
            'button',
            {
              type: 'button',
              className: 'period-nav-btn',
              'aria-label': 'Bulan sebelumnya',
              onClick: async () => {
                selectedPeriod = shiftPeriod(selectedPeriod, -1);
                calMonth = selectedPeriod;
                state.selectedPeriod = selectedPeriod;
                data.trendYearly = [];
                await reloadDashboard();
              },
            },
            icon('chev-left', 16)
          ),
          el('span', { className: 'period-nav-label num', text: formatPeriodLabel(year, month) }),
          el(
            'button',
            {
              type: 'button',
              className: 'period-nav-btn',
              'aria-label': 'Bulan berikutnya',
              onClick: async () => {
                selectedPeriod = shiftPeriod(selectedPeriod, 1);
                calMonth = selectedPeriod;
                state.selectedPeriod = selectedPeriod;
                data.trendYearly = [];
                await reloadDashboard();
              },
            },
            icon('chev-right', 16)
          )
        ),
        el('a', { href: '#/kantong', className: 'btn btn-secondary' }, icon('plus', 16), 'Tambah Kantong'),
        el('a', { href: '#/transaksi', className: 'btn btn-primary' }, icon('plus', 16), 'Catat Transaksi')
      )
    );
  }

  function renderBanners() {
    const out = [];
    if (data.errors.length > 0) {
      out.push(
        el(
          'div',
          { className: 'banner-error', role: 'alert' },
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, icon('info', 16, '#F26444'), el('span', { text: `Sebagian data gagal dimuat (${data.errors.join(', ')}).` })),
          el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Coba lagi', onClick: () => reloadDashboard() })
        )
      );
    } else if (data.summary && Number(data.summary.totalIncome) === 0 && Number(data.summary.transactionCount) === 0) {
      out.push(
        el(
          'div',
          { className: 'banner-info' },
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
            iconChip('info', { size: 32, iconSize: 16, bg: '#FFFFFF', color: '#1D7A62' }),
            el('span', { style: { fontWeight: '500' }, text: 'Belum ada uang bulanan pada periode ini. Atur uang bulanan untuk memulai alokasi kantong.' })
          ),
          el('a', { href: '#/kantong', className: 'btn btn-primary btn-sm', text: 'Atur uang bulanan' })
        )
      );
    }
    return out;
  }

  function renderTotalUang() {
    const { year, month } = getMonthBounds(selectedPeriod);
    const grandTotal = Number(data.summary?.grandTotal || 0);
    const mainBalance = Number(data.summary?.mainBalance || 0);
    const pocketsTotal = Number(data.summary?.pocketsTotal || 0);

    return el(
      'section',
      { id: 'z1-total-uang', className: 'card z1-card' },
      el(
        'div',
        { className: 'card-head' },
        el('div', {}, el('h2', { className: 'card-title', text: 'Total Uang' }), el('p', { className: 'card-sub', text: 'Saldo utama + semua kantong' })),
        el('a', { href: '#/kantong', className: 'icon-btn', 'aria-label': 'Lihat halaman Kantong' }, icon('arrow-ur', 16))
      ),
      el(
        'div',
        { className: 'z1-hero' },
        el('span', { className: 'z1-period-tag num', text: formatPeriodLabel(year, month, true) }),
        el('div', { className: 'z1-amount num', text: formatRupiah(grandTotal) }),
        el('div', { className: 'z1-divider' }),
        el(
          'div',
          { className: 'z1-meta-grid' },
          el('div', {}, el('div', { className: 'z1-meta-label', text: 'Saldo utama' }), el('div', { className: 'z1-meta-val num', text: formatRupiah(mainBalance) })),
          el('div', {}, el('div', { className: 'z1-meta-label', text: 'Total kantong' }), el('div', { className: 'z1-meta-val num', text: formatRupiah(pocketsTotal) }))
        )
      )
    );
  }

  function renderWeeklyStat() {
    const wc = data.weekCompare;
    const current = Number(wc?.current || 0);
    const delta = wc?.delta_pct;

    let tagEl = null;
    if (delta === null || delta === undefined || Number.isNaN(Number(delta))) {
      tagEl = el('span', { className: 'tag-data num', style: { backgroundColor: '#E2E8E6', color: '#13201C' }, text: '—' });
    } else {
      const isUp = Number(delta) > 0;
      const pctText = `${Math.abs(Number(delta)).toFixed(1).replace('.', ',')}%`;
      tagEl = el(
        'span',
        {
          className: 'tag-data num',
          style: {
            backgroundColor: isUp ? '#F26444' : '#1D7A62',
            color: '#FFFFFF',
          },
        },
        icon(isUp ? 'arrow-up' : 'arrow-down', 12, '#FFFFFF'),
        pctText
      );
    }

    return el(
      'section',
      { id: 'z2-stat-pengeluaran', className: 'card-stat z2-card' },
      el('div', { className: 'z2-top' }, el('span', { className: 'z2-label', text: 'Pengeluaran minggu ini' }), tagEl),
      el('div', { className: 'z2-bottom' }, el('span', { className: 'z2-kpi num', text: formatRupiah(current) }), el('span', { className: 'z2-sub', text: 'vs minggu lalu' }))
    );
  }

  function renderBarCard() {
    const chartWrap = el('div', { className: 'z3-chart-wrap' });
    const canvas = el('canvas', { 'aria-label': 'Grafik pengeluaran per bulan' });
    const tooltipBox = el('div', { className: 'chart-tooltip-box num', style: { display: 'none' } });
    chartWrap.append(canvas, tooltipBox);

    const card = el(
      'section',
      { id: 'z3-bar-pengeluaran', className: 'card z3-card' },
      el(
        'div',
        { className: 'card-head' },
        el(
          'div',
          { className: 'z3-head-left' },
          iconChip('bars', { size: 36, iconSize: 16, bg: '#F5F8F7', color: '#13201C' }),
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: 'Pengeluaran per Bulan' }),
            el('p', {
              className: 'card-sub',
              text:
                barMode === 'monthly'
                  ? 'Enam bulan terakhir, bulan ini berjalan'
                  : `Januari sampai Desember ${getMonthBounds(selectedPeriod).year}`,
            })
          )
        ),
        el(
          'div',
          { className: 'z3-head-right' },
          el(
            'div',
            { className: 'segmented', role: 'tablist', 'aria-label': 'Periode grafik' },
            el('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': String(barMode === 'monthly'),
              className: `segmented-item${barMode === 'monthly' ? ' is-active' : ''}`,
              text: 'Bulanan',
              onClick: async () => {
                if (barMode === 'monthly') return;
                barMode = 'monthly';
                renderDashboard();
              },
            }),
            el('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': String(barMode === 'yearly'),
              className: `segmented-item${barMode === 'yearly' ? ' is-active' : ''}`,
              text: 'Tahunan',
              onClick: async () => {
                if (barMode === 'yearly') return;
                barMode = 'yearly';
                await fetchYearlyTrend();
                if (!aborted) renderDashboard();
              },
            })
          ),
          el('a', { href: '#/laporan', className: 'icon-btn', 'aria-label': 'Buka Laporan' }, icon('arrow-ur', 16))
        )
      ),
      chartWrap
    );

    requestAnimationFrame(() => {
      if (aborted) return;
      initBarChart(canvas, chartWrap, tooltipBox);
    });

    return card;
  }

  function initBarChart(canvas, wrap, tooltipBox) {
    if (barChart) {
      barChart.destroy();
      barChart = null;
    }

    const rawSeries =
      barMode === 'monthly'
        ? data.trendMonthly.map((r) => ({
            label: getShortMonthName(Number(String(r.period).split('-')[1])),
            period: r.period,
            value: Number(r.expense || 0),
          }))
        : data.trendYearly.map((r) => ({
            label: getShortMonthName(Number(String(r.bucket).split('-')[1])),
            period: String(r.bucket).slice(0, 7),
            value: Number(r.keluar || 0),
          }));

    if (rawSeries.length === 0) {
      wrap.replaceChildren(buildEmptyState('bars', 'Belum ada data grafik', 'Catat transaksi pertama untuk melihat tren pengeluaran.'));
      return;
    }

    if (!window.Chart) {
      wrap.replaceChildren(buildEmptyState('bars', 'Grafik tidak tersedia', 'Gagal memuat pustaka Chart.js dari CDN.'));
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const hatchLight = createHatchPattern(ctx, '#B2DFD2', '#9DD3C3');
    const hatchDark = createHatchPattern(ctx, '#1D7A62', '#145343');

    const activeIdx = Math.max(
      0,
      rawSeries.findIndex((d) => d.period === selectedPeriod)
    );
    const resolvedActive = rawSeries[activeIdx]?.period === selectedPeriod ? activeIdx : rawSeries.length - 1;

    const placeTooltip = (chart, idx) => {
      const meta = chart.getDatasetMeta(0);
      const bar = meta?.data?.[idx];
      if (!bar) {
        tooltipBox.style.display = 'none';
        return;
      }
      tooltipBox.textContent = formatShortRupiah(rawSeries[idx]?.value || 0);
      tooltipBox.style.left = `${bar.x}px`;
      tooltipBox.style.top = `${Math.max(28, bar.y - 10)}px`;
      tooltipBox.style.display = 'inline-flex';
    };

    const labels = rawSeries.map((d) => d.label);
    const values = rawSeries.map((d) => d.value);
    const maxVal = Math.max(...values, 1_000_000);
    const niceMax = Math.ceil(maxVal / 1_000_000) * 1_000_000;

    barChart = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            data: values,
            backgroundColor: values.map((_v, i) => (i === resolvedActive ? hatchDark : hatchLight)),
            borderRadius: { topLeft: 6, topRight: 6, bottomLeft: 0, bottomRight: 0 },
            borderSkipped: 'bottom',
            maxBarThickness: barMode === 'monthly' ? 48 : 30,
            categoryPercentage: 0.72,
            barPercentage: 0.85,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        layout: { padding: { top: 40, left: 0, right: 8, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false,
            external: (context) => {
              const activeEls = context.tooltip?.dataPoints;
              if (activeEls && activeEls.length > 0) {
                placeTooltip(context.chart, activeEls[0].dataIndex);
              } else {
                placeTooltip(context.chart, resolvedActive);
              }
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: (c) => (c.index === resolvedActive ? '#13201C' : '#647470'),
              font: (c) => ({
                family: 'Plus Jakarta Sans, sans-serif',
                size: 11,
                weight: c.index === resolvedActive ? '600' : '400',
              }),
            },
          },
          y: {
            beginAtZero: true,
            max: niceMax,
            border: { display: false },
            grid: { color: '#E2E8E6', lineWidth: 1 },
            ticks: {
              stepSize: Math.max(500_000, Math.round(niceMax / 3 / 500_000) * 500_000),
              color: '#647470',
              font: { family: 'Plus Jakarta Sans, sans-serif', size: 11 },
              callback: (v) => {
                const n = Number(v);
                if (n === 0) return '0';
                if (n >= 1_000_000) {
                  const jt = n / 1_000_000;
                  return `${jt % 1 === 0 ? jt : jt.toFixed(1).replace('.', ',')}jt`;
                }
                return `${Math.round(n / 1_000)}rb`;
              },
            },
          },
        },
        onHover: (_evt, elements, chart) => {
          if (elements && elements.length > 0) {
            placeTooltip(chart, elements[0].index);
          } else {
            placeTooltip(chart, resolvedActive);
          }
        },
      },
    });

    requestAnimationFrame(() => {
      if (barChart) placeTooltip(barChart, resolvedActive);
    });
  }

  function renderBalanceTrendCard() {
    const grandTotal = Number(data.summary?.grandTotal || 0);
    const { head, tail } = splitTrailingZeroes(grandTotal);
    const wrap = el('div', { className: 'z4-chart-wrap' });
    const canvas = el('canvas', { 'aria-label': 'Grafik tren saldo total' });
    wrap.appendChild(canvas);

    const card = el(
      'section',
      { id: 'z4-area-tren', className: 'card z4-card' },
      el(
        'div',
        { className: 'card-head' },
        el('div', {}, el('h2', { className: 'card-title', text: 'Tren Saldo Total' }), el('p', { className: 'card-sub', text: formatSubtitleRange(data.balanceTrend, selectedPeriod) })),
        el('a', { href: '#/laporan', className: 'icon-btn', 'aria-label': 'Lihat laporan tren' }, icon('arrow-ur', 16))
      ),
      el(
        'div',
        { className: 'z4-center' },
        el('div', { className: 'z4-center-label', text: 'Saldo saat ini' }),
        el('div', { className: 'z4-amount num' }, head, tail ? el('span', { className: 'z4-amount-tail', text: tail }) : '')
      ),
      wrap,
      el(
        'div',
        { className: 'z4-actions' },
        el('a', { href: '#/kantong', className: 'btn btn-primary' }, icon('arrow-up', 16, '#FFFFFF'), 'Transfer'),
        el('a', { href: '#/transaksi', className: 'btn btn-secondary' }, icon('arrow-down', 16, '#13201C'), 'Catat')
      )
    );

    requestAnimationFrame(() => {
      if (aborted) return;
      initAreaChart(canvas, wrap);
    });

    return card;
  }

  function initAreaChart(canvas, wrap) {
    if (areaChart) {
      areaChart.destroy();
      areaChart = null;
    }

    if (!Array.isArray(data.balanceTrend) || data.balanceTrend.length === 0) {
      wrap.replaceChildren(el('div', { className: 'empty-state', style: { padding: '12px' } }, el('div', { className: 'empty-state-text', text: 'Belum ada data tren saldo bulan ini.' })));
      return;
    }

    if (!window.Chart) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const grad = ctx.createLinearGradient(0, 0, 0, wrap.clientHeight || 100);
    grad.addColorStop(0, 'rgba(39, 165, 131, 0.38)');
    grad.addColorStop(1, 'rgba(39, 165, 131, 0)');

    areaChart = new window.Chart(ctx, {
      type: 'line',
      data: {
        labels: data.balanceTrend.map((p) => formatDayMonthWib(p.date)),
        datasets: [
          {
            data: data.balanceTrend.map((p) => Number(p.total || 0)),
            borderColor: '#1D7A62',
            borderWidth: 2.5,
            backgroundColor: grad,
            fill: true,
            tension: 0.4,
            pointRadius: 0,
            pointHoverRadius: 4,
            pointHoverBackgroundColor: '#1D7A62',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#145343',
            cornerRadius: 6,
            padding: 8,
            displayColors: false,
            callbacks: {
              label: (ctxItem) => formatRupiah(ctxItem.raw),
            },
          },
        },
        scales: {
          x: { display: false },
          y: { display: false },
        },
        interaction: { intersect: false, mode: 'index' },
      },
    });
  }

  function renderRecentTransactions() {
    const head = el(
      'div',
      { className: 'card-head' },
      el('div', {}, el('h2', { className: 'card-title', text: 'Transaksi Terbaru' }), el('p', { className: 'card-sub', text: 'Dari WhatsApp dan dashboard' })),
      el('a', { href: '#/transaksi', className: 'icon-btn', 'aria-label': 'Lihat semua transaksi' }, icon('arrow-ur', 16))
    );

    if (data.transactions.length === 0) {
      return el(
        'section',
        { id: 'z5-tabel-transaksi', className: 'card z5-card' },
        head,
        buildEmptyState('list', 'Belum ada transaksi', 'Transaksi terbaru dari WhatsApp dan dashboard akan muncul di sini.', 'Catat Transaksi', '#/transaksi')
      );
    }

    const tbody = el('tbody');
    for (const tx of data.transactions.slice(0, 4)) {
      const catName = tx.category_name || (tx.type === 'masuk' ? 'Pemasukan' : 'Lainnya');
      const meta = getCategoryMeta(catName, tx.type);
      const isAi = tx.ai_confidence !== null && tx.ai_confidence !== undefined;
      const isIncome = tx.type === 'masuk';
      const amountText = `${isIncome ? '+' : '−'}${formatRupiah(tx.amount)}`;

      const row = el(
        'tr',
        { className: 'tx-row' },
        el(
          'td',
          {},
          el(
            'div',
            { className: 'tx-cell-note' },
            iconChip(meta.icon, { size: 32, iconSize: 16, bg: meta.bg, color: meta.color }),
            el(
              'div',
              { style: { minWidth: '0' } },
              el(
                'div',
                { className: 'tx-note-title-row' },
                el('span', { className: 'tx-note-title', text: tx.note || catName }),
                isAi ? el('span', { className: 'tag-data', style: { backgroundColor: '#E3F4EE', color: '#1D7A62' }, text: 'AI' }) : null
              ),
              el('div', { className: 'tx-note-sub', text: catName })
            )
          )
        ),
        el('td', { className: 'num', text: formatDayMonthWib(tx.tx_date) }),
        el('td', { className: 'num', text: formatTimeWib(tx.created_at) }),
        el('td', { text: tx.pocket_name || 'Saldo utama' }),
        el('td', {
          className: 'is-right num',
          style: { fontWeight: '600', color: isIncome ? '#1D7A62' : '#13201C' },
          text: amountText,
        })
      );
      tbody.appendChild(row);
    }

    return el(
      'section',
      { id: 'z5-tabel-transaksi', className: 'card z5-card' },
      head,
      el(
        'div',
        { className: 'tx-table-wrap', 'data-lenis-prevent': '' },
        el(
          'table',
          { className: 'tx-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', { text: 'Catatan' }),
              el('th', { text: 'Tanggal' }),
              el('th', { text: 'Jam' }),
              el('th', { text: 'Kantong' }),
              el('th', { className: 'is-right', text: 'Nominal' })
            )
          ),
          tbody
        )
      )
    );
  }

  function renderPocketsCard() {
    const { year, month } = getMonthBounds(selectedPeriod);
    const head = el(
      'div',
      { className: 'card-head' },
      el('div', {}, el('h2', { className: 'card-title', text: 'Kantong' }), el('p', { className: 'card-sub', text: `Sisa bulan ini, ${formatPeriodLabel(year, month)}` })),
      el('a', { href: '#/kantong', className: 'icon-btn', 'aria-label': 'Kelola kantong' }, icon('arrow-ur', 16))
    );

    if (data.pockets.length === 0) {
      return el(
        'section',
        { id: 'z6-daftar-kantong', className: 'card z6-card' },
        head,
        buildEmptyState('wallet', 'Belum ada kantong', 'Tambahkan kantong untuk membagi alokasi uang bulanan.', 'Tambah Kantong', '#/kantong')
      );
    }

    const list = el('div', { className: 'z6-list', 'data-lenis-prevent': '' });
    for (const p of data.pockets) {
      const meta = getPocketMeta(p.pocketName);
      const alloc = Number(p.allocAmount || 0);
      const rollover = Number(p.rolloverIn || 0);
      const spent = Number(p.spent || 0);
      const balance = Number(p.balance || 0);
      const fund = alloc + rollover;
      const pctSpent = fund > 0 ? Math.min(100, Math.max(0, (spent / fund) * 100)) : 0;
      const isLow = fund > 0 && balance < fund * 0.2;
      const rolloverText = p.rolloverMode === 'return' ? 'dikembalikan' : 'dibawa';

      list.appendChild(
        el(
          'div',
          {},
          el(
            'div',
            { className: 'pocket-item-top' },
            iconChip(meta.icon, { size: 40, iconSize: 20, bg: meta.bg, color: meta.color }),
            el(
              'div',
              { className: 'pocket-item-info' },
              el('div', { className: 'pocket-item-name', text: p.pocketName }),
              el('div', { className: 'pocket-item-sub num', text: `dari ${formatRupiah(fund)}, ${rolloverText}` })
            ),
            el(
              'div',
              { className: 'pocket-item-right' },
              el('div', { className: 'pocket-item-bal num', text: formatRupiah(balance) }),
              isLow ? el('span', { className: 'tag-data', style: { backgroundColor: '#FDECE8', color: '#13201C' }, text: 'Menipis' }) : null
            )
          ),
          el(
            'div',
            { className: 'progress-track', role: 'progressbar', 'aria-valuenow': String(Math.round(pctSpent)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
            el('div', { className: `progress-fill${isLow ? ' is-low' : ''}`, style: { width: `${pctSpent}%` } })
          )
        )
      );
    }

    return el('section', { id: 'z6-daftar-kantong', className: 'card z6-card' }, head, list);
  }

  function renderMiniCalendar() {
    const { year, month, lastDay } = getMonthBounds(calMonth);
    const firstJsDay = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Min..6=Sab
    const leadingBlanks = (firstJsDay + 6) % 7; // Senin = 0

    // Petakan penanda titik per tanggal (event biru, tugas hijau, catatan kuning)
    const markers = new Map();
    for (const item of data.calendarItems) {
      const ds = getItemDateStr(item);
      if (!ds) continue;
      if (!markers.has(ds)) markers.set(ds, new Set());
      markers.get(ds).add(item.kind);
    }

    const grid = el('div', { className: 'x1-cal-grid' });
    for (const d of DOW_LABELS) {
      grid.appendChild(el('div', { className: 'x1-cal-dow', text: d }));
    }
    for (let i = 0; i < leadingBlanks; i += 1) {
      grid.appendChild(el('span'));
    }
    for (let day = 1; day <= lastDay; day += 1) {
      const dateStr = `${calMonth}-${String(day).padStart(2, '0')}`;
      const isToday = dateStr === todayStr;
      const isSelected = dateStr === selectedDate;
      const dayKinds = markers.get(dateStr);

      const dotNodes = [];
      if (dayKinds && !isToday) {
        if (dayKinds.has('event')) dotNodes.push(el('span', { className: 'x1-cal-dot', style: { backgroundColor: '#3B7DED' } }));
        if (dayKinds.has('task')) dotNodes.push(el('span', { className: 'x1-cal-dot', style: { backgroundColor: '#1D7A62' } }));
        if (dayKinds.has('note')) dotNodes.push(el('span', { className: 'x1-cal-dot', style: { backgroundColor: '#F59E0B' } }));
      }

      grid.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `x1-cal-day num${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}`,
            'aria-label': formatDateIndo(dateStr),
            'aria-pressed': String(isSelected),
            onClick: () => {
              selectedDate = dateStr;
              renderBottomRowOnly();
            },
          },
          String(day),
          dotNodes.length > 0 ? el('span', { className: 'x1-cal-dots', 'aria-hidden': 'true' }, ...dotNodes) : null
        )
      );
    }

    return el(
      'section',
      { id: 'x1-kalender-mini', className: 'card x1-cal-card' },
      el(
        'div',
        { className: 'card-head', style: { alignItems: 'center' } },
        el('h2', { className: 'card-title num', text: formatPeriodLabel(year, month) }),
        el(
          'div',
          { className: 'x1-cal-nav' },
          el('button', { type: 'button', className: 'icon-btn icon-btn-sm', 'aria-label': 'Bulan sebelumnya', onClick: () => fetchCalendarMonth(shiftPeriod(calMonth, -1)) }, icon('chev-left', 16)),
          el('button', { type: 'button', className: 'icon-btn icon-btn-sm', 'aria-label': 'Bulan berikutnya', onClick: () => fetchCalendarMonth(shiftPeriod(calMonth, 1)) }, icon('chev-right', 16))
        )
      ),
      grid
    );
  }

  async function toggleTaskComplete(item) {
    if (item.kind !== 'task' || item.virtual || item.status === 'done') return;
    const prevStatus = item.status;
    item.status = 'done';
    renderBottomRowOnly();
    try {
      await api.post(`/api/events/${item.id}/complete`, {});
      showToast('Tugas ditandai selesai.', 'success');
    } catch (err) {
      item.status = prevStatus;
      renderBottomRowOnly();
      showToast(err?.message || 'Gagal memperbarui status tugas.', 'error');
    }
  }

  function renderAgendaCard() {
    const dayItems = data.calendarItems.filter((it) => {
      if (getItemDateStr(it) !== selectedDate) return false;
      if (agendaFilter === 'all') return true;
      return it.kind === agendaFilter;
    });

    const filters = [
      { key: 'all', label: 'Semua' },
      { key: 'event', label: 'Event' },
      { key: 'task', label: 'Tugas' },
      { key: 'note', label: 'Catatan' },
    ];

    const seg = el(
      'div',
      { className: 'segmented', role: 'tablist', 'aria-label': 'Filter agenda' },
      ...filters.map((f) =>
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(agendaFilter === f.key),
          className: `segmented-item${agendaFilter === f.key ? ' is-active' : ''}`,
          text: f.label,
          onClick: () => {
            agendaFilter = f.key;
            renderBottomRowOnly();
          },
        })
      )
    );

    const head = el(
      'div',
      { className: 'card-head' },
      el('div', {}, el('h2', { className: 'card-title', text: selectedDate === todayStr ? 'Agenda Hari Ini' : 'Agenda Tanggal Ini' }), el('p', { className: 'card-sub', text: formatDateIndo(selectedDate) })),
      el('div', { className: 'x1-agenda-controls' }, seg, el('a', { href: '#/kalender', className: 'btn btn-soft' }, icon('plus', 16, '#1D7A62'), 'Tambah'))
    );

    if (dayItems.length === 0) {
      return el(
        'section',
        { id: 'x1-agenda-hari-ini', className: 'card x1-agenda-card' },
        head,
        buildEmptyState('calendar', 'Belum ada agenda', 'Tidak ada event, tugas, atau catatan pada tanggal ini.', 'Buka Kalender', '#/kalender')
      );
    }

    const list = el('div', { className: 'x1-agenda-list', 'data-lenis-prevent': '' });
    for (const item of dayItems) {
      const isDone = item.status === 'done';
      let chipMeta = { icon: 'calendar', bg: '#E8F0FD', color: '#3B7DED' };
      let statusLabel = 'Menunggu';
      let statusBg = '#E8F0FD';
      let subLabel = item.recurring ? 'Event, berulang' : 'Event';

      if (item.kind === 'task') {
        chipMeta = { icon: 'check-circle', bg: '#E3F4EE', color: '#1D7A62' };
        statusLabel = isDone ? 'Selesai' : 'Belum selesai';
        statusBg = isDone ? '#E3F4EE' : '#FDECE8';
        subLabel = item.recurring ? 'Tugas, berulang' : 'Tugas';
      } else if (item.kind === 'note') {
        chipMeta = { icon: 'note', bg: '#FEF3C7', color: '#F59E0B' };
        statusLabel = 'Catatan';
        statusBg = '#FEF3C7';
        subLabel = 'Catatan';
      } else if (isDone) {
        statusLabel = 'Selesai';
        statusBg = '#E3F4EE';
      }

      const canCheck = item.kind === 'task' && !item.virtual && !isDone;
      const checkBtn = el(
        'button',
        {
          type: 'button',
          className: `agenda-check${isDone ? ' is-checked' : ''}`,
          disabled: !canCheck && !isDone,
          'aria-label': isDone ? 'Sudah selesai' : `Tandai ${item.title} selesai`,
          onClick: canCheck ? () => toggleTaskComplete(item) : null,
        },
        isDone ? icon('check', 16, '#FFFFFF') : null
      );

      list.appendChild(
        el(
          'div',
          { className: 'agenda-row' },
          iconChip(chipMeta.icon, { size: 40, iconSize: 20, bg: chipMeta.bg, color: chipMeta.color }),
          el('div', { style: { minWidth: '0' } }, el('div', { className: 'agenda-title', text: item.title }), el('div', { className: 'agenda-sub', text: subLabel })),
          el('div', { className: 'agenda-time num', text: formatAgendaTime(item) }),
          el('div', { style: { display: 'flex', justifyContent: 'flex-start' } }, el('span', { className: 'tag-status', style: { backgroundColor: statusBg }, text: statusLabel })),
          checkBtn
        )
      );
    }

    return el('section', { id: 'x1-agenda-hari-ini', className: 'card x1-agenda-card' }, head, list);
  }

  function renderBottomRowOnly() {
    const bottomEl = container.querySelector('#dash-bottom-row');
    if (!bottomEl) {
      renderDashboard();
      return;
    }
    bottomEl.replaceChildren(renderMiniCalendar(), renderAgendaCard());
  }

  function renderDashboard() {
    destroyCharts();
    container.replaceChildren();

    const banners = renderBanners();
    const root = el(
      'div',
      { className: 'dash-page' },
      renderHeader(),
      ...banners,
      el(
        'div',
        { className: 'dash-main-grid' },
        el(
          'div',
          { className: 'dash-left-col' },
          el('div', { className: 'dash-top-subgrid' }, el('div', { className: 'dash-z12-stack' }, renderTotalUang(), renderWeeklyStat()), renderBarCard()),
          renderRecentTransactions()
        ),
        el('div', { className: 'dash-right-col' }, renderBalanceTrendCard(), renderPocketsCard())
      ),
      el('div', { id: 'dash-bottom-row', className: 'dash-bottom-grid' }, renderMiniCalendar(), renderAgendaCard())
    );

    container.appendChild(root);
  }

  async function reloadDashboard() {
    destroyCharts();
    container.replaceChildren(buildSkeletonView());
    const ok = await fetchAll();
    if (ok && !aborted) {
      if (barMode === 'yearly') await fetchYearlyTrend();
      renderDashboard();
    }
  }

  // Render awal: skeleton statis -> muat data -> render semua zona
  await reloadDashboard();

  return () => {
    aborted = true;
    activeAbort?.abort();
    destroyCharts();
  };
}
