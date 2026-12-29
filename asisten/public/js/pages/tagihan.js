/**
 * Halaman Tagihan (#/tagihan) — mengikuti 06-tagihan.desktop.svg, design-system.md, dan rules.md.
 * Mencakup fitur F4 (Catat Bayar: POST /api/bills/:id/pay + status paid_this_period).
 * AutoAnimate dipasang lazy pada tbody & daftar jatuh tempo (rules.md §3.3).
 * Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { state, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import {
  formatRupiah,
  formatPeriodLabel,
  getShortMonthName,
  shiftPeriod,
  getWibToday,
} from '../utils/format.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

function getBillMeta(bill) {
  const name = String(bill.name || '').toLowerCase();
  if (name.includes('wifi') || name.includes('internet') || name.includes('indihome')) {
    return { icon: 'wifi', bg: '#E8F0FD', color: '#3B7DED' };
  }
  if (name.includes('air') || name.includes('pdam') || name.includes('galon')) {
    return { icon: 'droplet', bg: '#E8F0FD', color: '#3B7DED' };
  }
  if (name.includes('listrik') || name.includes('pln') || name.includes('token')) {
    return { icon: 'zap', bg: '#E3F4EE', color: '#1D7A62' };
  }
  if (name.includes('spotify') || name.includes('netflix') || name.includes('youtube') || name.includes('musik')) {
    return { icon: 'play', bg: '#EDE9FE', color: '#8B5CF6' };
  }
  if (name.includes('kos') || name.includes('sewa') || name.includes('rumah') || name.includes('kontrakan')) {
    return { icon: 'home', bg: '#E3F4EE', color: '#1D7A62' };
  }
  return { icon: 'receipt', bg: '#E3F4EE', color: '#1D7A62' };
}

function getDueDiffDays(dayOfMonth, periodStr, todayStr) {
  const [py, pm] = periodStr.split('-').map(Number);
  const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const clampedDay = Math.min(Math.max(1, Number(dayOfMonth) || 1), lastDay);
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const dueUtc = Date.UTC(py, pm - 1, clampedDay);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  return {
    diff: Math.round((dueUtc - todayUtc) / 86_400_000),
    clampedDay,
    month: pm,
  };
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
    { 'aria-busy': 'true', 'aria-label': 'Memuat Tagihan' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '160px', height: '36px' } }), el('div', { className: 'skel', style: { width: '380px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '200px', height: '40px' } }), el('div', { className: 'skel', style: { width: '176px', height: '40px' } }))
    ),
    el('div', { className: 'bil-stats-grid' }, card(96), card(96), card(96), card(96)),
    el('div', { className: 'bil-main-grid' }, card(384), card(384)),
    el('div', { className: 'skel', style: { width: '100%', height: '72px', borderRadius: '16px' } })
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let selectedPeriod = state.selectedPeriod || todayStr.slice(0, 7);
  let aborted = false;
  let activeAbort = null;
  let tableAnimCtl = null;
  let dueAnimCtl = null;
  let currentTbody = null;
  let currentDueList = null;

  const data = {
    bills: [],
    pockets: [],
    categories: [],
    error: null,
  };

  let slots = null;

  function newSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function disableAnimTemp(ctl, fn) {
    ctl?.disable();
    fn();
    requestAnimationFrame(() => {
      if (!aborted) ctl?.enable();
    });
  }

  async function fetchMeta(signal) {
    const [pRes, cRes] = await Promise.allSettled([
      api.get('/api/pockets', { signal }),
      api.get('/api/categories?activeOnly=true&type=keluar', { signal }),
    ]);
    if (aborted || signal.aborted) return;
    if (pRes.status === 'fulfilled' && pRes.value?.ok && Array.isArray(pRes.value.data)) {
      data.pockets = pRes.value.data.filter((p) => p.isActive !== false);
    }
    if (cRes.status === 'fulfilled' && cRes.value?.ok && Array.isArray(cRes.value.data)) {
      data.categories = cRes.value.data;
    }
  }

  async function fetchBills() {
    const signal = newSignal();
    data.error = null;
    try {
      const res = await api.get(`/api/bills?period=${selectedPeriod}&limit=50`, { signal });
      if (aborted || signal.aborted) return false;
      if (res?.ok && res.data) {
        data.bills = Array.isArray(res.data.bills) ? res.data.bills : [];
      }
      return true;
    } catch (err) {
      if (aborted || err?.name === 'AbortError') return false;
      data.error = err?.message || 'Gagal memuat daftar tagihan.';
      return true;
    }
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
          el('h1', { className: 'dash-greeting', text: 'Tagihan' }),
          el('p', {
            className: 'dash-summary num',
            text: `Tagihan berulang tiap bulan dan status pembayarannya, ${formatPeriodLabel(y, m)}`,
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
            { type: 'button', className: 'btn btn-primary', onClick: () => openBillModal(null) },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Tagihan'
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
        el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Coba lagi', onClick: () => reloadBills(false) })
      )
    );
  }

  function renderStats() {
    const activeBills = data.bills.filter((b) => b.is_active !== false);
    const totalAmt = activeBills.reduce((acc, b) => acc + Number(b.amount || 0), 0);
    const paidBills = activeBills.filter((b) => b.paid_this_period);
    const unpaidBills = activeBills.filter((b) => !b.paid_this_period);
    const paidAmt = paidBills.reduce((acc, b) => acc + Number(b.amount || 0), 0);
    const unpaidAmt = unpaidBills.reduce((acc, b) => acc + Number(b.amount || 0), 0);

    // Cari tagihan berikutnya yang belum dibayar & terdekat (>= hari ini)
    const upcomingSorted = unpaidBills
      .map((b) => ({ bill: b, ...getDueDiffDays(b.day_of_month, selectedPeriod, todayStr) }))
      .sort((a, b) => a.clampedDay - b.clampedDay);
    const nextDue = upcomingSorted.find((x) => x.diff >= 0) || upcomingSorted[0] || null;

    const nextTitle = nextDue
      ? `${nextDue.clampedDay} ${getShortMonthName(nextDue.month)}`
      : '—';
    const nextSub = nextDue
      ? nextDue.diff === 0
        ? `${nextDue.bill.name}, Hari ini`
        : nextDue.diff > 0
          ? `${nextDue.bill.name}, H-${nextDue.diff}`
          : `${nextDue.bill.name}, Lewat ${Math.abs(nextDue.diff)}h`
      : 'Semua lunas';

    slots.stats.replaceChildren(
      el(
        'section',
        { id: 'summary-stats', className: 'bil-stats-grid' },
        el(
          'div',
          { className: 'card-stat bil-stat-card' },
          el('div', { className: 'z2-label', text: 'Total tagihan bulan ini' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(totalAmt) }),
            el('span', { className: 'z2-sub num', text: `${activeBills.length} tagihan` })
          )
        ),
        el(
          'div',
          { className: 'card-stat bil-stat-card' },
          el('div', { className: 'z2-label', text: 'Sudah dibayar' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(paidAmt) }),
            el('span', { className: 'z2-sub num', text: `${paidBills.length} tagihan` })
          )
        ),
        el(
          'div',
          { className: 'card-stat bil-stat-card' },
          el('div', { className: 'z2-label', text: 'Belum dibayar' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(unpaidAmt) }),
            el('span', { className: 'z2-sub num', text: `${unpaidBills.length} tagihan` })
          )
        ),
        el(
          'div',
          { className: 'card-stat bil-stat-card' },
          el('div', { className: 'z2-label', text: 'Jatuh tempo berikutnya' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: nextTitle }),
            el('span', { className: 'z2-sub num', text: nextSub })
          )
        )
      )
    );
  }

  async function toggleAutoPost(bill, nextVal, chkEl) {
    const prev = bill.auto_post;
    bill.auto_post = nextVal;
    try {
      await api.patch(`/api/bills/${bill.id}`, { autoPost: nextVal });
      showToast(
        `Auto catat ${bill.name} ${nextVal ? 'diaktifkan' : 'dimatikan'}.`,
        'success'
      );
    } catch (err) {
      bill.auto_post = prev;
      if (chkEl) chkEl.checked = prev;
      showToast(err?.message || 'Gagal mengubah pengaturan auto catat.', 'error');
    }
  }

  function buildBillRow(b) {
    const meta = getBillMeta(b);
    const isPaid = Boolean(b.paid_this_period);
    const chk = el('input', {
      type: 'checkbox',
      className: 'cat-active-check',
      checked: Boolean(b.auto_post),
      'aria-label': `Auto catat ${b.name}`,
      onChange: (e) => toggleAutoPost(b, e.target.checked, e.target),
    });

    return el(
      'tr',
      { className: 'bil-row', dataset: { id: String(b.id) } },
      el(
        'td',
        {},
        el(
          'div',
          { className: 'bil-name-cell' },
          iconChip(meta.icon, { size: 40, iconSize: 20, bg: meta.bg, color: meta.color }),
          el(
            'div',
            { style: { minWidth: '0' } },
            el('div', { className: 'bil-name-title', text: b.name }),
            el('div', { className: 'bil-name-sub num', text: `Tiap tanggal ${b.day_of_month}` })
          )
        )
      ),
      el('td', { className: 'is-right num', style: { fontWeight: '600' }, text: formatRupiah(b.amount) }),
      el('td', { text: b.pocket_name || 'Saldo utama' }),
      el('td', { className: 'num', text: `H-${Number(b.remind_days_before ?? 3)}` }),
      el('td', { style: { textAlign: 'center' } }, chk),
      el(
        'td',
        {},
        el('span', {
          className: 'tag-status',
          style: { backgroundColor: isPaid ? '#E3F4EE' : '#E8F0FD', minWidth: '92px' },
          text: isPaid ? 'Dibayar' : 'Menunggu',
        })
      ),
      el(
        'td',
        { className: 'is-right' },
        el(
          'div',
          { className: 'dbt-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'icon-btn icon-btn-sm',
              'aria-label': `Edit tagihan ${b.name}`,
              onClick: () => openBillModal(b),
            },
            icon('pencil', 16)
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'icon-btn icon-btn-sm',
              'aria-label': `Hapus tagihan ${b.name}`,
              onClick: () => handleDeleteBill(b),
            },
            icon('trash', 16)
          )
        )
      )
    );
  }

  function renderTable({ animate = false } = {}) {
    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Daftar Tagihan' }),
        el('p', { className: 'card-sub', text: 'Auto catat membuat transaksi pada tanggal tagih' })
      )
    );

    if (data.bills.length === 0) {
      tableAnimCtl?.disable();
      tableAnimCtl = null;
      currentTbody = null;
      slots.table.replaceChildren(
        el(
          'section',
          { id: 'tabel-tagihan', className: 'card bil-table-card' },
          head,
          el(
            'div',
            { className: 'empty-state', style: { minHeight: '240px' } },
            el('span', { className: 'empty-state-chip' }, icon('receipt', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Belum ada tagihan' }),
            el('div', { className: 'empty-state-text', text: 'Tambahkan tagihan bulanan rutin agar tidak terlewat.' }),
            el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Tambah Tagihan', onClick: () => openBillModal(null) })
          )
        )
      );
      return;
    }

    if (animate && currentTbody && slots.table.contains(currentTbody)) {
      const existing = new Map();
      for (const tr of Array.from(currentTbody.children)) existing.set(tr.dataset.id, tr);
      const nextIds = new Set(data.bills.map((b) => String(b.id)));
      for (const [id, tr] of existing) if (!nextIds.has(id)) tr.remove();
      data.bills.forEach((b, idx) => {
        const id = String(b.id);
        const newRow = buildBillRow(b);
        const oldRow = existing.get(id);
        if (oldRow) currentTbody.replaceChild(newRow, oldRow);
        else currentTbody.insertBefore(newRow, currentTbody.children[idx] || null);
      });
      return;
    }

    const tbody = el('tbody');
    for (const b of data.bills) tbody.appendChild(buildBillRow(b));

    const card = el(
      'section',
      { id: 'tabel-tagihan', className: 'card bil-table-card' },
      head,
      el(
        'div',
        { className: 'bil-table-wrap', 'data-lenis-prevent': '' },
        el(
          'table',
          { className: 'bil-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', { text: 'Tagihan' }),
              el('th', { className: 'is-right', text: 'Nominal' }),
              el('th', { text: 'Kantong' }),
              el('th', { text: 'Pengingat' }),
              el('th', { style: { textAlign: 'center' }, text: 'Auto catat' }),
              el('th', { text: 'Status' }),
              el('th', { className: 'is-right', text: 'Aksi' })
            )
          ),
          tbody
        )
      )
    );

    disableAnimTemp(tableAnimCtl, () => {
      tableAnimCtl?.disable();
      tableAnimCtl = null;
      slots.table.replaceChildren(card);
      currentTbody = tbody;
    });

    animateList(tbody).then((ctl) => {
      if (aborted || currentTbody !== tbody) {
        ctl?.disable();
        return;
      }
      tableAnimCtl = ctl;
    });
  }

  function buildDueItem(entry) {
    const b = entry.bill;
    const meta = getBillMeta(b);
    const whenText =
      entry.diff === 0
        ? `Hari ini, ${entry.clampedDay} ${getShortMonthName(entry.month)}`
        : entry.diff > 0
          ? `H-${entry.diff}, ${entry.clampedDay} ${getShortMonthName(entry.month)}`
          : `Lewat ${Math.abs(entry.diff)} hari, ${entry.clampedDay} ${getShortMonthName(entry.month)}`;

    return el(
      'div',
      { className: 'bil-due-item', dataset: { id: String(b.id) } },
      el(
        'div',
        { className: 'bil-due-top' },
        iconChip(meta.icon, { size: 40, iconSize: 20, bg: meta.bg, color: meta.color }),
        el(
          'div',
          { className: 'bil-due-info' },
          el('div', { className: 'bil-name-title', text: b.name }),
          el('div', { className: 'bil-name-sub num', text: whenText })
        ),
        el('div', { className: 'bil-due-amount num', text: formatRupiah(b.amount) })
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft bil-due-btn',
          onClick: () => openPayModal(b),
        },
        icon('check', 16, '#1D7A62'),
        'Catat Bayar'
      )
    );
  }

  function renderDuePanel({ animate = false } = {}) {
    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Mendekati Jatuh Tempo' }),
        el('p', { className: 'card-sub', text: '7 hari ke depan' })
      )
    );

    const upcoming = data.bills
      .filter((b) => b.is_active !== false && !b.paid_this_period)
      .map((b) => ({ bill: b, ...getDueDiffDays(b.day_of_month, selectedPeriod, todayStr) }))
      .filter((x) => x.diff <= 7)
      .sort((a, b) => a.diff - b.diff);

    if (upcoming.length === 0) {
      dueAnimCtl?.disable();
      dueAnimCtl = null;
      currentDueList = null;
      slots.due.replaceChildren(
        el(
          'section',
          { id: 'panel-jatuh-tempo', className: 'card bil-due-card' },
          head,
          el(
            'div',
            { className: 'empty-state' },
            el('span', { className: 'empty-state-chip' }, icon('check-circle', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Tidak ada tagihan mendesak' }),
            el('div', { className: 'empty-state-text', text: 'Semua tagihan dalam 7 hari ke depan sudah aman.' })
          )
        )
      );
      return;
    }

    if (animate && currentDueList && slots.due.contains(currentDueList)) {
      const existing = new Map();
      for (const node of Array.from(currentDueList.children)) existing.set(node.dataset.id, node);
      const nextIds = new Set(upcoming.map((x) => String(x.bill.id)));
      for (const [id, node] of existing) if (!nextIds.has(id)) node.remove();
      upcoming.forEach((entry, idx) => {
        const id = String(entry.bill.id);
        const newNode = buildDueItem(entry);
        const oldNode = existing.get(id);
        if (oldNode) currentDueList.replaceChild(newNode, oldNode);
        else currentDueList.insertBefore(newNode, currentDueList.children[idx] || null);
      });
      return;
    }

    const listEl = el('div', { className: 'bil-due-list' });
    for (const entry of upcoming) listEl.appendChild(buildDueItem(entry));

    disableAnimTemp(dueAnimCtl, () => {
      dueAnimCtl?.disable();
      dueAnimCtl = null;
      slots.due.replaceChildren(el('section', { id: 'panel-jatuh-tempo', className: 'card bil-due-card' }, head, listEl));
      currentDueList = listEl;
    });

    animateList(listEl).then((ctl) => {
      if (aborted || currentDueList !== listEl) {
        ctl?.disable();
        return;
      }
      dueAnimCtl = ctl;
    });
  }

  function renderInfoBanner() {
    slots.info.replaceChildren(
      el(
        'section',
        { id: 'catatan-info', className: 'cat-info-banner' },
        iconChip('info', { size: 32, iconSize: 16, bg: '#FFFFFF', color: '#1D7A62' }),
        el('span', {
          text: 'Tagihan dengan Auto catat dibuat otomatis sebagai transaksi pada tanggal tagih, lalu kamu diberi tahu lewat WhatsApp.',
        })
      )
    );
  }

  function handleDeleteBill(bill) {
    openConfirmDelete({
      title: 'Hapus tagihan?',
      message: `Tagihan "${bill.name}" (${formatRupiah(bill.amount)}) akan disembunyikan (soft delete). Transaksi pembayaran sebelumnya tetap aman.`,
      confirmLabel: 'Hapus',
      onConfirm: async () => {
        try {
          await api.delete(`/api/bills/${bill.id}`);
          showToast(`Tagihan "${bill.name}" dihapus.`, 'success');
          await reloadBills(true);
        } catch (err) {
          showToast(err?.message || 'Gagal menghapus tagihan.', 'error');
        }
      },
    });
  }

  function openPayModal(bill) {
    let closeFn = () => {};
    let busy = false;
    const [py, pm] = selectedPeriod.split('-').map(Number);
    const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const defaultDate =
      selectedPeriod === todayStr.slice(0, 7)
        ? todayStr
        : `${selectedPeriod}-${String(Math.min(bill.day_of_month || 1, lastDay)).padStart(2, '0')}`;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      value: String(Math.round(Number(bill.amount || 0))),
      required: true,
    });

    const dateInput = el('input', {
      type: 'date',
      className: 'field-input num',
      value: defaultDate,
      required: true,
    });

    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !bill.pocket_id, text: 'Saldo utama' }),
      ...data.pockets.map((p) =>
        el('option', {
          value: String(p.pocketId),
          selected: Number(bill.pocket_id) === Number(p.pocketId),
          text: p.pocketName,
        })
      )
    );

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Catat Pembayaran' });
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
        date: dateInput.value || defaultDate,
      };
      if (pocketSelect.value) {
        payload.pocket_id = Number(pocketSelect.value);
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        const res = await api.post(`/api/bills/${bill.id}/pay`, payload);
        showToast(`Tagihan ${bill.name} ditandai dibayar.`, 'success');
        if (res?.data?.warning) {
          showToast(String(res.data.warning), 'warning', 5000);
        }
        closeFn();
        await reloadBills(true);
      } catch (err) {
        errText.textContent = err?.message || 'Gagal mencatat pembayaran tagihan.';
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
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nominal (Rp)' }), amountInput),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tanggal bayar' }), dateInput)
      ),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kantong sumber' }), pocketSelect)
    );

    closeFn = openModal({
      title: `Catat Bayar — ${bill.name}`,
      subtitle: 'Membuat transaksi pengeluaran yang tertaut ke tagihan ini.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function openBillModal(bill) {
    const isEdit = Boolean(bill);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const nameInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: Wifi',
      required: true,
      value: bill?.name || '',
    });

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      placeholder: '300000',
      required: true,
      value: bill ? String(Math.round(Number(bill.amount || 0))) : '',
    });

    const dayInput = el('input', {
      type: 'number',
      min: '1',
      max: '31',
      step: '1',
      className: 'field-input num',
      value: String(bill?.day_of_month ?? 25),
      required: true,
    });

    const remindInput = el('input', {
      type: 'number',
      min: '0',
      max: '30',
      step: '1',
      className: 'field-input num',
      value: String(bill?.remind_days_before ?? 3),
    });

    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !bill?.pocket_id, text: 'Saldo utama' }),
      ...data.pockets.map((p) =>
        el('option', {
          value: String(p.pocketId),
          selected: Number(bill?.pocket_id) === Number(p.pocketId),
          text: p.pocketName,
        })
      )
    );

    const catSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !bill?.category_id, text: 'Tanpa kategori' }),
      ...data.categories.map((c) =>
        el('option', {
          value: String(c.id),
          selected: Number(bill?.category_id) === Number(c.id),
          text: c.name,
        })
      )
    );

    const autoCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: Boolean(bill?.auto_post),
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan' : 'Tambah Tagihan' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;

      const name = nameInput.value.trim();
      const amount = Number(amountInput.value);
      const dayOfMonth = Number(dayInput.value);
      if (!name) {
        errText.textContent = 'Nama tagihan wajib diisi.';
        errBox.hidden = false;
        nameInput.focus();
        return;
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        errText.textContent = 'Nominal harus lebih besar dari 0.';
        errBox.hidden = false;
        amountInput.focus();
        return;
      }
      if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
        errText.textContent = 'Tanggal tagih harus antara 1 sampai 31.';
        errBox.hidden = false;
        dayInput.focus();
        return;
      }

      const payload = {
        name,
        amount: Math.round(amount),
        dayOfMonth,
        remindDaysBefore: Math.max(0, Math.min(30, Number(remindInput.value) || 0)),
        pocketId: pocketSelect.value ? Number(pocketSelect.value) : null,
        categoryId: catSelect.value ? Number(catSelect.value) : null,
        autoPost: autoCheck.checked,
      };

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api.patch(`/api/bills/${bill.id}`, payload);
          showToast('Tagihan diperbarui.', 'success');
        } else {
          await api.post('/api/bills', payload);
          showToast('Tagihan baru ditambahkan.', 'success');
        }
        closeFn();
        await reloadBills(true);
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan tagihan.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nama tagihan' }), nameInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nominal (Rp)' }), amountInput),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tanggal tagih (1–31)' }), dayInput)
      ),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kantong' }), pocketSelect),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kategori' }), catSelect)
      ),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Pengingat (hari sebelumnya)' }), remindInput),
      el('label', { className: 'txp-check-label' }, autoCheck, el('span', { text: 'Auto catat transaksi pada tanggal tagih' }))
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Tagihan' : 'Tambah Tagihan',
      subtitle: 'Pengingat dikirim via WhatsApp sebelum tanggal jatuh tempo.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function renderAll({ animate = false } = {}) {
    if (!slots) {
      slots = { header: el('div'), error: el('div'), stats: el('div'), table: el('div'), due: el('div'), info: el('div') };
      container.replaceChildren(
        el(
          'div',
          {},
          slots.header,
          slots.error,
          slots.stats,
          el('div', { className: 'bil-main-grid' }, slots.table, slots.due),
          slots.info
        )
      );
    }
    renderHeader();
    renderError();
    renderStats();
    renderTable({ animate });
    renderDuePanel({ animate });
    renderInfoBanner();
  }

  async function switchPeriod(nextPeriod) {
    selectedPeriod = nextPeriod;
    state.selectedPeriod = nextPeriod;
    await reloadBills(false);
  }

  async function reloadBills(animate) {
    const ok = await fetchBills();
    if (ok && !aborted) renderAll({ animate });
  }

  container.replaceChildren(buildSkeleton());
  const sig = newSignal();
  await fetchMeta(sig);
  if (aborted) return () => {};
  await reloadBills(false);

  return () => {
    aborted = true;
    activeAbort?.abort();
    tableAnimCtl?.disable();
    dueAnimCtl?.disable();
    tableAnimCtl = null;
    dueAnimCtl = null;
    closeActiveModal();
  };
}
