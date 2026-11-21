import { Router } from 'express';
import { z } from 'zod';
import {
  listBills,
  getBillById,
  addBill,
  updateBill,
  deleteBill,
} from '../../services/bills.js';

const router = Router();

// GET /api/bills - Daftar tagihan berulang
router.get('/', async (req, res) => {
  try {
    const filter = {
      isActive: req.query.is_active !== undefined ? req.query.is_active : req.query.isActive,
      q: req.query.q,
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 50,
    };
    const data = await listBills(filter);
    res.json({ ok: true, data });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'LIST_BILLS_FAILED', message: err.message },
    });
  }
});

const createBillSchema = z.object({
  name: z.string().min(1, 'Nama tagihan wajib diisi'),
  amount: z.number().positive('Nominal harus lebih besar dari 0'),
  dayOfMonth: z.number().int().min(1).max(31, 'Tanggal tagihan antara 1-31'),
  categoryId: z.number().nullable().optional(),
  pocketId: z.number().nullable().optional(),
  remindDaysBefore: z.number().int().min(0).max(30).optional().default(3),
  autoPost: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
});

// POST /api/bills - Tambah tagihan baru
router.post('/', async (req, res) => {
  const parsed = createBillSchema.safeParse(req.body);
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
    const bill = await addBill(parsed.data);
    res.json({ ok: true, data: bill });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'CREATE_BILL_FAILED', message: err.message },
    });
  }
});

// GET /api/bills/:id - Detail tagihan
router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  try {
    const bill = await getBillById(id);
    res.json({ ok: true, data: bill });
  } catch (err) {
    res.status(404).json({
      ok: false,
      error: { code: 'BILL_NOT_FOUND', message: err.message },
    });
  }
});

const updateBillSchema = z.object({
  name: z.string().min(1).optional(),
  amount: z.number().positive().optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  categoryId: z.number().nullable().optional(),
  pocketId: z.number().nullable().optional(),
  remindDaysBefore: z.number().int().min(0).max(30).optional(),
  autoPost: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

// PATCH /api/bills/:id - Ubah data tagihan
router.patch('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  const parsed = updateBillSchema.safeParse(req.body);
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
    const bill = await updateBill(id, parsed.data);
    res.json({ ok: true, data: bill });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'UPDATE_BILL_FAILED', message: err.message },
    });
  }
});

// DELETE /api/bills/:id - Hapus (soft delete) tagihan
router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_ID', message: 'ID harus berupa angka' },
    });
  }

  try {
    await deleteBill(id);
    res.json({ ok: true, data: { deleted: true, id } });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: { code: 'DELETE_BILL_FAILED', message: err.message },
    });
  }
});

export default router;
