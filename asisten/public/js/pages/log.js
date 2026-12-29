/**
 * Halaman Log Aksi (#/log) — mengikuti 12-log-aksi.desktop.svg, design-system.md, dan rules.md.
 * Mendukung tab 'Aksi' (F2: cursor pagination + Batalkan/Pulihkan) dan tab 'Pemakaian AI' (F11: ?tab=ai).
 * Tidak menggunakan AutoAnimate (rules.md §3.3).
 * Seluruh teks dinamis dimasukkan lewat textContent (anti-XSS).
 */

import { api } from '../api.js';
import { bus, showToast } from '../state.js';
import { el, icon } from '../utils/dom.js';
import { formatRupiah, formatDayMonthWib, formatTimeWib } from '../utils/format.js';

const PAGE_LIMIT = 10;

const ENTITY_OPTIONS = [
  { value: '', label: 'Semua entitas' },
  { value: 'transaction', label: 'Transaksi' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'pocket', label: 'Kantong' },
  { value: 'bill', label: 'Tagihan' },
  { value: 'debt', label: 'Hutang & Piutang' },
  { value: 'goal', label: 'Target Tabungan' },
  { value: 'event', label: 'Agenda' },
  { value: 'note', label: 'Catatan' },
  { value: 'period', label: 'Periode' },
  { value: 'category', label: 'Kategori' },
];

const ENTITY_META = {
  transaction: { label: 'Transaksi', cls: 'is-green' },
  transfer: { label: 'Transfer', cls: 'is-blue' },
  pocket: { label: 'Kantong', cls: 'is-purple' },
  bill: { label: 'Tagihan', cls: 'is-amber' },
  debt: { label: 'Hutang', cls: 'is-coral' },
  goal: { label: 'Target', cls: 'is-green' },
  event: { label: 'Agenda', cls: 'is-amber' },
  task: { label: 'Tugas', cls: 'is-amber' },
  note: { label: 'Catatan', cls: 'is-blue' },
  period: { label: 'Periode', cls: 'is-gray' },
  category: { label: 'Kategori', cls: 'is-purple' },
};

const ACTION_META = {
  create: { label: 'Buat', cls: 'is-green' },
  insert: { label: 'Buat', cls: 'is-green' },
  update: { label: 'Ubah', cls: 'is-blue' },
  edit: { label: 'Ubah', cls: 'is-blue' },
  delete: { label: 'Hapus', cls: 'is-coral' },
  soft_delete: { label: 'Hapus', cls: 'is-coral' },
  restore: { label: 'Pulihkan', cls: 'is-amber' },
  undo: { label: 'Batalkan', cls: 'is-gray' },
  close: { label: 'Tutup', cls: 'is-gray' },
  pay: { label: 'Bayar', cls: 'is-green' },
  contribute: { label: 'Setor', cls: 'is-green' },
};

function parseInitialTab() {
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx === -1) return 'actions';
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  return params.get('tab') === 'ai' ? 'ai' : 'actions';
}

function formatLogTime(iso) {
  if (!iso) return '-';
  return `${formatDayMonthWib(iso)}, ${formatTimeWib(iso)}`;
}

function formatIntId(val) {
  return Number(val || 0).toLocaleString('id-ID');
}

function formatLatency(ms) {
  const n = Number(ms || 0);
  if (n <= 0) return '-';
  return `${(n / 1000).toFixed(1).replace('.', ',')} detik`;
}

function formatSourceLabel(row) {
  if (row?.bot_reply_id) return 'WhatsApp';
  const src = row?.after_data?.source || row?.before_data?.source;
  if (src === 'whatsapp' || src === 'teks' || src === 'foto') return 'WhatsApp';
  if (src === 'dashboard') return 'Dashboard';
  if (row?.entity === 'period' && row?.action === 'close') return 'Sistem';
  return 'Dashboard';
}

