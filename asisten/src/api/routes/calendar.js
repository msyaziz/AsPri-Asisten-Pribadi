/**
 * Endpoint Kalender Gabungan (F7: mode Bulan, Minggu, Daftar).
 */

import { Router } from 'express';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { getCalendar } from '../../services/calendar.js';
import { CONSTANTS } from '../../config/constants.js';

const router = Router();

const calendarQuerySchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format parameter from harus YYYY-MM-DD.'),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format parameter to harus YYYY-MM-DD.'),
  })
  .superRefine((data, ctx) => {
    const dFrom = DateTime.fromISO(data.from, { zone: CONSTANTS.TIMEZONE });
    const dTo = DateTime.fromISO(data.to, { zone: CONSTANTS.TIMEZONE });
    if (!dFrom.isValid || !dTo.isValid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Tanggal from atau to tidak valid.',
      });
      return;
    }
    if (dTo < dFrom) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Tanggal to tidak boleh lebih awal dari tanggal from.',
      });
      return;
    }
    const diffDays = dTo.diff(dFrom, 'days').days;
    if (diffDays > 62) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Rentang kalender maksimal 62 hari.',
      });
    }
  });

// GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/', async (req, res) => {
  const parsed = calendarQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Parameter kalender tidak valid.',
      },
    });
  }

  try {
    const data = await getCalendar(parsed.data.from, parsed.data.to);
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'CALENDAR_FAILED', message: err.message },
    });
  }
});

export default router;
