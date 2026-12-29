/**
 * Halaman Target Tabungan (#/target) — mengikuti 07-target-tabungan.desktop.svg, design-system.md, dan rules.md.
 * - Kartu target dengan progres R4 H8, estimasi bulanan, dan kartu "Target baru" berisi tint hijau.
 * - Riwayat setoran via GET /api/goals/contributions?limit=50.
 * - AutoAnimate dipasang lazy pada grid #kartu-target (rules.md §3.3).
 * - Tanpa innerHTML dengan data pengguna.
 */

import { api } from '../api.js';
import { showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import {
  formatRupiah,
  formatPeriodLabel,
  getShortMonthName,
  formatDayMonthWib,
  getWibToday,
} from '../utils/format.js';
import { openModal, openConfirmDelete, closeActiveModal } from '../components/modal.js';

function getGoalMeta(name) {
  const s = String(name || '').toLowerCase();
  if (s.includes('motor') || s.includes('mobil') || s.includes('servis') || s.includes('kendaraan')) {
    return { icon: 'fuel', bg: '#E8F0FD', color: '#3B7DED' };
  }
  if (s.includes('libur') || s.includes('wisata') || s.includes('jalan') || s.includes('konser')) {
    return { icon: 'play', bg: '#EDE9FE', color: '#8B5CF6' };
  }
  if (s.includes('rumah') || s.includes('kos') || s.includes('renov')) {
    return { icon: 'home', bg: '#E3F4EE', color: '#1D7A62' };
  }
  if (s.includes('darurat') || s.includes('kesehatan') || s.includes('obat')) {
    return { icon: 'shield', bg: '#FEF3C7', color: '#F59E0B' };
  }
  if (s.includes('nikah') || s.includes('kado') || s.includes('keluarga')) {
    return { icon: 'heart', bg: '#FCE7F3', color: '#EC4899' };
  }
  return { icon: 'target', bg: '#E3F4EE', color: '#27A583' };
}

function formatDeadlineFull(deadline) {
  if (!deadline) return 'Tanpa tenggat';
  const parts = String(deadline).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return 'Tanpa tenggat';
  return `Tenggat ${formatPeriodLabel(parts[0], parts[1])}`;
}

function formatDeadlineShort(deadline) {
  if (!deadline) return 'Tanpa tenggat';
  const parts = String(deadline).slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return 'Tanpa tenggat';
  return `${getShortMonthName(parts[1])} ${parts[0]}`;
}

function formatMonthlyEstimate(goal, todayStr) {
  const target = Number(goal.target_amount || 0);
  const progress = Number(goal.progress_amount || 0);
  const remaining = Math.max(0, target - progress);
  if (remaining === 0 || goal.status === 'done') return 'Target tercapai';
  if (!goal.deadline) return `Kurang ${formatRupiah(remaining)}`;

  const [ty, tm] = todayStr.split('-').map(Number);
  const [dy, dm] = String(goal.deadline).slice(0, 10).split('-').map(Number);
  const monthsLeft = (dy - ty) * 12 + (dm - tm);

  if (monthsLeft < 0) return `Tenggat terlewat, kurang ${formatRupiah(remaining)}`;
  if (monthsLeft === 0) return `Perlu ${formatRupiah(remaining)} bulan ini`;
  if (monthsLeft === 1) return `Perlu ${formatRupiah(remaining)} bulan depan`;

  const perMonth = Math.ceil(remaining / monthsLeft);
  return `Perlu ${formatRupiah(perMonth)} per bulan, ${monthsLeft} bulan lagi`;
}

function formatContributionNote(c) {
  const note = String(c.note || '').trim();
  const autoPrefix = `Kontribusi target: ${c.goal_name}`;
  if (note && note !== autoPrefix) return note;
  if (c.source === 'dashboard') return 'Setor lewat dashboard';
  if (c.source === 'teks') return 'Setor lewat WhatsApp';
  return note || 'Setoran target';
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
    { 'aria-busy': 'true', 'aria-label': 'Memuat Target Tabungan' },
    el(
      'div',
      { className: 'dash-header' },
      el('div', {}, el('div', { className: 'skel', style: { width: '240px', height: '36px' } }), el('div', { className: 'skel', style: { width: '380px', height: '16px', marginTop: '8px' } })),
      el('div', { className: 'skel', style: { width: '168px', height: '40px' } })
    ),
    el('div', { className: 'tgt-stats-grid' }, card(96), card(96), card(96), card(96)),
    el('div', { className: 'tgt-cards-grid' }, card(300), card(300), card(300), card(300)),
    card(332)
  );
}