function buildSummaryText(row) {
  const after = row?.after_data && typeof row.after_data === 'object' ? row.after_data : {};
  const before = row?.before_data && typeof row.before_data === 'object' ? row.before_data : {};
  const data = Object.keys(after).length > 0 ? after : before;

  const note = data.note || data.title || data.name || data.description || data.content || '';
  const amount = Number(data.amount || data.total || data.monthly_income || 0);

  let main = `${ENTITY_META[row?.entity]?.label || row?.entity || 'Data'} #${row?.entity_id ?? '-'}`;
  if (note && amount > 0) {
    main = `${note}, ${formatRupiah(amount)}`;
  } else if (note) {
    main = String(note);
  } else if (amount > 0) {
    main = `${ENTITY_META[row?.entity]?.label || 'Nominal'}, ${formatRupiah(amount)}`;
  } else if (row?.entity === 'period' && data.year && data.month) {
    main = `Periode ${data.year}-${String(data.month).padStart(2, '0')}`;
  }

  let subParts = [];
  if (row?.entity === 'transaction') {
    if (data.category_name) subParts.push(data.category_name);
    if (data.pocket_name) subParts.push(`kantong ${data.pocket_name}`);
    if (data.ai_confidence !== undefined && data.ai_confidence !== null) {
      const pct = Math.round(Number(data.ai_confidence) * (Number(data.ai_confidence) <= 1 ? 100 : 1));
      subParts.push(`ditebak AI ${pct}%`);
    }
  } else if (row?.undo_of) {
    subParts.push(`Membatalkan log #${row.undo_of}`);
  } else if (row?.undone) {
    subParts.push('Aksi ini sudah dibatalkan');
  } else if (row?.action === 'update' && before.amount && after.amount && before.amount !== after.amount) {
    main = `Nominal ${formatRupiah(before.amount)} menjadi ${formatRupiah(after.amount)}`;
  }

  return {
    main,
    sub: subParts.length > 0 ? subParts.join(', ') : `ID entitas: ${row?.entity_id ?? '-'}`,
  };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsv(filename, headers, rows) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildSkeletonView() {
  const box = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px`, padding: '20px' } },
      el('div', { className: 'skel', style: { width: '35%', height: '16px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(40, h - 72)}px` } })
    );

  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Log Aksi' },
    el(
      'div',
      { className: 'log-header' },
      el(
        'div',
        {},
        el('div', { className: 'skel', style: { width: '180px', height: '36px' } }),
        el('div', { className: 'skel', style: { width: '340px', height: '14px', marginTop: '8px' } })
      ),
      el(
        'div',
        { className: 'log-controls' },
        el('div', { className: 'skel', style: { width: '204px', height: '40px' } }),
        el('div', { className: 'skel', style: { width: '140px', height: '40px' } })
      )
    ),
    el('div', { className: 'skel', style: { width: '216px', height: '40px', marginBottom: '24px', borderRadius: '20px' } }),
    box(520)
  );
}

