/**
 * Service Pending Actions (Konfirmasi ya/tidak & Antrean Bot F3).
 * Sesuai prd.md §8.7, §9.3 dan fitur.md §4.6.
 */

import { pool } from '../db/pool.js';
import env from '../config/env.js';
import { logger } from '../utils/logger.js';
import { formatRupiah } from '../utils/rupiah.js';
import { learnFromCorrection } from './categories.js';
import { updateReceipt } from './receipts.js';
import { setPocketActive } from './pockets.js';
import { getSocket } from '../bot/connection.js';
import { sendText } from '../bot/sender.js';

function createServiceError(code, statusCode, message) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

async function resolveOwnerJid(client = pool) {
  try {
    const res = await client.query("SELECT value FROM settings WHERE key = 'whitelist_jid'");
    if (res.rowCount > 0 && res.rows[0].value) {
      const raw = res.rows[0].value;
      const val = typeof raw === 'string' ? raw : JSON.parse(raw || '""');
      if (val) return val;
    }
  } catch {}
  return env.WHITELIST_JID || '';
}

/**
 * Membuat aksi pending baru yang menunggu konfirmasi pengguna.
 * @param {object} params
 * @param {string} params.type 'transaksi_besar' | 'uang_bulanan' | 'hapus_kantong' | 'struk' | 'pilih_kategori' | 'konfirmasi_aksi'
 * @param {object} params.payload Data yang akan dieksekusi jika dikonfirmasi 'ya'
 * @param {string} [params.waMessageId]
 * @param {string} [params.botReplyId]
 * @param {number} [params.timeoutMinutes=10] Waktu kedaluwarsa dalam menit (default 10)
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function createPendingAction(params, client = pool) {
  const {
    type,
    payload,
    waMessageId = null,
    botReplyId = null,
    timeoutMinutes = 10,
  } = params;

  const res = await client.query(
    `INSERT INTO pending_actions (
       type, payload, wa_message_id, bot_reply_id, status, expires_at
     ) VALUES ($1, $2, $3, $4, 'waiting', now() + ($5 || ' minutes')::interval)
     RETURNING *`,
    [type, JSON.stringify(payload), waMessageId, botReplyId, timeoutMinutes]
  );
  return res.rows[0];
}

export async function expirePendingActions(client = pool) {
  const res = await client.query(
    `UPDATE pending_actions
     SET status = 'expired'
     WHERE status = 'waiting' AND expires_at <= now()
     RETURNING id`
  );
  return res.rowCount;
}

/**
 * Mengambil aksi pending yang masih aktif (belum kedaluwarsa dan status waiting).
 * Secara otomatis memperbarui status aksi yang sudah kedaluwarsa menjadi 'expired'.
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object|null>}
 */
export async function getActivePendingAction(client = pool) {
  await expirePendingActions(client);

  const res = await client.query(
    `SELECT * FROM pending_actions
     WHERE status = 'waiting' AND expires_at > now()
     ORDER BY id DESC
     LIMIT 1`
  );
  return res.rows[0] || null;
}

/**
 * Menyelesaikan pending action secara sederhana (kompatibilitas lama).
 */
export async function resolvePendingAction(id, resolution, client = pool) {
  const res = await client.query(
    `UPDATE pending_actions
     SET status = $1
     WHERE id = $2
     RETURNING *`,
    [resolution, id]
  );
  if (res.rows.length === 0) {
    throw createServiceError('NOT_FOUND', 404, `Pending action #${id} tidak ditemukan.`);
  }
  return res.rows[0];
}

/**
 * Mengklaim baris pending_actions secara atomik (hanya jika waiting & belum kedaluwarsa).
 * Membedakan NOT_FOUND, PENDING_NOT_WAITING, dan PENDING_EXPIRED.
 */
async function claimPendingRow(client, id, targetStatus) {
  const claimRes = await client.query(
    `UPDATE pending_actions
     SET status = $1
     WHERE id = $2 AND status = 'waiting' AND expires_at > now()
     RETURNING *`,
    [targetStatus, id]
  );

  if (claimRes.rows.length > 0) {
    return claimRes.rows[0];
  }

  const checkRes = await client.query(
    `SELECT id, status, expires_at, (expires_at <= now()) AS is_expired
     FROM pending_actions
     WHERE id = $1`,
    [id]
  );

  if (checkRes.rows.length === 0) {
    throw createServiceError('NOT_FOUND', 404, `Antrean konfirmasi #${id} tidak ditemukan.`);
  }

  const existing = checkRes.rows[0];
  if (existing.status === 'expired' || (existing.status === 'waiting' && existing.is_expired)) {
    // Tandai expired di luar transaksi rollback caller agar status tersimpan
    await pool
      .query(`UPDATE pending_actions SET status = 'expired' WHERE id = $1 AND status = 'waiting'`, [
        id,
      ])
      .catch(() => {});
    throw createServiceError(
      'PENDING_EXPIRED',
      409,
      `Antrean konfirmasi #${id} sudah kedaluwarsa.`
    );
  }

  throw createServiceError(
    'PENDING_NOT_WAITING',
    409,
    `Antrean konfirmasi #${id} sudah diproses (${existing.status}).`
  );
}

