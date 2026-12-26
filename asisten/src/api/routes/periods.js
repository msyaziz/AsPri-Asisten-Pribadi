import { Router } from 'express';
import { z } from 'zod';
import { listPeriods, getPeriodById, getPreviousAllocations } from '../../services/periods.js';
import { closePeriod, recomputePeriod } from '../../services/rollover.js';
import { setMonthlyIncome } from '../../services/transactions.js';
import { setAllocations } from '../../services/pockets.js';

const router = Router();

// GET /api/periods
router.get('/', async (req, res) => {
  try {
    const periods = await listPeriods();
    res.json({ ok: true, data: periods });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'INTERNAL_SERVER_ERROR', message: err.message },
    });
  }
});

// POST /api/periods/:id/close
router.post('/:id/close', async (req, res) => {
  const periodId = parseInt(req.params.id, 10);
  if (isNaN(periodId)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID periode tidak valid.' },
    });
  }

  try {
    const result = await closePeriod(periodId);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'CLOSE_PERIOD_FAILED', message: err.message },
    });
  }
});

// POST /api/periods/:id/recompute
router.post('/:id/recompute', async (req, res) => {
  const periodId = parseInt(req.params.id, 10);
  if (isNaN(periodId)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID periode tidak valid.' },
    });
  }

  try {
    const result = await recomputePeriod(periodId);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'RECOMPUTE_FAILED', message: err.message },
    });
  }
});

const monthlyIncomeSchema = z.object({
  amount: z.coerce.number().positive('Nominal uang bulanan harus lebih besar dari 0.'),
  mode: z.enum(['tambah', 'ganti']).optional(),
  dry_run: z.boolean().optional().default(false),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format tanggal YYYY-MM-DD').optional(),
});

// PUT /api/periods/:id/monthly-income (diperluas F10: mode, dry_run, MODE_REQUIRED)
router.put('/:id/monthly-income', async (req, res) => {
  const periodId = parseInt(req.params.id, 10);
  if (isNaN(periodId) || periodId <= 0) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID periode tidak valid.' },
    });
  }

  const parsed = monthlyIncomeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Input tidak valid',
      },
    });
  }

  try {
    const result = await setMonthlyIncome({
      periodId,
      amount: parsed.data.amount,
      mode: parsed.data.mode,
      dryRun: parsed.data.dry_run,
      requireExplicitMode: true,
      txDate: parsed.data.date,
      source: 'dashboard',
    });

    if (result.dry_run) {
      return res.json({ ok: true, data: result });
    }

    return res.json({
      ok: true,
      data: {
        dry_run: false,
        monthly_income_after: result.monthly_income_after,
        allocations: result.allocations.map((a) => ({
          pocket_id: a.pocket_id,
          name: a.name,
          alloc_amount: a.alloc_amount,
        })),
        main_balance_after: result.main_balance_after,
        needs_mode: result.needs_mode,
        transaction_id: Number(result.transaction.id),
      },
    });
  } catch (err) {
    if (err.code === 'VALIDATION_ERROR') {
      return res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: err.message } });
    }
    if (err.code === 'NOT_FOUND') {
      return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: err.message } });
    }
    if (err.code === 'MODE_REQUIRED') {
      return res.status(409).json({ ok: false, error: { code: 'MODE_REQUIRED', message: err.message } });
    }
    return res.status(400).json({
      ok: false,
      error: { code: 'SET_INCOME_FAILED', message: err.message },
    });
  }
});

const allocationsSchema = z.object({
  allocations: z.array(
    z.object({
      pocketId: z.coerce.number(),
      percent: z.coerce.number().min(0).max(100),
    })
  ),
});

// PUT /api/periods/:id/allocations
router.put('/:id/allocations', async (req, res) => {
  const periodId = parseInt(req.params.id, 10);
  if (isNaN(periodId)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID periode tidak valid.' },
    });
  }

  const parsed = allocationsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Input tidak valid',
      },
    });
  }

  try {
    const items = parsed.data.allocations.map((a) => ({
      pocketId: a.pocketId,
      percent: a.percent,
    }));
    const result = await setAllocations(periodId, items);
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'SET_ALLOCATIONS_FAILED', message: err.message },
    });
  }
});

const periodIdParamSchema = z.object({
  id: z
    .string()
    .regex(/^\d+$/, 'ID periode harus berupa bilangan bulat positif.')
    .transform((v) => Number(v))
    .refine((n) => Number.isInteger(n) && n > 0, 'ID periode harus lebih besar dari 0.'),
});

// GET /api/periods/:id/allocations/previous
router.get('/:id/allocations/previous', async (req, res) => {
  const parsed = periodIdParamSchema.safeParse(req.params);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'ID periode tidak valid.',
      },
    });
  }

  try {
    const data = await getPreviousAllocations(parsed.data.id);
    return res.json({ ok: true, data });
  } catch (err) {
    if (err.code === 'NOT_FOUND' || err.code === 'NO_PREVIOUS_PERIOD') {
      return res.status(404).json({
        ok: false,
        error: {
          code: err.code,
          message: err.message,
        },
      });
    }
    return res.status(500).json({
      ok: false,
      error: { code: 'INTERNAL_SERVER_ERROR', message: err.message },
    });
  }
});

export default router;

