/**
 * Hash Router + View Transitions API (rules.md §3.1).
 * Mendukung dynamic import() per halaman dan cleanup() wajib sebelum pindah.
 */

import { state, checkAuth } from './state.js';
import { updateShell } from './shell.js';
import { scrollTop } from './utils/scroll.js';
import { el, icon } from './utils/dom.js';

const routeLoaders = new Map();
let currentCleanup = null;
let isFirstRender = true;
let activeTransition = null;

export function registerRoute(path, loader) {
  routeLoaders.set(path, loader);
}

function parseHash() {
  const raw = window.location.hash || '#/';
  const cleaned = raw.replace(/^#\/?/, '');
  const [pathPart, queryPart] = cleaned.split('?');
  return {
    path: pathPart || '',
    params: new URLSearchParams(queryPart || ''),
  };
}

function renderNotReady(container, path) {
  const label = path ? `#/${path}` : '#/';
  const card = el(
    'section',
    { className: 'card empty-state', style: { minHeight: '280px' } },
    el('span', { className: 'empty-state-chip' }, icon('info', 20, '#1D7A62')),
    el('h2', { className: 'empty-state-title', text: 'Halaman belum dikerjakan' }),
    el('p', {
      className: 'empty-state-text',
      text: `Rute ${label} dijadwalkan pada langkah berikutnya. Saat ini baru halaman Dashboard (#/) yang dibangun.`,
    }),
    el('a', { href: '#/', className: 'btn btn-primary', text: 'Kembali ke Dashboard' })
  );
  container.appendChild(card);
  return () => {};
}

export async function navigate() {
  const { path, params } = parseHash();

  if (!state.isAuthenticated && path !== 'login') {
    const user = await checkAuth();
    if (!user && path !== 'login') {
      window.location.hash = '#/login';
      return;
    }
  }

  if (state.isAuthenticated && path === 'login') {
    window.location.hash = '#/';
    return;
  }

  const view = document.getElementById('app');
  if (!view) return;

  const swap = async () => {
    if (typeof currentCleanup === 'function') {
      try {
        currentCleanup();
      } catch {}
      currentCleanup = null;
    }
    view.replaceChildren();
    updateShell(path);

    const loader = routeLoaders.get(path);
    if (!loader) {
      currentCleanup = renderNotReady(view, path);
      scrollTop();
      return;
    }

    try {
      const mod = await loader();
      if (typeof mod?.mount === 'function') {
        const result = await mod.mount(view, { path, params });
        currentCleanup = typeof result === 'function' ? result : null;
      } else {
        currentCleanup = renderNotReady(view, path);
      }
    } catch (err) {
      const banner = el(
        'div',
        { className: 'banner-error', role: 'alert' },
        el('span', { text: err?.message || 'Gagal memuat halaman.' }),
        el('button', {
          type: 'button',
          className: 'btn btn-soft btn-sm',
          text: 'Coba lagi',
          onClick: () => navigate(),
        })
      );
      view.appendChild(banner);
    }

    scrollTop();
  };

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (isFirstRender || reduced || typeof document.startViewTransition !== 'function') {
    isFirstRender = false;
    await swap();
    return;
  }

  activeTransition?.skipTransition();
  activeTransition = document.startViewTransition(swap);
  try {
    await activeTransition.finished;
  } catch {
    // Transisi dibatalkan oleh navigasi baru — aman diabaikan
  } finally {
    activeTransition = null;
  }
}

export function initRouter() {
  window.addEventListener('hashchange', navigate);
  navigate();
}
