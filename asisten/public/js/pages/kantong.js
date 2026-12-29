/**
 * Halaman Kantong (#/kantong) — mengikuti 03-kantong.desktop.svg, design-system.md, dan rules.md.
 * Mencakup fitur F6 (Salin bulan lalu: GET /api/periods/:id/allocations/previous).
 * Tidak menggunakan AutoAnimate (rules.md §3.3).
 * Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { state, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { scrollTop } from '../utils/scroll.js';
import {
  formatRupiah,
  formatPeriodLabel,
  getShortMonthName,
  shiftPeriod,
  getWibToday,
} from '../utils/format.js';
import { getPocketMeta } from '../components/categoryMeta.js';
import { openModal, closeActiveModal } from '../components/modal.js';

function formatShortDayMonth(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || Number.isNaN(parts[1]) || Number.isNaN(parts[2])) return null;
  return `${parts[2]} ${getShortMonthName(parts[1])}`;
}

function formatClosedDate(closedAt) {
  if (!closedAt) return 'Ditutup';
  const dt = new Date(closedAt);
  if (Number.isNaN(dt.getTime())) return 'Ditutup';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dt);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  return `Ditutup ${d} ${getShortMonthName(m)}`;
}

function buildSkeleton() {
  const card = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px` } },
      el('div', { className: 'skel', style: { width: '45%', height: '14px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '80%', height: '24px' } })
    );
  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Kantong' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '160px', height: '36px' } }), el('div', { className: 'skel', style: { width: '360px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '200px', height: '40px' } }), el('div', { className: 'skel', style: { width: '164px', height: '40px' } }))
    ),
    el('div', { className: 'pkt-stats-grid' }, card(96), card(96), card(96), card(96)),
    el('div', { className: 'pkt-cards-grid' }, card(344), card(344), card(344), card(344)),
    el('div', { className: 'pkt-mid-grid' }, card(432), card(432)),
    card(260)
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let selectedPeriod = state.selectedPeriod || todayStr.slice(0, 7);
  let aborted = false;
  let activeAbort = null;

  const data = {
    summary: null,
    pockets: [],
    periods: [],
    error: null,
  };

  // Draft alokasi: Map<pocketId, number>
  const allocDraft = new Map();
  let allocBusy = false;

  // Draft transfer
  const transferDraft = {
    fromKey: '', // '' = Saldo utama, atau String(pocketId)
    toKey: '',
    amount: '',
    note: '',
  };
  let transferBusy = false;

  let slots = null;

  function newSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function getActivePockets() {
    return data.pockets.filter((p) => p.isActive !== false);
  }

  function resetAllocDraft() {
    allocDraft.clear();
    for (const p of getActivePockets()) {
      const pct =
        p.allocPercent !== null && p.allocPercent !== undefined ? Number(p.allocPercent) : 0;
      allocDraft.set(Number(p.pocketId), pct);
    }
  }

  function ensureTransferDefaults() {
    const active = getActivePockets();
    const validKeys = new Set(['', ...active.map((p) => String(p.pocketId))]);
    if (!validKeys.has(transferDraft.fromKey)) {
      transferDraft.fromKey = active[0] ? String(active[0].pocketId) : '';
    }
    if (!validKeys.has(transferDraft.toKey) || transferDraft.toKey === transferDraft.fromKey) {
      const other = active.find((p) => String(p.pocketId) !== transferDraft.fromKey);
      transferDraft.toKey = other ? String(other.pocketId) : transferDraft.fromKey === '' ? '' : '';
    }
  }

  function getSourceBalance(key) {
    if (!key) return Number(data.summary?.mainBalance || 0);
    const p = data.pockets.find((x) => String(x.pocketId) === key);
    return Number(p?.balance || 0);
  }

  function getMonthlyIncomeBase() {
    return Number(data.summary?.monthlyIncome || data.summary?.totalIncome || 0);
  }

  async function fetchAll() {
    const signal = newSignal();
    data.error = null;

    const [sumRes, pocketsRes, periodsRes] = await Promise.allSettled([
      api.get(`/api/summary?period=${selectedPeriod}`, { signal }),
      api.get(`/api/pockets?period=${selectedPeriod}`, { signal }),
      api.get('/api/periods', { signal }),
    ]);

    if (aborted || signal.aborted) return false;

    const errs = [];
    if (sumRes.status === 'fulfilled' && sumRes.value?.ok) {
      data.summary = sumRes.value.data;
    } else if (sumRes.reason?.name !== 'AbortError') {
      errs.push('ringkasan');
    }

    if (pocketsRes.status === 'fulfilled' && pocketsRes.value?.ok && Array.isArray(pocketsRes.value.data)) {
      data.pockets = pocketsRes.value.data;
    } else if (pocketsRes.reason?.name !== 'AbortError') {
      errs.push('kantong');
    }

    if (periodsRes.status === 'fulfilled' && periodsRes.value?.ok && Array.isArray(periodsRes.value.data)) {
      data.periods = periodsRes.value.data;
    } else if (periodsRes.reason?.name !== 'AbortError') {
      errs.push('riwayat periode');
    }

    if (errs.length > 0) {
      data.error = `Sebagian data gagal dimuat (${errs.join(', ')}).`;
    }

    resetAllocDraft();
    ensureTransferDefaults();
    return true;
  }

  function renderHeader() {
    const [y, m] = selectedPeriod.split('-').map(Number);
    slots.header.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Kantong' }),
          el('p', {
            className: 'dash-summary num',
            text: `Atur pembagian uang bulanan, rollover, dan transfer, ${formatPeriodLabel(y, m)}`,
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
                onClick: () => switchPeriod(shiftPeriod(selectedPeriod, -1)),
              },
              icon('chev-left', 16)
            ),
            el('span', { className: 'period-nav-label num', text: formatPeriodLabel(y, m) }),
            el(
              'button',
              {
                type: 'button',
                className: 'period-nav-btn',
                'aria-label': 'Bulan berikutnya',
                onClick: () => switchPeriod(shiftPeriod(selectedPeriod, 1)),
              },
              icon('chev-right', 16)
            )
          ),
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => openPocketModal(null) },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Kantong'
          )
        )
      )
    );
  }

  function renderError() {
    if (!data.error) {
      slots.error.replaceChildren();
      return;
    }
    slots.error.replaceChildren(
      el(
        'div',
        { className: 'banner-error', role: 'alert' },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, icon('info', 16, '#F26444'), el('span', { text: data.error })),
        el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Coba lagi', onClick: () => reloadAll() })
      )
    );
  }

  function renderStats() {
    const monthlyIncome = Number(data.summary?.monthlyIncome || 0);
    const incomeDateLabel = formatShortDayMonth(data.summary?.monthlyIncomeDate);
    const mainBalance = Number(data.summary?.mainBalance || 0);
    const pocketsTotal = Number(data.summary?.pocketsTotal || 0);
    const grandTotal = Number(data.summary?.grandTotal || 0);
    const activeCount = getActivePockets().length;

    slots.stats.replaceChildren(
      el(
        'section',
        { id: 'summary-stats', className: 'pkt-stats-grid' },
        el(
          'div',
          { className: 'card-stat pkt-stat-card' },
          el('div', { className: 'z2-label', text: 'Uang bulanan' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(monthlyIncome) }),
            el('span', {
              className: 'z2-sub num',
              text: incomeDateLabel ? `diinput ${incomeDateLabel}` : 'belum diinput',
            })
          )
        ),
        el(
          'div',
          { className: 'card-stat pkt-stat-card' },
          el('div', { className: 'z2-label', text: 'Saldo utama' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(mainBalance) }),
            el('span', { className: 'z2-sub', text: 'belum dialokasikan' })
          )
        ),
        el(
          'div',
          { className: 'card-stat pkt-stat-card' },
          el('div', { className: 'z2-label', text: 'Total di kantong' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(pocketsTotal) }),
            el('span', { className: 'z2-sub num', text: `${activeCount} kantong aktif` })
          )
        ),
        el(
          'div',
          { className: 'pkt-stat-gradient' },
          el('div', { className: 'pkt-stat-gradient-label', text: 'Total uang' }),
          el('div', { className: 'pkt-stat-gradient-val num', text: formatRupiah(grandTotal) })
        )
      )
    );
  }

  async function handleToggleRollover(pocket, nextMode) {
    if (pocket.rolloverMode === nextMode) return;
    const prevMode = pocket.rolloverMode;
    pocket.rolloverMode = nextMode;
    renderPocketCards();

    try {
      await api.patch(`/api/pockets/${pocket.pocketId}`, { rolloverMode: nextMode });
      showToast(
        `Rollover ${pocket.pocketName} diubah ke ${nextMode === 'carry' ? 'Dibawa' : 'Dikembalikan'}.`,
        'success'
      );
    } catch (err) {
      pocket.rolloverMode = prevMode;
      renderPocketCards();
      showToast(err?.message || 'Gagal mengubah mode rollover.', 'error');
    }
  }

  function renderPocketCards() {
    const active = getActivePockets();
    if (active.length === 0) {
      slots.cards.replaceChildren(
        el(
          'section',
          { id: 'kartu-kantong', className: 'card empty-state', style: { minHeight: '220px', marginBottom: '24px' } },
          el('span', { className: 'empty-state-chip' }, icon('wallet', 20, '#1D7A62')),
          el('div', { className: 'empty-state-title', text: 'Belum ada kantong aktif' }),
          el('div', { className: 'empty-state-text', text: 'Buat kantong pertama untuk membagi uang bulanan secara rapi.' }),
          el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Tambah Kantong', onClick: () => openPocketModal(null) })
        )
      );
      return;
    }

    const grid = el('section', { id: 'kartu-kantong', className: 'pkt-cards-grid' });
    for (const p of active) {
      const meta = getPocketMeta(p.pocketName);
      const alloc = Number(p.allocAmount || 0);
      const rollover = Number(p.rolloverIn || 0);
      const spent = Number(p.spent || 0);
      const balance = Number(p.balance || 0);
      const fund = alloc + rollover;
      const pctSpent = fund > 0 ? Math.min(100, Math.max(0, (spent / fund) * 100)) : 0;
      const isLow = fund > 0 && balance < fund * 0.2;
      const pctText =
        p.allocPercent !== null && p.allocPercent !== undefined
          ? `${Number(p.allocPercent)}%`
          : '0%';
      const isCarry = p.rolloverMode !== 'return';

      grid.appendChild(
        el(
          'article',
          { className: 'card pkt-card' },
          el(
            'div',
            { className: 'pkt-card-head' },
            iconChip(meta.icon, { size: 40, iconSize: 20, bg: meta.bg, color: meta.color }),
            el(
              'div',
              { className: 'pkt-card-title-wrap' },
              el('h2', { className: 'pkt-card-name', text: p.pocketName }),
              el('p', { className: 'pkt-card-sub num', text: `Alokasi ${pctText} dari uang bulanan` })
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'icon-btn icon-btn-sm',
                'aria-label': `Edit kantong ${p.pocketName}`,
                onClick: () => openPocketModal(p),
              },
              icon('more', 16)
            )
          ),
          el('div', { className: 'pkt-sisa-label', text: 'Sisa' }),
          el(
            'div',
            { className: 'pkt-sisa-row' },
            el('span', { className: 'pkt-sisa-val num', text: formatRupiah(balance) }),
            isLow
              ? el('span', {
                  className: 'tag-data',
                  style: { backgroundColor: '#FDECE8', color: '#13201C' },
                  text: 'Menipis',
                })
              : null
          ),
          el(
            'div',
            { className: 'progress-track', role: 'progressbar', 'aria-valuenow': String(Math.round(pctSpent)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
            el('div', { className: `progress-fill${isLow ? ' is-low' : ''}`, style: { width: `${pctSpent}%` } })
          ),
          el(
            'div',
            { className: 'pkt-details' },
            el('div', { className: 'pkt-detail-row' }, el('span', { className: 'pkt-detail-label', text: 'Alokasi bulan ini' }), el('span', { className: 'pkt-detail-val num', text: formatRupiah(alloc) })),
            el('div', { className: 'pkt-detail-row' }, el('span', { className: 'pkt-detail-label', text: 'Rollover masuk' }), el('span', { className: 'pkt-detail-val num', text: formatRupiah(rollover) })),
            el('div', { className: 'pkt-detail-row' }, el('span', { className: 'pkt-detail-label', text: 'Terpakai' }), el('span', { className: 'pkt-detail-val num', text: formatRupiah(spent) }))
          ),
          el(
            'div',
            { className: 'pkt-rollover-wrap' },
            el('div', { className: 'pkt-rollover-label', text: 'Sisa saat tutup bulan' }),
            el(
              'div',
              { className: 'pkt-rollover-seg', role: 'tablist', 'aria-label': `Rollover ${p.pocketName}` },
              el('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': String(isCarry),
                className: `segmented-item${isCarry ? ' is-active' : ''}`,
                text: 'Dibawa',
                onClick: () => handleToggleRollover(p, 'carry'),
              }),
              el('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': String(!isCarry),
                className: `segmented-item${!isCarry ? ' is-active' : ''}`,
                text: 'Dikembalikan',
                onClick: () => handleToggleRollover(p, 'return'),
              })
            )
          )
        )
      );
    }

    slots.cards.replaceChildren(grid);
  }

  function renderAllocPanel() {
    const active = getActivePockets();
    const baseIncome = getMonthlyIncomeBase();
    const periodId = data.summary?.period?.id;

    const barEl = el('div', { className: 'pkt-alloc-bar', 'aria-hidden': 'true' });
    const listEl = el('div', { className: 'pkt-alloc-list' });
    const badgeEl = el('span', { className: 'tag-status num' });
    const remainEl = el('span', { className: 'num' });
    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Simpan Alokasi' });

    const amountNodes = new Map();
    const segNodes = new Map();

    const syncTotals = () => {
      let totalPct = 0;
      let totalAmt = 0;
      for (const p of active) {
        const pid = Number(p.pocketId);
        const pct = Math.max(0, Number(allocDraft.get(pid) || 0));
        totalPct += pct;
        const amt = baseIncome > 0 ? Math.floor((pct / 100) * baseIncome) : 0;
        totalAmt += amt;
        const amtNode = amountNodes.get(pid);
        if (amtNode) amtNode.textContent = formatRupiah(amt);
        const seg = segNodes.get(pid);
        if (seg) seg.style.width = `${Math.min(100, pct)}%`;
      }

      const roundedTotal = Math.round(totalPct * 100) / 100;
      const isOver = roundedTotal > 100.001;
      badgeEl.textContent = `${roundedTotal}%`;
      badgeEl.style.backgroundColor = isOver ? '#FDECE8' : '#E3F4EE';
      const remain = Math.max(0, baseIncome - totalAmt);
      remainEl.textContent = isOver
        ? 'Total persen melebihi 100%'
        : `Sisa ke saldo utama: ${formatRupiah(remain)}`;
      saveBtn.disabled = allocBusy || isOver || !periodId || active.length === 0;
    };

    for (const p of active) {
      const pid = Number(p.pocketId);
      const meta = getPocketMeta(p.pocketName);
      const seg = el('div', { className: 'pkt-alloc-seg', style: { backgroundColor: meta.color, width: '0%' } });
      barEl.appendChild(seg);
      segNodes.set(pid, seg);

      const amtNode = el('span', { className: 'pkt-alloc-amount num', text: 'Rp 0' });
      amountNodes.set(pid, amtNode);

      const input = el('input', {
        type: 'number',
        min: '0',
        max: '100',
        step: '0.5',
        className: 'field-input pkt-pct-input num',
        'aria-label': `Persen alokasi ${p.pocketName}`,
        value: String(allocDraft.get(pid) ?? 0),
        onInput: (e) => {
          const val = parseFloat(e.target.value);
          allocDraft.set(pid, Number.isFinite(val) ? val : 0);
          syncTotals();
        },
      });

      listEl.appendChild(
        el(
          'div',
          { className: 'pkt-alloc-row' },
          iconChip(meta.icon, { size: 32, iconSize: 16, bg: meta.bg, color: meta.color }),
          el('span', { className: 'pkt-alloc-name', text: p.pocketName }),
          el('div', { className: 'pkt-pct-wrap' }, input, el('span', { className: 'pkt-pct-suffix', text: '%' })),
          amtNode
        )
      );
    }

    const copyBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-soft btn-sm',
        disabled: !periodId,
        onClick: async () => {
          if (!periodId) return;
          copyBtn.disabled = true;
          try {
            const res = await api.get(`/api/periods/${periodId}/allocations/previous`);
            const items = Array.isArray(res?.data?.items) ? res.data.items : [];
            if (items.length === 0) {
              showToast('Belum ada alokasi pada bulan sebelumnya.', 'info');
              return;
            }
            for (const item of items) {
              const pid = Number(item.pocket_id);
              if (allocDraft.has(pid)) {
                allocDraft.set(pid, item.alloc_percent !== null ? Number(item.alloc_percent) : 0);
              }
            }
            const srcPeriod = res.data.from_period;
            showToast(
              `Alokasi disalin dari ${formatPeriodLabel(srcPeriod.year, srcPeriod.month)}. Tekan Simpan untuk menerapkan.`,
              'success'
            );
            renderAllocPanel();
          } catch (err) {
            showToast(err?.message || 'Belum ada data periode bulan sebelumnya.', 'warning');
          } finally {
            copyBtn.disabled = !periodId;
          }
        },
      },
      icon('repeat', 16, '#1D7A62'),
      'Salin bulan lalu'
    );

    saveBtn.addEventListener('click', async () => {
      if (!periodId || allocBusy) return;
      const allocations = active.map((p) => ({
        pocketId: Number(p.pocketId),
        percent: Math.max(0, Number(allocDraft.get(Number(p.pocketId)) || 0)),
      }));
      allocBusy = true;
      saveBtn.disabled = true;
      try {
        await api.put(`/api/periods/${periodId}/allocations`, { allocations });
        showToast('Alokasi kantong berhasil disimpan.', 'success');
        await reloadAll();
      } catch (err) {
        showToast(err?.message || 'Gagal menyimpan alokasi.', 'error');
      } finally {
        allocBusy = false;
        syncTotals();
      }
    });

    syncTotals();

    slots.alloc.replaceChildren(
      el(
        'section',
        { id: 'atur-alokasi', className: 'card pkt-panel-card' },
        el(
          'div',
          { className: 'card-head' },
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: 'Atur Alokasi Uang Bulanan' }),
            el('p', {
              className: 'card-sub num',
              text: baseIncome > 0 ? `Persen dari uang bulanan ${formatRupiah(baseIncome)}` : 'Belum ada uang bulanan pada periode ini',
            })
          ),
          copyBtn
        ),
        active.length > 0
          ? barEl
          : el('div', { className: 'empty-state' }, el('div', { className: 'empty-state-text', text: 'Tambahkan kantong untuk mengatur alokasi.' })),
        active.length > 0 ? listEl : null,
        el(
          'div',
          { className: 'pkt-alloc-summary' },
          el('div', { className: 'pkt-alloc-total-left' }, el('span', { text: 'Total alokasi' }), badgeEl),
          remainEl
        ),
        el(
          'div',
          { className: 'pkt-alloc-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-secondary',
            text: 'Batal',
            onClick: () => {
              resetAllocDraft();
              renderAllocPanel();
            },
          }),
          saveBtn
        )
      )
    );
  }

  function renderTransferPanel() {
    const active = getActivePockets();
    const optionsList = [
      { key: '', label: 'Saldo utama' },
      ...active.map((p) => ({ key: String(p.pocketId), label: p.pocketName })),
    ];

    const fromSelect = el(
      'select',
      {
        className: 'field-select',
        'aria-label': 'Sumber transfer',
        onChange: (e) => {
          transferDraft.fromKey = e.target.value;
          if (transferDraft.toKey === transferDraft.fromKey) {
            const alt = optionsList.find((o) => o.key !== transferDraft.fromKey);
            transferDraft.toKey = alt ? alt.key : '';
          }
          renderTransferPanel();
        },
      },
      ...optionsList.map((o) => el('option', { value: o.key, selected: o.key === transferDraft.fromKey, text: o.label }))
    );

    const toSelect = el(
      'select',
      {
        className: 'field-select',
        'aria-label': 'Tujuan transfer',
        onChange: (e) => {
          transferDraft.toKey = e.target.value;
          renderTransferPanel();
        },
      },
      ...optionsList.map((o) => el('option', { value: o.key, selected: o.key === transferDraft.toKey, text: o.label }))
    );

    const fromBal = getSourceBalance(transferDraft.fromKey);
    const toBal = getSourceBalance(transferDraft.toKey);

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input pkt-rp-input num',
      placeholder: '100000',
      value: transferDraft.amount,
      onInput: (e) => {
        transferDraft.amount = e.target.value;
        updateQuickActive();
      },
    });

    const noteInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: ganti uang kopi',
      maxLength: 200,
      value: transferDraft.note,
      onInput: (e) => {
        transferDraft.note = e.target.value;
      },
    });

    const quickBtns = [
      { label: 'Rp 50.000', getVal: () => 50000 },
      { label: 'Rp 100.000', getVal: () => 100000 },
      { label: 'Semua saldo', getVal: () => Math.max(0, fromBal) },
    ];
    const quickEls = quickBtns.map((q) => {
      const btn = el('button', {
        type: 'button',
        className: 'pkt-quick-tag num',
        text: q.label,
        onClick: () => {
          const v = q.getVal();
          transferDraft.amount = v > 0 ? String(v) : '';
          amountInput.value = transferDraft.amount;
          updateQuickActive();
        },
      });
      return { q, btn };
    });

    const updateQuickActive = () => {
      const cur = Number(transferDraft.amount || 0);
      for (const { q, btn } of quickEls) {
        const target = q.getVal();
        btn.classList.toggle('is-active', cur > 0 && cur === target);
      }
    };
    updateQuickActive();

    const submitBtn = el(
      'button',
      { type: 'submit', className: 'btn btn-primary', style: { minWidth: '200px' }, disabled: transferBusy },
      icon('swap', 16, '#FFFFFF'),
      'Transfer'
    );

    const form = el(
      'form',
      {
        className: 'pkt-transfer-form',
        onSubmit: async (e) => {
          e.preventDefault();
          if (transferBusy) return;
          if (transferDraft.fromKey === transferDraft.toKey) {
            showToast('Kantong sumber dan tujuan tidak boleh sama.', 'warning');
            return;
          }
          const amount = Number(transferDraft.amount);
          if (!Number.isFinite(amount) || amount <= 0) {
            showToast('Nominal transfer harus lebih besar dari 0.', 'warning');
            amountInput.focus();
            return;
          }

          transferBusy = true;
          submitBtn.disabled = true;
          try {
            await api.post('/api/transfers', {
              fromPocketId: transferDraft.fromKey ? Number(transferDraft.fromKey) : null,
              toPocketId: transferDraft.toKey ? Number(transferDraft.toKey) : null,
              amount: Math.round(amount),
              note: transferDraft.note.trim() || null,
              periodId: data.summary?.period?.id,
            });
            showToast('Transfer berhasil dicatat.', 'success');
            transferDraft.amount = '';
            transferDraft.note = '';
            await reloadAll();
          } catch (err) {
            showToast(err?.message || 'Gagal melakukan transfer.', 'error');
          } finally {
            transferBusy = false;
            submitBtn.disabled = false;
          }
        },
      },
      el(
        'div',
        { className: 'pkt-transfer-pair' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Dari' }), fromSelect),
        el(
          'button',
          {
            type: 'button',
            className: 'pkt-swap-btn',
            'aria-label': 'Tukar sumber dan tujuan',
            onClick: () => {
              const tmp = transferDraft.fromKey;
              transferDraft.fromKey = transferDraft.toKey;
              transferDraft.toKey = tmp;
              renderTransferPanel();
            },
          },
          icon('swap', 20)
        ),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Ke' }), toSelect)
      ),
      el(
        'div',
        { className: 'pkt-transfer-hints num' },
        el('span', { text: `Saldo tersedia ${formatRupiah(fromBal)}` }),
        el('span'),
        el('span', { text: `Sisa saat ini ${formatRupiah(toBal)}` })
      ),
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Jumlah' }),
        el('div', { className: 'pkt-rp-wrap' }, el('span', { className: 'pkt-rp-prefix', text: 'Rp' }), amountInput)
      ),
      el('div', { className: 'pkt-quick-tags' }, ...quickEls.map((x) => x.btn)),
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Catatan (opsional)' }),
        noteInput
      ),
      el('div', { className: 'pkt-transfer-footer' }, submitBtn)
    );

    slots.transfer.replaceChildren(
      el(
        'section',
        { id: 'transfer-kantong', className: 'card pkt-panel-card' },
        el(
          'div',
          { className: 'card-head' },
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: 'Transfer Antar Kantong' }),
            el('p', { className: 'card-sub', text: 'Pindahkan saldo tanpa mengubah total uang' })
          )
        ),
        form
      )
    );
  }

  function renderHistory() {
    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Riwayat Penutupan Periode' }),
        el('p', { className: 'card-sub', text: 'Hasil rollover tiap bulan, dihitung otomatis tanggal 1 pukul 00:05 WIB' })
      )
    );

    if (data.periods.length === 0) {
      slots.history.replaceChildren(
        el(
          'section',
          { id: 'riwayat-periode', className: 'card pkt-history-card' },
          head,
          el('div', { className: 'empty-state' }, el('div', { className: 'empty-state-text', text: 'Belum ada riwayat periode.' }))
        )
      );
      return;
    }

    const tbody = el('tbody');
    for (const pr of data.periods) {
      const pKey = `${pr.year}-${String(pr.month).padStart(2, '0')}`;
      const isClosed = pr.status === 'closed';
      const statusLabel = isClosed ? formatClosedDate(pr.closed_at) : 'Berjalan';
      const statusBg = isClosed ? '#E2E8E6' : '#E3F4EE';

      tbody.appendChild(
        el(
          'tr',
          { className: 'pkt-history-row' },
          el('td', { style: { fontWeight: '600' }, text: formatPeriodLabel(pr.year, pr.month) }),
          el('td', { className: 'is-right num', text: formatRupiah(pr.monthly_income || 0) }),
          el('td', { className: 'is-right num', text: formatRupiah(pr.total_expense || 0) }),
          el('td', {
            className: 'is-right num',
            text: isClosed ? formatRupiah(pr.carry_total || 0) : '–',
          }),
          el('td', {
            className: 'is-right num',
            text: isClosed ? formatRupiah(pr.return_total || 0) : '–',
          }),
          el('td', {}, el('span', { className: 'tag-status', style: { backgroundColor: statusBg, minWidth: '120px' }, text: statusLabel })),
          el(
            'td',
            { className: 'is-right' },
            el(
              'button',
              {
                type: 'button',
                className: 'icon-btn icon-btn-sm',
                'aria-label': `Lihat periode ${formatPeriodLabel(pr.year, pr.month)}`,
                onClick: () => {
                  switchPeriod(pKey);
                  scrollTop();
                },
              },
              icon('chev-right', 16)
            )
          )
        )
      );
    }

    slots.history.replaceChildren(
      el(
        'section',
        { id: 'riwayat-periode', className: 'card pkt-history-card' },
        head,
        el(
          'div',
          { className: 'pkt-history-table-wrap', 'data-lenis-prevent': '' },
          el(
            'table',
            { className: 'pkt-history-table' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', { text: 'Periode' }),
                el('th', { className: 'is-right', text: 'Uang bulanan' }),
                el('th', { className: 'is-right', text: 'Total pengeluaran' }),
                el('th', { className: 'is-right', text: 'Dibawa ke kantong' }),
                el('th', { className: 'is-right', text: 'Dikembalikan ke utama' }),
                el('th', { text: 'Status' }),
                el('th', { className: 'is-right', text: '' })
              )
            ),
            tbody
          )
        )
      )
    );
  }

  function openPocketModal(pocket) {
    const isEdit = Boolean(pocket);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const nameInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: Investasi',
      required: true,
      value: pocket?.pocketName || '',
    });

    const rolloverSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: 'carry', selected: !pocket || pocket.rolloverMode !== 'return', text: 'Dibawa ke bulan depan (carry)' }),
      el('option', { value: 'return', selected: pocket?.rolloverMode === 'return', text: 'Dikembalikan ke saldo utama (return)' })
    );

    const orderInput = el('input', {
      type: 'number',
      min: '0',
      step: '1',
      className: 'field-input num',
      value: String(pocket?.sortOrder ?? getActivePockets().length),
    });

    const activeCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: pocket ? pocket.isActive !== false : true,
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan' : 'Tambah Kantong' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const name = nameInput.value.trim();
      if (!name) {
        errText.textContent = 'Nama kantong wajib diisi.';
        errBox.hidden = false;
        nameInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api.patch(`/api/pockets/${pocket.pocketId}`, {
            name,
            rolloverMode: rolloverSelect.value,
            sortOrder: Number(orderInput.value) || 0,
            isActive: activeCheck.checked,
          });
          showToast('Kantong berhasil diperbarui.', 'success');
        } else {
          await api.post('/api/pockets', {
            name,
            rolloverMode: rolloverSelect.value,
            sortOrder: Number(orderInput.value) || 0,
          });
          showToast('Kantong baru berhasil dibuat.', 'success');
        }
        closeFn();
        await reloadAll();
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan kantong.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nama kantong' }), nameInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Saat tutup bulan' }), rolloverSelect),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Urutan' }), orderInput)
      ),
      isEdit
        ? el('label', { className: 'txp-check-label' }, activeCheck, el('span', { text: 'Kantong aktif' }))
        : null
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Kantong' : 'Tambah Kantong',
      subtitle: isEdit ? 'Ubah nama, urutan, status aktif, atau aturan rollover.' : 'Kantong baru otomatis ditambahkan ke periode terbuka.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function renderAll() {
    if (!slots) {
      slots = {
        header: el('div'),
        error: el('div'),
        stats: el('div'),
        cards: el('div'),
        alloc: el('div'),
        transfer: el('div'),
        history: el('div'),
      };
      container.replaceChildren(
        el(
          'div',
          {},
          slots.header,
          slots.error,
          slots.stats,
          slots.cards,
          el('div', { className: 'pkt-mid-grid' }, slots.alloc, slots.transfer),
          slots.history
        )
      );
    }

    renderHeader();
    renderError();
    renderStats();
    renderPocketCards();
    renderAllocPanel();
    renderTransferPanel();
    renderHistory();
  }

  async function switchPeriod(nextPeriod) {
    selectedPeriod = nextPeriod;
    state.selectedPeriod = nextPeriod;
    await reloadAll();
  }

  async function reloadAll() {
    if (!slots) container.replaceChildren(buildSkeleton());
    const ok = await fetchAll();
    if (ok && !aborted) {
      renderAll();
    }
  }

  await reloadAll();

  return () => {
    aborted = true;
    activeAbort?.abort();
    closeActiveModal();
  };
}
