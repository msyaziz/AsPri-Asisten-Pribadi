/**
 * Halaman Pengaturan (#/pengaturan) — mengikuti 13-pengaturan.desktop.svg, design-system.md, dan rules.md.
 * Mendukung F5a (ganti kata sandi), F5b (AI & Privasi read-only model + sensitive_filter terkunci),
 * dan F5c (mode pairing auto-off dengan countdown & JID terdeteksi).
 * Tidak menggunakan AutoAnimate (rules.md §3.3).
 * Seluruh teks dinamis dimasukkan lewat textContent (anti-XSS).
 */

import { api } from '../api.js';
import { showToast } from '../state.js';
import { el, icon } from '../utils/dom.js';
import { formatTimeWib, formatDayMonthWib } from '../utils/format.js';

const WEEKDAYS = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

function formatCountdown(untilIso) {
  if (!untilIso) return '';
  const diffMs = new Date(untilIso).getTime() - Date.now();
  if (diffMs <= 0) return 'Selesai';
  const totalSec = Math.ceil(diffMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function buildSkeletonView() {
  const box = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px`, padding: '20px' } },
      el('div', { className: 'skel', style: { width: '40%', height: '16px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(40, h - 72)}px` } })
    );

  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Pengaturan' },
    el(
      'div',
      { className: 'set-header' },
      el(
        'div',
        {},
        el('div', { className: 'skel', style: { width: '200px', height: '36px' } }),
        el('div', { className: 'skel', style: { width: '360px', height: '14px', marginTop: '8px' } })
      ),
      el('div', { className: 'skel', style: { width: '200px', height: '40px' } })
    ),
    el('div', { className: 'set-grid' }, box(328), box(328)),
    el('div', { className: 'set-grid' }, box(328), box(328)),
    box(192)
  );
}

