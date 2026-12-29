/**
 * Service Hutang & Piutang (Fase 6 — Checkpoint 6B).
 * Sesuai prd.md §8.12, §9.3, §13.4 dan 06-fase6-fitur-lanjutan.md.
 */

import { pool } from '../db/pool.js';
import { addTransaction } from './transactions.js';
import { logger } from '../utils/logger.js';

function safeJson(obj) {
  if (obj === null || obj === undefined) return null;
  return JSON.stringify(obj, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

/**
 * Mencatat hutang atau piutang baru.
 * Secara default TIDAK mengubah saldo kantong (affect_balance = false).
 * @param {object} params
 * @param {string} params.person Nama pihak terkait
 * @param {'hutang'|'piutang'} params.direction 'hutang' (saya berhutang) atau 'piutang' (orang lain berhutang ke saya)
 * @param {number|bigint} params.amount Nominal
 * @param {string} [params.dueDate] Format YYYY-MM-DD
 * @param {boolean} [params.affectBalance=false] Apakah membuat transaksi di keuangan
 * @param {number} [params.pocketId] Kantong terkait jika affectBalance=true
 * @param {string} [params.note] Catatan tambahan
 * @param {string} [params.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function addDebt(params, client = pool) {
  const {
    person,
    direction,
    amount,
    dueDate = null,
    affectBalance = false,
    pocketId = null,
    note = null,
    botReplyId = null,
  } = params;

  if (!person || !person.trim()) {
    throw new Error('Nama pihak (person) wajib diisi.');
  }

  if (direction !== 'hutang' && direction !== 'piutang') {
    throw new Error(`Direction tidak valid: ${direction}. Harus 'hutang' atau 'piutang'.`);
  }

  const numAmount = typeof amount === 'bigint' ? amount : BigInt(Math.round(Number(amount)));
  if (numAmount <= 0n) {
    throw new Error('Nominal hutang/piutang harus lebih besar dari 0.');
  }

  // 1. Simpan ke tabel debts
  const insertRes = await client.query(
    `INSERT INTO debts (
       person, direction, amount, paid_amount, due_date, status,
       affect_balance, note, bot_reply_id
     ) VALUES ($1, $2, $3, 0, $4, 'open', $5, $6, $7)
     RETURNING *`,
    [
      person.trim(),
      direction,
      numAmount.toString(),
      dueDate || null,
      Boolean(affectBalance),
      note ? note.trim() : null,
      botReplyId,
    ]
  );
  const debt = insertRes.rows[0];

  // 2. Jika affectBalance = true, buat transaksi keuangan
  // - Hutang: Saya menerima pinjaman -> Uang Masuk
  // - Piutang: Saya meminjamkan uang -> Uang Keluar
  let tx = null;
  if (affectBalance) {
    const txType = direction === 'hutang' ? 'masuk' : 'keluar';
    const txNote = note || (direction === 'hutang' ? `Hutang dari ${person.trim()}` : `Pinjaman ke ${person.trim()}`);
    tx = await addTransaction(
      {
        type: txType,
        amount: numAmount,
        pocketId: pocketId || null,
        note: txNote,
        source: 'teks',
        botReplyId,
      },
      client
    );
  }

  // 3. Catat di action_log untuk audit & undo
  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, after_data, bot_reply_id)
     VALUES ('debt', $1, 'create', $2, $3)`,
    [debt.id, safeJson({ ...debt, transaction_id: tx?.id || null }), botReplyId]
  );

  return {
    ...debt,
    amount: BigInt(debt.amount),
    paid_amount: BigInt(debt.paid_amount),
    transaction: tx,
  };
}

/**
 * Mencatat pembayaran/pelunasan hutang atau piutang (sebagian atau penuh).
 * @param {object} params
 * @param {number} [params.id] ID hutang/piutang
 * @param {string} [params.person] Nama pihak jika ID tidak disediakan
 * @param {number|bigint} params.amount Nominal pembayaran
 * @param {boolean} [params.affectBalance=false] Apakah membuat transaksi
 * @param {number} [params.pocketId] Kantong jika affectBalance=true
 * @param {string} [params.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function payDebt(params, client = pool) {
  const {
    id,
    person,
    amount,
    affectBalance = false,
    pocketId = null,
    botReplyId = null,
  } = params;

  const numAmount = typeof amount === 'bigint' ? amount : BigInt(Math.round(Number(amount)));
  if (numAmount <= 0n) {
    throw new Error('Nominal pembayaran harus lebih besar dari 0.');
  }

  // 1. Cari data debt yang masih open
  let debt;
  if (id) {
    const res = await client.query(
      `SELECT * FROM debts WHERE id = $1 AND deleted_at IS NULL`,
      [id]
    );
    debt = res.rows[0];
  } else if (person) {
    const res = await client.query(
      `SELECT * FROM debts
       WHERE person ILIKE $1 AND status = 'open' AND deleted_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [`%${person.trim()}%`]
    );
    debt = res.rows[0];
  } else {
    throw new Error('ID atau nama pihak (person) wajib disertakan untuk pembayaran.');
  }

  if (!debt) {
    throw new Error(`Data hutang/piutang aktif tidak ditemukan.`);
  }

  const currentPaid = BigInt(debt.paid_amount || 0);
  const totalAmount = BigInt(debt.amount);
  const remainingBefore = totalAmount - currentPaid;

  if (remainingBefore <= 0n) {
    throw new Error(`Hutang/piutang #${debt.id} (${debt.person}) sudah lunas sebelumnya.`);
  }

  const newPaid = currentPaid + numAmount;
  const isPaidOff = newPaid >= totalAmount;
  const newStatus = isPaidOff ? 'paid' : 'open';

  // 2. Perbarui baris di tabel debts
  const updateRes = await client.query(
    `UPDATE debts
     SET paid_amount = $1,
         status = $2
     WHERE id = $3
     RETURNING *`,
    [newPaid.toString(), newStatus, debt.id]
  );
  const updatedDebt = updateRes.rows[0];

  // 3. Jika affectBalance = true, buat transaksi keuangan
  // - Pembayaran Hutang (saya bayar ke orang): Uang Keluar
  // - Pembayaran Piutang (orang bayar ke saya): Uang Masuk
  let tx = null;
  if (affectBalance) {
    const txType = debt.direction === 'hutang' ? 'keluar' : 'masuk';
    const txNote = `Pelunasan ${debt.direction} ${debt.person} (${isPaidOff ? 'Lunas' : 'Sebagian'})`;
    tx = await addTransaction(
      {
        type: txType,
        amount: numAmount,
        pocketId: pocketId || null,
        note: txNote,
        source: 'teks',
        botReplyId,
      },
      client
    );
  }

  // 4. Catat di action_log untuk audit & undo
  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, before_data, after_data, bot_reply_id)
     VALUES ('debt', $1, 'update', $2, $3, $4)`,
    [
      debt.id,
      safeJson(debt),
      safeJson({ ...updatedDebt, payment_amount: numAmount.toString(), transaction_id: tx?.id || null }),
      botReplyId,
    ]
  );

  return {
    ...updatedDebt,
    amount: BigInt(updatedDebt.amount),
    paid_amount: BigInt(updatedDebt.paid_amount),
    paymentAmount: numAmount,
    isPaidOff,
    remaining: isPaidOff ? 0n : totalAmount - newPaid,
    transaction: tx,
  };
}

/**
 * Mengambil daftar hutang/piutang dengan filter dan pagination.
 * @param {object} [filter]
 * @param {'hutang'|'piutang'} [filter.direction]
 * @param {'open'|'paid'|'all'} [filter.status='all']
 * @param {string} [filter.person]
 * @param {string} [filter.q]
 * @param {number} [filter.page=1]
 * @param {number} [filter.limit=50]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function getDebts(filter = {}, client = pool) {
  const {
    direction,
    status = 'all',
    person,
    q,
    page = 1,
    limit = 50,
  } = filter;

  const conditions = ['deleted_at IS NULL'];
  const values = [];

  if (direction) {
    values.push(direction);
    conditions.push(`direction = $${values.length}`);
  }

  if (status && status !== 'all') {
    values.push(status);
    conditions.push(`status = $${values.length}`);
  }

  if (person && person.trim()) {
    values.push(`%${person.trim()}%`);
    conditions.push(`person ILIKE $${values.length}`);
  }

  if (q && q.trim()) {
    values.push(`%${q.trim()}%`);
    const qIdx = values.length;
    conditions.push(`(person ILIKE $${qIdx} OR note ILIKE $${qIdx})`);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  // Hitung total baris
  const countRes = await client.query(
    `SELECT COUNT(id)::int AS total FROM debts ${whereClause}`,
    values
  );
  const total = countRes.rows[0]?.total || 0;

  // Ringkasan saldo hutang & piutang aktif (open) beserta stat kartu dashboard
  const summaryRes = await client.query(
    `WITH today_wib AS (
       SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date AS d
     )
     SELECT
       COALESCE(SUM(CASE WHEN d.direction = 'hutang' AND d.status = 'open' THEN (d.amount - d.paid_amount) ELSE 0 END), 0)::bigint AS total_hutang,
       COALESCE(SUM(CASE WHEN d.direction = 'piutang' AND d.status = 'open' THEN (d.amount - d.paid_amount) ELSE 0 END), 0)::bigint AS total_piutang,
       COUNT(d.id) FILTER (WHERE d.direction = 'hutang' AND d.status = 'open')::int AS count_hutang,
       COUNT(d.id) FILTER (WHERE d.direction = 'piutang' AND d.status = 'open')::int AS count_piutang,
       COUNT(d.id) FILTER (
         WHERE d.status = 'open'
           AND d.due_date IS NOT NULL
           AND d.due_date BETWEEN t.d AND (t.d + 7)
       )::int AS due_soon_count,
       COUNT(d.id) FILTER (
         WHERE d.status = 'paid'
           AND date_trunc(
             'month',
             COALESCE(
               (SELECT MAX(al.created_at) FROM action_log al WHERE al.entity = 'debt' AND al.entity_id = d.id),
               d.created_at
             ) AT TIME ZONE 'Asia/Jakarta'
           ) = date_trunc('month', t.d::timestamp)
       )::int AS paid_this_month
     FROM debts d
     CROSS JOIN today_wib t
     WHERE d.deleted_at IS NULL`
  );

  const dueSoonNextRes = await client.query(
    `SELECT person, to_char(due_date, 'YYYY-MM-DD') AS due_date
     FROM debts
     WHERE deleted_at IS NULL
       AND status = 'open'
       AND due_date IS NOT NULL
       AND due_date BETWEEN (now() AT TIME ZONE 'Asia/Jakarta')::date AND ((now() AT TIME ZONE 'Asia/Jakarta')::date + 7)
     ORDER BY due_date ASC, id ASC
     LIMIT 1`
  );

  const numLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const numPage = Math.max(1, Number(page) || 1);
  const offset = (numPage - 1) * numLimit;

  const queryValues = [...values, numLimit, offset];
  const limitIdx = queryValues.length - 1;
  const offsetIdx = queryValues.length;

  const sql = `
    SELECT *
    FROM debts
    ${whereClause}
    ORDER BY
      CASE WHEN status = 'open' THEN 0 ELSE 1 END,
      due_date ASC NULLS LAST,
      id DESC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const res = await client.query(sql, queryValues);
  const items = res.rows.map((r) => ({
    ...r,
    amount: BigInt(r.amount),
    paid_amount: BigInt(r.paid_amount),
    remaining_amount: BigInt(r.amount) - BigInt(r.paid_amount),
  }));

  const sRow = summaryRes.rows[0] || {};
  const nextRow = dueSoonNextRes.rows[0] || null;

  return {
    debts: items,
    total,
    page: numPage,
    limit: numLimit,
    totalPages: Math.ceil(total / numLimit),
    summary: {
      totalHutang: BigInt(sRow.total_hutang || 0),
      totalPiutang: BigInt(sRow.total_piutang || 0),
      countHutang: Number(sRow.count_hutang || 0),
      countPiutang: Number(sRow.count_piutang || 0),
      dueSoonCount: Number(sRow.due_soon_count || 0),
      dueSoonNext: nextRow ? { person: nextRow.person, dueDate: nextRow.due_date } : null,
      paidThisMonth: Number(sRow.paid_this_month || 0),
    },
  };
}

/**
 * Mengambil hutang/piutang berdasarkan ID.
 * @param {number} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function getDebtById(id, client = pool) {
  const res = await client.query(
    `SELECT * FROM debts WHERE id = $1 AND deleted_at IS NULL`,
    [id]
  );
  if (res.rows.length === 0) {
    throw new Error(`Data hutang/piutang #${id} tidak ditemukan.`);
  }
  const r = res.rows[0];
  return {
    ...r,
    amount: BigInt(r.amount),
    paid_amount: BigInt(r.paid_amount),
    remaining_amount: BigInt(r.amount) - BigInt(r.paid_amount),
  };
}

/**
 * Memperbarui data hutang/piutang.
 * @param {number} id
 * @param {object} updates
 * @param {object} [meta]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function updateDebt(id, updates, meta = {}, client = pool) {
  const oldDebt = await getDebtById(id, client);
  const allowed = ['person', 'amount', 'due_date', 'note', 'status'];
  const setClauses = [];
  const values = [];

  for (const key of allowed) {
    const camel = key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const val = updates[camel] !== undefined ? updates[camel] : updates[key];
    if (val !== undefined) {
      values.push(key === 'amount' ? BigInt(val).toString() : val);
      setClauses.push(`${key} = $${values.length}`);
    }
  }

  if (setClauses.length === 0) {
    return oldDebt;
  }

  values.push(id);
  const sql = `UPDATE debts SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`;
  const res = await client.query(sql, values);
  const updated = res.rows[0];

  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, before_data, after_data, bot_reply_id)
     VALUES ('debt', $1, 'update', $2, $3, $4)`,
    [id, safeJson(oldDebt), safeJson(updated), meta.botReplyId || null]
  );

  return {
    ...updated,
    amount: BigInt(updated.amount),
    paid_amount: BigInt(updated.paid_amount),
    remaining_amount: BigInt(updated.amount) - BigInt(updated.paid_amount),
  };
}

/**
 * Soft delete data hutang/piutang.
 * @param {number} id
 * @param {object} [meta]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function deleteDebt(id, meta = {}, client = pool) {
  const oldDebt = await getDebtById(id, client);
  const res = await client.query(
    `UPDATE debts SET deleted_at = now() WHERE id = $1 RETURNING *`,
    [id]
  );
  const deleted = res.rows[0];

  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, before_data, after_data, bot_reply_id)
     VALUES ('debt', $1, 'delete', $2, $3, $4)`,
    [id, safeJson(oldDebt), safeJson(deleted), meta.botReplyId || null]
  );

  return deleted;
}

/**
 * Ambil hutang/piutang yang mendekati atau melewati jatuh tempo untuk notifikasi/pengingat.
 * @param {number} [daysAhead=3]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object[]>}
 */
export async function getDueDebts(daysAhead = 3, client = pool) {
  const res = await client.query(
    `SELECT *
     FROM debts
     WHERE status = 'open'
       AND deleted_at IS NULL
       AND due_date IS NOT NULL
       AND due_date <= (CURRENT_DATE + ($1 || ' days')::interval)
     ORDER BY due_date ASC`,
    [daysAhead]
  );

  return res.rows.map((r) => ({
    ...r,
    amount: BigInt(r.amount),
    paid_amount: BigInt(r.paid_amount),
    remaining_amount: BigInt(r.amount) - BigInt(r.paid_amount),
  }));
}
