/**
 * Endpoint Notifikasi Aktif Top Bar (F9).
 */

import { Router } from 'express';
import { getNotifications } from '../../services/notifications.js';

const router = Router();

// GET /api/notifications (?count_only=1)
router.get('/', async (req, res) => {
  try {
    const countOnly = req.query.count_only === '1' || req.query.count_only === 'true';
    const data = await getNotifications({ countOnly });
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: { code: 'NOTIFICATIONS_FAILED', message: err.message },
    });
  }
});

export default router;
