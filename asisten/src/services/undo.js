/**
 * Service Undo Generik, Ralat & Audit Log (Fase 2 + F2).
 * Sesuai prd.md §8.8, §10 dan fitur.md §4.7.
 */

import { pool } from '../db/pool.js';
import { updateTransaction } from './transactions.js';
import { recomputePeriod } from './rollover.js';

function safeJson(obj) {
  if (obj === null || obj === undefined) return null;
  return JSON.stringify(obj, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

function createServiceError(code, statusCode, message) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * Peta konstanta entitas yang didukung untuk undo generik (F2).
 * Nama tabel dan daftar kolom allowlist tidak pernah diambil dari input pengguna.
 */
const ENTITY_CONFIG = {
  transaction: {
    table: 'transactions',
    hasPeriod: true,
    allowlist: ['type', 'amount', 'category_id', 'pocket_id', 'note', 'tx_date'],
  },
  transfer: {
    table: 'pocket_transfers',
    hasPeriod: true,
    allowlist: ['from_pocket_id', 'to_pocket_id', 'amount', 'note'],
  },
  event: {
    table: 'events',
    hasPeriod: false,
    allowlist: ['kind', 'title', 'description', 'starts_at', 'ends_at', 'all_day', 'status', 'recurrence'],
  },
  note: {
    table: 'notes',
    hasPeriod: false,
    allowlist: ['content', 'note_date', 'tags'],
  },
  debt: {
    table: 'debts',
    hasPeriod: false,
    allowlist: ['person', 'direction', 'amount', 'paid_amount', 'due_date', 'note', 'status'],
  },
};

const EFFECT_ACTION_MAP = {
  create: { newAction: 'delete', effect: 'soft_delete' },
  delete: { newAction: 'restore', effect: 'restore' },
  restore: { newAction: 'delete', effect: 'soft_delete' },
  update: { newAction: 'update', effect: 'revert_update' },
};

async function recalculateMonthlyAllocationsLocal(periodId, client) {
  const incomeRes = await client.query(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM transactions
     WHERE period_id = $1 AND is_monthly_income = TRUE AND deleted_at IS NULL`,
    [periodId]
  );
  const totalMonthlyIncome = BigInt(incomeRes.rows[0]?.total || 0);

  const ppRes = await client.query(
    'SELECT pocket_id, alloc_percent FROM period_pockets WHERE period_id = $1',
    [periodId]
  );

  for (const row of ppRes.rows) {
    const percent = parseFloat(row.alloc_percent) || 0;
    const allocAmount =
      percent > 0 && totalMonthlyIncome > 0n
        ? (BigInt(Math.floor(percent * 100)) * totalMonthlyIncome) / 10000n
        : 0n;

    await client.query(
      'UPDATE period_pockets SET alloc_amount = $1 WHERE period_id = $2 AND pocket_id = $3',
      [allocAmount.toString(), periodId, row.pocket_id]
    );
  }
}

/**
 * Mengambil daftar action_log dengan paginasi keyset dan flag can_undo / undo_label (F2).
 */
export async function listActionLogs({ limit = 50, cursor = null, entity = null } = {}, client = pool) {
  const numLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const conditions = [];
  const values = [];

  if (entity) {
    values.push(entity);
    conditions.push(`l.entity = $${values.length}`);
  }
  if (cursor) {
    values.push(cursor);
    conditions.push(`l.id < $${values.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  values.push(numLimit + 1);
  const limitIdx = values.length;

  const sql = `
    SELECT
      l.id,
      l.entity,
      l.entity_id,
      l.action,
      l.before_data,
      l.after_data,
      l.bot_reply_id,
      l.undone,
      l.undo_of,
      l.created_at,
      (
        NOT l.undone
        AND NOT EXISTS (
          SELECT 1 FROM action_log l2
          WHERE l2.entity = l.entity AND l2.entity_id = l.entity_id AND l2.id > l.id
        )
      ) AS can_undo,
      CASE
        WHEN l.action = 'delete' THEN 'Pulihkan'
        ELSE 'Batalkan'
      END AS undo_label
    FROM action_log l
    ${whereClause}
    ORDER BY l.id DESC
    LIMIT $${limitIdx}
  `;

  const res = await client.query(sql, values);
  const hasMore = res.rows.length > numLimit;
  const rows = hasMore ? res.rows.slice(0, numLimit) : res.rows;
  const nextCursor = hasMore && rows.length > 0 ? Number(rows[rows.length - 1].id) : null;

  return { rows, nextCursor, limit: numLimit };
}

/**
 * Mencari aksi terakhir yang masih bisa dibatalkan (undoable) dalam jendela waktu tertentu (default 24 jam).
 */
export async function getLastUndoableAction(opts = {}, client = pool) {
  const { windowHours = 24, botReplyId = null } = opts;

  if (botReplyId) {
    const res = await client.query(
      `SELECT l.* FROM action_log l
       WHERE l.bot_reply_id = $1
         AND l.undone = FALSE
         AND NOT EXISTS (
           SELECT 1 FROM action_log l2
           WHERE l2.entity = l.entity AND l2.entity_id = l.entity_id AND l2.id > l.id
         )
       ORDER BY l.id DESC
       LIMIT 1`,
      [botReplyId]
    );
    if (res.rows.length > 0) return res.rows[0];
  }

  const res = await client.query(
    `SELECT l.* FROM action_log l
     WHERE l.undone = FALSE
       AND l.action IN ('create', 'update', 'delete', 'restore')
       AND l.created_at > now() - ($1 || ' hours')::interval
       AND NOT EXISTS (
         SELECT 1 FROM action_log l2
         WHERE l2.entity = l.entity AND l2.entity_id = l.entity_id AND l2.id > l.id
       )
     ORDER BY l.id DESC
     LIMIT 1`,
    [windowHours]
  );
  return res.rows[0] || null;
}

/**
 * Membatalkan atau memulihkan entri log aksi secara generik & atomik dalam 1 transaksi DB (F2).
 * Dipakai bersama oleh Dashboard (`POST /api/action-log/:id/undo`) dan WhatsApp (`batal`).
 *
 * @param {number|bigint} logId
 * @param {object} [opts]
 * @param {import('pg').PoolClient} [opts.client]
 * @returns {Promise<{ undone_id: number, new_log_id: number, entity: string, entity_id: number, effect: string, undoneAction: string, detail: object }>}
 */
export async function undoLogEntry(logId, opts = {}) {
  const externalClient = opts.client;
  const manageTx = !externalClient || externalClient === pool;
  const client = manageTx ? await pool.connect() : externalClient;

  try {
    if (manageTx) {
      await client.query('BEGIN');
    }

    const logRes = await client.query('SELECT * FROM action_log WHERE id = $1 FOR UPDATE', [logId]);
    const logRow = logRes.rows[0];
    if (!logRow) {
      throw createServiceError('NOT_FOUND', 404, `Catatan aksi #${logId} tidak ditemukan.`);
    }
    if (logRow.undone) {
      throw createServiceError(
        'ALREADY_UNDONE',
        409,
        `Aksi #${logId} sudah pernah dibatalkan sebelumnya.`
      );
    }

    // Pastikan ini adalah aksi terakhir untuk pasangan (entity, entity_id) [P2]
    const newerRes = await client.query(
      `SELECT id FROM action_log
       WHERE entity = $1 AND entity_id = $2 AND id > $3
       LIMIT 1`,
      [logRow.entity, logRow.entity_id, logRow.id]
    );
    if (newerRes.rows.length > 0) {
      throw createServiceError(
        'NOT_LATEST_ACTION',
        409,
        'Ada perubahan yang lebih baru pada data yang sama sehingga aksi ini tidak dapat dibatalkan.'
      );
    }

    const entityConfig = ENTITY_CONFIG[logRow.entity];
    if (!entityConfig) {
      throw createServiceError(
        'UNSUPPORTED_ENTITY',
        422,
        `Entitas '${logRow.entity}' belum mendukung pembatalan otomatis.`
      );
    }

    const effectMeta = EFFECT_ACTION_MAP[logRow.action];
    if (!effectMeta) {
      throw createServiceError(
        'UNSUPPORTED_TYPE',
        422,
        `Tipe aksi '${logRow.action}' belum didukung untuk pembatalan.`
      );
    }

    const entityId = logRow.entity_id;
    const tableName = entityConfig.table;

    // Ambil snapshot sebelum diubah untuk dicatat di baris log baru
    const curEntityRes = await client.query(`SELECT * FROM ${tableName} WHERE id = $1 FOR UPDATE`, [
      entityId,
    ]);
    const currentEntityRow = curEntityRes.rows[0];
    if (!currentEntityRow) {
      throw createServiceError('NOT_FOUND', 404, `Data ${logRow.entity} #${entityId} tidak ditemukan.`);
    }

    let detail = null;

    if (effectMeta.effect === 'soft_delete') {
      const delRes = await client.query(
        `UPDATE ${tableName} SET deleted_at = now() WHERE id = $1 RETURNING *`,
        [entityId]
      );
      detail = delRes.rows[0];

      if (logRow.entity === 'event') {
        await client.query('DELETE FROM reminders WHERE event_id = $1', [entityId]);
      } else if (logRow.entity === 'transaction') {
        const beforeData =
          typeof logRow.before_data === 'string'
            ? JSON.parse(logRow.before_data)
            : logRow.before_data;
        if (Array.isArray(beforeData?.replaced_income_tx_ids) && beforeData.replaced_income_tx_ids.length > 0) {
          await client.query(
            `UPDATE transactions SET deleted_at = NULL WHERE id = ANY($1::bigint[])`,
            [beforeData.replaced_income_tx_ids]
          );
        }
      } else if (logRow.entity === 'debt') {
        const afterData =
          typeof logRow.after_data === 'string'
            ? JSON.parse(logRow.after_data)
            : logRow.after_data;
        if (afterData?.transaction_id) {
          await client.query('UPDATE transactions SET deleted_at = now() WHERE id = $1', [
            afterData.transaction_id,
          ]);
        }
      }
    } else if (effectMeta.effect === 'restore') {
      const restRes = await client.query(
        `UPDATE ${tableName} SET deleted_at = NULL WHERE id = $1 RETURNING *`,
        [entityId]
      );
      detail = restRes.rows[0];
    } else if (effectMeta.effect === 'revert_update') {
      const rawBefore =
        typeof logRow.before_data === 'string'
          ? JSON.parse(logRow.before_data)
          : logRow.before_data;

      if (!rawBefore || typeof rawBefore !== 'object') {
        throw createServiceError(
          'VALIDATION_ERROR',
          400,
          'Data snapshot sebelum perubahan (before_data) tidak tersedia.'
        );
      }

      // Saring hanya kolom yang terdaftar di allowlist konstanta (anti-injeksi kunci JSON)
      const setClauses = [];
      const values = [];
      for (const col of entityConfig.allowlist) {
        if (Object.prototype.hasOwnProperty.call(rawBefore, col) && rawBefore[col] !== undefined) {
          let val = rawBefore[col];
          if ((col === 'amount' || col === 'paid_amount') && val !== null) {
            val = String(val);
          }
          values.push(val);
          setClauses.push(`${col} = $${values.length}`);
        }
      }

      if (setClauses.length === 0) {
        throw createServiceError(
          'VALIDATION_ERROR',
          400,
          'Tidak ada kolom valid yang dapat dikembalikan dari before_data.'
        );
      }

      values.push(entityId);
      const updRes = await client.query(
        `UPDATE ${tableName} SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      detail = updRes.rows[0];

      if (logRow.entity === 'debt') {
        const afterData =
          typeof logRow.after_data === 'string'
            ? JSON.parse(logRow.after_data)
            : logRow.after_data;
        if (afterData?.transaction_id) {
          await client.query('UPDATE transactions SET deleted_at = now() WHERE id = $1', [
            afterData.transaction_id,
          ]);
        }
      }
    }

    // Jika transaksi uang bulanan, hitung ulang alokasi periode tersebut
    if (logRow.entity === 'transaction' && detail?.is_monthly_income && detail?.period_id) {
      await recalculateMonthlyAllocationsLocal(detail.period_id, client);
    }

    // Jika entitas milik periode tertutup, jalankan hitung ulang berantai di transaksi yang sama [P2]
    if (entityConfig.hasPeriod && detail?.period_id) {
      const pRes = await client.query('SELECT status FROM periods WHERE id = $1', [
        detail.period_id,
      ]);
      if (pRes.rows[0]?.status === 'closed') {
        try {
          await recomputePeriod(detail.period_id, client);
        } catch (err) {
          throw createServiceError(
            'PERIOD_CLOSED',
            409,
            `Periode tertutup dan hitung ulang gagal dijalankan: ${err.message}`
          );
        }
      }
    }

    // Tandai baris asal sudah dibatalkan & catat baris baru dengan undo_of
    await client.query('UPDATE action_log SET undone = TRUE WHERE id = $1', [logRow.id]);

    const newLogRes = await client.query(
      `INSERT INTO action_log (entity, entity_id, action, before_data, after_data, undo_of)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        logRow.entity,
        entityId,
        effectMeta.newAction,
        safeJson(currentEntityRow),
        safeJson(detail),
        logRow.id,
      ]
    );

    if (manageTx) {
      await client.query('COMMIT');
    }

    return {
      success: true,
      undone_id: Number(logRow.id),
      new_log_id: Number(newLogRes.rows[0].id),
      actionLogId: logRow.id,
      entity: logRow.entity,
      entity_id: Number(entityId),
      entityId,
      effect: effectMeta.effect,
      undoneAction: logRow.action,
      detail,
    };
  } catch (err) {
    if (manageTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    if (manageTx) {
      client.release();
    }
  }
}

/**
 * Alias kompatibilitas lama (Fase 2) yang mendelegasikan langsung ke undoLogEntry.
 */
export async function undoAction(actionLogId, opts = {}) {
  return undoLogEntry(actionLogId, opts);
}

/**
 * Mengambil transaksi aktif terakhir dalam 24 jam terakhir.
 */
export async function getLastTransaction(client = pool) {
  const res = await client.query(
    `SELECT t.*, p.name AS pocket_name, c.name AS category_name
     FROM transactions t
     LEFT JOIN pockets p ON p.id = t.pocket_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.deleted_at IS NULL
       AND t.created_at > now() - interval '24 hours'
     ORDER BY t.id DESC
     LIMIT 1`
  );
  if (res.rows.length === 0) return null;
  return {
    ...res.rows[0],
    amount: BigInt(res.rows[0].amount),
  };
}

/**
 * Melakukan ralat / koreksi pada transaksi terakhir.
 */
export async function reviseLastTransaction(patch, opts = {}, client = pool) {
  const lastTx = await getLastTransaction(client);
  if (!lastTx) {
    throw new Error('Tidak ada transaksi dalam 24 jam terakhir yang dapat diralat.');
  }

  const updated = await updateTransaction(lastTx.id, patch, opts, client);
  return {
    previous: lastTx,
    updated,
  };
}
