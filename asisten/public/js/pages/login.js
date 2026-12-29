/**
 * Halaman Login (#/login) — mengikuti 14-login.desktop.svg, design-system.md, dan rules.md.
 * Tanpa kerangka top bar & rail. Tanpa AutoAnimate.
 * Catatan keputusan pemilik:
 * - Checkbox "Ingat saya di perangkat ini" hanya menyimpan email terakhir di localStorage
 *   (masa cookie JWT tetap 12 jam sesuai PRD §16).
 * - Kotak "Dilindungi Cloudflare Access" tampil statis sesuai SVG.
 */

import { api } from '../api.js';
import { state, bus, showToast } from '../state.js';
import { el, icon } from '../utils/dom.js';

const LAST_EMAIL_KEY = 'asisten_last_email';

function createLogoSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '40');
  svg.setAttribute('height', '40');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#logo');
  svg.appendChild(use);
  return svg;
}

function readSavedEmail() {
  try {
    return window.localStorage.getItem(LAST_EMAIL_KEY) || '';
  } catch {
    return '';
  }
}

function writeSavedEmail(email, shouldRemember) {
  try {
    if (shouldRemember && email) {
      window.localStorage.setItem(LAST_EMAIL_KEY, email);
    } else {
      window.localStorage.removeItem(LAST_EMAIL_KEY);
    }
  } catch {
    // Abaikan jika localStorage tidak tersedia
  }
}

export async function mount(container) {
  let aborted = false;
  let activeAbort = null;
  let isSubmitting = false;

  const savedEmail = readSavedEmail();

  const errorText = el('span');
  const errorBox = el(
    'div',
    { className: 'login-error', role: 'alert', hidden: true },
    icon('info', 16, '#F26444'),
    errorText
  );

  const emailInput = el('input', {
    id: 'login-email',
    type: 'email',
    name: 'email',
    className: 'login-input',
    placeholder: 'email@contoh.com',
    autocomplete: 'email',
    required: true,
    value: savedEmail,
  });

  const passwordInput = el('input', {
    id: 'login-password',
    type: 'password',
    name: 'password',
    className: 'login-input login-input-pw',
    placeholder: 'Kata sandi',
    autocomplete: 'current-password',
    required: true,
  });

  const eyeBtn = el(
    'button',
    {
      type: 'button',
      className: 'login-eye-btn',
      'aria-label': 'Tampilkan kata sandi',
      'aria-pressed': 'false',
      onClick: () => {
        const show = passwordInput.type === 'password';
        passwordInput.type = show ? 'text' : 'password';
        eyeBtn.classList.toggle('is-visible', show);
        eyeBtn.setAttribute('aria-pressed', String(show));
        eyeBtn.setAttribute('aria-label', show ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi');
      },
    },
    icon('eye', 16)
  );

  const rememberCheckbox = el('input', {
    id: 'login-remember',
    type: 'checkbox',
    className: 'login-checkbox',
    checked: Boolean(savedEmail),
  });

  const submitBtn = el('button', {
    type: 'submit',
    className: 'login-submit',
    text: 'Masuk',
  });

  function showError(msg) {
    errorText.textContent = String(msg || 'Gagal masuk.');
    errorBox.hidden = false;
  }

  function clearError() {
    errorBox.hidden = true;
    errorText.textContent = '';
  }

  const form = el(
    'form',
    { className: 'login-form', novalidate: true },
    errorBox,
    el(
      'div',
      { className: 'login-field' },
      el('label', { className: 'login-label', for: 'login-email', text: 'Email' }),
      el(
        'div',
        { className: 'login-input-wrap' },
        el('span', { className: 'login-input-icon' }, icon('mail', 16)),
        emailInput
      )
    ),
    el(
      'div',
      { className: 'login-field' },
      el('label', { className: 'login-label', for: 'login-password', text: 'Kata sandi' }),
      el(
        'div',
        { className: 'login-input-wrap' },
        el('span', { className: 'login-input-icon' }, icon('lock', 16)),
        passwordInput,
        eyeBtn
      )
    ),
    el(
      'label',
      { className: 'login-remember', for: 'login-remember' },
      rememberCheckbox,
      el('span', { text: 'Ingat saya di perangkat ini' })
    ),
    submitBtn
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    clearError();

    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (!email) {
      showError('Email wajib diisi.');
      emailInput.focus();
      return;
    }
    if (!password) {
      showError('Kata sandi wajib diisi.');
      passwordInput.focus();
      return;
    }

    isSubmitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Memproses...';

    activeAbort?.abort();
    activeAbort = new AbortController();

    try {
      const res = await api.post(
        '/api/auth/login',
        { email, password },
        { signal: activeAbort.signal }
      );

      if (aborted) return;

      if (res?.ok && res.data) {
        writeSavedEmail(email, rememberCheckbox.checked);
        state.user = res.data.user || res.data;
        state.isAuthenticated = true;
        bus.emit('auth:change', state.user);
        showToast('Berhasil masuk.', 'success');
        window.location.hash = '#/';
        return;
      }

      showError('Email atau kata sandi salah.');
    } catch (err) {
      if (aborted || err?.name === 'AbortError') return;
      if (err?.status === 429) {
        showError('Terlalu banyak percobaan login. Silakan coba lagi setelah 15 menit.');
      } else {
        showError(err?.message || 'Gagal masuk. Periksa email dan kata sandi.');
      }
    } finally {
      if (!aborted) {
        isSubmitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Masuk';
      }
    }
  });

  const screen = el(
    'div',
    { className: 'login-screen' },
    el(
      'div',
      { id: 'brand', className: 'login-brand' },
      createLogoSvg(),
      el('span', { className: 'login-brand-text', text: 'Asisten' })
    ),
    el(
      'section',
      { id: 'kartu-login', className: 'login-card', 'aria-labelledby': 'login-heading' },
      el('h1', { id: 'login-heading', className: 'login-title', text: 'Masuk' }),
      el('p', { className: 'login-sub', text: 'Akses dashboard asisten pribadimu' }),
      form,
      el('div', { className: 'login-divider', role: 'separator' }),
      el(
        'div',
        { className: 'login-cf-box' },
        icon('lock', 16, '#1D7A62'),
        el('span', { text: 'Dilindungi Cloudflare Access' })
      )
    ),
    el('p', { className: 'login-footer', text: 'Dashboard pribadi. Hanya untuk pemilik.' })
  );

  container.appendChild(screen);

  // Fokus otomatis ke kolom kosong pertama
  requestAnimationFrame(() => {
    if (aborted) return;
    if (savedEmail) {
      passwordInput.focus();
    } else {
      emailInput.focus();
    }
  });

  return () => {
    aborted = true;
    activeAbort?.abort();
  };
}
