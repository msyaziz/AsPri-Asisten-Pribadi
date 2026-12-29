import { pool } from '../db/pool.js';
import { CONSTANTS } from '../config/constants.js';
import { logger } from '../utils/logger.js';

export async function getRecentHistory(limit = CONSTANTS.CHAT_HISTORY_CONTEXT_LIMIT) {
  try {
    const { rows } = await pool.query(
      'SELECT role, content FROM chat_history ORDER BY id DESC LIMIT $1',
      [limit]
    );

    return rows.reverse();
  } catch (err) {
    logger.error({ err: err.message }, 'Gagal mengambil chat_history');
    return [];
  }
}

export async function addChatMessage(role, content) {
  try {
    await pool.query('INSERT INTO chat_history (role, content) VALUES ($1, $2)', [role, content]);

    await pool.query(
      `DELETE FROM chat_history
       WHERE id NOT IN (
         SELECT id FROM chat_history ORDER BY id DESC LIMIT $1
       )`,
      [CONSTANTS.CHAT_HISTORY_RETENTION_LIMIT]
    );
  } catch (err) {
    logger.error({ err: err.message }, 'Gagal menyimpan chat_history');
  }
}

export async function clearHistory() {
  await pool.query('DELETE FROM chat_history');
}
