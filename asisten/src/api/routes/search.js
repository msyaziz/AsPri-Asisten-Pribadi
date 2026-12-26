/**
 * Endpoint Pencarian Global (F9 & Checkpoint 6F).
 * Validasi Zod + escaping ILIKE + rate limit 30 req/menit.
 */

import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { searchGlobal } from '../../services/search.js';

const router = Router();

export const searchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Terlalu banyak pencarian dalam 1 menit (maksimal 30/menit).',
    },
  },
});

const searchQuerySchema = z.object({
  q: z
    .string({ required_error: 'Kata kunci pencarian (q) wajib diisi.' })
    .trim()
    .min(2, 'Kata kunci pencarian minimal 2 karakter.')
    .max(60, 'Kata kunci pencarian maksimal 60 karakter.'),
  limit: z.coerce
    .number()
    .int('Parameter limit harus bilangan bulat.')
    .min(1, 'Limit minimal 1.')
    .max(10, 'Limit maksimal 10 per jenis.')
    .optional()
    .default(5),
});

// GET /api/search?q=kopi&limit=5
router.get('/', searchLimiter, async (req, res) => {
  const parsed = searchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Parameter pencarian tidak valid.',
      },
    });
  }

  try {
    const data = await searchGlobal(parsed.data.q, parsed.data.limit);
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'SEARCH_FAILED', message: err.message },
    });
  }
});

export default router;
