/**
 * Service Transaksi & Uang Bulanan.
 * Sesuai prd.md §8.1-8.3, §9.3-9.5 dan 02-fase2-keuangan-inti.md.
 */

import { pool } from '../db/pool.js';
import { getPeriodByDate, getPeriodById, getMainBalance, getTotalMoney } from './periods.js';
import { getPocketBalances } from './pockets.js';
import { getWibDateString } from '../utils/time.js';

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
 * Fungsi murni menghitung pembagian alokasi uang bulanan dan sisa saldo utama (F10).
 * @param {{ totalMonthlyIncome: bigint, existingIncomeTotal: bigint, currentMainBalance: bigint, pocketRows: Array<{ pocket_id: number, pocket_name: string, alloc_percent: any, alloc_amount: any }> }} params
 */
export function calculateMonthlyAllocationPreview({
  totalMonthlyIncome,
  existingIncomeTotal,
  currentMainBalance,
  pocketRows,
}) {
  let totalPercent = 0;
  let currentAllocTotal = 0n;
  let newAllocTotal = 0n;

  for (const r of pocketRows) {
    totalPercent += parseFloat(r.alloc_percent) || 0;
    currentAllocTotal += BigInt(r.alloc_amount || 0);
  }

  if (totalPercent > 100.001) {
    throw createServiceError(
      'VALIDATION_ERROR',
      400,
      `Total persentase alokasi kantong (${totalPercent}%) melebihi 100%.`
    );
  }

  const allocations = pocketRows.map((row) => {
    const percent = parseFloat(row.alloc_percent) || 0;
    let allocAmount = 0n;
    if (percent > 0 && totalMonthlyIncome > 0n) {
      allocAmount = (BigInt(Math.floor(percent * 100)) * totalMonthlyIncome) / 10000n;
    }
    newAllocTotal += allocAmount;
    return {
      pocketId: Number(row.pocket_id),
      pocketName: row.pocket_name,
      pocket_id: Number(row.pocket_id),
      name: row.pocket_name,
      percent,
      allocAmount,
      alloc_amount: Number(allocAmount),
    };
  });

  const mainBalanceAfter =
    currentMainBalance + (totalMonthlyIncome - existingIncomeTotal) - (newAllocTotal - currentAllocTotal);

  return {
    allocations,
    mainBalanceAfter,
  };
}

/**
 * Mencatat transaksi baru (pengeluaran atau pemasukan).
 * @param {object} params
 * @param {number} [params.periodId]
 * @param {'masuk'|'keluar'} params.type
 * @param {number|bigint} params.amount
 * @param {number} [params.categoryId]
 * @param {number} [params.pocketId]
 * @param {string} [params.note]
 * @param {string} [params.txDate] Format YYYY-MM-DD
 * @param {'teks'|'struk'|'dashboard'|'recurring'} [params.source='teks']
 * @param {boolean} [params.isMonthlyIncome=false]
 * @param {number} [params.aiConfidence]
 * @param {string} [params.waMessageId]
 * @param {string} [params.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>} Baris transaksi yang berhasil dibuat
 */
export async function addTransaction(params, client = pool) {
  const {
    type,
    amount,
    categoryId = null,
    pocketId: initialPocketId = null,
    note = null,
    txDate: initialTxDate,
    source = 'teks',
    isMonthlyIncome = false,
    aiConfidence = null,
    waMessageId = null,
    botReplyId = null,
    receiptId = null,
    goalId = null,
    billId = null,
  } = params;

  const numAmount = typeof amount === 'bigint' ? amount : BigInt(Math.round(Number(amount)));
  if (numAmount <= 0n) {
    throw new Error('Nominal transaksi harus lebih besar dari 0.');
  }

  if (type !== 'masuk' && type !== 'keluar') {
    throw new Error(`Tipe transaksi tidak valid: ${type}. Harus 'masuk' atau 'keluar'.`);
  }

  const txDate = initialTxDate || getWibDateString();
  let periodId = params.periodId;
  if (!periodId) {
    const period = await getPeriodByDate(txDate, client);
    periodId = period.id;
  }

  // Jika pocketId tidak diisi dan categoryId ada, ambil default_pocket_id kategori
  let pocketId = initialPocketId;
  if (!pocketId && categoryId) {
    const catRes = await client.query(
      'SELECT default_pocket_id FROM categories WHERE id = $1',
      [categoryId]
    );
    if (catRes.rows[0]?.default_pocket_id) {
      pocketId = catRes.rows[0].default_pocket_id;
    }
  }

  // Insert transaksi
  const insertRes = await client.query(
    `INSERT INTO transactions (
       period_id, type, amount, category_id, pocket_id, note,
       tx_date, source, is_monthly_income, ai_confidence,
       wa_message_id, bot_reply_id, receipt_id, goal_id, bill_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      periodId,
      type,
      numAmount.toString(),
      categoryId,
      pocketId,
      note,
      txDate,
      source,
      isMonthlyIncome,
      aiConfidence,
      waMessageId,
      botReplyId,
      receiptId,
      goalId,
      billId,
    ]
  );
  const transaction = {
    ...insertRes.rows[0],
    amount: BigInt(insertRes.rows[0].amount),
  };

  // Catat di action_log untuk audit & undo
  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, after_data, bot_reply_id)
     VALUES ('transaction', $1, 'create', $2, $3)`,
    [transaction.id, safeJson(transaction), botReplyId]
  );

  // Periksa kantong menipis (Checkpoint E — prd.md §8.9)
  const lowBalanceAlert = await checkLowBalanceAlert(periodId, pocketId, client);

  return { ...transaction, lowBalanceAlert };
}

