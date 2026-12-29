/**
 * Perilaku Kerangka Shell (rules.md §9 & design-system.md §5).
 * Menu pil N-2, submenu keyboard-accessible, rail indikator, layar pendek,
 * serta polling status bot & hitungan notifikasi (berhenti saat tab tersembunyi).
 */

import { api } from './api.js';
import { state, showToast } from './state.js';
import { el, icon } from './utils/dom.js';

export const GROUP_OF = {
  '': 0,
  transaksi: 1,
  kantong: 1,
  kategori: 1,
  hutang: 1,
  tagihan: 1,
  target: 1,
  kalender: 2,
  catatan: 2,
  laporan: 3,
  bot: 4,
  log: 4,
  pengaturan: 4,
};

const SUBMENUS = {
  1: [
    { label: 'Transaksi', icon: 'list', href: '#/transaksi', key: 'transaksi' },
    { label: 'Kantong', icon: 'wallet', href: '#/kantong', key: 'kantong' },
    { label: 'Kategori', icon: 'tag', href: '#/kategori', key: 'kategori' },
    { label: 'Hutang & Piutang', icon: 'users', href: '#/hutang', key: 'hutang' },
    { label: 'Tagihan', icon: 'receipt', href: '#/tagihan', key: 'tagihan' },
    { label: 'Target Tabungan', icon: 'target', href: '#/target', key: 'target' },
  ],
  2: [
    { label: 'Kalender', icon: 'calendar', href: '#/kalender', key: 'kalender' },
    { label: 'Catatan', icon: 'note', href: '#/catatan', key: 'catatan' },
  ],
  3: [
    { label: 'Laporan', icon: 'bars', href: '#/laporan', key: 'laporan' },
    { label: 'Export CSV', icon: 'download', href: '/api/export/transactions.csv', key: 'export', download: true },
  ],
  4: [
    { label: 'Status Bot', icon: 'bot', href: '#/bot', key: 'bot' },
    { label: 'Log Aksi', icon: 'activity', href: '#/log', key: 'log' },
    { label: 'Pengaturan', icon: 'sliders', href: '#/pengaturan', key: 'pengaturan' },
  ],
};

const QUICK_ACTIONS = [
  { id: 'add-tx', label: 'Catat transaksi', icon: 'plus-circle', route: '#/transaksi' },
  { id: 'transfer', label: 'Transfer', icon: 'swap', route: '#/kantong' },
  { id: 'add-pocket', label: 'Tambah kantong', icon: 'wallet-plus', route: '#/kantong' },
  { id: 'monthly-income', label: 'Uang bulanan', icon: 'banknote', route: '#/kantong' },
];

const BOT_LABELS = {
  connected: 'Bot tersambung',
  qr_ready: 'Menunggu QR',
  connecting: 'Menyambungkan',
  reconnecting: 'Menyambung ulang',
  disconnected: 'Bot terputus',
  logged_out: 'Bot keluar',
  error: 'Bot bermasalah',
};

let currentPath = '';
let openGroup = null;
let openTrigger = null;
let pollTimer = null;
let shellInitialized = false;

function closeSubmenu(returnFocus = false) {
  const submenu = document.getElementById('shell-submenu');
  if (submenu) submenu.hidden = true;
  if (openTrigger) {
    openTrigger.setAttribute('aria-expanded', 'false');
    openTrigger.classList.remove('is-open');
    if (returnFocus) openTrigger.focus();
  }
  openGroup = null;
  openTrigger = null;
}

function closeCompactPanel(returnFocus = false) {
  const panel = document.getElementById('shell-rail-actions-panel');
  const btn = document.getElementById('shell-rail-compact-btn');
  if (panel) panel.hidden = true;
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    if (returnFocus) btn.focus();
  }
}

function openSubmenu(groupId, triggerBtn) {
  const items = SUBMENUS[groupId];
  const submenu = document.getElementById('shell-submenu');
  if (!items || !submenu) return;

  if (openGroup === groupId && !submenu.hidden) {
    closeSubmenu(false);
    return;
  }

  closeCompactPanel(false);
  closeSubmenu(false);

  submenu.replaceChildren();
  for (const item of items) {
    const attrs = {
      className: `shell-menu-item${currentPath === item.key ? ' is-current' : ''}`,
      role: 'menuitem',
      href: item.href,
    };
    if (item.download) {
      attrs.download = '';
    }
    const link = el('a', attrs, icon(item.icon, 16), el('span', { text: item.label }));
    link.addEventListener('click', () => {
      closeSubmenu(false);
    });
    submenu.appendChild(link);
  }

  const rect = triggerBtn.getBoundingClientRect();
  const maxLeft = Math.max(16, window.innerWidth - 248 - 16);
  submenu.style.left = `${Math.min(rect.left, maxLeft)}px`;
  submenu.style.top = '88px';
  submenu.hidden = false;

  triggerBtn.setAttribute('aria-expanded', 'true');
  triggerBtn.classList.add('is-open');
  openGroup = groupId;
  openTrigger = triggerBtn;

  const firstItem = submenu.querySelector('[role="menuitem"]');
  firstItem?.focus();
}

function handleMenuKeydown(container, onEscape) {
  container.addEventListener('keydown', (e) => {
    const items = Array.from(container.querySelectorAll('[role="menuitem"]'));
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement);

    if (e.key === 'Escape') {
      e.preventDefault();
      onEscape(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1].focus();
    }
  });
}

