import { Router } from 'express';
import { z } from 'zod';
import {
  getDebts,
  getDebtById,
  addDebt,
  updateDebt,
  deleteDebt,
  payDebt,
} from '../../services/debts.js';

const router = Router();

// GET /api/debts - Daftar hutang & piutang
router.get('/', async (req, res) => {
  try {
    const filter = {
      direction: req.query.direction,
      status: req.query.status || 'all',
      person: req.query.person,
      q: req.query.q,
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 50,
    };
    const data = await getDebts(filter);
    res.json({ ok: true, data });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'LIST_DEBTS_FAILED', message: err.message },
    });
  }
});

const createDebtSchema = z.object({
  person: z.string().min(1, 'Nama pihak (person) wajib diisi'),
  direction: z.enum(['hutang', 'piutang'], {
    errorMap: () => ({ message: "Direction harus 'hutang' atau 'piutang'" }),
  }),
  amount: z.number().positive('Nominal harus lebih besar dari 0'),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Format dueDate harus YYYY-MM-DD')
    .nullable()
    .optional(),
  affectBalance: z.boolean().optional().default(false),
  pocketId: z.number().nullable().optional(),
  note: z.string().nullable().optional(),
});

// POST /api/debts - Buat hutang/piutang baru
router.post('/', async (req, res) => {
  const parsed = createDebtSchema.safeParse(req.body);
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
    const debt = await addDebt(parsed.data);
    res.json({ ok: true, data: debt });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'CREATE_DEBT_FAILED', message: err.message },
    });
  }
});

// GET /api/debts/:id - Ambil detail hutang/piutang
router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  try {
    const debt = await getDebtById(id);
    res.json({ ok: true, data: debt });
  } catch (err) {
    res.status(404).json({
      ok: false,
      error: { code: 'DEBT_NOT_FOUND', message: err.message },
    });
  }
});

const updateDebtSchema = z.object({
  person: z.string().min(1).optional(),
  amount: z.number().positive().optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  note: z.string().nullable().optional(),
  status: z.enum(['open', 'paid']).optional(),
});

// PATCH /api/debts/:id - Ubah data hutang/piutang
router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  const parsed = updateDebtSchema.safeParse(req.body);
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
    const debt = await updateDebt(id, parsed.data);
    res.json({ ok: true, data: debt });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'UPDATE_DEBT_FAILED', message: err.message },
    });
  }
});

// DELETE /api/debts/:id - Hapus (soft delete) hutang/piutang
router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  try {
    await deleteDebt(id);
    res.json({ ok: true, data: { deleted: true, id } });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'DELETE_DEBT_FAILED', message: err.message },
    });
  }
});

const payDebtSchema = z.object({
  amount: z.number().positive('Nominal pembayaran harus lebih besar dari 0'),
  affectBalance: z.boolean().optional().default(false),
  pocketId: z.number().nullable().optional(),
});

// POST /api/debts/:id/pay - Catat pembayaran hutang/piutang
router.post('/:id/pay', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  const parsed = payDebtSchema.safeParse(req.body);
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
    const result = await payDebt({
      id,
      amount: parsed.data.amount,
      affectBalance: parsed.data.affectBalance,
      pocketId: parsed.data.pocketId,
    });
    res.json({ ok: true, data: result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'PAY_DEBT_FAILED', message: err.message },
    });
  }
});

export default router;