/**
 * Periksa apakah saldo kantong < 20% dari alokasi setelah transaksi.
 * Jika ya dan low_alert_sent = FALSE, tandai sebagai sudah dikirim dan return info peringatan.
 * Idempoten: hanya alert sekali per kantong per periode.
 *
 * @param {number} periodId
 * @param {number|null} pocketId
 * @param {import('pg').PoolClient} client
 * @returns {Promise<{ pocketName: string, balance: bigint, allocAmount: bigint }|null>}
 */
export async function checkLowBalanceAlert(periodId, pocketId, client = pool) {
  if (!pocketId) return null;

  const res = await client.query(
    `SELECT
       pp.alloc_amount,
       pp.low_alert_sent,
       p.name AS pocket_name,
       COALESCE(
         (SELECT SUM(t.amount)
          FROM transactions t
          WHERE t.period_id = pp.period_id
            AND t.pocket_id = pp.pocket_id
            AND t.type = 'keluar'
            AND t.deleted_at IS NULL),
         0
       ) AS total_spent,
       pp.rollover_in
     FROM period_pockets pp
     JOIN pockets p ON p.id = pp.pocket_id
     WHERE pp.period_id = $1 AND pp.pocket_id = $2`,
    [periodId, pocketId]
  );

  if (res.rows.length === 0) return null;

  const row = res.rows[0];
  if (row.low_alert_sent) return null; // sudah dikirim sebelumnya

  const allocAmount = BigInt(row.alloc_amount) + BigInt(row.rollover_in);
  if (allocAmount <= 0n) return null; // kantong tidak punya alokasi

  const totalSpent = BigInt(row.total_spent);
  const balance = allocAmount - totalSpent;

  // Threshold: < 20% dari alokasi
  const threshold = allocAmount / 5n; // 20%
  if (balance >= threshold) return null;

  // Tandai low_alert_sent = TRUE (idempoten)
  await client.query(
    `UPDATE period_pockets
     SET low_alert_sent = TRUE
     WHERE period_id = $1 AND pocket_id = $2`,
    [periodId, pocketId]
  );

  return {
    pocketName: row.pocket_name,
    balance,
    allocAmount,
  };
}

