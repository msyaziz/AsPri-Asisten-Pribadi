/**
 * REST API Routes — Target Tabungan (Checkpoint 6D).
 * Base: /api/goals (semua dilindungi requireAuth dari server.js)
 */

import { Router } from 'express';
import { z } from 'zod';
import {
  addGoal,
  listGoals,
  getGoalById,
  updateGoal,
  deleteGoal,
  contributeGoal,
  getGoalProgress,
  listGoalContributions,
} from '../../services/goals.js';

const router = Router();

const contributionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

/** GET /api/goals/contributions — riwayat setoran target tabungan */
router.get('/contributions', async (req, res) => {
  const parsed = contributionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Parameter limit tidak valid.',
      },
    });
  }

  try {
    const data = await listGoalContributions({ limit: parsed.data.limit });
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'LIST_GOAL_CONTRIBUTIONS_FAILED', message: err.message },
    });
  }
});

/** GET /api/goals — daftar goals dengan progress */
router.get('/', async (req, res) => {
  try {
    const { status } = req.query;
    const goals = await listGoals({ status: status || 'active' });
    res.json({ ok: true, data: goals.map(serializeGoal) });
  } catch (err) {
    res.status(500).json({ ok: false, error: { message: err.message } });
  }
});

/** POST /api/goals — buat goal baru */
router.post('/', async (req, res) => {
  try {
    const { name, target_amount, deadline } = req.body;
    if (!name) return res.status(400).json({ ok: false, error: { message: 'name wajib diisi' } });
    if (!target_amount) return res.status(400).json({ ok: false, error: { message: 'target_amount wajib diisi' } });
    const goal = await addGoal({ name, targetAmount: target_amount, deadline });
    res.status(201).json({ ok: true, data: serializeGoal(goal) });
  } catch (err) {
    res.status(400).json({ ok: false, error: { message: err.message } });
  }
});

/** GET /api/goals/:id — detail goal + progress */
router.get('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const goal = await getGoalById(id);
    if (!goal) return res.status(404).json({ ok: false, error: { message: 'Goal tidak ditemukan' } });
    const progress = await getGoalProgress(id);
    res.json({
      ok: true,
      data: {
        ...serializeGoal(goal),
        progress_amount: Number(progress.progressAmount),
        progress_percent: progress.progressPercent,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: { message: err.message } });
  }
});

/** PATCH /api/goals/:id — update goal */
router.patch('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const updated = await updateGoal(id, req.body);
    res.json({ ok: true, data: serializeGoal(updated) });
  } catch (err) {
    res.status(400).json({ ok: false, error: { message: err.message } });
  }
});

/** DELETE /api/goals/:id — soft delete */
router.delete('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    await deleteGoal(id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: { message: err.message } });
  }
});

/** POST /api/goals/:id/contribute — kontribusi ke goal */
router.post('/:id/contribute', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { amount, pocket_id, category_id, note } = req.body;
    if (!amount || Number(amount) <= 0) {
      return res.status(400).json({ ok: false, error: { message: 'amount wajib diisi dan > 0' } });
    }
    const result = await contributeGoal({
      goalId: id,
      amount,
      pocketId: pocket_id || null,
      categoryId: category_id || null,
      note,
      source: 'dashboard',
    });
    res.status(201).json({
      ok: true,
      data: {
        transaction: result.tx,
        progress_amount: Number(result.progress.progressAmount),
        progress_percent: result.progress.progressPercent,
      },
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: { message: err.message } });
  }
});

/** Serialisasi BigInt agar aman dikirim JSON */
function serializeGoal(goal) {
  return {
    ...goal,
    target_amount: Number(goal.target_amount),
    progress_amount: goal.progress_amount !== undefined ? Number(goal.progress_amount) : undefined,
  };
}

export default router;
