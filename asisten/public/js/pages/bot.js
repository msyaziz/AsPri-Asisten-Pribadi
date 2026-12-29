/**
 * Halaman Status Bot (#/bot) — mengikuti 11-status-bot.desktop.svg, design-system.md, dan rules.md.
 * AutoAnimate aktif pada daftar antrean konfirmasi (rules.md §3.3).
 * Polling tiap 15 detik, berhenti otomatis saat tab tersembunyi atau halaman ditinggalkan (rules.md §7.2).
 * Seluruh teks dinamis dimasukkan lewat textContent (anti-XSS).
 */

import { api } from '../api.js';
import { bus, showToast } from '../state.js';
import { el, icon, iconChip } from '../utils/dom.js';
import { animateList } from '../utils/animate.js';
import { formatRupiah, formatDateWib, formatDayMonthWib, formatTimeWib } from '../utils/format.js';

const POLL_INTERVAL_MS = 15_000;

function formatBotState(rawState) {
  switch (rawState) {
    case 'connected':
      return { label: 'Tersambung', dotClass: '' };
    case 'qr_ready':
      return { label: 'Menunggu scan QR', dotClass: 'is-warn' };
    case 'connecting':
    case 'reconnecting':
      return { label: 'Menyambungkan...', dotClass: 'is-warn' };
    case 'logged_out':
      return { label: 'Sesi keluar', dotClass: 'is-down' };
    default:
      return { label: 'Terputus', dotClass: 'is-down' };
  }
}

function formatUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days} hari ${hours} jam`;
  if (hours > 0) return `${hours} jam ${mins} menit`;
  return `${mins} menit`;
}

function formatSince(iso) {
  if (!iso) return '-';
  return `${formatDateWib(iso)}, ${formatTimeWib(iso)}`;
}

function formatBackupTime(iso) {
  if (!iso) return '-';
  return `${formatDayMonthWib(iso)} ${formatTimeWib(iso)}`;
}

function formatRemaining(expiresAt) {
  if (!expiresAt) return 'Menunggu konfirmasi';
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return 'Segera kedaluwarsa';
  const mins = Math.max(1, Math.ceil(ms / 60_000));
  return `Kedaluwarsa ${mins} menit lagi`;
}

function describePendingItem(item) {
  const payload = item?.payload && typeof item.payload === 'object' ? item.payload : {};
  const amount = Number(payload.amount || payload.total || 0);
  const type = String(item?.type || '');

  if (type === 'receipt' || payload.receipt_id || payload.merchant) {
    const merchant = payload.merchant || payload.note || 'Struk belanja';
    const title = amount > 0 ? `${merchant}, ${formatRupiah(amount)}` : merchant;
    const parts = [];
    if (payload.pocket_name) parts.push(`Kantong ${payload.pocket_name}`);
    if (payload.category_name) parts.push(`kategori ${payload.category_name}`);
    return {
      icon: 'receipt',
      bg: '#FEF3C7',
      color: '#F59E0B',
      title,
      desc: parts.length > 0 ? parts.join(', ') : 'Hasil pembacaan struk',
    };
  }

  const label = payload.note || payload.description || payload.title || type.replace(/_/g, ' ') || 'Aksi menunggu';
  const title = amount > 0 ? `${label}, ${formatRupiah(amount)}` : label;
  const reason =
    payload.reason ||
    (amount >= 1_000_000 ? 'Di atas ambang konfirmasi Rp 1.000.000' : 'Perlu konfirmasi pemilik');

  return {
    icon: amount > 0 ? 'utensils' : 'clock',
    bg: '#FDECE8',
    color: '#F26444',
    title,
    desc: reason,
  };
}

function formatLatency(ms) {
  const n = Number(ms || 0);
  if (n <= 0) return '-';
  return `${(n / 1000).toFixed(1).replace('.', ',')} detik`;
}

function formatIntId(n) {
  return Number(n || 0).toLocaleString('id-ID');
}

function buildSkeletonView() {
  const box = (h) =>
    el(
      'div',
      { className: 'card', style: { height: `${h}px`, padding: '20px' } },
      el('div', { className: 'skel', style: { width: '40%', height: '16px', marginBottom: '12px' } }),
      el('div', { className: 'skel', style: { width: '100%', height: `${Math.max(36, h - 72)}px` } })
    );

  return el(
    'div',
    { 'aria-busy': 'true', 'aria-label': 'Memuat Status Bot' },
    el(
      'div',
      { className: 'bot-header' },
      el(
        'div',
        {},
        el('div', { className: 'skel', style: { width: '200px', height: '36px' } }),
        el('div', { className: 'skel', style: { width: '360px', height: '14px', marginTop: '8px' } })
      ),
      el('div', { className: 'skel', style: { width: '220px', height: '40px' } })
    ),
    el('div', { className: 'bot-pair-grid' }, box(272), box(272)),
    el('div', { className: 'bot-pair-grid' }, box(272), box(272)),
    el('div', { className: 'bot-health-grid' }, box(112), box(112), box(112), box(112))
  );
}

export async function mount(container) {
  let aborted = false;
  let activeAbort = null;
  let pollTimer = null;
  let pendingAnimCtl = null;
  let restarting = false;
  let showQrImage = false;
  let qrCacheBust = 0;
  let busyPendingIds = new Set();

  let botStatus = null;
  let pendingList = [];
  let aiUsage = null;
  let aiSettings = null;
  let health = null;
  let loadError = null;

  function newAbortSignal() {
    activeAbort?.abort();
    activeAbort = new AbortController();
    return activeAbort.signal;
  }

  function disablePendingAnim() {
    if (pendingAnimCtl) {
      pendingAnimCtl.disable();
      pendingAnimCtl = null;
    }
  }

  async function fetchAll() {
    const signal = newAbortSignal();
    const results = await Promise.allSettled([
      api.get('/api/bot/status', { signal }),
      api.get('/api/pending', { signal }),
      api.get('/api/ai-usage?days=1', { signal }),
      api.get('/api/settings/ai', { signal }),
      api.get('/api/health', { signal }),
    ]);

    if (aborted || signal.aborted) return false;

    const unwrap = (r) => (r.status === 'fulfilled' && r.value?.ok ? r.value.data : null);

    botStatus = unwrap(results[0]);
    const pData = unwrap(results[1]);
    pendingList = Array.isArray(pData) ? pData : [];
    aiUsage = unwrap(results[2]);
    aiSettings = unwrap(results[3]);
    health = results[4].status === 'fulfilled' ? results[4].value : null;

    if (!botStatus && !health) {
      loadError = 'Gagal memuat status bot dari server.';
    } else {
      loadError = null;
    }

    if (botStatus?.state === 'connected') {
      showQrImage = false;
    }

    return true;
  }

  async function handleRestart() {
    if (restarting) return;
    restarting = true;
    renderView();
    try {
      const res = await api.post('/api/bot/restart', {});
      if (aborted) return;
      if (res?.ok) {
        showToast('Perintah mulai ulang koneksi bot dikirim.', 'success');
      } else {
        showToast(res?.error?.message || 'Gagal memulai ulang koneksi bot.', 'error');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'Gagal memulai ulang koneksi bot.', 'error');
    } finally {
      restarting = false;
      setTimeout(() => {
        if (!aborted) refresh();
      }, 1500);
    }
  }

  async function handleShowQr() {
    try {
      const res = await api.get('/api/bot/qr');
      if (aborted) return;
      if (res?.ok) {
        showQrImage = true;
        qrCacheBust = Date.now();
        renderView();
      } else {
        showToast(res?.error?.message || 'QR code tidak tersedia atau bot sudah terhubung.', 'info');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'QR code belum tersedia.', 'info');
    }
  }

  async function handlePendingAction(id, action) {
    if (busyPendingIds.has(id)) return;
    busyPendingIds.add(id);
    renderView();

    try {
      const endpoint = action === 'confirm' ? `/api/pending/${id}/confirm` : `/api/pending/${id}/reject`;
      const res = await api.post(endpoint, {});
      if (aborted) return;
      if (res?.ok) {
        showToast(
          action === 'confirm' ? 'Aksi berhasil dikonfirmasi dan disimpan.' : 'Antrean berhasil ditolak.',
          'success'
        );
        pendingList = pendingList.filter((item) => Number(item.id) !== Number(id));
        bus.emit('data:changed');
      } else {
        showToast(res?.error?.message || 'Gagal memproses antrean.', 'error');
      }
    } catch (err) {
      if (!aborted) showToast(err.message || 'Gagal memproses antrean.', 'error');
    } finally {
      busyPendingIds.delete(id);
      if (!aborted) renderView();
    }
  }

  function renderHeader() {
    return el(
      'div',
      { className: 'bot-header' },
      el(
        'div',
        {},
        el('h1', { className: 'bot-title', text: 'Status Bot' }),
        el('p', {
          className: 'bot-subtitle',
          text: 'Koneksi WhatsApp, antrean konfirmasi, dan kesehatan sistem',
        })
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'bot-restart-btn',
          disabled: restarting,
          onClick: handleRestart,
        },
        icon('repeat', 16, '#13201C'),
        el('span', { text: restarting ? 'Memulai ulang...' : 'Mulai Ulang Koneksi' })
      )
    );
  }

  function renderConnectionCard() {
    const stateInfo = formatBotState(botStatus?.state || health?.bot);
    const botNumber = botStatus?.botNumberMasked || '-';
    const sinceText = formatSince(botStatus?.since);
    const uptimeText = formatUptime(botStatus?.system?.uptimeSec ?? health?.uptime);
    const processedText = String(botStatus?.processedToday ?? 0);
    const droppedText = String(botStatus?.droppedCount ?? 0);
    const wlCount = Number(botStatus?.whitelistCount || 0);
    const wlText = wlCount > 0 ? `Aktif, ${wlCount} nomor` : 'Belum diatur';

    const meta = [
      ['Nomor bot', botNumber],
      ['Tersambung sejak', sinceText],
      ['Uptime', uptimeText],
      ['Pesan diproses hari ini', processedText],
      ['Pesan dibuang (non-whitelist)', droppedText],
      ['Whitelist', wlText],
    ];

    return el(
      'section',
      { className: 'bot-card', 'aria-label': 'Koneksi WhatsApp' },
      el(
        'div',
        { className: 'bot-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'bot-card-title', text: 'Koneksi WhatsApp' }),
          el('p', { className: 'bot-card-sub', text: 'Sesi tersimpan, tersambung otomatis setelah restart' })
        )
      ),
      el(
        'div',
        { className: 'bot-status-row' },
        el('span', { className: `bot-status-dot ${stateInfo.dotClass}`.trim(), 'aria-hidden': 'true' }),
        el('span', { className: 'bot-status-text', text: stateInfo.label })
      ),
      el(
        'div',
        { className: 'bot-meta-grid' },
        ...meta.map(([label, val]) =>
          el(
            'div',
            {},
            el('div', { className: 'bot-meta-label', text: label }),
            el('div', { className: 'bot-meta-val', text: val })
          )
        )
      )
    );
  }

  function renderQrCard() {
    const connected = (botStatus?.state || health?.bot) === 'connected';
    const qrReady = (botStatus?.state || health?.bot) === 'qr_ready';

    let qrBoxContent;
    if (!connected && (showQrImage || qrReady)) {
      qrBoxContent = [
        el('img', {
          className: 'bot-qr-img',
          src: `/api/bot/qr?format=svg&t=${qrCacheBust || Date.now()}`,
          alt: 'QR Code pairing WhatsApp',
        }),
        el('div', { className: 'bot-qr-state-sub', style: { marginTop: '8px' }, text: 'Pindai dengan WhatsApp' }),
      ];
    } else if (connected) {
      qrBoxContent = [
        el('div', { className: 'bot-qr-icon-chip' }, icon('qr', 24, '#1D7A62')),
        el('div', { className: 'bot-qr-state-title', text: 'Bot sudah tersambung' }),
        el('div', { className: 'bot-qr-state-sub', text: 'Tidak perlu scan QR' }),
      ];
    } else {
      qrBoxContent = [
        el('div', { className: 'bot-qr-icon-chip' }, icon('qr', 24, '#647470')),
        el('div', { className: 'bot-qr-state-title', text: 'QR belum tersedia' }),
        el('div', { className: 'bot-qr-state-sub', text: 'Klik Mulai Ulang bila perlu scan' }),
      ];
    }

    const steps = [
      ['1', 'Buka WhatsApp di nomor bot'],
      ['2', 'Pilih Perangkat Tertaut'],
      ['3', 'Tautkan perangkat lalu scan QR'],
    ];

    return el(
      'section',
      { className: 'bot-card', 'aria-label': 'Pairing QR' },
      el(
        'div',
        { className: 'bot-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'bot-card-title', text: 'Pairing QR' }),
          el('p', { className: 'bot-card-sub', text: 'QR hanya muncul saat sesi perlu dipindai ulang' })
        )
      ),
      el(
        'div',
        { className: 'bot-qr-layout' },
        el('div', { className: 'bot-qr-box' }, ...qrBoxContent),
        el(
          'div',
          { className: 'bot-qr-steps' },
          ...steps.map(([num, label]) =>
            el(
              'div',
              { className: 'bot-step-row' },
              el('span', { className: 'bot-step-num', text: num }),
              el('span', { className: 'bot-step-text', text: label })
            )
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'bot-qr-btn',
              disabled: connected,
              onClick: handleShowQr,
            },
            icon('qr', 16, '#1D7A62'),
            el('span', { text: 'Tampilkan QR' })
          )
        )
      )
    );
  }

  function renderPendingCard() {
    const count = pendingList.length;
    const listEl = el(
      'div',
      { className: 'bot-pending-list' },
      ...pendingList.map((item) => {
        const info = describePendingItem(item);
        const busy = busyPendingIds.has(item.id);
        return el(
          'div',
          { className: 'bot-pending-item', 'data-id': String(item.id) },
          el(
            'div',
            { className: 'bot-pending-left' },
            iconChip(info.icon, 40, info.bg, info.color),
            el(
              'div',
              { style: { minWidth: '0' } },
              el('div', { className: 'bot-pending-title', text: info.title }),
              el('div', { className: 'bot-pending-desc', text: info.desc }),
              el('div', { className: 'bot-pending-desc', text: formatRemaining(item.expires_at) })
            )
          ),
          el(
            'div',
            { className: 'bot-pending-actions' },
            el('button', {
              type: 'button',
              className: 'bot-confirm-btn',
              disabled: busy,
              text: busy ? '...' : 'Ya, simpan',
              onClick: () => handlePendingAction(item.id, 'confirm'),
            }),
            el('button', {
              type: 'button',
              className: 'bot-reject-btn',
              disabled: busy,
              text: 'Tolak',
              onClick: () => handlePendingAction(item.id, 'reject'),
            })
          )
        );
      })
    );

    const card = el(
      'section',
      { className: 'bot-card', 'aria-label': 'Menunggu Konfirmasi' },
      el(
        'div',
        { className: 'bot-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'bot-card-title', text: 'Menunggu Konfirmasi' }),
          el('p', { className: 'bot-card-sub', text: 'Kedaluwarsa otomatis setelah 10 menit' })
        ),
        el('span', {
          className: `bot-pill-tag${count === 0 ? ' is-muted' : ''}`,
          text: `${count} antrean`,
        })
      ),
      count > 0
        ? listEl
        : el(
            'div',
            { className: 'empty-state', style: { flex: '1', padding: '24px 12px' } },
            el('span', { className: 'empty-state-chip' }, icon('check-circle', 20, '#1D7A62')),
            el('div', { className: 'empty-state-title', text: 'Tidak ada antrean' }),
            el('div', { className: 'empty-state-text', text: 'Semua konfirmasi dari bot sudah selesai diproses.' })
          )
    );

    return { card, pendingListEl: count > 0 ? listEl : null };
  }

  function renderAiCard() {
    const s = aiUsage?.summary || {};
    const totalTokens = Number(s.tokens_in || 0) + Number(s.tokens_out || 0);
    const modelName = aiSettings?.text_model || aiSettings?.model || '-';
    const rpmLimit = aiSettings?.rpm_limit ? `${aiSettings.rpm_limit} per menit` : '-';
    const zdrActive = Boolean(aiSettings?.zdr_confirmed);

    const meta = [
      ['Model teks', modelName],
      ['Panggilan hari ini', formatIntId(s.calls)],
      ['Token hari ini', formatIntId(totalTokens)],
      ['Latensi rata-rata', formatLatency(s.avg_latency_ms)],
      ['Error hari ini', formatIntId(s.errors)],
      ['Batas permintaan', rpmLimit],
    ];

    return el(
      'section',
      { className: 'bot-card', 'aria-label': 'Pemakaian AI' },
      el(
        'div',
        { className: 'bot-card-head' },
        el(
          'div',
          {},
          el('h2', { className: 'bot-card-title', text: 'Pemakaian AI' }),
          el('p', { className: 'bot-card-sub', text: 'Hari ini, via Groq' })
        ),
        el(
          'span',
          { className: `bot-pill-tag${zdrActive ? '' : ' is-muted'}` },
          icon('lock', 12, zdrActive ? '#13201C' : '#647470'),
          el('span', { text: zdrActive ? 'ZDR aktif' : 'ZDR belum dikonfirmasi' })
        )
      ),
      el(
        'div',
        { className: 'bot-meta-grid', style: { marginBottom: '20px' } },
        ...meta.map(([label, val]) =>
          el(
            'div',
            {},
            el('div', { className: 'bot-meta-label', text: label }),
            el('div', { className: 'bot-meta-val', text: val })
          )
        )
      ),
      el(
        'a',
        { href: '#/log?tab=ai', className: 'bot-ai-log-btn' },
        icon('arrow-ur', 16, '#13201C'),
        el('span', { text: 'Lihat log pemakaian' })
      )
    );
  }

  function renderHealthCards() {
    const sys = botStatus?.system || {};
    const rssMb = Number(sys.rssMb || 0);
    const limitMb = Number(sys.limitMb || 450);
    const memPct = limitMb > 0 ? Math.min(100, Math.round((rssMb / limitMb) * 100)) : 0;
    const memCls = memPct >= 85 ? 'is-bad' : memPct >= 70 ? 'is-warn' : '';

    const dbOk = sys.dbOk !== undefined ? sys.dbOk : Boolean(health?.db);
    const dbConns = Number(sys.dbConnections || 0);
    const dbSub = dbOk ? (dbConns > 0 ? `${dbConns} koneksi aktif` : 'siap melayani query') : 'periksa koneksi PostgreSQL';

    const lastBackup = sys.lastBackup;
    const backupVal = lastBackup?.at ? formatBackupTime(lastBackup.at) : '-';
    const backupSub = lastBackup ? `berhasil, ${lastBackup.sizeMb} MB` : 'belum ada file backup';

    const storage = sys.storage;
    const storageVal = storage ? `${String(storage.usedGb).replace('.', ',')} GB` : '-';
    const storageSub = storage ? `dari ${String(storage.totalGb).replace('.', ',')} GB` : 'data disk tidak tersedia';
    const storagePct =
      storage && storage.totalGb > 0 ? Math.min(100, Math.max(2, Math.round((storage.usedGb / storage.totalGb) * 100))) : 0;

    return el(
      'section',
      { className: 'bot-health-grid', 'aria-label': 'Kesehatan sistem' },
      el(
        'div',
        { className: 'bot-health-card' },
        el('div', { className: 'bot-health-label', text: 'Memori proses' }),
        el('div', { className: 'bot-health-value', text: rssMb > 0 ? `${rssMb} MB` : '-' }),
        el('div', { className: 'bot-health-sub', text: `dari batas ${limitMb} MB` }),
        el(
          'div',
          { className: 'bot-health-track' },
          el('div', { className: `bot-health-fill ${memCls}`.trim(), style: { width: `${memPct}%` } })
        )
      ),
      el(
        'div',
        { className: 'bot-health-card' },
        el('div', { className: 'bot-health-label', text: 'Database' }),
        el('div', { className: 'bot-health-value', text: dbOk ? 'Terhubung' : 'Terputus' }),
        el('div', { className: 'bot-health-sub', text: dbSub })
      ),
      el(
        'div',
        { className: 'bot-health-card' },
        el('div', { className: 'bot-health-label', text: 'Backup terakhir' }),
        el('div', { className: 'bot-health-value', text: backupVal }),
        el('div', { className: 'bot-health-sub', text: backupSub })
      ),
      el(
        'div',
        { className: 'bot-health-card' },
        el('div', { className: 'bot-health-label', text: 'Penyimpanan data' }),
        el('div', { className: 'bot-health-value', text: storageVal }),
        el('div', { className: 'bot-health-sub', text: storageSub }),
        el(
          'div',
          { className: 'bot-health-track' },
          el('div', { className: 'bot-health-fill', style: { width: `${storagePct}%` } })
        )
      )
    );
  }

  function renderView() {
    if (aborted) return;
    disablePendingAnim();

    if (loadError) {
      container.replaceChildren(
        renderHeader(),
        el(
          'div',
          { className: 'card empty-state', style: { padding: '48px 24px' } },
          el('span', { className: 'empty-state-chip' }, icon('info', 20, '#F26444')),
          el('div', { className: 'empty-state-title', text: 'Gagal memuat Status Bot' }),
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

    const { card: pendingCard, pendingListEl } = renderPendingCard();

    container.replaceChildren(
      renderHeader(),
      el('div', { className: 'bot-pair-grid' }, renderConnectionCard(), renderQrCard()),
      el('div', { className: 'bot-pair-grid' }, pendingCard, renderAiCard()),
      renderHealthCards()
    );

    if (pendingListEl) {
      animateList(pendingListEl).then((ctl) => {
        if (aborted) {
          ctl?.disable();
          return;
        }
        pendingAnimCtl = ctl;
      });
    }
  }

  async function refresh() {
    try {
      const ok = await fetchAll();
      if (ok) renderView();
    } catch (err) {
      if (!aborted && err?.name !== 'AbortError') {
        loadError = err.message || 'Gagal memuat Status Bot.';
        renderView();
      }
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(() => {
      if (!document.hidden && !aborted) {
        refresh();
      }
    }, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function onVisibilityChange() {
    if (document.hidden) {
      stopPolling();
    } else if (!aborted) {
      refresh();
      startPolling();
    }
  }

  container.replaceChildren(buildSkeletonView());
  await refresh();
  document.addEventListener('visibilitychange', onVisibilityChange);
  startPolling();

  return () => {
    aborted = true;
    stopPolling();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    activeAbort?.abort();
    activeAbort = null;
    disablePendingAnim();
  };
}