function openCompactActionsPanel() {
  const panel = document.getElementById('shell-rail-actions-panel');
  const btn = document.getElementById('shell-rail-compact-btn');
  if (!panel || !btn) return;

  if (!panel.hidden) {
    closeCompactPanel(false);
    return;
  }

  closeSubmenu(false);
  panel.replaceChildren();
  for (const act of QUICK_ACTIONS) {
    const item = el(
      'button',
      {
        type: 'button',
        className: 'shell-menu-item',
        role: 'menuitem',
        onClick: () => {
          closeCompactPanel(false);
          triggerQuickAction(act.id);
        },
      },
      icon(act.icon, 16),
      el('span', { text: act.label })
    );
    panel.appendChild(item);
  }

  panel.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  panel.querySelector('[role="menuitem"]')?.focus();
}

export function triggerQuickAction(actionId) {
  const act = QUICK_ACTIONS.find((a) => a.id === actionId);
  if (!act) return;
  // Gerbang Desain F10: form modal belum memiliki SVG -> arahkan ke route terkait
  if (act.id === 'monthly-income') {
    showToast('Membuka halaman Kantong untuk mengatur uang bulanan.', 'info', 2500);
  }
  window.location.hash = act.route;
}

export function updateShell(path) {
  currentPath = path || '';
  const isLogin = currentPath === 'login';
  document.body.classList.toggle('is-login', isLogin);

  closeSubmenu(false);
  closeCompactPanel(false);

  const g = GROUP_OF[currentPath] ?? 0;

  const pills = document.querySelectorAll('#shell-nav .shell-pill');
  pills.forEach((pill) => {
    const pg = Number(pill.getAttribute('data-group'));
    const active = pg === g;
    pill.classList.toggle('is-active', active);
    if (active) {
      pill.setAttribute('aria-current', 'page');
    } else {
      pill.removeAttribute('aria-current');
    }
  });

  const railInds = document.querySelectorAll('#shell-rail-nav .shell-rail-item');
  railInds.forEach((ind) => {
    const rg = Number(ind.getAttribute('data-group'));
    ind.classList.toggle('is-current', rg === g);
  });

  const settingsLink = document.getElementById('rail-settings-link');
  settingsLink?.classList.toggle('is-current', currentPath === 'pengaturan');
}

export async function refreshShellStatus() {
  if (!state.isAuthenticated || document.hidden || currentPath === 'login') return;

  const botPill = document.getElementById('topbar-bot-status');
  const botText = document.getElementById('topbar-bot-text');
  const badge = document.getElementById('topbar-notif-badge');

  const [botRes, notifRes] = await Promise.allSettled([
    api.get('/api/bot/status'),
    api.get('/api/notifications?count_only=1'),
  ]);

  if (botRes.status === 'fulfilled' && botRes.value?.ok && botRes.value.data) {
    const s = botRes.value.data.state || 'unknown';
    if (botPill) botPill.setAttribute('data-state', s);
    if (botText) botText.textContent = BOT_LABELS[s] || `Status: ${s}`;
  } else if (botPill && botText) {
    botPill.setAttribute('data-state', 'unknown');
    botText.textContent = 'Status tidak diketahui';
  }

  if (notifRes.status === 'fulfilled' && notifRes.value?.ok && badge) {
    const count = Number(notifRes.value.data?.count || 0);
    if (count > 0) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }
}

export function stopShellPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function startShellPolling() {
  stopShellPolling();
  refreshShellStatus();
  pollTimer = setInterval(() => {
    if (!document.hidden && state.isAuthenticated && currentPath !== 'login') {
      refreshShellStatus();
    }
  }, 60_000);
}

export function initShell() {
  if (shellInitialized) return;
  shellInitialized = true;

  // Klik pil menu grup (1..4) membuka submenu
  document.querySelectorAll('#shell-nav button.shell-pill').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openSubmenu(Number(btn.getAttribute('data-group')), btn);
    });
  });

  // Rail grup 2 aksi cepat
  document.querySelectorAll('#shell-rail-actions .shell-rail-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      triggerQuickAction(btn.getAttribute('data-action'));
    });
  });

  // Layar pendek: tombol "+" membuka panel 4 aksi
  const compactBtn = document.getElementById('shell-rail-compact-btn');
  compactBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    openCompactActionsPanel();
  });

  const submenu = document.getElementById('shell-submenu');
  if (submenu) handleMenuKeydown(submenu, closeSubmenu);

  const actionsPanel = document.getElementById('shell-rail-actions-panel');
  if (actionsPanel) handleMenuKeydown(actionsPanel, closeCompactPanel);

  // Tutup dropdown saat klik di luar atau tekan Esc
  document.addEventListener('click', (e) => {
    if (submenu && !submenu.hidden && !submenu.contains(e.target) && !e.target.closest?.('#shell-nav')) {
      closeSubmenu(false);
    }
    if (
      actionsPanel &&
      !actionsPanel.hidden &&
      !actionsPanel.contains(e.target) &&
      e.target !== compactBtn &&
      !compactBtn?.contains(e.target)
    ) {
      closeCompactPanel(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (openGroup !== null) closeSubmenu(true);
      if (actionsPanel && !actionsPanel.hidden) closeCompactPanel(true);
    }
  });

  // Top bar Cari & Notifikasi (Gerbang Desain F9: panel belum memiliki SVG)
  document.getElementById('topbar-search-btn')?.addEventListener('click', () => {
    showToast('Panel pencarian global menunggu desain SVG.', 'info');
  });
  document.getElementById('topbar-notif-btn')?.addEventListener('click', () => {
    showToast('Panel daftar notifikasi menunggu desain SVG.', 'info');
  });

  // Keluar akun
  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    try {
      await api.post('/api/auth/logout', {});
    } catch {}
    stopShellPolling();
    state.user = null;
    state.isAuthenticated = false;
    showToast('Anda telah keluar.', 'info');
    window.location.hash = '#/login';
  });

  // Berhenti polling saat tab tersembunyi (rules.md §7.2)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.isAuthenticated && currentPath !== 'login') {
      refreshShellStatus();
    }
  });
}
