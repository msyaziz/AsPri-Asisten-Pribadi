/**
 * Halaman Kalender (#/kalender) — mengikuti 08-kalender.desktop.svg, design-system.md, dan rules.md.
 * - Mode Bulan memakai GET /api/calendar?from=&to= (F7: event, task, note, virtual recurrence).
 * - Mode Minggu & Daftar ditahan sesuai Gerbang Desain (SVG belum tersedia).
 * - AutoAnimate dipasang lazy hanya pada daftar agenda panel kanan (rules.md §3.3).
 * - Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { state, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import {
  formatPeriodLabel,
  shiftPeriod,
  getWibToday,
  formatDateIndo,
} from '../utils/format.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

const DOW_LABELS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

const REMIND_OPTIONS = [
  { key: '1440,60', label: '1 hari dan 1 jam sebelumnya', offsets: [1440, 60] },
  { key: '1440', label: '1 hari sebelumnya', offsets: [1440] },
  { key: '60', label: '1 jam sebelumnya', offsets: [60] },
  { key: '30', label: '30 menit sebelumnya', offsets: [30] },
  { key: '', label: 'Tanpa pengingat', offsets: [] },
];

function getItemDateStr(item) {
  if (item.date) return String(item.date).slice(0, 10);
  if (item.starts_at) return String(item.starts_at).slice(0, 10);
  return '';
}

function getItemTimeRange(item) {
  if (item.kind === 'note') return 'Catatan';
  if (!item.starts_at) return '-';
  const start = String(item.starts_at).slice(11, 16);
  if (item.ends_at) {
    const end = String(item.ends_at).slice(11, 16);
    if (end && end !== start) {
      return `${start} sampai ${end}${item.recurring ? ', berulang' : ''}`;
    }
  }
  const base = item.kind === 'task' ? `Tenggat ${start}` : start;
  return `${base}${item.recurring ? ', berulang' : ''}`;
}

function formatUtcDate(dateObj) {
  const y = dateObj.getUTCFullYear();
  const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildMonthCells(periodStr) {
  const [y, m] = periodStr.split('-').map(Number);
  const firstUtc = new Date(Date.UTC(y, m - 1, 1));
  const leading = (firstUtc.getUTCDay() + 6) % 7; // Senin = 0
  const startUtc = new Date(Date.UTC(y, m - 1, 1 - leading));

  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const cur = new Date(startUtc.getTime() + i * 86_400_000);
    const dateStr = formatUtcDate(cur);
    cells.push({
      dateStr,
      day: cur.getUTCDate(),
      inMonth: cur.getUTCMonth() === m - 1,
    });
  }
  return cells;
}

function buildSkeleton() {
  const card = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px` } },
      el('div', { className: 'skel', style: { width: '45%', height: '16px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(40, h - 72)}px` } })
    );
  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Kalender' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '160px', height: '36px' } }), el('div', { className: 'skel', style: { width: '320px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '200px', height: '40px' } }), el('div', { className: 'skel', style: { width: '248px', height: '40px', borderRadius: '20px' } }), el('div', { className: 'skel', style: { width: '176px', height: '40px' } }))
    ),
    el('div', { className: 'cal-layout' }, card(796), el('div', { className: 'cal-side' }, card(384), card(388)))
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let calMonth = state.selectedPeriod || todayStr.slice(0, 7);
  let selectedDate = todayStr.startsWith(calMonth) ? todayStr : `${calMonth}-01`;
  let sideFilter = 'all'; // 'all' | 'event' | 'task' | 'note'
  let formKind = 'event'; // 'event' | 'task' | 'note'
  let formTitle = '';
  let formTime = '14:00';
  let formRemindKey = '1440,60';
  let formBusy = false;

  let aborted = false;
  let activeAbort = null;
  let agendaAnimCtl = null;
  let currentAgendaList = null;

  const data = {
    items: [],
    error: null,
  };

  let slots = null;
  let formTitleInputRef = null;

  function newSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function disableAgendaAnimTemp(fn) {
    agendaAnimCtl?.disable();
    fn();
    requestAnimationFrame(() => {
      if (!aborted) agendaAnimCtl?.enable();
    });
  }

  async function fetchCalendar() {
    const cells = buildMonthCells(calMonth);
    const from = cells[0].dateStr;
    const to = cells[cells.length - 1].dateStr;
    const signal = newSignal();
    data.error = null;

    try {
      const res = await api.get(`/api/calendar?from=${from}&to=${to}`, { signal });
      if (aborted || signal.aborted) return false;
      data.items = Array.isArray(res?.data?.items) ? res.data.items : [];
      return true;
    } catch (err) {
      if (aborted || err?.name === 'AbortError') return false;
      data.error = err?.message || 'Gagal memuat kalender.';
      return true;
    }
  }

  function renderHeader() {
    const [y, m] = calMonth.split('-').map(Number);

    const viewSeg = el(
      'div',
      { className: 'segmented segmented-surface', role: 'tablist', 'aria-label': 'Mode tampilan kalender' },
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': 'true',
        className: 'segmented-item is-active',
        text: 'Bulan',
      }),
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': 'false',
        className: 'segmented-item',
        text: 'Minggu',
        onClick: () => showToast('Desain SVG mode Minggu belum tersedia.', 'info'),
      }),
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': 'false',
        className: 'segmented-item',
        text: 'Daftar',
        onClick: () => showToast('Desain SVG mode Daftar belum tersedia.', 'info'),
      })
    );

    slots.header.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Kalender' }),
          el('p', {
            className: 'dash-summary num',
            text: `Event, tugas, dan catatan, ${formatPeriodLabel(y, m)}`,
          })
        ),
        el(
          'div',
          { className: 'dash-header-controls' },
          el(
            'div',
            { className: 'period-nav', role: 'group', 'aria-label': 'Pilih bulan' },
            el(
              'button',
              {
                type: 'button',
                className: 'period-nav-btn',
                'aria-label': 'Bulan sebelumnya',
                onClick: () => switchMonth(shiftPeriod(calMonth, -1)),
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
                onClick: () => switchMonth(shiftPeriod(calMonth, 1)),
              },
              icon('chev-right', 16)
            )
          ),
          viewSeg,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onClick: () => {
                formTitleInputRef?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                formTitleInputRef?.focus();
              },
            },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Agenda'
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
        el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Coba lagi', onClick: () => reloadCalendar() })
      )
    );
  }

  function getChipStyle(item) {
    if (item.kind === 'note') return { bg: '#FEF3C7', icon: 'note' };
    if (item.kind === 'task') return { bg: '#E3F4EE', icon: item.recurring ? 'repeat' : 'check-circle' };
    return { bg: '#E8F0FD', icon: item.recurring ? 'repeat' : 'calendar' };
  }

  function renderMonthGrid() {
    const cells = buildMonthCells(calMonth);
    const byDate = new Map();
    for (const item of data.items) {
      const ds = getItemDateStr(item);
      if (!ds) continue;
      if (!byDate.has(ds)) byDate.set(ds, []);
      byDate.get(ds).push(item);
    }

    const legend = el(
      'div',
      { className: 'cal-legend' },
      el('span', { className: 'cal-legend-item' }, icon('calendar', 16, '#3B7DED'), 'Event'),
      el('span', { className: 'cal-legend-item' }, icon('check-circle', 16, '#1D7A62'), 'Tugas'),
      el('span', { className: 'cal-legend-item' }, icon('note', 16, '#F59E0B'), 'Catatan'),
      el('span', { className: 'cal-legend-item' }, icon('repeat', 16, '#647470'), 'Berulang')
    );

    const dowBand = el('div', { className: 'cal-dow-band' }, ...DOW_LABELS.map((d) => el('span', { text: d })));
    const gridEl = el('div', { className: 'cal-month-grid', role: 'grid' });

    for (const c of cells) {
      const isToday = c.dateStr === todayStr;
      const isSelected = c.dateStr === selectedDate;
      const dayItems = byDate.get(c.dateStr) || [];
      const shown = dayItems.slice(0, 2);
      const extra = dayItems.length - shown.length;

      const cls = ['cal-cell'];
      if (!c.inMonth) cls.push('is-outside');
      if (isToday) cls.push('is-today');
      if (isSelected) cls.push('is-selected');

      const chipNodes = shown.map((it) => {
        const st = getChipStyle(it);
        return el(
          'span',
          { className: 'cal-chip', style: { backgroundColor: st.bg } },
          icon(st.icon, 12, '#13201C'),
          el('span', { className: 'cal-chip-text', text: it.title })
        );
      });

      gridEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: cls.join(' '),
            'aria-label': formatDateIndo(c.dateStr),
            'aria-pressed': String(isSelected),
            onClick: () => {
              selectedDate = c.dateStr;
              if (!c.inMonth) {
                switchMonth(c.dateStr.slice(0, 7), c.dateStr);
                return;
              }
              renderMonthGrid();
              renderAgendaPanel({ animate: false });
              renderFormPanel();
            },
          },
          el('span', { className: 'cal-cell-num num', text: String(c.day) }),
          ...chipNodes,
          extra > 0 ? el('span', { className: 'cal-more num', text: `+${extra} lagi` }) : null
        )
      );
    }

    slots.grid.replaceChildren(
      el('section', { id: 'grid-bulan', className: 'card cal-grid-card' }, legend, dowBand, gridEl)
    );
  }

  async function toggleComplete(item) {
    if (item.kind === 'note' || item.virtual || item.status === 'done') return;
    const prev = item.status;
    item.status = 'done';
    renderAgendaPanel({ animate: true });
    try {
      await api.post(`/api/events/${item.id}/complete`, {});
      showToast('Agenda ditandai selesai.', 'success');
    } catch (err) {
      item.status = prev;
      renderAgendaPanel({ animate: false });
      showToast(err?.message || 'Gagal memperbarui status agenda.', 'error');
    }
  }

  function handleDeleteAgenda(item) {
    const isNote = item.kind === 'note';
    openConfirmDelete({
      title: isNote ? 'Hapus catatan?' : 'Hapus agenda?',
      message: `"${item.title}" akan disembunyikan (soft delete).`,
      confirmLabel: 'Hapus',
      onConfirm: async () => {
        try {
          await api.delete(isNote ? `/api/notes/${item.id}` : `/api/events/${item.id}`);
          showToast(isNote ? 'Catatan dihapus.' : 'Agenda dihapus.', 'success');
          await reloadCalendar(true);
        } catch (err) {
          showToast(err?.message || 'Gagal menghapus.', 'error');
        }
      },
    });
  }

  function openEditAgendaModal(item) {
    const isNote = item.kind === 'note';
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const titleInput = el('input', {
      type: 'text',
      className: 'field-input',
      required: true,
      value: item.title || '',
    });

    const dateInput = el('input', {
      type: 'date',
      className: 'field-input num',
      value: getItemDateStr(item) || selectedDate,
    });

    const timeInput = el('input', {
      type: 'time',
      className: 'field-input num',
      value: item.starts_at ? String(item.starts_at).slice(11, 16) : '14:00',
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Simpan' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const val = titleInput.value.trim();
      if (!val) {
        errText.textContent = isNote ? 'Isi catatan wajib diisi.' : 'Judul wajib diisi.';
        errBox.hidden = false;
        titleInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isNote) {
          await api.patch(`/api/notes/${item.id}`, {
            content: val,
            noteDate: dateInput.value || selectedDate,
          });
          showToast('Catatan diperbarui.', 'success');
        } else {
          const d = dateInput.value || selectedDate;
          const t = timeInput.value || '09:00';
          await api.patch(`/api/events/${item.id}`, {
            title: val,
            startsAt: `${d}T${t}:00+07:00`,
          });
          showToast('Agenda diperbarui.', 'success');
        }
        closeFn();
        await reloadCalendar(true);
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan perubahan.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: isNote ? 'Isi catatan' : 'Judul' }), titleInput),
      isNote
        ? el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tanggal' }), dateInput)
        : el(
            'div',
            { className: 'field-row-2' },
            el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tanggal' }), dateInput),
            el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Jam' }), timeInput)
          )
    );

    closeFn = openModal({
      title: isNote ? 'Edit Catatan' : 'Edit Agenda',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function buildAgendaItemNode(item) {
    const isDone = item.status === 'done';
    const isNote = item.kind === 'note';
    const isVirtual = Boolean(item.virtual);
    const key = `${item.kind}-${item.id}-${item.starts_at || item.date || ''}`;

    let chip = { icon: 'calendar', bg: '#E8F0FD', color: '#3B7DED' };
    if (item.kind === 'task') chip = { icon: 'check-circle', bg: '#E3F4EE', color: '#1D7A62' };
    if (isNote) chip = { icon: 'note', bg: '#FEF3C7', color: '#F59E0B' };

    const canCheck = !isNote && !isVirtual && !isDone;
    const chk = el(
      'button',
      {
        type: 'button',
        className: `agenda-check${isDone ? ' is-checked' : ''}`,
        disabled: !canCheck && !isDone,
        'aria-label': isDone ? 'Sudah selesai' : `Tandai ${item.title} selesai`,
        onClick: canCheck ? () => toggleComplete(item) : null,
      },
      isDone ? icon('check', 16, '#FFFFFF') : null
    );

    return el(
      'div',
      { className: 'cal-agenda-item', dataset: { id: key } },
      iconChip(chip.icon, { size: 40, iconSize: 20, bg: chip.bg, color: chip.color }),
      el(
        'div',
        { className: 'cal-agenda-info' },
        el('div', { className: 'agenda-title', text: item.title }),
        el('div', { className: 'agenda-sub num', text: getItemTimeRange(item) })
      ),
      el(
        'div',
        { className: 'cal-agenda-actions' },
        !isVirtual
          ? el(
              'button',
              {
                type: 'button',
                className: 'cal-mini-btn',
                title: 'Edit',
                'aria-label': `Edit ${item.title}`,
                onClick: () => openEditAgendaModal(item),
              },
              icon('pencil', 12)
            )
          : null,
        !isVirtual
          ? el(
              'button',
              {
                type: 'button',
                className: 'cal-mini-btn',
                title: 'Hapus',
                'aria-label': `Hapus ${item.title}`,
                onClick: () => handleDeleteAgenda(item),
              },
              icon('trash', 12)
            )
          : null,
        chk
      )
    );
  }

  function renderAgendaPanel({ animate = false } = {}) {
    const allDayItems = data.items.filter((it) => getItemDateStr(it) === selectedDate);
    const doneCount = allDayItems.filter((it) => it.status === 'done').length;
    const filtered = sideFilter === 'all' ? allDayItems : allDayItems.filter((it) => it.kind === sideFilter);

    const seg = el(
      'div',
      { className: 'cal-side-seg', role: 'tablist', 'aria-label': 'Filter agenda hari ini' },
      ...[
        { key: 'all', label: 'Semua' },
        { key: 'event', label: 'Event' },
        { key: 'task', label: 'Tugas' },
        { key: 'note', label: 'Catatan' },
      ].map((f) =>
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(sideFilter === f.key),
          className: `segmented-item${sideFilter === f.key ? ' is-active' : ''}`,
          text: f.label,
          onClick: () => {
            if (sideFilter === f.key) return;
            sideFilter = f.key;
            renderAgendaPanel({ animate: false });
          },
        })
      )
    );

    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title num', text: formatDateIndo(selectedDate) }),
        el('p', { className: 'card-sub num', text: `${allDayItems.length} agenda, ${doneCount} selesai` })
      )
    );

    if (filtered.length === 0) {
      agendaAnimCtl?.disable();
      agendaAnimCtl = null;
      currentAgendaList = null;
      slots.agenda.replaceChildren(
        el(
          'section',
          { id: 'panel-agenda', className: 'card cal-agenda-card' },
          head,
          seg,
          el(
            'div',
            { className: 'empty-state', style: { minHeight: '180px' } },
            el('div', { className: 'empty-state-title', style: { fontSize: '14px' }, text: 'Tidak ada agenda' }),
            el('div', { className: 'empty-state-text', text: 'Tambahkan agenda baru lewat formulir di bawah.' })
          )
        )
      );
      return;
    }

    if (animate && currentAgendaList && slots.agenda.contains(currentAgendaList)) {
      const existing = new Map();
      for (const node of Array.from(currentAgendaList.children)) existing.set(node.dataset.id, node);
      const nextNodes = filtered.map((it) => buildAgendaItemNode(it));
      const nextIds = new Set(nextNodes.map((n) => n.dataset.id));
      for (const [id, node] of existing) if (!nextIds.has(id)) node.remove();
      nextNodes.forEach((node, idx) => {
        const old = existing.get(node.dataset.id);
        if (old) currentAgendaList.replaceChild(node, old);
        else currentAgendaList.insertBefore(node, currentAgendaList.children[idx] || null);
      });
      const subEl = slots.agenda.querySelector('.card-sub');
      if (subEl) subEl.textContent = `${allDayItems.length} agenda, ${doneCount} selesai`;
      return;
    }

    const listEl = el('div', { className: 'cal-agenda-list', 'data-lenis-prevent': '' });
    for (const item of filtered) listEl.appendChild(buildAgendaItemNode(item));

    disableAgendaAnimTemp(() => {
      agendaAnimCtl?.disable();
      agendaAnimCtl = null;
      slots.agenda.replaceChildren(
        el('section', { id: 'panel-agenda', className: 'card cal-agenda-card' }, head, seg, listEl)
      );
      currentAgendaList = listEl;
    });

    animateList(listEl).then((ctl) => {
      if (aborted || currentAgendaList !== listEl) {
        ctl?.disable();
        return;
      }
      agendaAnimCtl = ctl;
    });
  }

  function renderFormPanel() {
    const isNote = formKind === 'note';

    const typeSeg = el(
      'div',
      { className: 'cal-type-seg', role: 'tablist', 'aria-label': 'Tipe agenda baru' },
      ...[
        { key: 'event', label: 'Event' },
        { key: 'task', label: 'Tugas' },
        { key: 'note', label: 'Catatan' },
      ].map((t) =>
        el('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': String(formKind === t.key),
          className: `segmented-item${formKind === t.key ? ' is-active' : ''}`,
          text: t.label,
          onClick: () => {
            if (formKind === t.key) return;
            formKind = t.key;
            renderFormPanel();
          },
        })
      )
    );

    const titleInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: isNote ? 'Contoh: beli galon' : 'Contoh: rapat jam 14.00',
      required: true,
      value: formTitle,
      onInput: (e) => {
        formTitle = e.target.value;
      },
    });
    formTitleInputRef = titleInput;

    const dateInput = el('input', {
      type: 'date',
      className: 'field-input num',
      value: selectedDate,
      onChange: (e) => {
        if (e.target.value) selectedDate = e.target.value;
      },
    });

    const timeInput = el('input', {
      type: 'time',
      className: 'field-input num',
      value: formTime,
      onChange: (e) => {
        formTime = e.target.value || '14:00';
      },
    });

    const remindSelect = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          formRemindKey = e.target.value;
        },
      },
      ...REMIND_OPTIONS.map((opt) =>
        el('option', { value: opt.key, selected: opt.key === formRemindKey, text: opt.label })
      )
    );

    const saveBtn = el(
      'button',
      { type: 'submit', className: 'btn btn-primary', style: { width: '100%', marginTop: 'auto' }, disabled: formBusy },
      icon('check', 16, '#FFFFFF'),
      'Simpan Agenda'
    );

    const form = el(
      'form',
      {
        className: 'cal-form',
        onSubmit: async (e) => {
          e.preventDefault();
          if (formBusy) return;
          const title = formTitle.trim();
          if (!title) {
            showToast(isNote ? 'Isi catatan wajib diisi.' : 'Judul agenda wajib diisi.', 'warning');
            titleInput.focus();
            return;
          }

          formBusy = true;
          saveBtn.disabled = true;
          try {
            if (isNote) {
              await api.post('/api/notes', {
                content: title,
                noteDate: selectedDate,
              });
              showToast('Catatan berhasil disimpan.', 'success');
            } else {
              const chosenRemind = REMIND_OPTIONS.find((o) => o.key === formRemindKey) || REMIND_OPTIONS[0];
              await api.post('/api/events', {
                kind: formKind,
                title,
                startsAt: `${selectedDate}T${formTime || '14:00'}:00+07:00`,
                remindOffsets: chosenRemind.offsets,
              });
              showToast('Agenda berhasil disimpan.', 'success');
            }
            formTitle = '';
            if (selectedDate.slice(0, 7) !== calMonth) {
              calMonth = selectedDate.slice(0, 7);
            }
            await reloadCalendar(true);
          } catch (err) {
            showToast(err?.message || 'Gagal menyimpan agenda.', 'error');
          } finally {
            formBusy = false;
            saveBtn.disabled = false;
          }
        },
      },
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: isNote ? 'Isi catatan' : 'Judul' }), titleInput),
      isNote
        ? el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label', text: 'Tanggal' }),
            el('div', { className: 'cal-input-icon-wrap' }, el('span', { className: 'txp-search-icon' }, icon('calendar', 16)), dateInput)
          )
        : el(
            'div',
            { className: 'field-row-2' },
            el(
              'div',
              { className: 'field-group' },
              el('label', { className: 'field-label', text: 'Tanggal' }),
              el('div', { className: 'cal-input-icon-wrap' }, el('span', { className: 'txp-search-icon' }, icon('calendar', 16)), dateInput)
            ),
            el(
              'div',
              { className: 'field-group' },
              el('label', { className: 'field-label', text: 'Jam' }),
              el('div', { className: 'cal-input-icon-wrap' }, el('span', { className: 'txp-search-icon' }, icon('clock', 16)), timeInput)
            )
          ),
      !isNote
        ? el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Pengingat' }), remindSelect)
        : null,
      saveBtn
    );

    slots.form.replaceChildren(
      el(
        'section',
        { id: 'form-tambah-agenda', className: 'card cal-form-card' },
        el('h2', { className: 'card-title', text: 'Tambah Agenda' }),
        typeSeg,
        form
      )
    );
  }

  function renderAll({ animateAgenda = false } = {}) {
    if (!slots) {
      slots = { header: el('div'), error: el('div'), grid: el('div'), agenda: el('div'), form: el('div') };
      container.replaceChildren(
        el(
          'div',
          {},
          slots.header,
          slots.error,
          el('div', { className: 'cal-layout' }, slots.grid, el('div', { className: 'cal-side' }, slots.agenda, slots.form))
        )
      );
    }
    renderHeader();
    renderError();
    renderMonthGrid();
    renderAgendaPanel({ animate: animateAgenda });
    renderFormPanel();
  }

  async function switchMonth(nextMonth, nextSelectedDate = null) {
    calMonth = nextMonth;
    selectedDate = nextSelectedDate || (nextMonth === todayStr.slice(0, 7) ? todayStr : `${nextMonth}-01`);
    await reloadCalendar(false);
  }

  async function reloadCalendar(animateAgenda = false) {
    const ok = await fetchCalendar();
    if (ok && !aborted) renderAll({ animateAgenda });
  }

  container.replaceChildren(buildSkeleton());
  await reloadCalendar(false);

  return () => {
    aborted = true;
    activeAbort?.abort();
    agendaAnimCtl?.disable();
    agendaAnimCtl = null;
    closeActiveModal();
  };
}
