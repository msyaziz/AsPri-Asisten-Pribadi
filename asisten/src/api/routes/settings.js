import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import {
  getPairingSettings,
  updatePairingSettings,
  getAiSettings,
  updateAiSettings,
} from '../../services/settings.js';

const router = Router();

const pairingPutSchema = z
  .object({
    enabled: z.boolean({ required_error: 'Field enabled (boolean) wajib diisi.' }),
    minutes: z.coerce
      .number()
      .int('Durasi minutes harus bilangan bulat.')
      .min(1, 'Durasi minimal 1 menit.')
      .max(30, 'Durasi maksimal 30 menit.')
      .optional()
      .default(10),
  })
  .strict();

// GET /api/settings/pairing (F5c)
router.get('/pairing', async (req, res) => {
  try {
    const data = await getPairingSettings();
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'GET_PAIRING_FAILED', message: err.message },
    });
  }
});

// PUT /api/settings/pairing (F5c)
router.put('/pairing', async (req, res) => {
  const parsed = pairingPutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Payload mode pairing tidak valid.',
      },
    });
  }

  try {
    const data = await updatePairingSettings(parsed.data);
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'UPDATE_PAIRING_FAILED', message: err.message },
    });
  }
});

const aiSettingsPutSchema = z
  .object({
    rpm_limit: z.coerce
      .number()
      .int('rpm_limit harus bilangan bulat.')
      .min(5, 'rpm_limit minimal 5.')
      .max(60, 'rpm_limit maksimal 60.')
      .optional(),
    zdr_confirmed: z.boolean().optional(),
  })
  .strict();

// GET /api/settings/ai (F5b)
router.get('/ai', async (req, res) => {
  try {
    const data = await getAiSettings();
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'GET_AI_SETTINGS_FAILED', message: err.message },
    });
  }
});

// PUT /api/settings/ai (F5b)
router.put('/ai', async (req, res) => {
  const parsed = aiSettingsPutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Pengaturan AI tidak valid atau field terkunci.',
      },
    });
  }

  if (parsed.data.rpm_limit === undefined && parsed.data.zdr_confirmed === undefined) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'Minimal satu field pengaturan AI harus diisi.' },
    });
  }

  try {
    const data = await updateAiSettings(parsed.data);
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'UPDATE_AI_SETTINGS_FAILED', message: err.message },
    });
  }
});

// GET /api/settings
router.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT key, value, updated_at FROM settings ORDER BY key ASC');
    const settingsMap = {};
    for (const row of result.rows) {
      settingsMap[row.key] = row.value;
    }
    res.json({
      ok: true,
      data: {
        settings: settingsMap,
        raw: result.rows,
      },
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'GET_SETTINGS_FAILED', message: err.message },
    });
  }
});

const updateSettingsSchema = z.record(z.any());

// PUT /api/settings
router.put('/', async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'Payload pengaturan tidak valid atau kosong.' },
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, val] of Object.entries(parsed.data)) {
      await client.query(
        `INSERT INTO settings (key, value, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value, updated_at = now()`,
        [key, JSON.stringify(val)]
      );
    }
    await client.query('COMMIT');

    const result = await client.query('SELECT key, value, updated_at FROM settings ORDER BY key ASC');
    const settingsMap = {};
    for (const row of result.rows) {
      settingsMap[row.key] = row.value;
    }
    res.json({ ok: true, data: settingsMap });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({
      ok: false,
      error: { code: 'UPDATE_SETTINGS_FAILED', message: err.message },
    });
  } finally {
    client.release();
  }
});

export default router;