/**
 * Mencatat uang bulanan (gaji) dan secara otomatis menghitung alokasi untuk tiap kantong aktif.
 * @param {object} params
 * @param {number} [params.periodId]
 * @param {number|bigint} params.amount
 * @param {'tambah'|'ganti'} [params.mode='tambah']
 * @param {string} [params.txDate]
 * @param {string} [params.waMessageId]
 * @param {string} [params.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function setMonthlyIncome(params, externalClient = pool) {
  const {
    amount,
    mode,
    dryRun = false,
    requireExplicitMode = false,
    txDate: initialTxDate,
    source = 'teks',
    waMessageId = null,
    botReplyId = null,
  } = params;

  const numAmount = typeof amount === 'bigint' ? amount : BigInt(Math.round(Number(amount)));
  if (numAmount <= 0n) {
    throw createServiceError('VALIDATION_ERROR', 400, 'Nominal uang bulanan harus lebih besar dari 0.');
  }

  const txDate = initialTxDate || getWibDateString();
  const manageTx = !dryRun && (!externalClient || externalClient === pool);
  const client = manageTx ? await pool.connect() : externalClient;

  try {
    if (manageTx) {
      await client.query('BEGIN');
    }

    let periodId = params.periodId;
    if (!periodId) {
      const period = await getPeriodByDate(txDate, client);
      periodId = period.id;
    } else {
      const existingPeriod = await getPeriodById(periodId, client);
      if (!existingPeriod) {
        throw createServiceError('NOT_FOUND', 404, `Periode #${periodId} tidak ditemukan.`);
      }
    }

    // Cek apakah periode sudah memiliki transaksi uang bulanan aktif
    const existingRes = await client.query(
      `SELECT id, amount
       FROM transactions
       WHERE period_id = $1 AND is_monthly_income = TRUE AND deleted_at IS NULL
       ORDER BY id ASC`,
      [periodId]
    );
    const existingRows = existingRes.rows;
    const needsMode = existingRows.length > 0;
    let existingTotal = 0n;
    for (const r of existingRows) {
      existingTotal += BigInt(r.amount || 0);
    }

    if (!dryRun && requireExplicitMode && needsMode && !mode) {
      throw createServiceError(
        'MODE_REQUIRED',
        409,
        'Periode ini sudah memiliki uang bulanan. Pilih mode "tambah" atau "ganti".'
      );
    }

    const effectiveMode = needsMode ? mode || 'tambah' : 'tambah';
    const monthlyIncomeAfter =
      effectiveMode === 'ganti' ? numAmount : existingTotal + numAmount;

    const ppRes = await client.query(
      `SELECT pp.pocket_id, p.name AS pocket_name, pp.alloc_percent, pp.alloc_amount
       FROM period_pockets pp
       JOIN pockets p ON p.id = pp.pocket_id
       WHERE pp.period_id = $1 AND p.is_active = TRUE
       ORDER BY p.sort_order, p.id`,
      [periodId]
    );

    const currentMainBalance = await getMainBalance(periodId, client);
    const preview = calculateMonthlyAllocationPreview({
      totalMonthlyIncome: monthlyIncomeAfter,
      existingIncomeTotal: existingTotal,
      currentMainBalance,
      pocketRows: ppRes.rows,
    });

    if (dryRun) {
      return {
        dry_run: true,
        monthly_income_after: Number(monthlyIncomeAfter),
        allocations: preview.allocations.map((a) => ({
          pocket_id: a.pocket_id,
          name: a.name,
          alloc_amount: a.alloc_amount,
        })),
        main_balance_after: Number(preview.mainBalanceAfter),
        needs_mode: needsMode,
      };
    }

    let replacedIncomeTxIds = [];
    if (effectiveMode === 'ganti' && existingRows.length > 0) {
      replacedIncomeTxIds = existingRows.map((r) => Number(r.id));
      await client.query(
        `UPDATE transactions
         SET deleted_at = now()
         WHERE id = ANY($1::bigint[])`,
        [replacedIncomeTxIds]
      );
    }

    const transaction = await addTransaction(
      {
        periodId,
        type: 'masuk',
        amount: numAmount,
        categoryId: null,
        pocketId: null,
        note: 'Uang bulanan',
        txDate,
        source,
        isMonthlyIncome: true,
        waMessageId,
        botReplyId,
      },
      client
    );

    if (effectiveMode === 'ganti' && replacedIncomeTxIds.length > 0) {
      await client.query(
        `UPDATE action_log
         SET before_data = $1
         WHERE entity = 'transaction' AND entity_id = $2 AND action = 'create'`,
        [
          JSON.stringify({
            mode: 'ganti',
            replaced_income_tx_ids: replacedIncomeTxIds,
            previous_total_income: existingTotal.toString(),
          }),
          transaction.id,
        ]
      );
    }

    for (const a of preview.allocations) {
      await client.query(
        'UPDATE period_pockets SET alloc_amount = $1 WHERE period_id = $2 AND pocket_id = $3',
        [a.allocAmount.toString(), periodId, a.pocketId]
      );
    }

    const mainBalance = await getMainBalance(periodId, client);
    const totalMoney = await getTotalMoney(periodId, client);
    const pocketBalances = await getPocketBalances(periodId, client);

    if (manageTx) {
      await client.query('COMMIT');
    }

    return {
      transaction,
      allocations: preview.allocations,
      mainBalance,
      totalMoney,
      pocketBalances,
      dry_run: false,
      monthly_income_after: Number(monthlyIncomeAfter),
      main_balance_after: Number(mainBalance),
      needs_mode: needsMode,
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
 * Mengambil transaksi berdasarkan filter.
 * @param {object} filter
 * @param {number} [filter.periodId]
 * @param {number} [filter.pocketId]
 * @param {number} [filter.categoryId]
 * @param {'masuk'|'keluar'} [filter.type]
 * @param {string} [filter.dateFrom]
 * @param {string} [filter.dateTo]
 * @param {number} [filter.limit=50]
 * @param {number} [filter.offset=0]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<Array<object>>}
 */
