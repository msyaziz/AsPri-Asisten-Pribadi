/**
 * Halaman Kategori (#/kategori) — mengikuti 04-kategori.desktop.svg, design-system.md, dan rules.md.
 * - Daftar kategori (kiri): icon chip 32 R8, kantong bawaan, jumlah transaksi, checkbox aktif 24 R6, edit.
 * - Aturan kata kunci (kanan): limit 50, cari di klien, tag sumber (Seed/Koreksi/AI), hits, hapus.
 * - AutoAnimate dipasang lazy pada tbody aturan kata kunci (rules.md §3.3).
 * - Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import { getCategoryMeta } from '../components/categoryMeta.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

const RULE_SOURCE_META = {
  seed: { label: 'Seed', bg: '#E2E8E6' },
  koreksi: { label: 'Koreksi', bg: '#EDE9FE' },
  ai: { label: 'AI', bg: '#E3F4EE' },
};

const TYPE_LABEL = {
  keluar: 'Pengeluaran',
  masuk: 'Pemasukan',
  both: 'Keduanya',
};

function buildSkeleton() {
  const card = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px` } },
      el('div', { className: 'skel', style: { width: '40%', height: '16px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: '36px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(80, h - 120)}px` } })
    );
  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Kategori' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '180px', height: '36px' } }), el('div', { className: 'skel', style: { width: '380px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'skel', style: { width: '184px', height: '40px' } })
    ),
    el('div', { className: 'cat-grid' }, card(652), card(652)),
    el('div', { className: 'skel', style: { width: '100%', height: '72px', borderRadius: '16px' } })
  );
}

export async function mount(container) {
  let aborted = false;
  let activeAbort = null;
  let ruleQuery = '';
  let rulesAnimCtl = null;
  let currentRulesTbody = null;

  const data = {
    categories: [],
    rules: [],
    pockets: [],
    error: null,
  };

  let slots = null;

  function newSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function disableRulesAnimTemporarily(fn) {
    rulesAnimCtl?.disable();
    fn();
    requestAnimationFrame(() => {
      if (!aborted) rulesAnimCtl?.enable();
    });
  }

  function getFilteredRules() {
    const q = ruleQuery.trim().toLowerCase();
    if (!q) return data.rules;
    return data.rules.filter(
      (r) =>
        String(r.keyword || '').toLowerCase().includes(q) ||
        String(r.category_name || '').toLowerCase().includes(q)
    );
  }

  async function fetchAll() {
    const signal = newSignal();
    data.error = null;

    const [catRes, ruleRes, pktRes] = await Promise.allSettled([
      api.get('/api/categories?activeOnly=false', { signal }),
      api.get('/api/category-rules?limit=50', { signal }),
      api.get('/api/pockets', { signal }),
    ]);

    if (aborted || signal.aborted) return false;

    const errs = [];
    if (catRes.status === 'fulfilled' && catRes.value?.ok && Array.isArray(catRes.value.data)) {
      data.categories = catRes.value.data;
    } else if (catRes.reason?.name !== 'AbortError') {
      errs.push('kategori');
    }

    if (ruleRes.status === 'fulfilled' && ruleRes.value?.ok && Array.isArray(ruleRes.value.data)) {
      data.rules = ruleRes.value.data;
    } else if (ruleRes.reason?.name !== 'AbortError') {
      errs.push('aturan kata kunci');
    }

    if (pktRes.status === 'fulfilled' && pktRes.value?.ok && Array.isArray(pktRes.value.data)) {
      data.pockets = pktRes.value.data.filter((p) => p.isActive !== false);
    }

    if (errs.length > 0) {
      data.error = `Sebagian data gagal dimuat (${errs.join(', ')}).`;
    }
    return true;
  }

  async function refreshRules({ animate = false } = {}) {
    const signal = newSignal();
    try {
      const res = await api.get('/api/category-rules?limit=50', { signal });
      if (!aborted && res?.ok && Array.isArray(res.data)) {
        data.rules = res.data;
        renderRulesTable({ animate });
      }
    } catch (err) {
      if (!aborted && err?.name !== 'AbortError') {
        showToast(err?.message || 'Gagal memuat ulang aturan kata kunci.', 'error');
      }
    }
  }

  function renderHeader() {
    slots.header.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Kategori' }),
          el('p', {
            className: 'dash-summary',
            text: 'Kelola kategori dan aturan kata kunci untuk pencatatan otomatis',
          })
        ),
        el(
          'div',
          { className: 'dash-header-controls' },
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => openCategoryModal(null) },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Kategori'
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

  async function toggleCategoryActive(cat, nextActive, checkboxEl) {
    const prev = cat.is_active;
    cat.is_active = nextActive;
    renderCategoriesCard();
    try {
      await api.patch(`/api/categories/${cat.id}`, { isActive: nextActive });
      showToast(
        `Kategori ${cat.name} ${nextActive ? 'diaktifkan' : 'dinonaktifkan'}.`,
        'success'
      );
    } catch (err) {
      cat.is_active = prev;
      if (checkboxEl) checkboxEl.checked = prev;
      renderCategoriesCard();
      showToast(err?.message || 'Gagal memperbarui status kategori.', 'error');
    }
  }

  function renderCategoriesCard() {
    const total = data.categories.length;
    const activeCount = data.categories.filter((c) => c.is_active).length;

    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Daftar Kategori' }),
        el('p', { className: 'card-sub num', text: `${total} kategori, ${activeCount} aktif` })
      )
    );

    if (total === 0) {
      slots.categories.replaceChildren(
        el(
          'section',
          { id: 'daftar-kategori', className: 'card cat-card' },
          head,
          el(
            'div',
            { className: 'empty-state' },
            el('span', { className: 'empty-state-chip' }, icon('tag', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Belum ada kategori' }),
            el('div', { className: 'empty-state-text', text: 'Tambahkan kategori untuk mulai mengelompokkan transaksi.' }),
            el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Tambah Kategori', onClick: () => openCategoryModal(null) })
          )
        )
      );
      return;
    }

    const tbody = el('tbody');
    for (const c of data.categories) {
      const meta = getCategoryMeta(c.name, c.type === 'masuk' ? 'masuk' : 'keluar');
      const chk = el('input', {
        type: 'checkbox',
        className: 'cat-active-check',
        checked: Boolean(c.is_active),
        'aria-label': `Aktifkan kategori ${c.name}`,
        onChange: (e) => toggleCategoryActive(c, e.target.checked, e.target),
      });

      tbody.appendChild(
        el(
          'tr',
          { className: 'cat-row' },
          el(
            'td',
            {},
            el(
              'div',
              { className: 'cat-name-cell' },
              iconChip(meta.icon, {
                size: 32,
                iconSize: 16,
                bg: c.is_active ? meta.bg : '#E2E8E6',
                color: c.is_active ? meta.color : '#647470',
              }),
              el('span', { style: { color: c.is_active ? '#13201C' : '#647470' }, text: c.name })
            )
          ),
          el('td', { text: c.default_pocket_name || 'Saldo utama' }),
          el('td', { className: 'is-right num', text: String(Number(c.tx_count || 0)) }),
          el('td', { style: { textAlign: 'center' } }, chk),
          el(
            'td',
            { className: 'is-right' },
            el(
              'button',
              {
                type: 'button',
                className: 'icon-btn icon-btn-sm',
                'aria-label': `Edit kategori ${c.name}`,
                onClick: () => openCategoryModal(c),
              },
              icon('pencil', 16)
            )
          )
        )
      );
    }

    slots.categories.replaceChildren(
      el(
        'section',
        { id: 'daftar-kategori', className: 'card cat-card' },
        head,
        el(
          'div',
          { className: 'cat-table-wrap', 'data-lenis-prevent': '' },
          el(
            'table',
            { className: 'cat-table' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', { text: 'Kategori' }),
                el('th', { text: 'Kantong bawaan' }),
                el('th', { className: 'is-right', text: 'Transaksi' }),
                el('th', { style: { textAlign: 'center' }, text: 'Aktif' }),
                el('th', { className: 'is-right', text: '' })
              )
            ),
            tbody
          )
        )
      )
    );
  }

  function buildRuleRow(r) {
    const meta = getCategoryMeta(r.category_name, 'keluar');
    const srcMeta = RULE_SOURCE_META[r.source] || { label: r.source || 'Seed', bg: '#E2E8E6' };

    return el(
      'tr',
      { className: 'cat-row', dataset: { id: String(r.id) } },
      el('td', { style: { fontWeight: '600' }, text: r.keyword }),
      el(
        'td',
        {},
        el('div', { className: 'cat-rule-cat-cell' }, icon(meta.icon, 16, meta.color), el('span', { text: r.category_name }))
      ),
      el(
        'td',
        {},
        el('span', {
          className: 'cat-source-tag',
          style: { backgroundColor: srcMeta.bg },
          text: srcMeta.label,
        })
      ),
      el('td', { className: 'is-right num', text: `${Number(r.hits || 0)}x` }),
      el(
        'td',
        { className: 'is-right' },
        el(
          'button',
          {
            type: 'button',
            className: 'icon-btn icon-btn-sm',
            'aria-label': `Hapus aturan ${r.keyword}`,
            onClick: () => handleDeleteRule(r),
          },
          icon('trash', 16)
        )
      )
    );
  }

  function renderRulesTable({ animate = false } = {}) {
    const wrap = slots.rulesTableWrap;
    if (!wrap) return;
    const rows = getFilteredRules();

    if (rows.length === 0) {
      rulesAnimCtl?.disable();
      rulesAnimCtl = null;
      currentRulesTbody = null;
      wrap.replaceChildren(
        el(
          'div',
          { className: 'empty-state', style: { minHeight: '260px' } },
          el('span', { className: 'empty-state-chip' }, icon('search', 20, '#1D7A62')),
          el('div', {
            className: 'empty-state-title',
            text: ruleQuery.trim() ? 'Kata kunci tidak ditemukan' : 'Belum ada aturan kata kunci',
          }),
          el('div', {
            className: 'empty-state-text',
            text: ruleQuery.trim()
              ? 'Coba kata kunci lain atau tambahkan aturan baru.'
              : 'Tambahkan aturan agar pencatatan transaksi dari WhatsApp makin akurat dan hemat kuota AI.',
          })
        )
      );
      return;
    }

    if (animate && currentRulesTbody && wrap.contains(currentRulesTbody)) {
      const existing = new Map();
      for (const tr of Array.from(currentRulesTbody.children)) {
        existing.set(tr.dataset.id, tr);
      }
      const nextIds = new Set(rows.map((r) => String(r.id)));
      for (const [id, tr] of existing) {
        if (!nextIds.has(id)) tr.remove();
      }
      rows.forEach((r, idx) => {
        const id = String(r.id);
        const newRow = buildRuleRow(r);
        const oldRow = existing.get(id);
        if (oldRow) {
          currentRulesTbody.replaceChild(newRow, oldRow);
        } else {
          currentRulesTbody.insertBefore(newRow, currentRulesTbody.children[idx] || null);
        }
      });
      return;
    }

    const tbody = el('tbody');
    for (const r of rows) {
      tbody.appendChild(buildRuleRow(r));
    }

    const table = el(
      'table',
      { className: 'cat-table' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', { text: 'Kata kunci' }),
          el('th', { text: 'Kategori' }),
          el('th', { text: 'Sumber' }),
          el('th', { className: 'is-right', text: 'Dipakai' }),
          el('th', { className: 'is-right', text: '' })
        )
      ),
      tbody
    );

    disableRulesAnimTemporarily(() => {
      rulesAnimCtl?.disable();
      rulesAnimCtl = null;
      wrap.replaceChildren(table);
      currentRulesTbody = tbody;
    });

    animateList(tbody).then((ctl) => {
      if (aborted || currentRulesTbody !== tbody) {
        ctl?.disable();
        return;
      }
      rulesAnimCtl = ctl;
    });
  }

  function renderRulesCard() {
    const searchInput = el('input', {
      type: 'search',
      className: 'field-input txp-search-input',
      placeholder: 'Cari kata kunci',
      'aria-label': 'Cari kata kunci',
      value: ruleQuery,
      onInput: (e) => {
        ruleQuery = e.target.value;
        renderRulesTable({ animate: false });
      },
    });

    const tableWrap = el('div', { className: 'cat-table-wrap', 'data-lenis-prevent': '' });
    slots.rulesTableWrap = tableWrap;

    slots.rules.replaceChildren(
      el(
        'section',
        { id: 'aturan-kata-kunci', className: 'card cat-card' },
        el(
          'div',
          { className: 'card-head' },
          el(
            'div',
            {},
            el('h2', { className: 'card-title', text: 'Aturan Kata Kunci' }),
            el('p', {
              className: 'card-sub',
              text: 'Dicek lebih dulu sebelum AI. Koreksimu otomatis menjadi aturan',
            })
          )
        ),
        el(
          'div',
          { className: 'cat-rule-toolbar' },
          el(
            'div',
            { className: 'cat-rule-search-wrap' },
            el('span', { className: 'txp-search-icon' }, icon('search', 16)),
            searchInput
          ),
          el(
            'button',
            { type: 'button', className: 'btn btn-soft', onClick: () => openRuleModal() },
            icon('plus', 16, '#1D7A62'),
            'Tambah Aturan'
          )
        ),
        tableWrap
      )
    );

    renderRulesTable({ animate: false });
  }

  function renderInfoBanner() {
    slots.info.replaceChildren(
      el(
        'section',
        { id: 'catatan-info', className: 'cat-info-banner' },
        iconChip('info', { size: 32, iconSize: 16, bg: '#FFFFFF', color: '#1D7A62' }),
        el('span', {
          text: 'Kategori baru hanya dibuat atas perintahmu. AI hanya memilih dari daftar ini, dan koreksi darimu otomatis menjadi aturan kata kunci.',
        })
      )
    );
  }

  function handleDeleteRule(rule) {
    openConfirmDelete({
      title: 'Hapus aturan kata kunci?',
      message: `Aturan "${rule.keyword}" → ${rule.category_name} akan dihapus.`,
      confirmLabel: 'Hapus',
      onConfirm: async () => {
        try {
          await api.delete(`/api/category-rules/${rule.id}`);
          showToast(`Aturan "${rule.keyword}" dihapus.`, 'success');
          await refreshRules({ animate: true });
        } catch (err) {
          showToast(err?.message || 'Gagal menghapus aturan.', 'error');
        }
      },
    });
  }

  function openCategoryModal(cat) {
    const isEdit = Boolean(cat);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const nameInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: Hobi',
      required: true,
      value: cat?.name || '',
    });

    const typeSelect = el(
      'select',
      { className: 'field-select' },
      ...['keluar', 'masuk', 'both'].map((t) =>
        el('option', { value: t, selected: (cat?.type || 'keluar') === t, text: TYPE_LABEL[t] })
      )
    );

    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !cat?.default_pocket_id, text: 'Saldo utama' }),
      ...data.pockets.map((p) =>
        el('option', {
          value: String(p.pocketId),
          selected: Number(cat?.default_pocket_id) === Number(p.pocketId),
          text: p.pocketName,
        })
      )
    );

    const activeCheck = el('input', {
      type: 'checkbox',
      className: 'login-checkbox',
      checked: cat ? Boolean(cat.is_active) : true,
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan' : 'Tambah Kategori' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const name = nameInput.value.trim();
      if (!name) {
        errText.textContent = 'Nama kategori wajib diisi.';
        errBox.hidden = false;
        nameInput.focus();
        return;
      }

      const payload = {
        name,
        type: typeSelect.value,
        defaultPocketId: pocketSelect.value ? Number(pocketSelect.value) : null,
      };
      if (isEdit) payload.isActive = activeCheck.checked;

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api.patch(`/api/categories/${cat.id}`, payload);
          showToast('Kategori berhasil diperbarui.', 'success');
        } else {
          await api.post('/api/categories', payload);
          showToast('Kategori baru berhasil dibuat.', 'success');
        }
        closeFn();
        await reloadAll();
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan kategori.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nama kategori' }), nameInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tipe' }), typeSelect),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kantong bawaan' }), pocketSelect)
      ),
      isEdit ? el('label', { className: 'txp-check-label' }, activeCheck, el('span', { text: 'Kategori aktif' })) : null
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Kategori' : 'Tambah Kategori',
      subtitle: 'Kantong bawaan otomatis dipakai saat mencatat transaksi di kategori ini.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function openRuleModal() {
    const activeCats = data.categories.filter((c) => c.is_active);
    if (activeCats.length === 0) {
      showToast('Aktifkan atau tambahkan minimal satu kategori terlebih dahulu.', 'warning');
      return;
    }

    let closeFn = () => {};
    let busy = false;
    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const kwInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: kopi',
      required: true,
    });

    const catSelect = el(
      'select',
      { className: 'field-select' },
      ...activeCats.map((c) => el('option', { value: String(c.id), text: c.name }))
    );

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Simpan Aturan' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const keyword = kwInput.value.trim().toLowerCase();
      if (!keyword) {
        errText.textContent = 'Kata kunci wajib diisi.';
        errBox.hidden = false;
        kwInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        await api.post('/api/category-rules', {
          keyword,
          categoryId: Number(catSelect.value),
          source: 'koreksi',
        });
        showToast(`Aturan "${keyword}" disimpan.`, 'success');
        closeFn();
        await refreshRules({ animate: true });
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan aturan.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kata kunci' }), kwInput),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Kategori tujuan' }), catSelect)
    );

    closeFn = openModal({
      title: 'Tambah Aturan Kata Kunci',
      subtitle: 'Kata kunci dicek lebih dulu sebelum memanggil AI.',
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
        categories: el('div'),
        rules: el('div'),
        rulesTableWrap: null,
        info: el('div'),
      };
      container.replaceChildren(
        el(
          'div',
          {},
          slots.header,
          slots.error,
          el('div', { className: 'cat-grid' }, slots.categories, slots.rules),
          slots.info
        )
      );
    }

    renderHeader();
    renderError();
    renderCategoriesCard();
    renderRulesCard();
    renderInfoBanner();
  }

  async function reloadAll() {
    if (!slots) container.replaceChildren(buildSkeleton());
    const ok = await fetchAll();
    if (ok && !aborted) renderAll();
  }

  await reloadAll();

  return () => {
    aborted = true;
    activeAbort?.abort();
    rulesAnimCtl?.disable();
    rulesAnimCtl = null;
    closeActiveModal();
  };
}