export async function mount(container) {
  let activeTab = parseInitialTab(); // 'actions' | 'ai'
  let entityFilter = '';
  let cursorStack = [null]; // stack of cursors for Prev/Next
  let nextCursor = null;
  let logs = [];
  let aiDays = 7;
  let aiData = null;

  let aborted = false;
  let activeAbort = null;
  let loadError = null;
  let busyUndoIds = new Set();

  function newAbortSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  async function fetchActions() {
    const signal = newAbortSignal();
    const currentCursor = cursorStack[cursorStack.length - 1];
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
    if (currentCursor) params.set('cursor', String(currentCursor));
    if (entityFilter) params.set('entity', entityFilter);

    const res = await api.get(`/api/action-log?${params.toString()}`, { signal });
    if (aborted || signal.aborted) return false;
    if (!res?.ok) {
      loadError = res?.error?.message || 'Gagal memuat log aksi.';
      logs = [];
      nextCursor = null;
      return true;
    }
    loadError = null;
    logs = Array.isArray(res.data) ? res.data : [];
    nextCursor = res.meta?.next_cursor ?? null;
    return true;
  }

  async function fetchAiUsage() {
    const signal = newAbortSignal();
    const res = await api.get(`/api/ai-usage?days=${aiDays}`, { signal });
    if (aborted || signal.aborted) return false;
    if (!res?.ok) {
      loadError = res?.error?.message || 'Gagal memuat data pemakaian AI.';
      aiData = null;
      return true;
    }
    loadError = null;
    aiData = res.data;
    return true;
  }

  async function refresh() {
    try {
      const ok = activeTab === 'ai' ? await fetchAiUsage() : await fetchActions();
      if (ok) renderView();
    } catch (err) {
      if (!aborted && err?.name !== 'AbortError') {
        loadError = err.message || 'Gagal memuat data log.';
        renderView();
      }
    }
  }

  async function handleUndo(row) {
    if (busyUndoIds.has(row.id)) return;
    busyUndoIds.add(row.id);
    renderView();
    try {
      const res = await api.post(`/api/action-log/${row.id}/undo`, {});
      if (aborted) return;
      if (res?.ok) {
        const label = row.undo_label === 'Pulihkan' ? 'Data berhasil dipulihkan.' : 'Aksi berhasil dibatalkan.';
        showToast(label, 'success');
        bus.emit('data:changed');
        await refresh();
      } else {
        showToast(res?.error?.message || 'Tidak dapat membatalkan aksi ini.', 'error');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'Gagal membatalkan aksi.', 'error');
    } finally {
      busyUndoIds.delete(row.id);
      if (!aborted) renderView();
    }
  }

  function handleExport() {
    if (activeTab === 'ai') {
      const daily = aiData?.daily || [];
      if (daily.length === 0) {
        showToast('Tidak ada data pemakaian AI untuk diekspor.', 'info');
        return;
      }
      downloadCsv(
        `pemakaian_ai_${aiDays}hari.csv`,
        ['Tanggal', 'Panggilan', 'Token Masuk', 'Token Keluar', 'Error', 'Latensi (ms)'],
        daily.map((d) => [d.date, d.calls, d.tokens_in, d.tokens_out, d.errors, d.avg_latency_ms])
      );
      showToast('CSV pemakaian AI diunduh.', 'success');
      return;
    }

    if (logs.length === 0) {
      showToast('Tidak ada baris log untuk diekspor.', 'info');
      return;
    }
    downloadCsv(
      `log_aksi_hal${cursorStack.length}.csv`,
      ['ID', 'Waktu', 'Entitas', 'Aksi', 'Ringkasan', 'Sumber', 'Status'],
      logs.map((row) => {
        const summary = buildSummaryText(row);
        return [
          row.id,
          formatLogTime(row.created_at),
          ENTITY_META[row.entity]?.label || row.entity,
          ACTION_META[row.action]?.label || row.action,
          summary.main,
          formatSourceLabel(row),
          row.undone ? 'Dibatalkan' : 'Aktif',
        ];
      })
    );
    showToast('CSV log aksi diunduh.', 'success');
  }

  function renderHeader() {
    const entitySelect =
      activeTab === 'actions'
        ? el(
            'select',
            {
              className: 'log-select',
              'aria-label': 'Filter entitas',
              onChange: (e) => {
                entityFilter = e.target.value;
                cursorStack = [null];
                refresh();
              },
            },
            ...ENTITY_OPTIONS.map((opt) =>
              el('option', { value: opt.value, selected: entityFilter === opt.value, text: opt.label })
            )
          )
        : null;

    return el(
      'div',
      { className: 'log-header' },
      el(
        'div',
        {},
        el('h1', { className: 'log-title', text: 'Log Aksi' }),
        el('p', {
          className: 'log-subtitle',
          text: 'Riwayat semua aksi dari WhatsApp, dashboard, dan sistem',
        })
      ),
      el(
        'div',
        { className: 'log-controls' },
        entitySelect,
        el(
          'button',
          {
            type: 'button',
            className: 'log-export-btn',
            onClick: handleExport,
          },
          icon('download', 16, '#13201C'),
          el('span', { text: 'Export' })
        )
      )
    );
  }

  function renderTabBar() {
    const aiRangeSeg =
      activeTab === 'ai'
        ? el(
            'div',
            { className: 'log-seg', role: 'tablist', 'aria-label': 'Rentang hari pemakaian AI' },
            ...[7, 14, 30].map((d) =>
              el('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': String(aiDays === d),
                className: `log-seg-btn${aiDays === d ? ' is-active' : ''}`,
                style: { minWidth: '72px' },
                text: `${d} hari`,
                onClick: () => {
                  if (aiDays === d) return;
                  aiDays = d;
                  refresh();
                },
              })
            )
          )
        : null;

    return el(
      'div',
      { className: 'log-tab-bar' },
      el(
        'div',
        { className: 'log-seg', role: 'tablist', 'aria-label': 'Kategori log' },
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(activeTab === 'actions'),
          className: `log-seg-btn${activeTab === 'actions' ? ' is-active' : ''}`,
          text: 'Aksi',
          onClick: () => {
            if (activeTab === 'actions') return;
            activeTab = 'actions';
            refresh();
          },
        }),
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(activeTab === 'ai'),
          className: `log-seg-btn${activeTab === 'ai' ? ' is-active' : ''}`,
          text: 'Pemakaian AI',
          onClick: () => {
            if (activeTab === 'ai') return;
            activeTab = 'ai';
            refresh();
          },
        })
      ),
      aiRangeSeg
    );
  }

  function renderActionsTab() {
    if (logs.length === 0) {
      return el(
        'section',
        { className: 'log-card empty-state', style: { padding: '56px 24px' } },
        el('span', { className: 'empty-state-chip' }, icon('list', 20, '#1D7A62')),
        el('div', { className: 'empty-state-title', text: 'Belum ada log aksi' }),
        el('div', {
          className: 'empty-state-text',
          text: entityFilter ? 'Tidak ada aksi untuk filter entitas ini.' : 'Riwayat aksi akan muncul di sini.',
        })
      );
    }

    const rowsEl = logs.map((row) => {
      const ent = ENTITY_META[row.entity] || { label: row.entity || '-', cls: 'is-gray' };
      const act = ACTION_META[row.action] || { label: row.action || '-', cls: 'is-gray' };
      const summary = buildSummaryText(row);
      const sourceText = formatSourceLabel(row);
      const busy = busyUndoIds.has(row.id);

      const actionCell = row.can_undo
        ? el(
            'button',
            {
              type: 'button',
              className: 'log-undo-btn',
              disabled: busy,
              onClick: () => handleUndo(row),
            },
            icon('undo', 16, '#1D7A62'),
            el('span', { text: busy ? '...' : row.undo_label || 'Batalkan' })
          )
        : null;

      return el(
        'tr',
        {},
        el('td', { style: { whiteSpace: 'nowrap' }, text: formatLogTime(row.created_at) }),
        el('td', {}, el('span', { className: `log-tag ${ent.cls}`, text: ent.label })),
        el('td', {}, el('span', { className: `log-tag ${act.cls}`, text: act.label })),
        el(
          'td',
          {},
          el('div', { className: 'log-summary-main', text: summary.main }),
          el('div', { className: 'log-summary-sub', text: summary.sub })
        ),
        el('td', { style: { whiteSpace: 'nowrap' }, text: sourceText }),
        el('td', {}, row.undone ? el('span', { className: 'log-status-pill', text: 'Dibatalkan' }) : null),
        el('td', { className: 'is-right' }, actionCell)
      );
    });

    const pageNum = cursorStack.length;
    const hasPrev = pageNum > 1;
    const hasNext = Boolean(nextCursor);
    const infoText = `Halaman ${pageNum} • Menampilkan ${logs.length} aksi`;

    return el(
      'section',
      { className: 'log-card', 'aria-label': 'Tabel log aksi' },
      el(
        'div',
        { className: 'log-table-wrap', 'data-lenis-prevent': '' },
        el(
          'table',
          { className: 'log-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', { text: 'Waktu' }),
              el('th', { text: 'Entitas' }),
              el('th', { text: 'Aksi' }),
              el('th', { text: 'Ringkasan' }),
              el('th', { text: 'Sumber' }),
              el('th', { text: 'Status' }),
              el('th', { className: 'is-right', text: '' })
            )
          ),
          el('tbody', {}, ...rowsEl)
        )
      ),
      el(
        'div',
        { className: 'log-pagination' },
        el('span', { className: 'log-page-info', text: infoText }),
        el(
          'div',
          { className: 'log-page-btns' },
          el(
            'button',
            {
              type: 'button',
              className: 'log-page-btn',
              disabled: !hasPrev,
              onClick: () => {
                if (!hasPrev) return;
                cursorStack.pop();
                refresh();
              },
            },
            icon('chev-left', 16, '#13201C'),
            el('span', { text: 'Sebelumnya' })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'log-page-btn',
              disabled: !hasNext,
              onClick: () => {
                if (!hasNext) return;
                cursorStack.push(nextCursor);
                refresh();
              },
            },
            el('span', { text: 'Berikutnya' }),
            icon('chev-right', 16, '#13201C')
          )
        )
      )
    );
  }

  function renderAiTab() {
    const s = aiData?.summary || {};
    const daily = Array.isArray(aiData?.daily) ? aiData.daily : [];
    const byPurpose = Array.isArray(aiData?.by_purpose) ? aiData.by_purpose : [];
    const recentErrors = Array.isArray(aiData?.recent_errors) ? aiData.recent_errors : [];
    const totalTokens = Number(s.tokens_in || 0) + Number(s.tokens_out || 0);

    const kpis = el(
      'div',
      { className: 'log-ai-kpis' },
      el(
        'div',
        { className: 'log-ai-kpi' },
        el('span', { className: 'log-ai-kpi-label', text: 'Panggilan AI' }),
        el('span', { className: 'log-ai-kpi-val', text: formatIntId(s.calls) }),
        el('span', { className: 'log-ai-kpi-sub', text: `${aiDays} hari terakhir` })
      ),
      el(
        'div',
        { className: 'log-ai-kpi' },
        el('span', { className: 'log-ai-kpi-label', text: 'Total token' }),
        el('span', { className: 'log-ai-kpi-val', text: formatIntId(totalTokens) }),
        el('span', {
          className: 'log-ai-kpi-sub',
          text: `Masuk ${formatIntId(s.tokens_in)} • Keluar ${formatIntId(s.tokens_out)}`,
        })
      ),
      el(
        'div',
        { className: 'log-ai-kpi' },
        el('span', { className: 'log-ai-kpi-label', text: 'Latensi rata-rata' }),
        el('span', { className: 'log-ai-kpi-val', text: formatLatency(s.avg_latency_ms) }),
        el('span', { className: 'log-ai-kpi-sub', text: 'per panggilan' })
      ),
      el(
        'div',
        { className: 'log-ai-kpi' },
        el('span', { className: 'log-ai-kpi-label', text: 'Error AI' }),
        el('span', {
          className: 'log-ai-kpi-val',
          style: { color: Number(s.errors || 0) > 0 ? 'var(--color-coral)' : 'var(--text-primary)' },
          text: formatIntId(s.errors),
        }),
        el('span', { className: 'log-ai-kpi-sub', text: `${aiDays} hari terakhir` })
      )
    );

    const dailyCard = el(
      'section',
      { className: 'log-card' },
      el('h2', { className: 'log-card-title', text: 'Pemakaian Harian' }),
      daily.length > 0
        ? el(
            'div',
            { className: 'log-table-wrap', 'data-lenis-prevent': '' },
            el(
              'table',
              { className: 'log-table', style: { minWidth: '520px' } },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', { text: 'Tanggal' }),
                  el('th', { className: 'is-right', text: 'Panggilan' }),
                  el('th', { className: 'is-right', text: 'Token' }),
                  el('th', { className: 'is-right', text: 'Latensi' }),
                  el('th', { className: 'is-right', text: 'Error' })
                )
              ),
              el(
                'tbody',
                {},
                ...daily.map((d) =>
                  el(
                    'tr',
                    {},
                    el('td', { text: d.date }),
                    el('td', { className: 'is-right', text: formatIntId(d.calls) }),
                    el('td', { className: 'is-right', text: formatIntId(Number(d.tokens_in || 0) + Number(d.tokens_out || 0)) }),
                    el('td', { className: 'is-right', text: formatLatency(d.avg_latency_ms) }),
                    el('td', { className: 'is-right', text: formatIntId(d.errors) })
                  )
                )
              )
            )
          )
        : el(
            'div',
            { className: 'empty-state', style: { padding: '24px 12px' } },
            el('div', { className: 'empty-state-title', text: 'Belum ada panggilan AI' }),
            el('div', { className: 'empty-state-text', text: 'Aktivitas AI dalam rentang ini masih kosong.' })
          )
    );

    const purposeCard = el(
      'section',
      { className: 'log-card' },
      el('h2', { className: 'log-card-title', text: 'Berdasarkan Tujuan' }),
      byPurpose.length > 0
        ? el(
            'div',
            { className: 'log-purpose-list' },
            ...byPurpose.map((p) =>
              el(
                'div',
                { className: 'log-purpose-row' },
                el('span', { className: 'log-tag is-blue', text: String(p.purpose || '-') }),
                el('span', { style: { fontWeight: '600' }, text: `${formatIntId(p.calls)} panggilan` })
              )
            )
          )
        : el('div', { className: 'log-summary-sub', text: 'Belum ada data tujuan panggilan.' })
    );

    const errorsCard = el(
      'section',
      { className: 'log-card' },
      el('h2', { className: 'log-card-title', text: 'Error Terbaru' }),
      recentErrors.length > 0
        ? el(
            'div',
            { className: 'log-error-list' },
            ...recentErrors.map((err) =>
              el(
                'div',
                { className: 'log-error-item' },
                el(
                  'div',
                  { className: 'log-error-head' },
                  el('span', { text: String(err.purpose || 'AI') }),
                  el('span', { text: formatLogTime(err.at) })
                ),
                el('div', { className: 'log-error-msg', text: String(err.error || 'Error tidak diketahui') })
              )
            )
          )
        : el(
            'div',
            { className: 'empty-state', style: { padding: '24px 12px' } },
            el('span', { className: 'empty-state-chip' }, icon('check-circle', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Tidak ada error' }),
            el('div', { className: 'empty-state-text', text: 'Semua panggilan AI berjalan normal.' })
          )
    );

    return el(
      'div',
      {},
      kpis,
      el('div', { className: 'log-ai-grid' }, dailyCard, purposeCard),
      errorsCard
    );
  }

  function renderView() {
    if (aborted) return;

    if (loadError) {
      container.replaceChildren(
        renderHeader(),
        renderTabBar(),
        el(
          'div',
          { className: 'log-card empty-state', style: { padding: '48px 24px' } },
          el('span', { className: 'empty-state-chip' }, icon('info', 20, '#F26444')),
          el('div', { className: 'empty-state-title', text: 'Gagal memuat data' }),
          el('div', { className: 'empty-state-text', text: loadError }),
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

    container.replaceChildren(
      renderHeader(),
      renderTabBar(),
      activeTab === 'ai' ? renderAiTab() : renderActionsTab()
    );
  }

  container.replaceChildren(buildSkeletonView());
  await refresh();

  return () => {
    aborted = true;
    activeAbort?.abort();
    activeAbort = null;
  };
}