export async function getTransactions(filter = {}, client = pool) {
  const {
    periodId,
    period,
    pocketId,
    categoryId,
    type,
    dateFrom,
    dateTo,
    aiOnly,
    deleted,
    q,
    page = 1,
    limit = 50,
  } = filter;

  const conditions = [];
  const values = [];

  if (deleted === true || deleted === 'true') {
    conditions.push('t.deleted_at IS NOT NULL');
  } else if (deleted === 'all') {
    // semua (termasuk yang di-soft-delete)
  } else {
    conditions.push('t.deleted_at IS NULL');
  }

  if (periodId) {
    values.push(periodId);
    conditions.push(`t.period_id = $${values.length}`);
  } else if (period && /^\d{4}-\d{2}$/.test(period)) {
    const [y, m] = period.split('-').map(Number);
    values.push(y);
    const yIdx = values.length;
    values.push(m);
    const mIdx = values.length;
    conditions.push(`t.period_id IN (SELECT id FROM periods WHERE year = $${yIdx} AND month = $${mIdx})`);
  }

  if (pocketId !== undefined && pocketId !== null && pocketId !== '') {
    if (pocketId === 'null' || pocketId === 0) {
      conditions.push('t.pocket_id IS NULL');
    } else {
      values.push(Number(pocketId));
      conditions.push(`t.pocket_id = $${values.length}`);
    }
  }

  if (categoryId !== undefined && categoryId !== null && categoryId !== '') {
    values.push(Number(categoryId));
    conditions.push(`t.category_id = $${values.length}`);
  }

  if (type) {
    values.push(type);
    conditions.push(`t.type = $${values.length}`);
  }

  if (dateFrom) {
    values.push(dateFrom);
    conditions.push(`t.tx_date >= $${values.length}`);
  }

  if (dateTo) {
    values.push(dateTo);
    conditions.push(`t.tx_date <= $${values.length}`);
  }

  if (aiOnly === true || aiOnly === 'true') {
    conditions.push('t.ai_confidence IS NOT NULL');
  }

  if (q && q.trim()) {
    values.push(`%${q.trim()}%`);
    const qIdx = values.length;
    conditions.push(`(t.note ILIKE $${qIdx} OR c.name ILIKE $${qIdx} OR p.name ILIKE $${qIdx})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // Hitung total untuk paginasi
  const countSql = `
    SELECT COUNT(t.id)::int AS total
    FROM transactions t
    LEFT JOIN pockets p ON p.id = t.pocket_id
    LEFT JOIN categories c ON c.id = t.category_id
    ${whereClause}
  `;
  const countRes = await client.query(countSql, values);
  const total = countRes.rows[0]?.total || 0;

  const numLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const numPage = Math.max(1, Number(page) || 1);
  const offset = (numPage - 1) * numLimit;

  const queryValues = [...values, numLimit, offset];
  const limitIdx = queryValues.length - 1;
  const offsetIdx = queryValues.length;

  const sql = `
    SELECT
      t.*,
      p.name AS pocket_name,
      c.name AS category_name
    FROM transactions t
    LEFT JOIN pockets p ON p.id = t.pocket_id
    LEFT JOIN categories c ON c.id = t.category_id
    ${whereClause}
    ORDER BY t.tx_date DESC, t.id DESC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const res = await client.query(sql, queryValues);
  const items = res.rows.map((r) => ({
    ...r,
    amount: BigInt(r.amount),
  }));

  return {
    total,
    page: numPage,
    limit: numLimit,
    totalPages: Math.ceil(total / numLimit),
    transactions: items,
  };
}

/**
 * Mengambil transaksi berdasarkan ID.
 * @param {number|bigint} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object|null>}
 */
export async function getTransactionById(id, client = pool) {
  const res = await client.query(
    `SELECT t.*, p.name AS pocket_name, c.name AS category_name
     FROM transactions t
     LEFT JOIN pockets p ON p.id = t.pocket_id
     LEFT JOIN categories c ON c.id = t.category_id
     WHERE t.id = $1`,
    [id]
  );
  if (res.rows.length === 0) return null;
  return {
    ...res.rows[0],
    amount: BigInt(res.rows[0].amount),
  };
}

/**
 * Menghapus transaksi (soft-delete).
 * @param {number|bigint} id
 * @param {object} [opts]
 * @param {string} [opts.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function deleteTransaction(id, opts = {}, client = pool) {
  const existing = await getTransactionById(id, client);
  if (!existing || existing.deleted_at) {
    throw new Error(`Transaksi #${id} tidak ditemukan atau sudah dibatalkan.`);
  }

  const res = await client.query(
    'UPDATE transactions SET deleted_at = now() WHERE id = $1 RETURNING *',
    [id]
  );
  const deleted = res.rows[0];

  // Catat di action_log
  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, before_data, after_data, bot_reply_id)
     VALUES ('transaction', $1, 'delete', $2, $3, $4)`,
    [id, safeJson(existing), safeJson(deleted), opts.botReplyId || null]
  );

  // Jika transaksi yang dihapus adalah uang bulanan, hitung ulang alokasi
  if (existing.is_monthly_income) {
    await recalculateMonthlyAllocations(existing.period_id, client);
  }

  return deleted;
}

/**
 * Memperbarui transaksi (koreksi / ralat).
 * Menyimpan nilai lama di action_log.before_data untuk keperluan audit/undo.
 * @param {number|bigint} id
 * @param {object} patch
 * @param {number|bigint} [patch.amount]
 * @param {number} [patch.categoryId]
 * @param {number} [patch.pocketId]
 * @param {string} [patch.note]
 * @param {object} [opts]
 * @param {string} [opts.botReplyId]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function updateTransaction(id, patch, opts = {}, client = pool) {
  const existing = await getTransactionById(id, client);
  if (!existing || existing.deleted_at) {
    throw new Error(`Transaksi #${id} tidak ditemukan.`);
  }

  const updates = [];
  const values = [];

  if (patch.amount !== undefined) {
    const num = typeof patch.amount === 'bigint' ? patch.amount : BigInt(Math.round(Number(patch.amount)));
    values.push(num.toString());
    updates.push(`amount = $${values.length}`);
  }
  if (patch.categoryId !== undefined) {
    values.push(patch.categoryId);
    updates.push(`category_id = $${values.length}`);
  }
  if (patch.pocketId !== undefined) {
    values.push(patch.pocketId);
    updates.push(`pocket_id = $${values.length}`);
  }
  if (patch.note !== undefined) {
    values.push(patch.note);
    updates.push(`note = $${values.length}`);
  }

  if (updates.length === 0) return existing;

  updates.push('updated_at = now()');
  values.push(id);

  const sql = `UPDATE transactions SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`;
  const res = await client.query(sql, values);
  const updated = res.rows[0];

  // Catat di action_log
  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, before_data, after_data, bot_reply_id)
     VALUES ('transaction', $1, 'update', $2, $3, $4)`,
    [id, safeJson(existing), safeJson(updated), opts.botReplyId || null]
  );

  // Jika yang diubah uang bulanan, hitung ulang alokasi
  if (existing.is_monthly_income) {
    await recalculateMonthlyAllocations(existing.period_id, client);
  }

  return {
    ...updated,
    amount: BigInt(updated.amount),
  };
}

/**
 * Hitung ulang alokasi uang bulanan di suatu periode.
 * @param {number} periodId
 * @param {import('pg').PoolClient} [client]
 */
async function recalculateMonthlyAllocations(periodId, client = pool) {
  const incomeRes = await client.query(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM transactions
     WHERE period_id = $1 AND is_monthly_income = TRUE AND deleted_at IS NULL`,
    [periodId]
  );
  const totalMonthlyIncome = BigInt(incomeRes.rows[0].total || 0);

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
 * Memulihkan transaksi yang dihapus (restore soft-delete).
 * @param {number|bigint} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function restoreTransaction(id, client = pool) {
  const existing = await getTransactionById(id, client);
  if (!existing) {
    throw new Error(`Transaksi #${id} tidak ditemukan.`);
  }
  if (!existing.deleted_at) {
    return existing;
  }

  const res = await client.query(
    'UPDATE transactions SET deleted_at = NULL WHERE id = $1 RETURNING *',
    [id]
  );
  const restored = res.rows[0];

  await client.query(
    `INSERT INTO action_log (entity, entity_id, action, before_data, after_data)
     VALUES ('transaction', $1, 'restore', $2, $3)`,
    [id, safeJson(existing), safeJson(restored)]
  );

  if (existing.is_monthly_income) {
    await recalculateMonthlyAllocations(existing.period_id, client);
  }

  return {
    ...restored,
    amount: BigInt(restored.amount),
  };
}

