/**
 * Komponen Modal & Konfirmasi Hapus (design-system.md §6.5).
 * Lebar 480 / 560 (konfirmasi hapus 400), R20, padding 24, overlay #13201C 40%.
 * Tanpa innerHTML dengan data pengguna.
 */

import { el, icon, iconChip } from '../utils/dom.js';
import { lockScroll, unlockScroll } from '../utils/scroll.js';

let activeModalClose = null;

export function closeActiveModal() {
  if (activeModalClose) {
    const fn = activeModalClose;
    activeModalClose = null;
    fn();
  }
}

/**
 * Buka modal generik. Mengembalikan fungsi close().
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.subtitle]
 * @param {400|480|560} [opts.width=480]
 * @param {Node|Array<Node>} opts.body
 * @param {Array<Node>} [opts.footer]
 * @param {() => void} [opts.onClose]
 */
export function openModal({ title, subtitle, width = 480, body, footer = [], onClose }) {
  closeActiveModal();
  const prevFocused = document.activeElement;

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
    unlockScroll();
    if (activeModalClose === cleanup) activeModalClose = null;
    if (prevFocused && typeof prevFocused.focus === 'function') {
      try { prevFocused.focus(); } catch {}
    }
    onClose?.();
  };

  const onKeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cleanup();
    }
  };

  const dialog = el(
    'div',
    {
      className: 'modal-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
      'data-lenis-prevent': '',
      style: { width: `min(${width}px, calc(100vw - 32px))` },
    },
    el(
      'div',
      { className: 'modal-head' },
      el(
        'div',
        {},
        el('h2', { className: 'modal-title', text: title }),
        subtitle ? el('p', { className: 'modal-sub', text: subtitle }) : null
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'icon-btn icon-btn-sm',
          'aria-label': 'Tutup dialog',
          onClick: cleanup,
        },
        icon('x', 16)
      )
    ),
    el('div', { className: 'modal-body' }, ...(Array.isArray(body) ? body : [body])),
    footer.length > 0 ? el('div', { className: 'modal-footer' }, ...footer) : null
  );

  const overlay = el(
    'div',
    {
      className: 'modal-overlay',
      onClick: (e) => {
        if (e.target === overlay) cleanup();
      },
    },
    dialog
  );

  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKeydown);
  lockScroll();
  activeModalClose = cleanup;

  requestAnimationFrame(() => {
    const firstInput = dialog.querySelector('input, select, textarea, button:not([aria-label="Tutup dialog"])');
    firstInput?.focus();
  });

  return cleanup;
}

/**
 * Dialog konfirmasi hapus baku (400px, icon chip coral trash, tombol Coral).
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.message
 * @param {string} [opts.confirmLabel='Hapus']
 * @param {() => Promise<void>|void} opts.onConfirm
 */
export function openConfirmDelete({ title, message, confirmLabel = 'Hapus', onConfirm }) {
  let busy = false;
  let closeFn = () => {};

  const confirmBtn = el('button', {
    type: 'button',
    className: 'btn btn-coral',
    text: confirmLabel,
    onClick: async () => {
      if (busy) return;
      busy = true;
      confirmBtn.disabled = true;
      try {
        await onConfirm();
        closeFn();
      } finally {
        busy = false;
        confirmBtn.disabled = false;
      }
    },
  });

  const cancelBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary',
    text: 'Batal',
    onClick: () => closeFn(),
  });

  const body = el(
    'div',
    { style: { display: 'flex', alignItems: 'flex-start', gap: '12px' } },
    iconChip('trash', { size: 40, iconSize: 20, bg: '#FDECE8', color: '#F26444' }),
    el('p', { style: { margin: '0', fontSize: '13px', color: '#13201C', lineHeight: '1.5' }, text: message })
  );

  closeFn = openModal({
    title,
    width: 400,
    body,
    footer: [cancelBtn, confirmBtn],
  });
  return closeFn;
}
