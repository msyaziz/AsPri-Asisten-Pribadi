/**
 * Bootstrap Aplikasi (rules.md §2–§3).
 * Tahap ini HANYA mendaftarkan halaman Dashboard (#/).
 */

import { registerRoute, initRouter } from './router.js';
import { state, checkAuth, bus } from './state.js';
import { initShell, startShellPolling, stopShellPolling } from './shell.js';
import { initScroll } from './utils/scroll.js';

// Daftarkan halaman yang sudah dibangun
registerRoute('', () => import('./pages/beranda.js'));
registerRoute('login', () => import('./pages/login.js'));
registerRoute('transaksi', () => import('./pages/transaksi.js'));
registerRoute('kantong', () => import('./pages/kantong.js'));
registerRoute('kategori', () => import('./pages/kategori.js'));
registerRoute('hutang', () => import('./pages/hutang.js'));
registerRoute('tagihan', () => import('./pages/tagihan.js'));
registerRoute('target', () => import('./pages/target.js'));
registerRoute('kalender', () => import('./pages/kalender.js'));
registerRoute('catatan', () => import('./pages/catatan.js'));
registerRoute('laporan', () => import('./pages/laporan.js'));
registerRoute('bot', () => import('./pages/bot.js'));
registerRoute('log', () => import('./pages/log.js'));
registerRoute('pengaturan', () => import('./pages/pengaturan.js'));

window.addEventListener('DOMContentLoaded', async () => {
  initShell();
  initScroll();

  bus.on('auth:change', (user) => {
    if (user) {
      startShellPolling();
    } else {
      stopShellPolling();
    }
  });

  await checkAuth();
  if (state.isAuthenticated) {
    startShellPolling();
  }
  initRouter();
});
