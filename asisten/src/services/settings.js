/**
 * Service Pengaturan Sistem (Mode Pairing F5c & Konfigurasi AI F5b).
 * Memakai cache TTL pendek (15 detik) yang otomatis di-invalidate saat update.
 */

import { pool } from '../db/pool.js';
import env from '../config/env.js';
import { CONSTANTS } from '../config/constants.js';
import { formatWib } from '../utils/time.js';

const CACHE_TTL_MS = 15_000;

let pairingCache = { value: null, expiresAt: 0 };
let aiRpmCache = { value: null, expiresAt: 0 };

export function invalidateSettingsCaches() {
  pairingCache = { value: null, expiresAt: 0 };
  aiRpmCache = { value: null, expiresAt: 0 };
}

function parseJsonSetting(raw, fallback = null) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Mengecek apakah mode pairing aktif (baik dari .env PAIRING_MODE maupun pairing_until di DB).
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ active: boolean, source: 'env'|'db', until: string|null }>}
 */
export async function getPairingState(client = pool) {
  if (env.PAIRING_MODE) {
    return { active: true, source: 'env', until: null };
  }

  const now = Date.now();
  if (client === pool && pairingCache.value && now < pairingCache.expiresAt) {
    return pairingCache.value;
  }

  const res = await client.query(`SELECT value FROM settings WHERE key = 'pairing_until'`);
  const rawVal = res.rows[0]?.value;
  const parsed = parseJsonSetting(rawVal, null);

  let active = false;
  let untilWib = null;
  if (parsed) {
    const untilDate = new Date(parsed);
    if (!Number.isNaN(untilDate.getTime()) && untilDate.getTime() > now) {
      active = true;
      untilWib = formatWib(untilDate, "yyyy-MM-dd'T'HH:mm:ssZZ");
    }
  }

  const state = { active, source: 'db', until: untilWib };
  if (client === pool) {
    pairingCache = { value: state, expiresAt: now + CACHE_TTL_MS };
  }
  return state;
}

export async function isPairingActive(client = pool) {
  const st = await getPairingState(client);
  return st.active;
}

/**
 * Mencatat JID yang masuk saat pairing aktif ke bot_events (maks 1x per jam per JID, tanpa isi pesan).
 */
export async function recordPairingJid(jid, client = pool) {
  if (!jid) return false;
  const recentRes = await client.query(
    `SELECT id FROM bot_events
     WHERE type = 'pairing_jid'
       AND detail = $1
       AND created_at > now() - interval '1 hour'
     LIMIT 1`,
    [jid]
  );
  if (recentRes.rows.length > 0) {
    return false;
  }

  await client.query(
    `INSERT INTO bot_events (type, detail) VALUES ('pairing_jid', $1)`,
    [jid]
  );
  return true;
}

/**
 * Mengambil status mode pairing lengkap + maks 5 JID terbaru (F5c).
 */
export async function getPairingSettings(client = pool) {
  const state = await getPairingState(client);
  const jidRes = await client.query(
    `SELECT detail AS jid, MAX(created_at) AS last_seen
     FROM bot_events
     WHERE type = 'pairing_jid' AND detail IS NOT NULL AND detail <> ''
     GROUP BY detail
     ORDER BY MAX(created_at) DESC
     LIMIT 5`
  );

  return {
    active: state.active,
    source: state.source,
    until: state.until,
    jids: jidRes.rows.map((r) => ({
      jid: r.jid,
      last_seen: formatWib(r.last_seen, "yyyy-MM-dd'T'HH:mm:ssZZ"),
    })),
  };
}

/**
 * Mengaktifkan / mematikan mode pairing dari dashboard dengan batas waktu otomatis [P6].
 */
export async function updatePairingSettings({ enabled, minutes = 10 }, client = pool) {
  let untilIso = null;
  if (enabled) {
    const mins = Math.max(1, Math.min(Number(minutes) || 10, 30));
    untilIso = new Date(Date.now() + mins * 60_000).toISOString();
  }

  await client.query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('pairing_until', $1::jsonb, now())
     ON CONFLICT (key) DO UPDATE
     SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(untilIso)]
  );

  invalidateSettingsCaches();
  return getPairingSettings(client);
}

/**
 * Mengambil batas RPM Groq aktual dari DB settings (cache 15 detik) dengan fallback .env (F5b).
 */
export async function getAiRpmLimit(client = pool) {
  const now = Date.now();
  if (client === pool && aiRpmCache.value !== null && now < aiRpmCache.expiresAt) {
    return aiRpmCache.value;
  }

  let rpm = env.GROQ_RPM_LIMIT || CONSTANTS.GROQ_DEFAULT_RPM_LIMIT;
  try {
    const res = await client.query(`SELECT value FROM settings WHERE key = 'groq_rpm_limit'`);
    if (res.rows.length > 0) {
      const parsed = Number(parseJsonSetting(res.rows[0].value, rpm));
      if (!Number.isNaN(parsed) && parsed >= 1) {
        rpm = parsed;
      }
    }
  } catch {}

  if (client === pool) {
    aiRpmCache = { value: rpm, expiresAt: now + CACHE_TTL_MS };
  }
  return rpm;
}

/**
 * Mengambil konfigurasi AI & Privasi sebenarnya (F5b) [P4][P5].
 */
export async function getAiSettings(client = pool) {
  const res = await client.query(
    `SELECT key, value FROM settings WHERE key IN ('groq_rpm_limit', 'groq_zdr_confirmed')`
  );
  const map = Object.fromEntries(res.rows.map((r) => [r.key, parseJsonSetting(r.value)]));

  const rpmLimit =
    map.groq_rpm_limit !== undefined && !Number.isNaN(Number(map.groq_rpm_limit))
      ? Number(map.groq_rpm_limit)
      : env.GROQ_RPM_LIMIT || CONSTANTS.GROQ_DEFAULT_RPM_LIMIT;

  const zdrConfirmed = Boolean(map.groq_zdr_confirmed);

  return {
    text_model: env.GROQ_TEXT_MODEL || '',
    vision_model: env.GROQ_VISION_MODEL || env.GROQ_TEXT_MODEL || '',
    model_source: 'env',
    rpm_limit: rpmLimit,
    sensitive_filter: true,
    zdr_confirmed: zdrConfirmed,
  };
}

/**
 * Memperbarui pengaturan AI yang diizinkan (hanya `rpm_limit` dan `zdr_confirmed`).
 */
export async function updateAiSettings(input = {}, client = pool) {
  if (input.rpm_limit !== undefined) {
    await client.query(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('groq_rpm_limit', $1::jsonb, now())
       ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(Number(input.rpm_limit))]
    );
  }

  if (input.zdr_confirmed !== undefined) {
    await client.query(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('groq_zdr_confirmed', $1::jsonb, now())
       ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(Boolean(input.zdr_confirmed))]
    );
  }

  invalidateSettingsCaches();
  return getAiSettings(client);
}
