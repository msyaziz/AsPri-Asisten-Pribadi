/**
 * Halaman Catatan (#/catatan) — mengikuti 09-catatan.desktop.svg, design-system.md, dan rules.md.
 * - Pencarian debounced 250ms, filter chip tag H32 R8, grid 4 kolom 310x200 R20 (8 kartu/halaman).
 * - Memakai GET /api/notes?q=&tag=&limit=100 (tanpa mengubah bentuk respons backend).
 * - AutoAnimate dipasang lazy pada grid #kartu-catatan (rules.md §3.3).
 * - Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { showToast } from '../state.js';
import { el, icon } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import { formatDayMonthWib, getWibToday } from '../utils/format.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

const PAGE_SIZE = 8;

const TAG_BG_MAP = {
  belanja: '#FEF3C7',
  kendaraan: '#E8F0FD',
  ide: '#EDE9FE',
  kerja: '#E3F4EE',
  pribadi: '#FCE7F3',
  kesehatan: '#FDECE8',
};

const TAG_ROTATION = ['#FEF3C7', '#E8F0FD', '#EDE9FE', '#E3F4EE', '#FCE7F3', '#FDECE8'];

function getTagBg(tag) {
  const key = String(tag || '').trim().toLowerCase();
  if (TAG_BG_MAP[key]) return TAG_BG_MAP[key];
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return TAG_ROTATION[h % TAG_ROTATION.length];
}

function buildSkeleton() {
  const card = () =>
    el(
      'div',
      { className: 'card', style: { height: '200px' } },
      el('div', { className: 'skel', style: { width: '40%', height: '14px', marginBottom: '16px' } }),
      el('div', { className: 'skel', style: { width: '90%', height: '14px', marginBottom: '8px' } }),
      el('div', { className: 'skel', style: { width: '70%', height: '14px' } })
    );
  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Catatan' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '160px', height: '36px' } }), el('div', { className: 'skel', style: { width: '320px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'dash-header-controls' }, el('div', { className: 'skel', style: { width: '288px', height: '40px' } }), el('div', { className: 'skel', style: { width: '184px', height: '40px' } }))
    ),
    el('div', { className: 'not-tags-bar' }, el('div', { className: 'skel', style: { width: '68px', height: '32px' } }), el('div', { className: 'skel', style: { width: '84px', height: '32px' } }), el('div', { className: 'skel', style: { width: '76px', height: '32px' } })),
    el('div', { className: 'not-grid' }, card(), card(), card(), card(), card(), card(), card(), card())
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let aborted = false;
  let activeAbort = null;
  let searchTimer = null;
  let animCtl = null;
  let currentGrid = null;

  let query = '';
  let activeTag = '';
  let page = 1;

  const data = {
    allNotes: [],
    tags: [],
    error: null,
  };

  let slots = null;

  function newSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function disableAnimTemp(fn) {
    animCtl?.disable();
    fn();
    requestAnimationFrame(() => {
      if (!aborted) animCtl?.enable();
    });
  }

  function computeTags(notes) {
    const set = new Set();
    for (const n of notes) {
      if (Array.isArray(n.tags)) {
        for (const t of n.tags) {
          const clean = String(t || '').trim();
          if (clean) set.add(clean);
        }
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }

  function getFilteredNotes() {
    let list = data.allNotes;
    if (activeTag) {
      const target = activeTag.toLowerCase();
      list = list.filter(
        (n) => Array.isArray(n.tags) && n.tags.some((t) => String(t || '').trim().toLowerCase() === target)
      );
    }
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (n) =>
          String(n.content || '').toLowerCase().includes(q) ||
          (Array.isArray(n.tags) && n.tags.some((t) => String(t || '').toLowerCase().includes(q)))
      );
    }
    return list;
  }

  async function fetchNotes() {
    const signal = newSignal();
    data.error = null;
    try {
      const res = await api.get('/api/notes?limit=100', { signal });
      if (aborted || signal.aborted) return false;
      data.allNotes = Array.isArray(res?.data) ? res.data : [];
      data.tags = computeTags(data.allNotes);
      if (activeTag && !data.tags.some((t) => t.toLowerCase() === activeTag.toLowerCase())) {
        activeTag = '';
      }
      return true;
    } catch (err) {
      if (aborted || err?.name === 'AbortError') return false;
      data.error = err?.message || 'Gagal memuat catatan.';
      return true;
    }
  }

  function renderHeader() {
    const searchInput = el('input', {
      type: 'search',
      className: 'field-input',
      placeholder: 'Cari catatan',
      'aria-label': 'Cari catatan',
      value: query,
    });
    searchInput.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        query = searchInput.value;
        page = 1;
        renderCards({ animate: false });
        renderPagination();
      }, 200);
    });

    slots.header.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Catatan' }),
          el('p', {
            className: 'dash-summary',
            text: 'Catatan bebas dari WhatsApp dan dashboard',
          })
        ),
        el(
          'div',
          { className: 'dash-header-controls' },
          el('div', { className: 'not-search-wrap' }, el('span', { className: 'txp-search-icon' }, icon('search', 16)), searchInput),
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => openNoteModal(null) },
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
        el('button', { type: 'button', className: 'btn btn-soft btn-sm', text: 'Coba lagi', onClick: () => reloadAll(false) })
      )
    );
  }

  function renderTagBar() {
    const chips = [
      el('button', {
        type: 'button',
        className: `not-tag-chip${activeTag === '' ? ' is-active' : ''}`,
        'aria-pressed': String(activeTag === ''),
        text: 'Semua',
        onClick: () => {
          if (activeTag === '') return;
          activeTag = '';
          page = 1;
          renderTagBar();
          renderCards({ animate: false });
          renderPagination();
        },
      }),
      ...data.tags.map((t) =>
        el('button', {
          type: 'button',
          className: `not-tag-chip${activeTag.toLowerCase() === t.toLowerCase() ? ' is-active' : ''}`,
          'aria-pressed': String(activeTag.toLowerCase() === t.toLowerCase()),
          text: t,
          onClick: () => {
            activeTag = activeTag.toLowerCase() === t.toLowerCase() ? '' : t;
            page = 1;
            renderTagBar();
            renderCards({ animate: false });
            renderPagination();
          },
        })
      ),
    ];

    slots.tags.replaceChildren(el('section', { id: 'filter-tag', className: 'not-tags-bar', 'aria-label': 'Filter tag catatan' }, ...chips));
  }

  function buildNoteCard(n) {
    const firstTag = Array.isArray(n.tags) && n.tags.length > 0 ? String(n.tags[0]).trim() : '';

    return el(
      'article',
      { className: 'card not-card', dataset: { id: String(n.id) } },
      el(
        'div',
        { className: 'not-card-head' },
        el('span', { className: 'not-card-date num', text: formatDayMonthWib(n.note_date || n.created_at) }),
        firstTag
          ? el('span', {
              className: 'not-card-tag',
              style: { backgroundColor: getTagBg(firstTag) },
              text: firstTag,
            })
          : null
      ),
      el('p', { className: 'not-card-body', text: n.content }),
      el(
        'div',
        { className: 'not-card-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'icon-btn icon-btn-sm',
            'aria-label': 'Edit catatan',
            onClick: () => openNoteModal(n),
          },
          icon('pencil', 16)
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'icon-btn icon-btn-sm',
            'aria-label': 'Hapus catatan',
            onClick: () => handleDeleteNote(n),
          },
          icon('trash', 16)
        )
      )
    );
  }

  function renderCards({ animate = false } = {}) {
    const filtered = getFilteredNotes();
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (page > totalPages) page = totalPages;

    const start = (page - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    if (pageItems.length === 0) {
      animCtl?.disable();
      animCtl = null;
      currentGrid = null;
      const hasFilter = Boolean(query.trim() || activeTag);
      slots.grid.replaceChildren(
        el(
          'section',
          { id: 'kartu-catatan', className: 'card empty-state', style: { minHeight: '280px', marginBottom: '24px' } },
          el('span', { className: 'empty-state-chip' }, icon('note', 20, '#1D7A62')),
          el('div', { className: 'empty-state-title', text: hasFilter ? 'Catatan tidak ditemukan' : 'Belum ada catatan' }),
          el('div', {
            className: 'empty-state-text',
            text: hasFilter
              ? 'Coba ubah kata kunci pencarian atau pilih tag lain.'
              : 'Tambahkan catatan bebas dari dashboard atau kirim pesan ke bot WhatsApp.',
          }),
          hasFilter
            ? el('button', {
                type: 'button',
                className: 'btn btn-soft btn-sm',
                text: 'Reset filter',
                onClick: () => {
                  query = '';
                  activeTag = '';
                  page = 1;
                  renderHeader();
                  renderTagBar();
                  renderCards({ animate: false });
                  renderPagination();
                },
              })
            : el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Tambah Catatan', onClick: () => openNoteModal(null) })
        )
      );
      return;
    }

    if (animate && currentGrid && slots.grid.contains(currentGrid)) {
      const existing = new Map();
      for (const node of Array.from(currentGrid.children)) existing.set(node.dataset.id, node);
      const nextIds = new Set(pageItems.map((n) => String(n.id)));
      for (const [id, node] of existing) if (!nextIds.has(id)) node.remove();
      pageItems.forEach((n, idx) => {
        const id = String(n.id);
        const fresh = buildNoteCard(n);
        const old = existing.get(id);
        if (old) currentGrid.replaceChild(fresh, old);
        else currentGrid.insertBefore(fresh, currentGrid.children[idx] || null);
      });
      return;
    }

    const grid = el('section', { id: 'kartu-catatan', className: 'not-grid' });
    for (const n of pageItems) grid.appendChild(buildNoteCard(n));

    disableAnimTemp(() => {
      animCtl?.disable();
      animCtl = null;
      slots.grid.replaceChildren(grid);
      currentGrid = grid;
    });

    animateList(grid).then((ctl) => {
      if (aborted || currentGrid !== grid) {
        ctl?.disable();
        return;
      }
      animCtl = ctl;
    });
  }

  function renderPagination() {
    const filtered = getFilteredNotes();
    const total = filtered.length;
    if (total === 0) {
      slots.pagination.replaceChildren();
      return;
    }

    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const shownCount = Math.min(PAGE_SIZE, total - (page - 1) * PAGE_SIZE);

    const btns = [];
    btns.push(
      el(
        'button',
        {
          type: 'button',
          className: 'txp-page-btn',
          'aria-label': 'Halaman sebelumnya',
          disabled: page <= 1,
          onClick: () => {
            page = Math.max(1, page - 1);
            renderCards({ animate: false });
            renderPagination();
          },
        },
        icon('chev-left', 16)
      )
    );

    const maxBtns = 5;
    let fromP = Math.max(1, page - 2);
    const toP = Math.min(totalPages, fromP + maxBtns - 1);
    fromP = Math.max(1, toP - maxBtns + 1);

    for (let p = fromP; p <= toP; p += 1) {
      btns.push(
        el('button', {
          type: 'button',
          className: `txp-page-btn num${p === page ? ' is-active' : ''}`,
          'aria-current': p === page ? 'page' : null,
          text: String(p),
          onClick: () => {
            if (p === page) return;
            page = p;
            renderCards({ animate: false });
            renderPagination();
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
          disabled: page >= totalPages,
          onClick: () => {
            page = Math.min(totalPages, page + 1);
            renderCards({ animate: false });
            renderPagination();
          },
        },
        icon('chev-right', 16)
      )
    );

    slots.pagination.replaceChildren(
      el(
        'div',
        { id: 'paginasi', className: 'not-pagination' },
        el('span', { className: 'txp-page-info num', text: `Menampilkan ${shownCount} dari ${total} catatan` }),
        el('div', { className: 'txp-page-btns' }, ...btns)
      )
    );
  }

  function handleDeleteNote(note) {
    openConfirmDelete({
      title: 'Hapus catatan?',
      message: 'Catatan ini akan disembunyikan (soft delete).',
      confirmLabel: 'Hapus',
      onConfirm: async () => {
        try {
          await api.delete(`/api/notes/${note.id}`);
          showToast('Catatan berhasil dihapus.', 'success');
          await reloadAll(true);
        } catch (err) {
          showToast(err?.message || 'Gagal menghapus catatan.', 'error');
        }
      },
    });
  }

  function openNoteModal(note) {
    const isEdit = Boolean(note);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const contentInput = el('textarea', {
      className: 'not-textarea',
      placeholder: 'Tulis catatan bebas di sini...',
      required: true,
    });
    contentInput.value = note?.content || '';

    const tagsInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Pisahkan dengan koma, contoh: belanja, pribadi',
      value: Array.isArray(note?.tags) ? note.tags.join(', ') : '',
    });

    const dateInput = el('input', {
      type: 'date',
      className: 'field-input num',
      value: note?.note_date ? String(note.note_date).slice(0, 10) : todayStr,
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan Perubahan' : 'Simpan Catatan' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const content = contentInput.value.trim();
      if (!content) {
        errText.textContent = 'Isi catatan tidak boleh kosong.';
        errBox.hidden = false;
        contentInput.focus();
        return;
      }

      const tags = tagsInput.value
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api.patch(`/api/notes/${note.id}`, {
            content,
            tags,
            noteDate: dateInput.value || todayStr,
          });
          showToast('Catatan berhasil diperbarui.', 'success');
        } else {
          await api.post('/api/notes', {
            content,
            tags,
            noteDate: dateInput.value || todayStr,
          });
          showToast('Catatan baru ditambahkan.', 'success');
          page = 1;
        }
        closeFn();
        await reloadAll(true);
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Isi catatan' }), contentInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tag' }), tagsInput),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tanggal' }), dateInput)
      )
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Catatan' : 'Tambah Catatan',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function renderAll({ animate = false } = {}) {
    if (!slots) {
      slots = { header: el('div'), error: el('div'), tags: el('div'), grid: el('div'), pagination: el('div') };
      container.replaceChildren(el('div', {}, slots.header, slots.error, slots.tags, slots.grid, slots.pagination));
      renderHeader();
    }
    renderError();
    renderTagBar();
    renderCards({ animate });
    renderPagination();
  }

  async function reloadAll(animate = false) {
    const ok = await fetchNotes();
    if (ok && !aborted) renderAll({ animate });
  }

  container.replaceChildren(buildSkeleton());
  await reloadAll(false);

  return () => {
    aborted = true;
    if (searchTimer) clearTimeout(searchTimer);
    activeAbort?.abort();
    animCtl?.disable();
    animCtl = null;
    closeActiveModal();
  };
}
