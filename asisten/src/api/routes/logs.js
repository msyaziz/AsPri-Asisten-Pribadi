import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import {
  expirePendingActions,
  confirm as confirmPendingAction,
  reject as rejectPendingAction,
} from '../../services/pendingActions.js';
import { getUsage } from '../../services/aiUsage.js';
import { listActionLogs, undoLogEntry } from '../../services/undo.js';

export const actionLogRouter = Router();
export const aiUsageRouter = Router();
export const pendingRouter = Router();

const actionLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  cursor: z.coerce.number().int().positive().optional(),
  entity: z.string().min(1).optional(),
});

// GET /api/action-log (F2: diperluas dengan can_undo, undo_label, keyset cursor pagination)
actionLogRouter.get('/', async (req, res) => {
  const parsed = actionLogQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Parameter log tidak valid.',
      },
    });
  }

  try {
    const { rows, nextCursor, limit } = await listActionLogs(parsed.data);
    return res.json({
      ok: true,
      data: rows,
      meta: { next_cursor: nextCursor, limit },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'GET_ACTION_LOG_FAILED', message: err.message },
    });
  }
});

// POST /api/action-log/:id/undo (F2)
actionLogRouter.post('/:id/undo', async (req, res) => {
  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID log aksi tidak valid.' },
    });
  }

  try {
    const result = await undoLogEntry(logId);
    return res.json({
      ok: true,
      data: {
        undone_id: result.undone_id,
        new_log_id: result.new_log_id,
        entity: result.entity,
        entity_id: result.entity_id,
        effect: result.effect,
      },
    });
  } catch (err) {
    if (err.code === 'VALIDATION_ERROR') {
      return res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: err.message } });
    }
    if (err.code === 'NOT_FOUND') {
      return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: err.message } });
    }
    if (
      err.code === 'ALREADY_UNDONE' ||
      err.code === 'NOT_LATEST_ACTION' ||
      err.code === 'PERIOD_CLOSED'
    ) {
      return res.status(409).json({ ok: false, error: { code: err.code, message: err.message } });
    }
    if (err.code === 'UNSUPPORTED_ENTITY' || err.code === 'UNSUPPORTED_TYPE') {
      return res.status(422).json({ ok: false, error: { code: err.code, message: err.message } });
    }
    return res.status(500).json({
      ok: false,
      error: { code: 'UNDO_ACTION_LOG_FAILED', message: err.message },
    });
  }
});

const aiUsageQuerySchema = z.object({
  days: z.coerce
    .number()
    .int('Parameter days harus berupa bilangan bulat.')
    .min(1, 'Parameter days minimal 1.')
    .max(30, 'Parameter days maksimal 30.')
    .optional()
    .default(7),
});

// GET /api/ai-usage?days=7
aiUsageRouter.get('/', async (req, res) => {
  const parsed = aiUsageQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Parameter days tidak valid.',
      },
    });
  }

  try {
    const data = await getUsage(parsed.data.days);
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'GET_AI_USAGE_FAILED', message: err.message },
    });
  }
});

// GET /api/pending
pendingRouter.get('/', async (req, res) => {
  try {
    await expirePendingActions();
    const result = await pool.query(
      `SELECT id, type, payload, wa_message_id, bot_reply_id, status, expires_at, created_at
       FROM pending_actions
       WHERE status = 'waiting' AND expires_at > now()
       ORDER BY created_at DESC`
    );
    res.json({ ok: true, data: result.rows });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'GET_PENDING_FAILED', message: err.message },
    });
  }
});

const pendingConfirmBodySchema = z
  .object({
    choice: z.union([z.coerce.number().int().positive(), z.string().min(1)]).optional(),
  })
  .optional()
  .default({});

function handlePendingError(res, err, fallbackCode) {
  if (err.code === 'VALIDATION_ERROR') {
    return res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: err.message } });
  }
  if (err.code === 'NOT_FOUND') {
    return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: err.message } });
  }
  if (err.code === 'PENDING_NOT_WAITING' || err.code === 'PENDING_EXPIRED') {
    return res.status(409).json({ ok: false, error: { code: err.code, message: err.message } });
  }
  if (err.code === 'UNSUPPORTED_TYPE') {
    return res.status(422).json({ ok: false, error: { code: 'UNSUPPORTED_TYPE', message: err.message } });
  }
  return res.status(500).json({
    ok: false,
    error: { code: fallbackCode, message: err.message },
  });
}

// POST /api/pending/:id/confirm (F3)
pendingRouter.post('/:id/confirm', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID antrean tidak valid.' },
    });
  }

  const parsed = pendingConfirmBodySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Input konfirmasi tidak valid.',
      },
    });
  }

  try {
    const confirmed = await confirmPendingAction(id, parsed.data, { source: 'dashboard' });
    return res.json({
      ok: true,
      data: {
        id: confirmed.id,
        type: confirmed.type,
        status: confirmed.status,
        result: confirmed.result,
      },
    });
  } catch (err) {
    return handlePendingError(res, err, 'CONFIRM_PENDING_FAILED');
  }
});

// POST /api/pending/:id/reject (F3)
pendingRouter.post('/:id/reject', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID antrean tidak valid.' },
    });
  }

  try {
    const rejected = await rejectPendingAction(id, { source: 'dashboard' });
    return res.json({
      ok: true,
      data: {
        id: rejected.id,
        type: rejected.type,
        status: rejected.status,
        result: rejected.result,
      },
    });
  } catch (err) {
    return handlePendingError(res, err, 'REJECT_PENDING_FAILED');
  }
});
