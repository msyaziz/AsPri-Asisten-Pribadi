/**
 * Halaman Transaksi (#/transaksi) — mengikuti 02-transaksi.desktop.svg, design-system.md, dan rules.md.
 * - Paginasi server-side (10 baris per halaman agar pas dengan tinggi kartu desain, <= 50).
 * - AutoAnimate dipasang lazy pada tbody (rules.md §3.3), dinonaktifkan saat render ulang filter/halaman.
 * - Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { state, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import {
  formatRupiah,
  formatPeriodLabel,
  shiftPeriod,
  getWibToday,
  formatDayMonthWib,
  formatTimeWib,
} from '../utils/format.js';
import { getCategoryMeta } from '../components/categoryMeta.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

const PAGE_LIMIT = 10;

const SOURCE_META = {
  teks: { label: 'WhatsApp', bg: '#E3F4EE' },
  dashboard: { label: 'Dashboard', bg: '#E8F0FD' },
  struk: { label: 'Struk', bg: '#FEF3C7' },
  recurring: { label: 'Berulang', bg: '#E2E8E6' },
};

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

function getElapsedDaysText(periodStr, todayStr) {
  const { lastDay } = getMonthBounds(periodStr);
  const todayPeriod = todayStr.slice(0, 7);
  if (periodStr === todayPeriod) {
    return `${Number(todayStr.slice(8, 10))} hari berjalan`;
  }
  if (periodStr < todayPeriod) {
    return `${lastDay} hari penuh`;
  }
  return 'Belum dimulai';
}

function formatAiConfidence(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (Number.isNaN(num)) return null;
  const pct = num <= 1 ? Math.round(num * 100) : Math.round(num);
  return `AI ${pct}%`;
}

function buildSkeleton() {
  const card = (h) => el('div', { className: 'card', style: { height: `${h}px` } }, el('div', { className: 'skel', style: { width: '40%', height: '14px', marginBottom: '12px' } }), el('div', { className: 'skel', style: { width: '80%', height: '24px' } }));
  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Transaksi' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '180px', height: '36px' } }), el('div', { className: 'skel', style: { width: '320px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '200px', height: '40px' } }), el('div', { className: 'skel', style: { width: '144px', height: '40px' } }), el('div', { className: 'skel', style: { width: '192px', height: '40px' } }))
    ),
    el('div', { className: 'txp-stats-grid' }, card(96), card(96), card(96), card(96)),
    el('div', { className: 'skel', style: { width: '100%', height: '80px', borderRadius: '16px', marginBottom: '24px' } }),
    el('div', { className: 'skel', style: { width: '100%', height: '560px', borderRadius: '20px' } })
  );
}

function buildEmptyState(hasFilters, onReset, onAdd) {
  return el(
    'div',
    { className: 'empty-state', style: { minHeight: '280px' } },
    el('span', { className: 'empty-state-chip' }, icon('list', 20, '#1D7A62')),
    el('div', { className: 'empty-state-title', text: hasFilters ? 'Transaksi tidak ditemukan' : 'Belum ada transaksi' }),
    el('div', {
      className: 'empty-state-text',
      text: hasFilters
        ? 'Coba ubah kata kunci atau reset filter pencarian.'
        : 'Tambahkan transaksi pertama dari dashboard atau kirim chat ke bot WhatsApp.',
    }),
    hasFilters
      ? el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Reset filter', onClick: onReset })
      : el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Tambah Transaksi', onClick: onAdd })
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let aborted = false;
  let activeAbort = null;
  let searchTimer = null;
  let animCtl = null;
  let currentTbody = null;

  const filters = {
    period: state.selectedPeriod || todayStr.slice(0, 7),
    q: '',
    pocketId: '',
    categoryId: '',
    type: '',
    aiOnly: false,
    showDeleted: false,
    page: 1,
  };

  const data = {
    summary: null,
    periods: [],
    pockets: [],
    categories: [],
    transactions: [],
    total: 0,
    totalPages: 1,
    error: null,
  };

  let shellBuilt = false;
  let headerSlot = null;
  let errorSlot = null;
  let statsSlot = null;
  let filterSlot = null;
  let tableSlot = null;

  function newSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function disableAnimTemporarily(fn) {
    animCtl?.disable();
    fn();
    requestAnimationFrame(() => {
      if (!aborted) animCtl?.enable();
    });
  }

  function buildTxQuery() {
    const qs = new URLSearchParams();
    qs.set('period', filters.period);
    qs.set('page', String(filters.page));
    qs.set('limit', String(PAGE_LIMIT));
    if (filters.q.trim()) qs.set('q', filters.q.trim());
    if (filters.pocketId) qs.set('pocketId', filters.pocketId);
    if (filters.categoryId) qs.set('categoryId', filters.categoryId);
    if (filters.type) qs.set('type', filters.type);
    if (filters.aiOnly) qs.set('aiOnly', 'true');
    if (filters.showDeleted) qs.set('deleted', 'all');
    return qs.toString();
  }

  async function loadMeta(signal) {
    const [periodsRes, pocketsRes, catRes] = await Promise.allSettled([
      api.get('/api/periods', { signal }),
      api.get(`/api/pockets?period=${filters.period}`, { signal }),
      api.get('/api/categories?activeOnly=false', { signal }),
    ]);
    if (aborted || signal.aborted) return;
    if (periodsRes.status === 'fulfilled' && periodsRes.value?.ok && Array.isArray(periodsRes.value.data)) {
      data.periods = periodsRes.value.data;
    }
    if (pocketsRes.status === 'fulfilled' && pocketsRes.value?.ok && Array.isArray(pocketsRes.value.data)) {
      data.pockets = pocketsRes.value.data;
    }
    if (catRes.status === 'fulfilled' && catRes.value?.ok && Array.isArray(catRes.value.data)) {
      data.categories = catRes.value.data;
    }
  }

  async function loadDynamic({ animate = false } = {}) {
    const signal = newSignal();
    data.error = null;

    const [sumRes, txRes] = await Promise.allSettled([
      api.get(`/api/summary?period=${filters.period}`, { signal }),
      api.get(`/api/transactions?${buildTxQuery()}`, { signal }),
    ]);

    if (aborted || signal.aborted) return;

    if (sumRes.status === 'fulfilled' && sumRes.value?.ok) {
      data.summary = sumRes.value.data;
    } else if (sumRes.status === 'rejected' && sumRes.reason?.name !== 'AbortError') {
      data.error = sumRes.reason?.message || 'Gagal memuat ringkasan transaksi.';
    }

    if (txRes.status === 'fulfilled' && txRes.value?.ok && txRes.value.data) {
      data.transactions = Array.isArray(txRes.value.data.transactions) ? txRes.value.data.transactions : [];
      data.total = Number(txRes.value.data.total || 0);
      data.totalPages = Math.max(1, Number(txRes.value.data.totalPages || 1));
    } else if (txRes.status === 'rejected' && txRes.reason?.name !== 'AbortError') {
      data.error = txRes.reason?.message || 'Gagal memuat daftar transaksi.';
    }

    renderHeader();
    renderError();
    renderStats();
    renderTable({ animate });
  }

  async function refreshAll({ reloadMeta = false, animate = false } = {}) {
    if (reloadMeta) {
      const sig = newSignal();
      await loadMeta(sig);
      if (aborted || sig.aborted) return;
      renderFilters();
    }
    await loadDynamic({ animate });
  }

  function hasActiveFilters() {
    return Boolean(
      filters.q.trim() ||
        filters.pocketId ||
        filters.categoryId ||
        filters.type ||
        filters.aiOnly ||
        filters.showDeleted
    );
  }

  function resetFilters() {
    filters.q = '';
    filters.pocketId = '';
    filters.categoryId = '';
    filters.type = '';
    filters.aiOnly = false;
    filters.showDeleted = false;
    filters.page = 1;
    renderFilters();
    loadDynamic({ animate: false });
  }

  function renderHeader() {
    if (!headerSlot) return;
    const { year, month, from, to } = getMonthBounds(filters.period);
    const csvHref = `/api/export/transactions.csv?from=${from}&to=${to}`;

    headerSlot.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Transaksi' }),
          el('p', {
            className: 'dash-summary num',
            text: `Semua pemasukan dan pengeluaran, ${formatPeriodLabel(year, month)}`,
          })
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
                  filters.period = shiftPeriod(filters.period, -1);
                  filters.page = 1;
                  state.selectedPeriod = filters.period;
                  await refreshAll({ reloadMeta: true });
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
                  filters.period = shiftPeriod(filters.period, 1);
                  filters.page = 1;
                  state.selectedPeriod = filters.period;
                  await refreshAll({ reloadMeta: true });
                },
              },
              icon('chev-right', 16)
            )
          ),
          el('a', { href: csvHref, download: '', className: 'btn btn-secondary' }, icon('download', 16), 'Export CSV'),
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => openTransactionModal(null) },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Transaksi'
          )
        )
      )
    );
  }

  function renderError() {
    if (!errorSlot) return;
    if (!data.error) {
      errorSlot.replaceChildren();
      return;
    }
    errorSlot.replaceChildren(
      el(
        'div',
        { className: 'banner-error', role: 'alert' },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, icon('info', 16, '#F26444'), el('span', { text: data.error })),
        el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Coba lagi', onClick: () => loadDynamic() })
      )
    );
  }

  function renderStats() {
    if (!statsSlot) return;
    const s = data.summary;
    const expense = Number(s?.totalExpense || 0);
    const income = Number(s?.totalIncome || 0);
    const net = income - expense;
    const txCount = Number(s?.transactionCount || 0);
    const incomeCount = Number(s?.incomeCount || 0);
    const aiCount = Number(s?.aiCount || 0);
    const pctLeft = income > 0 ? Math.round((net / income) * 100) : null;

    const netPrefix = net > 0 ? '+' : net < 0 ? '−' : '';
    const netText = `${netPrefix}${formatRupiah(Math.abs(net))}`;

    statsSlot.replaceChildren(
      el(
        'section',
        { id: 'summary-stats', className: 'txp-stats-grid' },
        el(
          'div',
          { className: 'card-stat txp-stat-card' },
          el('div', { className: 'z2-label', text: 'Total pengeluaran' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(expense) }),
            el('span', { className: 'z2-sub num', text: getElapsedDaysText(filters.period, todayStr) })
          )
        ),
        el(
          'div',
          { className: 'card-stat txp-stat-card' },
          el('div', { className: 'z2-label', text: 'Total pemasukan' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(income) }),
            el('span', { className: 'z2-sub num', text: `${incomeCount} transaksi` })
          )
        ),
        el(
          'div',
          { className: 'card-stat txp-stat-card' },
          el('div', { className: 'z2-label', text: 'Selisih bersih' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', {
              className: 'z2-kpi num',
              style: { color: net > 0 ? '#1D7A62' : '#13201C' },
              text: netText,
            }),
            el('span', {
              className: 'z2-sub num',
              text: pctLeft === null ? '—' : `${pctLeft}% tersisa`,
            })
          )
        ),
        el(
          'div',
          { className: 'card-stat txp-stat-card' },
          el(
            'div',
            { className: 'z2-top' },
            el('span', { className: 'z2-label', text: 'Jumlah transaksi' }),
            el('span', {
              className: 'tag-data num',
              style: { backgroundColor: '#E3F4EE', color: '#1D7A62' },
              text: `${aiCount} ditebak AI`,
            })
          ),
          el('div', { className: 'z2-kpi num', text: String(txCount) })
        )
      )
    );
  }

  function renderFilters() {
    if (!filterSlot) return;

    const searchInput = el('input', {
      type: 'search',
      className: 'field-input txp-search-input',
      placeholder: 'Cari catatan atau kategori',
      'aria-label': 'Cari catatan atau kategori',
      value: filters.q,
    });
    searchInput.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        filters.q = searchInput.value;
        filters.page = 1;
        loadDynamic({ animate: false });
      }, 250);
    });

    // Kumpulkan opsi periode (periode DB + periode terpilih saat ini)
    const periodKeys = new Set([filters.period]);
    for (const p of data.periods) {
      periodKeys.add(`${p.year}-${String(p.month).padStart(2, '0')}`);
    }
    const sortedPeriods = Array.from(periodKeys).sort((a, b) => (a < b ? 1 : -1));

    const periodSelect = el(
      'select',
      {
        className: 'field-select txp-select',
        'aria-label': 'Filter periode',
        onChange: async (e) => {
          filters.period = e.target.value;
          filters.page = 1;
          state.selectedPeriod = filters.period;
          await refreshAll({ reloadMeta: true });
        },
      },
      ...sortedPeriods.map((pk) => {
        const [y, m] = pk.split('-').map(Number);
        return el('option', { value: pk, selected: pk === filters.period, text: formatPeriodLabel(y, m) });
      })
    );

    const pocketSelect = el(
      'select',
      {
        className: 'field-select txp-select',
        'aria-label': 'Filter kantong',
        onChange: (e) => {
          filters.pocketId = e.target.value;
          filters.page = 1;
          loadDynamic({ animate: false });
        },
      },
      el('option', { value: '', selected: filters.pocketId === '', text: 'Semua kantong' }),
      el('option', { value: 'null', selected: filters.pocketId === 'null', text: 'Saldo utama' }),
      ...data.pockets.map((p) =>
        el('option', {
          value: String(p.pocketId),
          selected: filters.pocketId === String(p.pocketId),
          text: p.pocketName,
        })
      )
    );

    const catSelect = el(
      'select',
      {
        className: 'field-select txp-select',
        'aria-label': 'Filter kategori',
        onChange: (e) => {
          filters.categoryId = e.target.value;
          filters.page = 1;
          loadDynamic({ animate: false });
        },
      },
      el('option', { value: '', selected: filters.categoryId === '', text: 'Semua kategori' }),
      ...data.categories.map((c) =>
        el('option', {
          value: String(c.id),
          selected: filters.categoryId === String(c.id),
          text: c.name,
        })
      )
    );

    const typeSelect = el(
      'select',
      {
        className: 'field-select txp-select txp-select-sm',
        'aria-label': 'Filter tipe',
        onChange: (e) => {
          filters.type = e.target.value;
          filters.page = 1;
          loadDynamic({ animate: false });
        },
      },
      el('option', { value: '', selected: filters.type === '', text: 'Semua tipe' }),
      el('option', { value: 'keluar', selected: filters.type === 'keluar', text: 'Pengeluaran' }),
      el('option', { value: 'masuk', selected: filters.type === 'masuk', text: 'Pemasukan' })
    );

    const aiCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: filters.aiOnly,
      onChange: (e) => {
        filters.aiOnly = e.target.checked;
        filters.page = 1;
        loadDynamic({ animate: false });
      },
    });

    const delCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: filters.showDeleted,
      onChange: (e) => {
        filters.showDeleted = e.target.checked;
        filters.page = 1;
        loadDynamic({ animate: false });
      },
    });

    filterSlot.replaceChildren(
      el(
        'section',
        { id: 'filter-bar', className: 'card txp-filter-card' },
        el(
          'div',
          { className: 'txp-search-wrap' },
          el('span', { className: 'txp-search-icon' }, icon('search', 16)),
          searchInput
        ),
        periodSelect,
        pocketSelect,
        catSelect,
        typeSelect,
        el('label', { className: 'txp-check-label' }, aiCheck, el('span', { text: 'Hanya tebakan AI' })),
        el('label', { className: 'txp-check-label' }, delCheck, el('span', { text: 'Tampilkan terhapus' }))
      )
    );
  }

  function buildRow(tx) {
    const isDeleted = Boolean(tx.deleted_at);
    const isIncome = tx.type === 'masuk';
    const catName = tx.category_name || (isIncome ? 'Pemasukan' : 'Lainnya');
    const meta = getCategoryMeta(catName, tx.type);
    const aiLabel = !isDeleted ? formatAiConfidence(tx.ai_confidence) : null;
    const srcMeta = SOURCE_META[tx.source] || { label: tx.source || 'Lainnya', bg: '#E2E8E6' };
    const amountText = `${isIncome ? '+' : '−'}${formatRupiah(tx.amount)}`;

    let sourceEl;
    if (tx.receipt_id) {
      sourceEl = el('button', {
        type: 'button',
        className: 'txp-source-tag txp-source-btn',
        style: { backgroundColor: srcMeta.bg },
        title: 'Lihat foto struk',
        text: srcMeta.label,
        onClick: () => openReceiptModal(tx),
      });
    } else {
      sourceEl = el('span', {
        className: 'txp-source-tag',
        style: { backgroundColor: srcMeta.bg },
        text: srcMeta.label,
      });
    }

    const actionsEl = isDeleted
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-sm',
            onClick: () => handleRestore(tx),
          },
          icon('undo', 16, '#1D7A62'),
          'Pulihkan'
        )
      : el(
          'div',
          { className: 'txp-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'icon-btn icon-btn-sm',
              'aria-label': `Edit ${tx.note || catName}`,
              onClick: () => openTransactionModal(tx),
            },
            icon('pencil', 16)
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'icon-btn icon-btn-sm',
              'aria-label': `Hapus ${tx.note || catName}`,
              onClick: () => handleDeletePrompt(tx),
            },
            icon('trash', 16)
          )
        );

    return el(
      'tr',
      {
        className: `txp-row${isDeleted ? ' is-deleted' : ''}`,
        dataset: { id: String(tx.id) },
      },
      el(
        'td',
        {},
        el(
          'div',
          { className: 'tx-cell-note' },
          iconChip(meta.icon, {
            size: 32,
            iconSize: 16,
            bg: isDeleted ? '#E2E8E6' : meta.bg,
            color: isDeleted ? '#647470' : meta.color,
          }),
          el(
            'div',
            { style: { minWidth: '0' } },
            el(
              'div',
              { className: 'tx-note-title-row' },
              el('span', { className: `tx-note-title${isDeleted ? ' txp-strike' : ''}`, text: tx.note || catName }),
              aiLabel
                ? el('span', {
                    className: 'tag-data num',
                    style: { backgroundColor: '#E3F4EE', color: '#1D7A62' },
                    text: aiLabel,
                  })
                : null
            ),
            el('div', { className: 'tx-note-sub', text: catName })
          )
        )
      ),
      el('td', { className: 'num', text: formatDayMonthWib(tx.tx_date) }),
      el('td', { className: 'num', text: formatTimeWib(tx.created_at) }),
      el('td', { text: tx.pocket_name || 'Saldo utama' }),
      el('td', {}, sourceEl),
      el('td', {
        className: `is-right num${isDeleted ? ' txp-strike' : ''}`,
        style: {
          fontWeight: '600',
          color: isDeleted ? '#647470' : isIncome ? '#1D7A62' : '#13201C',
        },
        text: amountText,
      }),
      el('td', { className: 'is-right' }, actionsEl)
    );
  }

  function buildPagination() {
    const startIdx = data.total === 0 ? 0 : (filters.page - 1) * PAGE_LIMIT + 1;
    const endIdx = Math.min(data.total, filters.page * PAGE_LIMIT);

    const btns = [];
    btns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'txp-page-btn',
          'aria-label': 'Halaman sebelumnya',
          disabled: filters.page <= 1,
          onClick: () => {
            filters.page = Math.max(1, filters.page - 1);
            loadDynamic({ animate: false });
          },
        },
        icon('chev-left', 16)
      )
    );

    const maxButtons = 5;
    let fromP = Math.max(1, filters.page - 2);
    let toP = Math.min(data.totalPages, fromP + maxButtons - 1);
    fromP = Math.max(1, toP - maxButtons + 1);

    for (let p = fromP; p <= toP; p += 1) {
      btns.push(
        el('button', {
          type: 'button',
          className: `txp-page-btn num${p === filters.page ? ' is-active' : ''}`,
          'aria-current': p === filters.page ? 'page' : null,
          text: String(p),
          onClick: () => {
            if (p === filters.page) return;
            filters.page = p;
            loadDynamic({ animate: false });
          },
        })
      );
    }

    btns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'txp-page-btn',
          'aria-label': 'Halaman berikutnya',
          disabled: filters.page >= data.totalPages,
          onClick: () => {
            filters.page = Math.min(data.totalPages, filters.page + 1);
            loadDynamic({ animate: false });
          },
        },
        icon('chev-right', 16)
      )
    );

    return el(
      'div',
      { className: 'txp-pagination' },
      el('div', {
        className: 'txp-page-info num',
        text: `Menampilkan ${startIdx} sampai ${endIdx} dari ${data.total} transaksi`,
      }),
      el('div', { className: 'txp-page-btns' }, ...btns)
    );
  }

  function renderTable({ animate = false } = {}) {
    if (!tableSlot) return;

    if (data.transactions.length === 0) {
      animCtl?.disable();
      animCtl = null;
      currentTbody = null;
      tableSlot.replaceChildren(
        el(
          'section',
          { id: 'tabel-transaksi', className: 'card txp-table-card' },
          buildEmptyState(hasActiveFilters(), resetFilters, () => openTransactionModal(null))
        )
      );
      return;
    }

    // Jika tabel sudah terpasang dan kita ingin animasi perubahan item tunggal
    if (animate && currentTbody && tableSlot.contains(currentTbody)) {
      const existingRows = new Map();
      for (const tr of Array.from(currentTbody.children)) {
        existingRows.set(tr.dataset.id, tr);
      }
      const nextIds = new Set(data.transactions.map((t) => String(t.id)));
      for (const [id, tr] of existingRows) {
        if (!nextIds.has(id)) tr.remove();
      }
      data.transactions.forEach((tx, idx) => {
        const id = String(tx.id);
        const newRow = buildRow(tx);
        const oldRow = existingRows.get(id);
        if (oldRow) {
          currentTbody.replaceChild(newRow, oldRow);
        } else {
          const ref = currentTbody.children[idx] || null;
          currentTbody.insertBefore(newRow, ref);
        }
      });
      const pagEl = tableSlot.querySelector('.txp-pagination');
      if (pagEl) pagEl.replaceWith(buildPagination());
      return;
    }

    // Render penuh (ganti filter / pindah halaman): tanpa animasi
    const tbody = el('tbody');
    for (const tx of data.transactions) {
      tbody.appendChild(buildRow(tx));
    }

    const card = el(
      'section',
      { id: 'tabel-transaksi', className: 'card txp-table-card' },
      el(
        'div',
        { className: 'txp-table-wrap', 'data-lenis-prevent': '' },
        el(
          'table',
          { className: 'txp-table' },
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
              el('th', { text: 'Sumber' }),
              el('th', { className: 'is-right', text: 'Nominal' }),
              el('th', { className: 'is-right', text: 'Aksi' })
            )
          ),
          tbody
        )
      ),
      buildPagination()
    );

    disableAnimTemporarily(() => {
      animCtl?.disable();
      animCtl = null;
      tableSlot.replaceChildren(card);
      currentTbody = tbody;
    });

    // Pasang AutoAnimate secara malas setelah DOM stabil (<= 50 anak)
    animateList(tbody).then((ctl) => {
      if (aborted || currentTbody !== tbody) {
        ctl?.disable();
        return;
      }
      animCtl = ctl;
    });
  }

  function openReceiptModal(tx) {
    if (!tx.receipt_id) return;
    let closeFn = () => {};
    const imgWrap = el('div', { style: { textAlign: 'center' } });
    const img = el('img', {
      className: 'receipt-img',
      src: `/api/receipts/${encodeURIComponent(tx.receipt_id)}/image`,
      loading: 'lazy',
      alt: `Bukti struk untuk ${tx.note || 'transaksi'}`,
    });
    img.addEventListener('error', () => {
      imgWrap.replaceChildren(
        el('div', { className: 'empty-state' }, el('span', { className: 'empty-state-chip' }, icon('info', 20, '#F26444')), el('div', { className: 'empty-state-title', text: 'Gambar struk tidak tersedia' }), el('div', { className: 'empty-state-text', text: 'Berkas fisik struk tidak ditemukan di server.' }))
      );
    });
    imgWrap.appendChild(img);

    closeFn = openModal({
      title: 'Bukti Struk',
      subtitle: `${tx.note || 'Transaksi'} — ${formatRupiah(tx.amount)} (${formatDayMonthWib(tx.tx_date)})`,
      width: 560,
      body: imgWrap,
      footer: [el('button', { type: 'button', className: 'btn btn-secondary', text: 'Tutup', onClick: () => closeFn() })],
    });
  }

  function handleDeletePrompt(tx) {
    const label = tx.note || tx.category_name || 'transaksi ini';
    openConfirmDelete({
      title: 'Hapus transaksi?',
      message: `Transaksi "${label}" (${formatRupiah(tx.amount)}) akan disembunyikan (soft delete) dan dapat dipulihkan kembali.`,
      confirmLabel: 'Hapus',
      onConfirm: async () => {
        try {
          await api.delete(`/api/transactions/${tx.id}`);
          showToast('Transaksi berhasil dihapus.', 'success');
          await loadDynamic({ animate: true });
        } catch (err) {
          showToast(err?.message || 'Gagal menghapus transaksi.', 'error');
        }
      },
    });
  }

  async function handleRestore(tx) {
    try {
      await api.post(`/api/transactions/${tx.id}/restore`, {});
      showToast('Transaksi berhasil dipulihkan.', 'success');
      await loadDynamic({ animate: true });
    } catch (err) {
      showToast(err?.message || 'Gagal memulihkan transaksi.', 'error');
    }
  }

  function openTransactionModal(tx) {
    const isEdit = Boolean(tx);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const typeSelect = el(
      'select',
      { className: 'field-select', disabled: isEdit },
      el('option', { value: 'keluar', selected: !tx || tx.type === 'keluar', text: 'Pengeluaran' }),
      el('option', { value: 'masuk', selected: tx?.type === 'masuk', text: 'Pemasukan' })
    );

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      placeholder: 'Contoh: 25000',
      required: true,
      value: tx ? String(Math.round(Number(tx.amount || 0))) : '',
    });

    const defaultDate =
      filters.period === todayStr.slice(0, 7) ? todayStr : `${filters.period}-01`;
    const dateInput = el('input', {
      type: 'date',
      className: 'field-input num',
      disabled: isEdit,
      value: tx ? String(tx.tx_date).slice(0, 10) : defaultDate,
    });

    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !tx?.pocket_id, text: 'Saldo utama' }),
      ...data.pockets.map((p) =>
        el('option', {
          value: String(p.pocketId),
          selected: Number(tx?.pocket_id) === Number(p.pocketId),
          text: p.pocketName,
        })
      )
    );

    const catSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !tx?.category_id, text: 'Tanpa kategori' }),
      ...data.categories.map((c) =>
        el('option', {
          value: String(c.id),
          selected: Number(tx?.category_id) === Number(c.id),
          text: c.name,
        })
      )
    );

    const noteInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: Makan siang',
      maxLength: 200,
      value: tx?.note || '',
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan Perubahan' : 'Simpan Transaksi' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;

      const amount = Number(amountInput.value);
      if (!Number.isFinite(amount) || amount <= 0) {
        errText.textContent = 'Nominal harus lebih besar dari 0.';
        errBox.hidden = false;
        amountInput.focus();
        return;
      }

      const payload = {
        amount: Math.round(amount),
        pocketId: pocketSelect.value ? Number(pocketSelect.value) : null,
        categoryId: catSelect.value ? Number(catSelect.value) : null,
        note: noteInput.value.trim() || null,
      };

      busy = true;
      saveBtn.disabled = true;

      try {
        if (isEdit) {
          await api.patch(`/api/transactions/${tx.id}`, payload);
          showToast('Transaksi berhasil diperbarui.', 'success');
        } else {
          await api.post('/api/transactions', {
            ...payload,
            type: typeSelect.value,
            txDate: dateInput.value || defaultDate,
          });
          showToast('Transaksi berhasil ditambahkan.', 'success');
          filters.page = 1;
        }
        closeFn();
        await loadDynamic({ animate: true });
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan transaksi.';
        errBox.hidden = false;
      } finally {
        busy = false;
        saveBtn.disabled = false;
      }
    };

    saveBtn.addEventListener('click', submit);
    const body = el(
      'form',
      {
        className: 'modal-body',
        onSubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      errBox,
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tipe' }), typeSelect),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tanggal' }), dateInput)
      ),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nominal (Rp)' }), amountInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kantong' }), pocketSelect),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kategori' }), catSelect)
      ),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Catatan' }), noteInput)
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Transaksi' : 'Tambah Transaksi',
      subtitle: isEdit ? 'Tanggal tidak dapat diubah pada mode edit saat ini.' : 'Transaksi akan tercatat dengan sumber Dashboard.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function ensureShellLayout() {
    if (shellBuilt) return;
    shellBuilt = true;
    headerSlot = el('div');
    errorSlot = el('div');
    statsSlot = el('div');
    filterSlot = el('div');
    tableSlot = el('div');
    container.replaceChildren(el('div', {}, headerSlot, errorSlot, statsSlot, filterSlot, tableSlot));
  }

  // Muat awal: skeleton statis -> metadata + data transaksi
  container.replaceChildren(buildSkeleton());
  const sig = newSignal();
  await loadMeta(sig);
  if (aborted) return () => {};
  ensureShellLayout();
  renderFilters();
  await loadDynamic({ animate: false });

  return () => {
    aborted = true;
    if (searchTimer) clearTimeout(searchTimer);
    activeAbort?.abort();
    animCtl?.disable();
    animCtl = null;
    closeActiveModal();
  };
}