/**
 * Peta handler per tipe pending_actions (F3).
 * @param {object} row
 * @param {object} payload
 * @param {object} input
 * @param {object} opts
 * @param {import('pg').PoolClient} client
 */
async function executePendingHandler(row, payload, input, opts, client) {
  const { executeTool } = await import('../tools/index.js');
  const waMessageId = opts.waMessageId || row.wa_message_id || null;

  const handlers = {
    struk: async () => {
      if (payload.receiptId) {
        await updateReceipt(payload.receiptId, { status: 'confirmed' }, client);
      }
      const actionToExec = {
        tool: 'add_transaction',
        args: {
          type: 'keluar',
          amount: payload.amount,
          note: payload.caption || `Struk: ${payload.merchant || 'Belanja'}`,
          category: payload.categoryName,
          categoryId: payload.categoryId,
          pocketId: payload.pocketId,
          date: payload.txDate,
          source: 'struk',
          receiptId: payload.receiptId || null,
        },
      };
      const execResult = await executeTool(actionToExec, {
        ...(payload.context || {}),
        skipConfirmation: true,
        waMessageId,
        client,
      });
      return {
        execResult,
        actionToExec,
        summaryText: `Struk ${payload.merchant || 'Belanja'} ${formatRupiah(payload.amount || 0)}`,
        resultData: {
          transaction_id: execResult.data?.id ? Number(execResult.data.id) : null,
        },
      };
    },

    pilih_kategori: async () => {
      const categories = payload.categories || [];
      const rawChoice = input?.choice;
      if (rawChoice === undefined || rawChoice === null || String(rawChoice).trim() === '') {
        throw createServiceError(
          'VALIDATION_ERROR',
          400,
          'Parameter choice wajib diisi untuk antrean pilih_kategori.'
        );
      }

      let chosenCat = null;
      const strChoice = String(rawChoice).trim();
      const numMatch = strChoice.match(/^#?(\d+)$/);
      if (numMatch) {
        const idx = parseInt(numMatch[1], 10) - 1;
        if (idx >= 0 && idx < categories.length) {
          chosenCat = categories[idx];
        }
      } else {
        const lower = strChoice.toLowerCase();
        chosenCat = categories.find((c) => c.name.toLowerCase() === lower) || null;
      }

      if (!chosenCat) {
        throw createServiceError(
          'VALIDATION_ERROR',
          400,
          `Pilihan kategori tidak valid. Pilih nomor 1 - ${categories.length}.`
        );
      }

      const actionToExec = {
        ...payload.action,
        args: {
          ...payload.action.args,
          category: chosenCat.name,
          categoryId: chosenCat.id,
          pocketId: chosenCat.default_pocket_id,
        },
      };
      const execResult = await executeTool(actionToExec, {
        ...(payload.context || {}),
        skipConfirmation: true,
        waMessageId,
        client,
      });

      const textToLearn = payload.action?.args?.note || payload.context?.messageText;
      return {
        execResult,
        actionToExec,
        postCommitLearn: textToLearn ? { text: textToLearn, categoryId: chosenCat.id } : null,
        summaryText: `Kategori ${chosenCat.name} (${formatRupiah(payload.action?.args?.amount || 0)})`,
        resultData: {
          transaction_id: execResult.data?.id ? Number(execResult.data.id) : null,
        },
      };
    },

    transaksi_besar: async () => runGenericAction(),
    uang_bulanan: async () => runGenericAction(),
    konfirmasi_aksi: async () => runGenericAction(),

    hapus_kantong: async () => {
      if (payload.action) {
        return runGenericAction();
      }
      if (!payload.pocketId) {
        throw createServiceError('VALIDATION_ERROR', 400, 'Payload hapus_kantong tidak lengkap.');
      }
      const beforeRes = await client.query('SELECT * FROM pockets WHERE id = $1', [
        payload.pocketId,
      ]);
      const updated = await setPocketActive(payload.pocketId, false, client);
      await client.query(
        `INSERT INTO action_log (entity, entity_id, action, before_data, after_data)
         VALUES ('pocket', $1, 'update', $2, $3)`,
        [
          updated.id,
          JSON.stringify(beforeRes.rows[0] || null),
          JSON.stringify({ ...updated, confirmed_via: opts.source || 'dashboard' }),
        ]
      );
      return {
        execResult: {
          status: 'executed',
          reply: `✅ Kantong *${updated.name}* dinonaktifkan.`,
          data: updated,
        },
        actionToExec: { tool: 'set_pocket_active', args: { name: updated.name, is_active: false } },
        summaryText: `Nonaktifkan kantong ${updated.name}`,
        resultData: { pocket_id: Number(updated.id) },
      };
    },
  };

  async function runGenericAction() {
    const actionToExec = payload.action;
    if (!actionToExec || !actionToExec.tool) {
      throw createServiceError('VALIDATION_ERROR', 400, 'Payload aksi konfirmasi tidak valid.');
    }
    const execResult = await executeTool(actionToExec, {
      ...(payload.context || {}),
      skipConfirmation: true,
      waMessageId,
      client,
    });
    const entityId = execResult.data?.id || execResult.data?.transaction?.id || null;
    if (actionToExec.tool === 'set_pocket_active' && execResult.data?.id) {
      await client.query(
        `INSERT INTO action_log (entity, entity_id, action, after_data)
         VALUES ('pocket', $1, 'update', $2)`,
        [
          execResult.data.id,
          JSON.stringify({ ...execResult.data, confirmed_via: opts.source || 'dashboard' }),
        ]
      );
    }
    return {
      execResult,
      actionToExec,
      summaryText: `${actionToExec.tool} ${actionToExec.args?.amount ? formatRupiah(actionToExec.args.amount) : ''}`.trim(),
      resultData: {
        transaction_id: entityId ? Number(entityId) : null,
      },
    };
  }

  const handler = handlers[row.type];
  if (!handler) {
    throw createServiceError(
      'UNSUPPORTED_TYPE',
      422,
      `Tipe antrean '${row.type}' belum didukung untuk konfirmasi.`
    );
  }

  return handler();
}

/**
 * Mengonfirmasi pending action secara atomik dalam satu transaksi database (F3).
 * Dipakai bersama oleh Dashboard API dan WhatsApp Router.
 *
 * @param {number|bigint} id
 * @param {object} [input={}] Misal `{ choice: 3 }` untuk `pilih_kategori`
 * @param {object} [opts={}] `{ source: 'dashboard'|'wa', waMessageId }`
 */
export async function confirm(id, input = {}, opts = {}) {
  const source = opts.source || 'dashboard';
  const client = await pool.connect();
  let outcome = null;
  let claimedRow = null;

  try {
    await client.query('BEGIN');
    claimedRow = await claimPendingRow(client, id, 'confirmed');
    const payload =
      typeof claimedRow.payload === 'string' ? JSON.parse(claimedRow.payload) : claimedRow.payload;

    outcome = await executePendingHandler(claimedRow, payload, input, { ...opts, source }, client);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Tugas non-transaksional setelah COMMIT
  if (outcome.postCommitLearn) {
    await learnFromCorrection(outcome.postCommitLearn).catch(() => {});
  }

  // [P3] Bila dikonfirmasi lewat dashboard, kirim pesan singkat ke WA pemilik agar tidak balas "ya" lagi
  if (source === 'dashboard') {
    try {
      if (getSocket()) {
        const ownerJid = await resolveOwnerJid();
        if (ownerJid) {
          await sendText(
            ownerJid,
            `✅ Dikonfirmasi lewat dashboard: ${outcome.summaryText || claimedRow.type}.`
          );
        }
      }
    } catch (err) {
      logger.debug({ err: err.message }, 'Gagal mengirim notifikasi WA konfirmasi dashboard');
    }
  }

  return {
    id: Number(claimedRow.id),
    type: claimedRow.type,
    status: 'confirmed',
    result: outcome.resultData,
    reply: outcome.execResult?.reply || 'Dikonfirmasi.',
    execResult: outcome.execResult,
    actionToExec: outcome.actionToExec,
  };
}

/**
 * Menolak pending action secara atomik dalam satu transaksi database (F3).
 * Dipakai bersama oleh Dashboard API dan WhatsApp Router.
 *
 * @param {number|bigint} id
 * @param {object} [opts={}] `{ source: 'dashboard'|'wa' }`
 */
export async function reject(id, opts = {}) {
  const client = await pool.connect();
  let claimedRow = null;

  try {
    await client.query('BEGIN');
    claimedRow = await claimPendingRow(client, id, 'rejected');
    const payload =
      typeof claimedRow.payload === 'string' ? JSON.parse(claimedRow.payload) : claimedRow.payload;

    if (claimedRow.type === 'struk' && payload?.receiptId) {
      await updateReceipt(payload.receiptId, { status: 'rejected' }, client);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return {
    id: Number(claimedRow.id),
    type: claimedRow.type,
    status: 'rejected',
    result: {},
  };
}
