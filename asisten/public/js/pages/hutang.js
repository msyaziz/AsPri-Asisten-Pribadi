/**
 * Halaman Hutang & Piutang (#/hutang) — mengikuti 05-hutang-piutang.desktop.svg, design-system.md, dan rules.md.
 * - Default affectBalance = false sesuai 00-konteks-aplikasi.md §14 #4.
 * - AutoAnimate dipasang lazy pada tbody (rules.md §3.3, limit <= 50).
 * - Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import {
  formatRupiah,
  getWibToday,
  getShortMonthName,
  formatDayMonthWib,
} from '../utils/format.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

function diffDaysFromToday(dateStr, todayStr) {
  if (!dateStr) return null;
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const [dy, dm, dd] = String(dateStr).slice(0, 10).split('-').map(Number);
  const utcToday = Date.UTC(ty, tm - 1, td);
  const utcDue = Date.UTC(dy, dm - 1, dd);
  return Math.round((utcDue - utcToday) / 86_400_000);
}

function formatDueCountdown(debt, todayStr) {
  if (debt.status === 'paid') return 'Selesai';
  if (!debt.due_date) return 'Tanpa tenggat';
  const diff = diffDaysFromToday(debt.due_date, todayStr);
  if (diff === null) return '';
  if (diff === 0) return 'Hari ini';
  if (diff > 0) return `H-${diff}`;
  return `Lewat ${Math.abs(diff)} hari`;
}

function formatDueShort(nextObj) {
  if (!nextObj?.person || !nextObj?.dueDate) return 'Tidak ada';
  const parts = String(nextObj.dueDate).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3) return nextObj.person;
  return `${nextObj.person}, ${parts[2]} ${getShortMonthName(parts[1])}`;
}

function getInitial(name) {
  const s = String(name || '?').trim();
  return (s[0] || '?').toUpperCase();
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
    { 'aria-busy': 'true', 'aria-label': 'Memuat Hutang & Piutang' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '240px', height: '36px' } }), el('div', { className: 'skel', style: { width: '380px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '280px', height: '40px', borderRadius: '20px' } }), el('div', { className: 'skel', style: { width: '176px', height: '40px' } }))
    ),
    el('div', { className: 'dbt-stats-grid' }, card(96), card(96), card(96), card(96)),
    card(444),
    el('div', { className: 'skel', style: { width: '100%', height: '72px', borderRadius: '16px', marginTop: '24px' } })
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let aborted = false;
  let activeAbort = null;
  let directionFilter = 'all'; // 'all' | 'hutang' | 'piutang'
  let animCtl = null;
  let currentTbody = null;

  const data = {
    debts: [],
    summary: {
      totalHutang: 0,
      totalPiutang: 0,
      countHutang: 0,
      countPiutang: 0,
      dueSoonCount: 0,
      dueSoonNext: null,
      paidThisMonth: 0,
    },
    pockets: [],
    error: null,
  };

  let slots = null;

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

  async function fetchPockets(signal) {
    try {
      const res = await api.get('/api/pockets', { signal });
      if (!aborted && res?.ok && Array.isArray(res.data)) {
        data.pockets = res.data.filter((p) => p.isActive !== false);
      }
    } catch {}
  }

  async function fetchDebts() {
    const signal = newSignal();
    data.error = null;
    const qs = new URLSearchParams({ status: 'all', limit: '50' });
    if (directionFilter !== 'all') qs.set('direction', directionFilter);

    try {
      const res = await api.get(`/api/debts?${qs.toString()}`, { signal });
      if (aborted || signal.aborted) return false;
      if (res?.ok && res.data) {
        data.debts = Array.isArray(res.data.debts) ? res.data.debts : [];
        if (res.data.summary) data.summary = res.data.summary;
      }
      return true;
    } catch (err) {
      if (aborted || err?.name === 'AbortError') return false;
      data.error = err?.message || 'Gagal memuat catatan hutang & piutang.';
      return true;
    }
  }

  function renderHeader() {
    const tabs = [
      { key: 'all', label: 'Semua' },
      { key: 'hutang', label: 'Hutang saya' },
      { key: 'piutang', label: 'Piutang' },
    ];

    const seg = el(
      'div',
      { className: 'segmented segmented-surface', role: 'tablist', 'aria-label': 'Filter jenis catatan' },
      ...tabs.map((t) =>
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(directionFilter === t.key),
          className: `segmented-item${directionFilter === t.key ? ' is-active' : ''}`,
          text: t.label,
          onClick: async () => {
            if (directionFilter === t.key) return;
            directionFilter = t.key;
            renderHeader();
            const ok = await fetchDebts();
            if (ok && !aborted) {
              renderError();
              renderStats();
              renderTable({ animate: false });
            }
          },
        })
      )
    );

    slots.header.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Hutang & Piutang' }),
          el('p', {
            className: 'dash-summary',
            text: 'Catat dan pantau hutang serta piutang, pengingat jatuh tempo otomatis',
          })
        ),
        el(
          'div',
          { className: 'dash-header-controls' },
          seg,
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => openDebtModal(null) },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Catatan'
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
    const s = data.summary || {};
    slots.stats.replaceChildren(
      el(
        'section',
        { id: 'summary-stats', className: 'dbt-stats-grid' },
        el(
          'div',
          { className: 'card-stat dbt-stat-card' },
          el('div', { className: 'z2-label', text: 'Total hutang saya' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(s.totalHutang || 0) }),
            el('span', { className: 'z2-sub num', text: `${Number(s.countHutang || 0)} catatan aktif` })
          )
        ),
        el(
          'div',
          { className: 'card-stat dbt-stat-card' },
          el('div', { className: 'z2-label', text: 'Total piutang' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(s.totalPiutang || 0) }),
            el('span', { className: 'z2-sub num', text: `${Number(s.countPiutang || 0)} catatan aktif` })
          )
        ),
        el(
          'div',
          { className: 'card-stat dbt-stat-card' },
          el('div', { className: 'z2-label', text: 'Jatuh tempo 7 hari' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: String(Number(s.dueSoonCount || 0)) }),
            el('span', { className: 'z2-sub num', text: formatDueShort(s.dueSoonNext) })
          )
        ),
        el(
          'div',
          { className: 'card-stat dbt-stat-card' },
          el('div', { className: 'z2-label', text: 'Lunas bulan ini' }),
          el('div', { className: 'z2-kpi num', text: String(Number(s.paidThisMonth || 0)) })
        )
      )
    );
  }

  function buildRow(d) {
    const isPiutang = d.direction === 'piutang';
    const isPaid = d.status === 'paid';
    const amount = Number(d.amount || 0);
    const paid = Number(d.paid_amount || 0);
    const pct = amount > 0 ? Math.min(100, Math.max(0, (paid / amount) * 100)) : 0;

    let statusLabel = 'Belum bayar';
    let statusBg = '#FDECE8';
    if (isPaid) {
      statusLabel = 'Lunas';
      statusBg = '#E3F4EE';
    } else if (paid > 0) {
      statusLabel = 'Sebagian';
      statusBg = '#E8F0FD';
    }

    const avatarBg = isPiutang ? '#E3F4EE' : '#FEF3C7';
    const avatarColor = isPiutang ? '#1D7A62' : '#13201C';

    const actions = el(
      'div',
      { className: 'dbt-actions' },
      !isPaid
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-soft btn-sm',
              onClick: () => openPayModal(d),
            },
            icon('plus', 16, '#1D7A62'),
            'Catat Bayar'
          )
        : null,
      el(
        'button',
        {
          type: 'button',
          className: 'icon-btn icon-btn-sm',
          'aria-label': `Edit catatan ${d.person}`,
          onClick: () => openDebtModal(d),
        },
        icon('pencil', 16)
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'icon-btn icon-btn-sm',
          'aria-label': `Hapus catatan ${d.person}`,
          onClick: () => handleDeletePrompt(d),
        },
        icon('trash', 16)
      )
    );

    return el(
      'tr',
      { className: 'dbt-row', dataset: { id: String(d.id) } },
      el(
        'td',
        {},
        el(
          'div',
          { className: 'dbt-person-cell' },
          el('span', {
            className: 'dbt-avatar',
            style: { backgroundColor: avatarBg, color: avatarColor },
            text: getInitial(d.person),
          }),
          el(
            'div',
            { style: { minWidth: '0' } },
            el('div', { className: 'dbt-person-name', text: d.person }),
            d.note ? el('div', { className: 'dbt-person-note', text: d.note }) : null
          )
        )
      ),
      el(
        'td',
        {},
        el('span', {
          className: 'dbt-kind-tag',
          style: { backgroundColor: isPiutang ? '#E3F4EE' : '#FEF3C7' },
          text: isPiutang ? 'Piutang' : 'Hutang',
        })
      ),
      el('td', { className: 'is-right num', style: { fontWeight: '600' }, text: formatRupiah(amount) }),
      el(
        'td',
        {},
        el(
          'div',
          { className: 'dbt-paid-wrap' },
          el('span', { className: 'num', text: formatRupiah(paid) }),
          el(
            'div',
            { className: 'dbt-paid-track', role: 'progressbar', 'aria-valuenow': String(Math.round(pct)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
            el('div', { className: 'dbt-paid-fill', style: { width: `${pct}%` } })
          )
        )
      ),
      el(
        'td',
        {},
        el('div', { className: 'num', text: d.due_date ? formatDayMonthWib(d.due_date) : '—' }),
        el('div', { className: 'dbt-due-sub num', text: formatDueCountdown(d, todayStr) })
      ),
      el(
        'td',
        {},
        el('span', {
          className: 'tag-status',
          style: { backgroundColor: statusBg, minWidth: '108px' },
          text: statusLabel,
        })
      ),
      el('td', { className: 'is-right' }, actions)
    );
  }

  function renderTable({ animate = false } = {}) {
    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Daftar Catatan' }),
        el('p', { className: 'card-sub', text: 'Pembayaran sebagian tersimpan sebagai riwayat' })
      )
    );

    if (data.debts.length === 0) {
      animCtl?.disable();
      animCtl = null;
      currentTbody = null;
      slots.table.replaceChildren(
        el(
          'section',
          { id: 'tabel-hutang', className: 'card dbt-table-card' },
          head,
          el(
            'div',
            { className: 'empty-state', style: { minHeight: '260px' } },
            el('span', { className: 'empty-state-chip' }, icon('users', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Belum ada catatan' }),
            el('div', {
              className: 'empty-state-text',
              text:
                directionFilter === 'all'
                  ? 'Tambahkan catatan hutang atau piutang untuk memantau jatuh tempo.'
                  : 'Tidak ada catatan pada filter ini.',
            }),
            el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Tambah Catatan', onClick: () => openDebtModal(null) })
          )
        )
      );
      return;
    }

    if (animate && currentTbody && slots.table.contains(currentTbody)) {
      const existing = new Map();
      for (const tr of Array.from(currentTbody.children)) {
        existing.set(tr.dataset.id, tr);
      }
      const nextIds = new Set(data.debts.map((d) => String(d.id)));
      for (const [id, tr] of existing) {
        if (!nextIds.has(id)) tr.remove();
      }
      data.debts.forEach((d, idx) => {
        const id = String(d.id);
        const newRow = buildRow(d);
        const oldRow = existing.get(id);
        if (oldRow) {
          currentTbody.replaceChild(newRow, oldRow);
        } else {
          currentTbody.insertBefore(newRow, currentTbody.children[idx] || null);
        }
      });
      return;
    }

    const tbody = el('tbody');
    for (const d of data.debts) {
      tbody.appendChild(buildRow(d));
    }

    const card = el(
      'section',
      { id: 'tabel-hutang', className: 'card dbt-table-card' },
      head,
      el(
        'div',
        { className: 'dbt-table-wrap', 'data-lenis-prevent': '' },
        el(
          'table',
          { className: 'dbt-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', { text: 'Nama' }),
              el('th', { text: 'Jenis' }),
              el('th', { className: 'is-right', text: 'Jumlah' }),
              el('th', { text: 'Terbayar' }),
              el('th', { text: 'Jatuh tempo' }),
              el('th', { text: 'Status' }),
              el('th', { className: 'is-right', text: 'Aksi' })
            )
          ),
          tbody
        )
      )
    );

    disableAnimTemporarily(() => {
      animCtl?.disable();
      animCtl = null;
      slots.table.replaceChildren(card);
      currentTbody = tbody;
    });

    animateList(tbody).then((ctl) => {
      if (aborted || currentTbody !== tbody) {
        ctl?.disable();
        return;
      }
      animCtl = ctl;
    });
  }

  function renderInfoBanner() {
    slots.info.replaceChildren(
      el(
        'section',
        { id: 'catatan-info', className: 'cat-info-banner' },
        iconChip('info', { size: 32, iconSize: 16, bg: '#FFFFFF', color: '#1D7A62' }),
        el('span', {
          text: 'Pembayaran sebagian mengurangi sisa. Pengingat jatuh tempo dikirim lewat WhatsApp pada H-3 dan H-1.',
        })
      )
    );
  }

  function handleDeletePrompt(d) {
    openConfirmDelete({
      title: 'Hapus catatan?',
      message: `Catatan ${d.direction === 'piutang' ? 'piutang' : 'hutang'} atas nama "${d.person}" (${formatRupiah(d.amount)}) akan disembunyikan (soft delete).`,
      confirmLabel: 'Hapus',
      onConfirm: async () => {
        try {
          await api.delete(`/api/debts/${d.id}`);
          showToast('Catatan berhasil dihapus.', 'success');
          const ok = await fetchDebts();
          if (ok && !aborted) {
            renderStats();
            renderTable({ animate: true });
          }
        } catch (err) {
          showToast(err?.message || 'Gagal menghapus catatan.', 'error');
        }
      },
    });
  }

  function openDebtModal(debt) {
    const isEdit = Boolean(debt);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const personInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: Budi',
      required: true,
      value: debt?.person || '',
    });

    const dirSelect = el(
      'select',
      { className: 'field-select', disabled: isEdit },
      el('option', { value: 'piutang', selected: !debt || debt.direction === 'piutang', text: 'Piutang (orang berhutang ke saya)' }),
      el('option', { value: 'hutang', selected: debt?.direction === 'hutang', text: 'Hutang saya' })
    );

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      placeholder: 'Contoh: 200000',
      required: true,
      value: debt ? String(Math.round(Number(debt.amount || 0))) : '',
    });

    const dueInput = el('input', {
      type: 'date',
      className: 'field-input num',
      value: debt?.due_date ? String(debt.due_date).slice(0, 10) : '',
    });

    const noteInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Catatan tambahan (opsional)',
      value: debt?.note || '',
    });

    const affectCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: false,
    });

    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', text: 'Saldo utama' }),
      ...data.pockets.map((p) => el('option', { value: String(p.pocketId), text: p.pocketName }))
    );
    const pocketWrap = el(
      'div',
      { className: 'field-group', hidden: true },
      el('label', { className: 'field-label', text: 'Kantong terkait' }),
      pocketSelect
    );
    affectCheck.addEventListener('change', () => {
      pocketWrap.hidden = !affectCheck.checked;
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan' : 'Tambah Catatan' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const person = personInput.value.trim();
      const amount = Number(amountInput.value);
      if (!person) {
        errText.textContent = 'Nama pihak wajib diisi.';
        errBox.hidden = false;
        personInput.focus();
        return;
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        errText.textContent = 'Nominal harus lebih besar dari 0.';
        errBox.hidden = false;
        amountInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api.patch(`/api/debts/${debt.id}`, {
            person,
            amount: Math.round(amount),
            dueDate: dueInput.value || null,
            note: noteInput.value.trim() || null,
          });
          showToast('Catatan diperbarui.', 'success');
        } else {
          await api.post('/api/debts', {
            person,
            direction: dirSelect.value,
            amount: Math.round(amount),
            dueDate: dueInput.value || null,
            note: noteInput.value.trim() || null,
            affectBalance: affectCheck.checked,
            pocketId: affectCheck.checked && pocketSelect.value ? Number(pocketSelect.value) : null,
          });
          showToast('Catatan baru ditambahkan.', 'success');
        }
        closeFn();
        const ok = await fetchDebts();
        if (ok && !aborted) {
          renderStats();
          renderTable({ animate: true });
        }
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan catatan.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nama pihak' }), personInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Jenis' }), dirSelect),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Jatuh tempo' }), dueInput)
      ),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nominal (Rp)' }), amountInput),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Catatan (opsional)' }), noteInput),
      !isEdit
        ? el(
            'label',
            { className: 'txp-check-label' },
            affectCheck,
            el('span', { text: 'Sekalian catat transaksi ke saldo keuangan' })
          )
        : null,
      !isEdit ? pocketWrap : null
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Catatan' : 'Tambah Catatan',
      subtitle: 'Default hanya pencatatan (tidak mengubah saldo kantong).',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function openPayModal(debt) {
    let closeFn = () => {};
    let busy = false;
    const remaining = Math.max(0, Number(debt.amount || 0) - Number(debt.paid_amount || 0));

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      required: true,
      value: remaining > 0 ? String(remaining) : '',
    });

    const affectCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: false,
    });

    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', text: 'Saldo utama' }),
      ...data.pockets.map((p) => el('option', { value: String(p.pocketId), text: p.pocketName }))
    );
    const pocketWrap = el(
      'div',
      { className: 'field-group', hidden: true },
      el('label', { className: 'field-label', text: 'Kantong terkait' }),
      pocketSelect
    );
    affectCheck.addEventListener('change', () => {
      pocketWrap.hidden = !affectCheck.checked;
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Simpan Pembayaran' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const amount = Number(amountInput.value);
      if (!Number.isFinite(amount) || amount <= 0) {
        errText.textContent = 'Nominal pembayaran harus lebih besar dari 0.';
        errBox.hidden = false;
        amountInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        await api.post(`/api/debts/${debt.id}/pay`, {
          amount: Math.round(amount),
          affectBalance: affectCheck.checked,
          pocketId: affectCheck.checked && pocketSelect.value ? Number(pocketSelect.value) : null,
        });
        showToast('Pembayaran berhasil dicatat.', 'success');
        closeFn();
        const ok = await fetchDebts();
        if (ok && !aborted) {
          renderStats();
          renderTable({ animate: true });
        }
      } catch (err) {
        errText.textContent = err?.message || 'Gagal mencatat pembayaran.';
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
        { className: 'field-group' },
        el('label', { className: 'field-label', text: `Nominal pembayaran (sisa ${formatRupiah(remaining)})` }),
        amountInput
      ),
      el(
        'label',
        { className: 'txp-check-label' },
        affectCheck,
        el('span', { text: 'Sekalian catat transaksi ke saldo keuangan' })
      ),
      pocketWrap
    );

    closeFn = openModal({
      title: `Catat Bayar — ${debt.person}`,
      subtitle: debt.direction === 'piutang' ? 'Pelunasan piutang.' : 'Pembayaran hutang saya.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function renderAll() {
    if (!slots) {
      slots = { header: el('div'), error: el('div'), stats: el('div'), table: el('div'), info: el('div') };
      container.replaceChildren(el('div', {}, slots.header, slots.error, slots.stats, slots.table, slots.info));
    }
    renderHeader();
    renderError();
    renderStats();
    renderTable({ animate: false });
    renderInfoBanner();
  }

  async function reloadAll() {
    if (!slots) container.replaceChildren(buildSkeleton());
    const sig = newSignal();
    await fetchPockets(sig);
    const ok = await fetchDebts();
    if (ok && !aborted) renderAll();
  }

  await reloadAll();

  return () => {
    aborted = true;
    activeAbort?.abort();
    animCtl?.disable();
    animCtl = null;
    closeActiveModal();
  };
}
