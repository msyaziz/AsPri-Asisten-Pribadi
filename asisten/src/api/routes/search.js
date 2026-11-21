/**
 * Endpoint Pencarian Terpadu (Checkpoint 6F).
 * Full-text search untuk catatan dan agenda/tugas.
 * Sesuai 06-fase6-fitur-lanjutan.md §6F.
 */

import { Router } from 'express';
import { searchNotes } from '../../services/notes.js';
import { searchEvents } from '../../services/events.js';

const router = Router();

// GET /api/search?q=keyword
router.get('/', async (req, res) => {
  try {
    const q = req.query.q ? String(req.query.q).trim() : '';
    if (!q) {
      return res.json({
        ok: true,
        data: {
          query: '',
          notes: [],
          events: [],
          total: 0,
        },
      });
    }

    const [notes, events] = await Promise.all([
      searchNotes(q).catch(() => []),
      searchEvents(q).catch(() => []),
    ]);

    res.json({
      ok: true,
      data: {
        query: q,
        notes,
        events,
        total: notes.length + events.length,
      },
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'SEARCH_FAILED', message: err.message },
    });
  }
});

export default router;
