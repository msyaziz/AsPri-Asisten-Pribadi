/**
 * State Management, Event Bus & Toast (design-system §6.5).
 */

import { api } from './api.js';
import { el, iconChip } from './utils/dom.js';

class EventBus {
  constructor() {
    this.listeners = new Map();
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);
    return () => this.off(event, callback);
  }

  off(event, callback) {
    if (this.listeners.has(event)) {
      this.listeners.get(event).delete(callback);
    }
  }

  emit(event, data) {
    if (this.listeners.has(event)) {
      for (const cb of this.listeners.get(event)) {
        try {
          cb(data);
        } catch (e) {
          console.error(`Error in event listener for ${event}:`, e);
        }
      }
    }
  }
}

export const bus = new EventBus();

export const state = {
  user: null,
  isAuthenticated: false,
  selectedPeriod: null,
};

export async function checkAuth() {
  try {
    const res = await api.get('/api/auth/me');
    if (res.ok && res.data) {
      state.user = res.data.user || res.data;
      state.isAuthenticated = true;
      bus.emit('auth:change', state.user);
      return state.user;
    }
  } catch {
    state.user = null;
    state.isAuthenticated = false;
    bus.emit('auth:change', null);
  }
  return null;
}

const TOAST_META = {
  success: { icon: 'check', bg: '#E3F4EE', color: '#1D7A62' },
  error: { icon: 'info', bg: '#FDECE8', color: '#F26444' },
  warning: { icon: 'info', bg: '#FEF3C7', color: '#F59E0B' },
  info: { icon: 'info', bg: '#E8F0FD', color: '#3B7DED' },
};

/**
 * Tampilkan toast (design-system §6.5): putih + garis 1px, H48, R8, icon chip 32 R8.
 * @param {string} message
 * @param {'success'|'error'|'warning'|'info'} [type='info']
 * @param {number} [duration=3500]
 */
export function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const meta = TOAST_META[type] || TOAST_META.info;
  let timer = null;
  const remove = () => {
    if (timer) clearTimeout(timer);
    toast.remove();
  };

  const toast = el(
    'div',
    { className: 'toast', role: 'status' },
    iconChip(meta.icon, { size: 32, iconSize: 16, bg: meta.bg, color: meta.color }),
    el('span', { text: String(message || '') }),
    el('button', {
      type: 'button',
      className: 'toast-close',
      'aria-label': 'Tutup notifikasi',
      onClick: remove,
      text: '×',
    })
  );

  container.appendChild(toast);
  if (duration > 0) {
    timer = setTimeout(remove, duration);
  }
}