export async function mount(container) {
  const todayStr = getWibToday();
  let aborted = false;
  let activeAbort = null;
  let cardsAnimCtl = null;
  let currentCardsGrid = null;

  const data = {
    goals: [],
    contributions: [],
    monthlyTotal: 0,
    monthlyCount: 0,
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
    cardsAnimCtl?.disable();
    fn();
    requestAnimationFrame(() => {
      if (!aborted) cardsAnimCtl?.enable();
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

  async function fetchGoalsAndContributions() {
    const signal = newSignal();
    data.error = null;

    const [goalsRes, contribRes] = await Promise.allSettled([
      api.get('/api/goals?status=active', { signal }),
      api.get('/api/goals/contributions?limit=50', { signal }),
    ]);

    if (aborted || signal.aborted) return false;

    const errs = [];
    if (goalsRes.status === 'fulfilled' && goalsRes.value?.ok && Array.isArray(goalsRes.value.data)) {
      data.goals = goalsRes.value.data;
    } else if (goalsRes.reason?.name !== 'AbortError') {
      errs.push('target tabungan');
    }

    if (contribRes.status === 'fulfilled' && contribRes.value?.ok && contribRes.value.data) {
      data.contributions = Array.isArray(contribRes.value.data.contributions)
        ? contribRes.value.data.contributions
        : [];
      data.monthlyTotal = Number(contribRes.value.data.monthlyTotal || 0);
      data.monthlyCount = Number(contribRes.value.data.monthlyCount || 0);
    } else if (contribRes.reason?.name !== 'AbortError') {
      errs.push('riwayat setoran');
    }

    if (errs.length > 0) {
      data.error = `Sebagian data gagal dimuat (${errs.join(', ')}).`;
    }
    return true;
  }

  function renderHeader() {
    slots.header.replaceChildren(
      el(
        'header',
        { id: 'header', className: 'dash-header' },
        el(
          'div',
          {},
          el('h1', { className: 'dash-greeting', text: 'Target Tabungan' }),
          el('p', {
            className: 'dash-summary',
            text: 'Tabung untuk tujuan tertentu, progres dihitung dari setoran',
          })
        ),
        el(
          'div',
          { className: 'dash-header-controls' },
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: () => openGoalModal(null) },
            icon('plus', 16, '#FFFFFF'),
            'Tambah Target'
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

  function renderStats() {
    const activeGoals = data.goals.filter((g) => g.status === 'active');
    const totalTarget = activeGoals.reduce((acc, g) => acc + Number(g.target_amount || 0), 0);
    const totalCollected = activeGoals.reduce((acc, g) => acc + Number(g.progress_amount || 0), 0);
    const overallPct = totalTarget > 0 ? Math.round((totalCollected / totalTarget) * 100) : 0;

    const withDeadline = activeGoals
      .filter((g) => Boolean(g.deadline))
      .sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)));
    const nearest = withDeadline.find((g) => String(g.deadline).slice(0, 10) >= todayStr) || withDeadline[0] || null;

    slots.stats.replaceChildren(
      el(
        'section',
        { id: 'summary-stats', className: 'tgt-stats-grid' },
        el(
          'div',
          { className: 'card-stat tgt-stat-card' },
          el('div', { className: 'z2-label', text: 'Total target' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(totalTarget) }),
            el('span', { className: 'z2-sub num', text: `${activeGoals.length} target aktif` })
          )
        ),
        el(
          'div',
          { className: 'card-stat tgt-stat-card' },
          el('div', { className: 'z2-label', text: 'Terkumpul' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', style: { color: '#1D7A62' }, text: formatRupiah(totalCollected) }),
            el('span', { className: 'z2-sub num', text: `${overallPct}% dari total` })
          )
        ),
        el(
          'div',
          { className: 'card-stat tgt-stat-card' },
          el('div', { className: 'z2-label', text: 'Target terdekat' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', {
              className: 'z2-kpi',
              style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              text: nearest ? nearest.name : '—',
            }),
            el('span', {
              className: 'z2-sub num',
              text: nearest ? formatDeadlineShort(nearest.deadline) : 'Belum ada',
            })
          )
        ),
        el(
          'div',
          { className: 'card-stat tgt-stat-card' },
          el('div', { className: 'z2-label', text: 'Setoran bulan ini' }),
          el(
            'div',
            { className: 'z2-bottom' },
            el('span', { className: 'z2-kpi num', text: formatRupiah(data.monthlyTotal) }),
            el('span', { className: 'z2-sub num', text: `${data.monthlyCount} setoran` })
          )
        )
      )
    );
  }

  function buildGoalCard(g) {
    const meta = getGoalMeta(g.name);
    const target = Number(g.target_amount || 0);
    const collected = Number(g.progress_amount || 0);
    const pct = Number(g.progress_percent ?? (target > 0 ? Math.min(100, Math.round((collected / target) * 100)) : 0));

    return el(
      'article',
      { className: 'card tgt-card', dataset: { id: String(g.id) } },
      el(
        'div',
        { className: 'pkt-card-head' },
        iconChip(meta.icon, { size: 40, iconSize: 20, bg: meta.bg, color: meta.color }),
        el(
          'div',
          { className: 'pkt-card-title-wrap' },
          el('h2', { className: 'pkt-card-name', text: g.name }),
          el('p', { className: 'pkt-card-sub num', text: formatDeadlineFull(g.deadline) })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'icon-btn icon-btn-sm',
            'aria-label': `Kelola target ${g.name}`,
            onClick: () => openGoalModal(g),
          },
          icon('more', 16)
        )
      ),
      el('div', { className: 'tgt-collected-label', text: 'Terkumpul' }),
      el(
        'div',
        { className: 'tgt-collected-row' },
        el('span', { className: 'tgt-collected-val num', text: formatRupiah(collected) }),
        el('span', { className: 'tgt-target-of num', text: `dari ${formatRupiah(target)}` })
      ),
      el(
        'div',
        { className: 'tgt-progress-track', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
        el('div', { className: 'tgt-progress-fill', style: { width: `${Math.min(100, Math.max(0, pct))}%` } })
      ),
      el(
        'div',
        { className: 'tgt-est-row' },
        el('span', { className: 'tgt-est-text num', text: formatMonthlyEstimate(g, todayStr) }),
        el('span', { className: 'tgt-est-pct num', text: `${pct}%` })
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft tgt-card-btn',
          onClick: () => openContributeModal(g),
        },
        icon('plus', 16, '#1D7A62'),
        'Setor ke target'
      )
    );
  }

  function buildNewTargetCard() {
    return el(
      'article',
      { className: 'tgt-new-card', dataset: { id: 'new-target-card' } },
      el(
        'div',
        { className: 'tgt-new-body' },
        el('span', { className: 'tgt-new-icon' }, icon('plus', 24, '#1D7A62')),
        el('div', { className: 'tgt-new-title', text: 'Target baru' }),
        el('div', { className: 'tgt-new-sub', text: 'Contoh: dana darurat, kado, gadget' })
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary tgt-card-btn',
          onClick: () => openGoalModal(null),
        },
        icon('plus', 16, '#13201C'),
        'Tambah Target'
      )
    );
  }

  function renderCards({ animate = false } = {}) {
    if (animate && currentCardsGrid && slots.cards.contains(currentCardsGrid)) {
      const existing = new Map();
      for (const node of Array.from(currentCardsGrid.children)) existing.set(node.dataset.id, node);
      const nextIds = new Set([...data.goals.map((g) => String(g.id)), 'new-target-card']);
      for (const [id, node] of existing) {
        if (!nextIds.has(id)) node.remove();
      }
      const newCardEl = existing.get('new-target-card') || buildNewTargetCard();
      data.goals.forEach((g) => {
        const id = String(g.id);
        const fresh = buildGoalCard(g);
        const old = existing.get(id);
        if (old) currentCardsGrid.replaceChild(fresh, old);
        else currentCardsGrid.insertBefore(fresh, newCardEl);
      });
      if (!currentCardsGrid.contains(newCardEl)) currentCardsGrid.appendChild(newCardEl);
      return;
    }

    const grid = el('section', { id: 'kartu-target', className: 'tgt-cards-grid' });
    for (const g of data.goals) {
      grid.appendChild(buildGoalCard(g));
    }
    grid.appendChild(buildNewTargetCard());

    disableAnimTemporarily(() => {
      cardsAnimCtl?.disable();
      cardsAnimCtl = null;
      slots.cards.replaceChildren(grid);
      currentCardsGrid = grid;
    });

    animateList(grid).then((ctl) => {
      if (aborted || currentCardsGrid !== grid) {
        ctl?.disable();
        return;
      }
      cardsAnimCtl = ctl;
    });
  }

  function renderHistory() {
    const head = el(
      'div',
      { className: 'card-head' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Riwayat Setoran' }),
        el('p', { className: 'card-sub', text: 'Setoran memotong kantong sumber' })
      )
    );

    if (data.contributions.length === 0) {
      slots.history.replaceChildren(
        el(
          'section',
          { id: 'riwayat-setoran', className: 'card tgt-history-card' },
          head,
          el(
            'div',
            { className: 'empty-state', style: { minHeight: '200px' } },
            el('span', { className: 'empty-state-chip' }, icon('target', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Belum ada setoran' }),
            el('div', { className: 'empty-state-text', text: 'Klik "Setor ke target" pada salah satu kartu untuk mencatat setoran.' })
          )
        )
      );
      return;
    }

    const tbody = el('tbody');
    for (const c of data.contributions) {
      tbody.appendChild(
        el(
          'tr',
          { className: 'tgt-history-row' },
          el('td', { className: 'num', text: formatDayMonthWib(c.tx_date) }),
          el('td', { style: { fontWeight: '600' }, text: c.goal_name }),
          el('td', { text: c.pocket_name || 'Saldo utama' }),
          el('td', { style: { color: '#647470' }, text: formatContributionNote(c) }),
          el('td', { className: 'is-right num', style: { fontWeight: '600' }, text: formatRupiah(c.amount) })
        )
      );
    }

    slots.history.replaceChildren(
      el(
        'section',
        { id: 'riwayat-setoran', className: 'card tgt-history-card' },
        head,
        el(
          'div',
          { className: 'tgt-history-wrap', 'data-lenis-prevent': '' },
          el(
            'table',
            { className: 'tgt-history-table' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', { text: 'Tanggal' }),
                el('th', { text: 'Target' }),
                el('th', { text: 'Dari kantong' }),
                el('th', { text: 'Catatan' }),
                el('th', { className: 'is-right', text: 'Jumlah' })
              )
            ),
            tbody
          )
        )
      )
    );
  }

  function openGoalModal(goal) {
    const isEdit = Boolean(goal);
    let closeFn = () => {};
    let busy = false;

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const nameInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: HP Baru',
      required: true,
      value: goal?.name || '',
    });

    const targetInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      placeholder: '5000000',
      required: true,
      value: goal ? String(Math.round(Number(goal.target_amount || 0))) : '',
    });

    const deadlineInput = el('input', {
      type: 'date',
      className: 'field-input num',
      value: goal?.deadline ? String(goal.deadline).slice(0, 10) : '',
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: isEdit ? 'Simpan' : 'Tambah Target' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const footerBtns = [];
    if (isEdit) {
      footerBtns.push(
        el('button', {
          type: 'button',
          className: 'btn btn-soft',
          style: { marginRight: 'auto', backgroundColor: '#FDECE8', color: '#13201C' },
          text: 'Hapus',
          onClick: () => {
            closeFn();
            openConfirmDelete({
              title: 'Hapus target tabungan?',
              message: `Target "${goal.name}" akan dihapus (soft delete). Riwayat setoran sebelumnya tetap tersimpan.`,
              confirmLabel: 'Hapus',
              onConfirm: async () => {
                try {
                  await api.delete(`/api/goals/${goal.id}`);
                  showToast(`Target "${goal.name}" dihapus.`, 'success');
                  await reloadAll(true);
                } catch (err) {
                  showToast(err?.message || 'Gagal menghapus target.', 'error');
                }
              },
            });
          },
        })
      );
    }
    footerBtns.push(cancelBtn, saveBtn);

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const name = nameInput.value.trim();
      const targetAmount = Number(targetInput.value);
      if (!name) {
        errText.textContent = 'Nama target wajib diisi.';
        errBox.hidden = false;
        nameInput.focus();
        return;
      }
      if (!Number.isFinite(targetAmount) || targetAmount <= 0) {
        errText.textContent = 'Nominal target harus lebih besar dari 0.';
        errBox.hidden = false;
        targetInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api.patch(`/api/goals/${goal.id}`, {
            name,
            target_amount: Math.round(targetAmount),
            deadline: deadlineInput.value || null,
          });
          showToast('Target tabungan diperbarui.', 'success');
        } else {
          await api.post('/api/goals', {
            name,
            target_amount: Math.round(targetAmount),
            deadline: deadlineInput.value || null,
          });
          showToast('Target tabungan baru ditambahkan.', 'success');
        }
        closeFn();
        await reloadAll(true);
      } catch (err) {
        errText.textContent = err?.message || 'Gagal menyimpan target tabungan.';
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
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nama target' }), nameInput),
      el(
        'div',
        { className: 'field-row-2' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Nominal target (Rp)' }), targetInput),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Tenggat (opsional)' }), deadlineInput)
      )
    );

    closeFn = openModal({
      title: isEdit ? 'Edit Target Tabungan' : 'Tambah Target Tabungan',
      subtitle: 'Progres dihitung otomatis dari setoran yang masuk.',
      width: 480,
      body,
      footer: footerBtns,
    });
  }

  function openContributeModal(goal) {
    let closeFn = () => {};
    let busy = false;
    const remaining = Math.max(0, Number(goal.target_amount || 0) - Number(goal.progress_amount || 0));

    const errText = el('span');
    const errBox = el('div', { className: 'login-error', role: 'alert', hidden: true }, icon('info', 16, '#F26444'), errText);

    const amountInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      className: 'field-input num',
      placeholder: 'Contoh: 200000',
      required: true,
    });

    const defaultPocket = data.pockets.find((p) => String(p.pocketName || '').toLowerCase() === 'tabungan');
    const pocketSelect = el(
      'select',
      { className: 'field-select' },
      el('option', { value: '', selected: !defaultPocket, text: 'Saldo utama' }),
      ...data.pockets.map((p) =>
        el('option', {
          value: String(p.pocketId),
          selected: defaultPocket && Number(defaultPocket.pocketId) === Number(p.pocketId),
          text: `${p.pocketName} (${formatRupiah(p.balance)})`,
        })
      )
    );

    const noteInput = el('input', {
      type: 'text',
      className: 'field-input',
      placeholder: 'Contoh: Setoran rutin bulanan (opsional)',
      maxLength: 200,
    });

    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Setor Sekarang' });
    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Batal', onClick: () => closeFn() });

    const submit = async () => {
      if (busy) return;
      errBox.hidden = true;
      const amount = Number(amountInput.value);
      if (!Number.isFinite(amount) || amount <= 0) {
        errText.textContent = 'Nominal setoran harus lebih besar dari 0.';
        errBox.hidden = false;
        amountInput.focus();
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      try {
        await api.post(`/api/goals/${goal.id}/contribute`, {
          amount: Math.round(amount),
          pocket_id: pocketSelect.value ? Number(pocketSelect.value) : null,
          note: noteInput.value.trim() || undefined,
        });
        showToast(`Setoran ${formatRupiah(amount)} ke "${goal.name}" berhasil.`, 'success');
        closeFn();
        await reloadAll(true);
      } catch (err) {
        errText.textContent = err?.message || 'Gagal mencatat setoran.';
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
        el('label', { className: 'field-label', text: `Jumlah setoran (kurang ${formatRupiah(remaining)})` }),
        amountInput
      ),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Dari kantong' }), pocketSelect),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Catatan (opsional)' }), noteInput)
    );

    closeFn = openModal({
      title: `Setor ke ${goal.name}`,
      subtitle: 'Setoran akan memotong saldo kantong sumber.',
      width: 480,
      body,
      footer: [cancelBtn, saveBtn],
    });
  }

  function renderAll({ animate = false } = {}) {
    if (!slots) {
      slots = { header: el('div'), error: el('div'), stats: el('div'), cards: el('div'), history: el('div') };
      container.replaceChildren(el('div', {}, slots.header, slots.error, slots.stats, slots.cards, slots.history));
    }
    renderHeader();
    renderError();
    renderStats();
    renderCards({ animate });
    renderHistory();
  }

  async function reloadAll(animate = false) {
    const sig = newSignal();
    await fetchPockets(sig);
    const ok = await fetchGoalsAndContributions();
    if (ok && !aborted) renderAll({ animate });
  }

  container.replaceChildren(buildSkeleton());
  await reloadAll(false);

  return () => {
    aborted = true;
    activeAbort?.abort();
    cardsAnimCtl?.disable();
    cardsAnimCtl = null;
    closeActiveModal();
  };
}