export async function mount(container) {
  let aborted = false;
  let activeAbort = null;
  let countdownTimer = null;
  let saving = false;
  let pairingBusy = false;
  let passwordBusy = false;
  let loadError = null;

  let form = {
    whitelist_phone: '',
    whitelist_lid: '',
    low_balance_pct: 20,
    large_tx_threshold: 1000000,
    default_rollover_mode: 'carry',
    undo_window_hours: 24,
    briefing_time: '07:00',
    weekly_report_day: 'Minggu',
    weekly_report_time: '20:00',
    event_reminder_mode: '1d_1h',
    alert_low_balance_wa: true,
    alert_bills_due_wa: true,
    rpm_limit: 20,
    zdr_confirmed: false,
  };

  let pairingState = {
    active: false,
    source: 'db',
    until: null,
    jids: [],
    minutes: 10,
  };

  let aiMeta = {
    text_model: '',
    vision_model: '',
    sensitive_filter: true,
  };

  let pwForm = {
    current_password: '',
    new_password: '',
    confirm_password: '',
  };

  let countdownEl = null;

  function newAbortSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function stopCountdown() {
    if (countdownTimer !== null) {
      window.clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startCountdownIfNeeded() {
    stopCountdown();
    if (!pairingState.active || !pairingState.until || pairingState.source === 'env') return;
    countdownTimer = window.setInterval(() => {
      if (aborted) return;
      const txt = formatCountdown(pairingState.until);
      if (countdownEl) {
        countdownEl.textContent = txt === 'Selesai' ? 'Mode pairing selesai' : `Sisa waktu ${txt}`;
      }
      if (txt === 'Selesai') {
        stopCountdown();
        pairingState.active = false;
        pairingState.until = null;
        renderView();
      }
    }, 1000);
  }

  async function fetchAll() {
    const signal = newAbortSignal();
    const results = await Promise.allSettled([
      api.get('/api/settings', { signal }),
      api.get('/api/settings/pairing', { signal }),
      api.get('/api/settings/ai', { signal }),
    ]);

    if (aborted || signal.aborted) return false;

    const settingsRes = results[0];
    const pairingRes = results[1];
    const aiRes = results[2];

    if (settingsRes.status === 'fulfilled' && settingsRes.value?.ok) {
      const s = settingsRes.value.data?.settings || {};
      form = {
        ...form,
        whitelist_phone: String(s.whitelist_phone ?? ''),
        whitelist_lid: String(s.whitelist_lid ?? ''),
        low_balance_pct: Number(s.low_balance_pct ?? 20),
        large_tx_threshold: Number(s.large_tx_threshold ?? 1000000),
        default_rollover_mode: s.default_rollover_mode === 'return' ? 'return' : 'carry',
        undo_window_hours: Number(s.undo_window_hours ?? 24),
        briefing_time: String(s.briefing_time ?? '07:00'),
        weekly_report_day: String(s.weekly_report_day ?? 'Minggu'),
        weekly_report_time: String(s.weekly_report_time ?? '20:00'),
        event_reminder_mode: String(s.event_reminder_mode ?? '1d_1h'),
        alert_low_balance_wa: s.alert_low_balance_wa !== false,
        alert_bills_due_wa: s.alert_bills_due_wa !== false,
      };
      loadError = null;
    } else {
      loadError = 'Gagal memuat pengaturan dari server.';
    }

    if (pairingRes.status === 'fulfilled' && pairingRes.value?.ok) {
      const p = pairingRes.value.data || {};
      pairingState = {
        ...pairingState,
        active: Boolean(p.active),
        source: p.source || 'db',
        until: p.until || null,
        jids: Array.isArray(p.jids) ? p.jids : [],
      };
    }

    if (aiRes.status === 'fulfilled' && aiRes.value?.ok) {
      const a = aiRes.value.data || {};
      aiMeta = {
        text_model: String(a.text_model || ''),
        vision_model: String(a.vision_model || ''),
        sensitive_filter: true,
      };
      form.rpm_limit = Number(a.rpm_limit ?? 20);
      form.zdr_confirmed = Boolean(a.zdr_confirmed);
    }

    return true;
  }

  async function handleSaveAll() {
    if (saving) return;
    const rpm = Math.max(5, Math.min(60, Math.round(Number(form.rpm_limit) || 20)));
    const lowPct = Math.max(1, Math.min(99, Math.round(Number(form.low_balance_pct) || 20)));
    const largeTx = Math.max(0, Math.round(Number(form.large_tx_threshold) || 0));
    const undoHrs = Math.max(1, Math.min(168, Math.round(Number(form.undo_window_hours) || 24)));

    form.rpm_limit = rpm;
    form.low_balance_pct = lowPct;
    form.large_tx_threshold = largeTx;
    form.undo_window_hours = undoHrs;

    saving = true;
    renderView();
    try {
      const generalPayload = {
        whitelist_phone: String(form.whitelist_phone || '').trim(),
        whitelist_lid: String(form.whitelist_lid || '').trim(),
        low_balance_pct: lowPct,
        large_tx_threshold: largeTx,
        default_rollover_mode: form.default_rollover_mode,
        undo_window_hours: undoHrs,
        briefing_time: form.briefing_time || '07:00',
        weekly_report_day: form.weekly_report_day || 'Minggu',
        weekly_report_time: form.weekly_report_time || '20:00',
        event_reminder_mode: form.event_reminder_mode || '1d_1h',
        alert_low_balance_wa: Boolean(form.alert_low_balance_wa),
        alert_bills_due_wa: Boolean(form.alert_bills_due_wa),
      };

      const [resGen, resAi] = await Promise.all([
        api.put('/api/settings', generalPayload),
        api.put('/api/settings/ai', {
          rpm_limit: rpm,
          zdr_confirmed: Boolean(form.zdr_confirmed),
        }),
      ]);

      if (aborted) return;

      if (resGen?.ok && resAi?.ok) {
        showToast('Pengaturan berhasil disimpan.', 'success');
      } else {
        const msg =
          (!resGen?.ok && resGen?.error?.message) ||
          (!resAi?.ok && resAi?.error?.message) ||
          'Sebagian pengaturan gagal disimpan.';
        showToast(msg, 'error');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'Gagal menyimpan pengaturan.', 'error');
    } finally {
      saving = false;
      if (!aborted) renderView();
    }
  }

  async function handleTogglePairing(enabled) {
    if (pairingBusy || pairingState.source === 'env') return;
    const mins = Math.max(1, Math.min(30, Math.round(Number(pairingState.minutes) || 10)));
    pairingState.minutes = mins;
    pairingBusy = true;
    renderView();
    try {
      const res = await api.put('/api/settings/pairing', { enabled, minutes: mins });
      if (aborted) return;
      if (res?.ok) {
        const p = res.data || {};
        pairingState = {
          ...pairingState,
          active: Boolean(p.active),
          source: p.source || 'db',
          until: p.until || null,
          jids: Array.isArray(p.jids) ? p.jids : [],
        };
        showToast(
          enabled ? `Mode pairing aktif selama ${mins} menit.` : 'Mode pairing dimatikan.',
          'success'
        );
      } else {
        showToast(res?.error?.message || 'Gagal mengubah mode pairing.', 'error');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'Gagal mengubah mode pairing.', 'error');
    } finally {
      pairingBusy = false;
      if (!aborted) renderView();
    }
  }

  async function handleChangePassword() {
    if (passwordBusy) return;
    const cur = pwForm.current_password;
    const next = pwForm.new_password;
    const conf = pwForm.confirm_password;

    if (!cur) {
      showToast('Kata sandi lama wajib diisi.', 'error');
      return;
    }
    if (!next || next.length < 12) {
      showToast('Kata sandi baru minimal 12 karakter.', 'error');
      return;
    }
    if (next !== conf) {
      showToast('Konfirmasi kata sandi baru tidak cocok.', 'error');
      return;
    }

    passwordBusy = true;
    renderView();
    try {
      const res = await api.post('/api/auth/password', {
        current_password: cur,
        new_password: next,
      });
      if (aborted) return;
      if (res?.ok) {
        pwForm = { current_password: '', new_password: '', confirm_password: '' };
        showToast('Kata sandi berhasil diganti. Sesi Anda tetap aktif.', 'success');
      } else {
        showToast(res?.error?.message || 'Gagal mengganti kata sandi.', 'error');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'Gagal mengganti kata sandi.', 'error');
    } finally {
      passwordBusy = false;
      if (!aborted) renderView();
    }
  }

  function renderHeader() {
    return el(
      'div',
      { className: 'set-header' },
      el(
        'div',
        {},
        el('h1', { className: 'set-title', text: 'Pengaturan' }),
        el('p', {
          className: 'set-subtitle',
          text: 'Atur whitelist, ambang keuangan, pengingat, dan keamanan',
        })
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'set-save-btn',
          disabled: saving,
          onClick: handleSaveAll,
        },
        icon('check', 16, '#FFFFFF'),
        el('span', { text: saving ? 'Menyimpan...' : 'Simpan Perubahan' })
      )
    );
  }

  function renderWhatsappCard() {
    const isEnvPairing = pairingState.source === 'env';
    countdownEl = el('span', {
      className: 'set-tag',
      text: isEnvPairing
        ? 'Aktif (.env)'
        : pairingState.active
        ? `Sisa waktu ${formatCountdown(pairingState.until)}`
        : 'Nonaktif',
    });
    if (!pairingState.active) {
      countdownEl.classList.add('is-muted');
    }

    const jidsBox =
      pairingState.jids.length > 0
        ? el(
            'div',
            { className: 'set-pairing-jids' },
            el('div', {
              className: 'set-label',
              style: { marginBottom: '4px', fontSize: '11px' },
              text: 'JID terbaru yang terdeteksi:',
            }),
            ...pairingState.jids.map((j) =>
              el(
                'div',
                { className: 'set-pairing-jid-item' },
                el('span', { style: { fontWeight: '600' }, text: j.jid }),
                el('span', {
                  style: { color: 'var(--text-secondary)' },
                  text: j.last_seen ? `${formatDayMonthWib(j.last_seen)}, ${formatTimeWib(j.last_seen)}` : '-',
                })
              )
            )
          )
        : null;

    return el(
      'section',
      { className: 'set-card', 'aria-label': 'WhatsApp dan Whitelist' },
      el(
        'div',
        { className: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'set-card-title', text: 'WhatsApp dan Whitelist' }),
          el('p', { className: 'set-card-sub', text: 'Hanya nomor ini yang dilayani bot' })
        ),
        countdownEl
      ),
      el(
        'div',
        { className: 'set-field' },
        el('label', { className: 'set-label', for: 'set-wa-phone', text: 'Nomor WhatsApp utama' }),
        el(
          'div',
          { className: 'set-input-wrap' },
          icon('message', 16, '#647470'),
          el('input', {
            id: 'set-wa-phone',
            type: 'text',
            className: 'set-input',
            placeholder: '+62 812 3456 7890',
            value: form.whitelist_phone,
            onInput: (e) => {
              form.whitelist_phone = e.target.value;
            },
          })
        )
      ),
      el(
        'div',
        { className: 'set-field' },
        el('label', { className: 'set-label', for: 'set-wa-lid', text: 'LID (opsional, bila nomor muncul sebagai @lid)' }),
        el(
          'div',
          { className: 'set-input-wrap' },
          el('input', {
            id: 'set-wa-lid',
            type: 'text',
            className: 'set-input',
            placeholder: '1234567890@lid',
            value: form.whitelist_lid,
            onInput: (e) => {
              form.whitelist_lid = e.target.value;
            },
          })
        )
      ),
      el(
        'div',
        { className: 'set-pairing-controls' },
        el(
          'label',
          { className: `set-check-row${isEnvPairing || pairingBusy ? ' is-disabled' : ''}`, style: { marginBottom: '0' } },
          el('input', {
            type: 'checkbox',
            className: 'set-checkbox',
            checked: pairingState.active,
            disabled: isEnvPairing || pairingBusy,
            onChange: (e) => handleTogglePairing(e.target.checked),
          }),
          el('span', { className: 'set-check-text', text: 'Mode pairing: catat JID pengirim tanpa membalas' })
        ),
        !isEnvPairing
          ? el(
              'div',
              { className: 'set-input-wrap', style: { width: '112px', height: '32px' } },
              el('input', {
                type: 'number',
                className: 'set-input',
                min: '1',
                max: '30',
                'aria-label': 'Durasi pairing dalam menit',
                value: String(pairingState.minutes),
                disabled: pairingBusy,
                onInput: (e) => {
                  pairingState.minutes = e.target.value;
                },
              }),
              el('span', { className: 'set-adornment', style: { fontSize: '11px' }, text: 'mnt' })
            )
          : null
      ),
      jidsBox,
      el(
        'div',
        { className: 'set-info-box' },
        icon('info', 16, '#1D7A62'),
        el('span', {
          text: 'Referensi whitelist disimpan di DB. Pagar ganda aktif tetap membaca WHITELIST_JID/WHITELIST_LID di .env server.',
        })
      )
    );
  }

  function renderFinanceCard() {
    return el(
      'section',
      { className: 'set-card', 'aria-label': 'Keuangan' },
      el(
        'div',
        { className: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'set-card-title', text: 'Keuangan' }),
          el('p', { className: 'set-card-sub', text: 'Ambang peringatan dan konfirmasi' })
        )
      ),
      el(
        'div',
        { className: 'set-field-grid' },
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-low-pct', text: 'Peringatan kantong menipis' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el('input', {
              id: 'set-low-pct',
              type: 'number',
              min: '1',
              max: '99',
              className: 'set-input',
              value: String(form.low_balance_pct),
              onInput: (e) => {
                form.low_balance_pct = e.target.value;
              },
            }),
            el('span', { className: 'set-adornment', text: '%' })
          )
        ),
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-large-tx', text: 'Konfirmasi transaksi besar' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el('span', { className: 'set-adornment', text: 'Rp' }),
            el('input', {
              id: 'set-large-tx',
              type: 'number',
              min: '0',
              step: '1000',
              className: 'set-input',
              value: String(form.large_tx_threshold),
              onInput: (e) => {
                form.large_tx_threshold = e.target.value;
              },
            })
          )
        ),
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-rollover', text: 'Rollover bawaan kantong baru' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el(
              'select',
              {
                id: 'set-rollover',
                className: 'set-select',
                onChange: (e) => {
                  form.default_rollover_mode = e.target.value;
                },
              },
              el('option', { value: 'carry', selected: form.default_rollover_mode === 'carry', text: 'Dibawa' }),
              el('option', { value: 'return', selected: form.default_rollover_mode === 'return', text: 'Kembali' })
            )
          )
        ),
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-undo-hrs', text: 'Jendela undo tanpa reply' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el('input', {
              id: 'set-undo-hrs',
              type: 'number',
              min: '1',
              max: '168',
              className: 'set-input',
              value: String(form.undo_window_hours),
              onInput: (e) => {
                form.undo_window_hours = e.target.value;
              },
            }),
            el('span', { className: 'set-adornment', text: 'jam' })
          )
        )
      ),
      el('div', { className: 'set-hint', text: 'Perubahan berlaku mulai transaksi berikutnya.' })
    );
  }

  function renderReminderCard() {
    return el(
      'section',
      { className: 'set-card', 'aria-label': 'Pengingat dan Briefing' },
      el(
        'div',
        { className: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'set-card-title', text: 'Pengingat dan Briefing' }),
          el('p', { className: 'set-card-sub', text: 'Jadwal pesan otomatis dari bot' })
        )
      ),
      el(
        'div',
        { className: 'set-field-grid' },
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-brief-time', text: 'Briefing harian' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            icon('clock', 16, '#647470'),
            el('input', {
              id: 'set-brief-time',
              type: 'time',
              className: 'set-input',
              value: form.briefing_time,
              onInput: (e) => {
                form.briefing_time = e.target.value;
              },
            })
          )
        ),
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-week-day', text: 'Hari laporan mingguan' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el(
              'select',
              {
                id: 'set-week-day',
                className: 'set-select',
                onChange: (e) => {
                  form.weekly_report_day = e.target.value;
                },
              },
              ...WEEKDAYS.map((day) =>
                el('option', { value: day, selected: form.weekly_report_day === day, text: day })
              )
            )
          )
        ),
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-week-time', text: 'Jam laporan mingguan' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            icon('clock', 16, '#647470'),
            el('input', {
              id: 'set-week-time',
              type: 'time',
              className: 'set-input',
              value: form.weekly_report_time,
              onInput: (e) => {
                form.weekly_report_time = e.target.value;
              },
            })
          )
        ),
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-rem-mode', text: 'Pengingat agenda' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el(
              'select',
              {
                id: 'set-rem-mode',
                className: 'set-select',
                onChange: (e) => {
                  form.event_reminder_mode = e.target.value;
                },
              },
              el('option', {
                value: '1d_1h',
                selected: form.event_reminder_mode === '1d_1h',
                text: '1 hari dan 1 jam',
              }),
              el('option', { value: '1h', selected: form.event_reminder_mode === '1h', text: '1 jam sebelumnya' }),
              el('option', { value: '30m', selected: form.event_reminder_mode === '30m', text: '30 menit sebelumnya' })
            )
          )
        )
      ),
      el(
        'label',
        { className: 'set-check-row' },
        el('input', {
          type: 'checkbox',
          className: 'set-checkbox',
          checked: Boolean(form.alert_low_balance_wa),
          onChange: (e) => {
            form.alert_low_balance_wa = e.target.checked;
          },
        }),
        el('span', { className: 'set-check-text', text: 'Kirim peringatan kantong menipis lewat WhatsApp' })
      ),
      el(
        'label',
        { className: 'set-check-row', style: { marginBottom: '0' } },
        el('input', {
          type: 'checkbox',
          className: 'set-checkbox',
          checked: Boolean(form.alert_bills_due_wa),
          onChange: (e) => {
            form.alert_bills_due_wa = e.target.checked;
          },
        }),
        el('span', { className: 'set-check-text', text: 'Kirim pengingat tagihan dan jatuh tempo' })
      )
    );
  }

  function renderAiCard() {
    const zdrTag = el(
      'span',
      { className: `set-tag${form.zdr_confirmed ? '' : ' is-muted'}` },
      icon('lock', 12, form.zdr_confirmed ? '#13201C' : '#647470'),
      el('span', { text: form.zdr_confirmed ? 'ZDR aktif' : 'ZDR belum dikonfirmasi' })
    );

    return el(
      'section',
      { className: 'set-card', 'aria-label': 'AI dan Privasi' },
      el(
        'div',
        { className: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'set-card-title', text: 'AI dan Privasi' }),
          el('p', { className: 'set-card-sub', text: 'Model dan perlindungan data' })
        ),
        zdrTag
      ),
      el(
        'div',
        { className: 'set-field' },
        el('label', { className: 'set-label', for: 'set-ai-model', text: 'Model teks (dari Groq, diatur di .env)' }),
        el(
          'div',
          { className: 'set-input-wrap is-readonly' },
          el('input', {
            id: 'set-ai-model',
            type: 'text',
            className: 'set-input',
            readonly: true,
            value: aiMeta.text_model || '-',
          }),
          el('span', { className: 'set-adornment', style: { fontSize: '11px' }, text: 'Read-only' })
        )
      ),
      el(
        'div',
        { className: 'set-field-grid', style: { marginBottom: '12px' } },
        el(
          'div',
          { className: 'set-field' },
          el('label', { className: 'set-label', for: 'set-ai-rpm', text: 'Batas permintaan (5–60)' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            el('input', {
              id: 'set-ai-rpm',
              type: 'number',
              min: '5',
              max: '60',
              className: 'set-input',
              value: String(form.rpm_limit),
              onInput: (e) => {
                form.rpm_limit = e.target.value;
              },
            }),
            el('span', { className: 'set-adornment', text: 'per menit' })
          )
        )
      ),
      el(
        'label',
        { className: 'set-check-row is-disabled' },
        el('input', {
          type: 'checkbox',
          className: 'set-checkbox',
          checked: true,
          disabled: true,
        }),
        el('span', { className: 'set-check-text', text: 'Saring data sensitif sebelum dikirim ke AI (terkunci aktif)' })
      ),
      el(
        'label',
        { className: 'set-check-row', style: { marginBottom: '0' } },
        el('input', {
          type: 'checkbox',
          className: 'set-checkbox',
          checked: Boolean(form.zdr_confirmed),
          onChange: (e) => {
            form.zdr_confirmed = e.target.checked;
            renderView();
          },
        }),
        el('span', { className: 'set-check-text', text: 'Konfirmasi ZDR (Zero Data Retention) aktif di akun Groq' })
      ),
      el('div', {
        className: 'set-hint',
        text: 'PIN, OTP, password, dan nomor kartu tidak pernah dikirim ke AI.',
      })
    );
  }

  function renderSecurityCard() {
    return el(
      'section',
      { className: 'set-card set-card-full', 'aria-label': 'Keamanan' },
      el(
        'div',
        { className: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'set-card-title', text: 'Keamanan' }),
          el('p', { className: 'set-card-sub', text: 'Sesi login berlaku 12 jam • kata sandi minimal 12 karakter' })
        )
      ),
      el(
        'div',
        { className: 'set-pw-grid' },
        el(
          'div',
          { className: 'set-field', style: { marginBottom: '0' } },
          el('label', { className: 'set-label', for: 'set-pw-old', text: 'Kata sandi lama' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            icon('lock', 16, '#647470'),
            el('input', {
              id: 'set-pw-old',
              type: 'password',
              autocomplete: 'current-password',
              className: 'set-input',
              placeholder: 'Kata sandi saat ini',
              value: pwForm.current_password,
              onInput: (e) => {
                pwForm.current_password = e.target.value;
              },
            })
          )
        ),
        el(
          'div',
          { className: 'set-field', style: { marginBottom: '0' } },
          el('label', { className: 'set-label', for: 'set-pw-new', text: 'Kata sandi baru' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            icon('key', 16, '#647470'),
            el('input', {
              id: 'set-pw-new',
              type: 'password',
              autocomplete: 'new-password',
              className: 'set-input',
              placeholder: 'Minimal 12 karakter',
              value: pwForm.new_password,
              onInput: (e) => {
                pwForm.new_password = e.target.value;
              },
            })
          )
        ),
        el(
          'div',
          { className: 'set-field', style: { marginBottom: '0' } },
          el('label', { className: 'set-label', for: 'set-pw-confirm', text: 'Ulangi kata sandi' }),
          el(
            'div',
            { className: 'set-input-wrap' },
            icon('key', 16, '#647470'),
            el('input', {
              id: 'set-pw-confirm',
              type: 'password',
              autocomplete: 'new-password',
              className: 'set-input',
              placeholder: 'Ulangi kata sandi baru',
              value: pwForm.confirm_password,
              onInput: (e) => {
                pwForm.confirm_password = e.target.value;
              },
            })
          )
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'set-pw-btn',
            disabled: passwordBusy,
            onClick: handleChangePassword,
          },
          icon('check', 16, '#13201C'),
          el('span', { text: passwordBusy ? 'Memproses...' : 'Ganti Kata Sandi' })
        )
      ),
      el('div', {
        className: 'set-hint',
        style: { marginTop: '14px' },
        text: 'Dashboard juga dilindungi Cloudflare Access. Akses publik tanpa login ditolak.',
      })
    );
  }

  function renderView() {
    if (aborted) return;
    stopCountdown();

    if (loadError) {
      container.replaceChildren(
        renderHeader(),
        el(
          'div',
          { className: 'set-card empty-state', style: { padding: '48px 24px' } },
          el('span', { className: 'empty-state-chip' }, icon('info', 20, '#F26444')),
          el('div', { className: 'empty-state-title', text: 'Gagal memuat Pengaturan' }),
          el('div', { className: 'empty-state-text', text: loadError }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'Coba lagi',
            onClick: () => refresh(),
          })
        )
      );
      return;
    }

    container.replaceChildren(
      renderHeader(),
      el('div', { className: 'set-grid' }, renderWhatsappCard(), renderFinanceCard()),
      el('div', { className: 'set-grid' }, renderReminderCard(), renderAiCard()),
      renderSecurityCard()
    );

    startCountdownIfNeeded();
  }

  async function refresh() {
    try {
      const ok = await fetchAll();
      if (ok) renderView();
    } catch (err) {
      if (!aborted && err?.name !== 'AbortError') {
        loadError = err.message || 'Gagal memuat pengaturan.';
        renderView();
      }
    }
  }

  container.replaceChildren(buildSkeletonView());
  await refresh();

  return () => {
    aborted = true;
    stopCountdown();
    activeAbort?.abort();
    activeAbort = null;
  };
}
