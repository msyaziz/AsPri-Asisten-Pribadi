/**
 * Service Tagihan Berulang (Recurring Bills - Checkpoint 6C).
 * Sesuai prd.md §8.12, §9.3, §13.4, §15 dan 06-fase6-fitur-lanjutan.md.
 */

import { pool } from '../db/pool.js';
import { addTransaction } from './transactions.js';
import { ensureCurrentPeriod, getPeriodByDate } from './periods.js';
import { getPocketBalance } from './pockets.js';
import { nowWib, formatWib, getWibDateString } from '../utils/time.js';
import { formatRupiah } from '../utils/rupiah.js';
import { sendText } from '../bot/sender.js';
import { logger } from '../utils/logger.js';

/**
 * Menambahkan tagihan berulang baru.
 * @param {object} params
 * @param {string} params.name Nama tagihan (misal "Internet Indihome", "Netflix")
 * @param {number|bigint} params.amount Nominal tagihan
 * @param {number} params.dayOfMonth Tanggal jatuh tempo bulanan (1-31)
 * @param {number} [params.categoryId] Kategori pengeluaran
 * @param {number} [params.pocketId] Kantong sumber dana
 * @param {number} [params.remindDaysBefore=3] Pengingat H-N (default 3)
 * @param {boolean} [params.autoPost=false] Apakah membuat transaksi otomatis pada tanggal jatuh tempo
 * @param {boolean} [params.isActive=true] Status aktif
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function addBill(params, client = pool) {
  const {
    name,
    amount,
    dayOfMonth,
    categoryId = null,
    pocketId = null,
    remindDaysBefore = 3,
    autoPost = false,
    isActive = true,
  } = params;

  if (!name || !name.trim()) {
    throw new Error('Nama tagihan (name) wajib diisi.');
  }

  const numAmount = typeof amount === 'bigint' ? amount : BigInt(Math.round(Number(amount)));
  if (numAmount <= 0n) {
    throw new Error('Nominal tagihan harus lebih besar dari 0.');
  }

  const dom = Number(dayOfMonth);
  if (isNaN(dom) || dom < 1 || dom > 31) {
    throw new Error('Tanggal jatuh tempo (dayOfMonth) harus antara 1 sampai 31.');
  }

  const res = await client.query(
    `INSERT INTO recurring_bills (
       name, amount, day_of_month, category_id, pocket_id,
       remind_days_before, auto_post, is_active
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      name.trim(),
      numAmount.toString(),
      dom,
      categoryId || null,
      pocketId || null,
      Number(remindDaysBefore) || 3,
      Boolean(autoPost),
      isActive !== undefined ? Boolean(isActive) : true,
    ]
  );

  const bill = res.rows[0];
  return {
    ...bill,
    amount: BigInt(bill.amount),
  };
}

/**
 * Mengambil daftar tagihan berulang dengan filter dan pagination.
 * @param {object} [filter]
 * @param {boolean} [filter.isActive]
 * @param {string} [filter.q]
 * @param {number} [filter.page=1]
 * @param {number} [filter.limit=50]
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function listBills(filter = {}, client = pool) {
  const { isActive, period, q, page = 1, limit = 50 } = filter;

  const conditions = ['rb.deleted_at IS NULL'];
  const values = [];

  if (isActive !== undefined && isActive !== null && isActive !== '') {
    values.push(isActive === true || isActive === 'true');
    conditions.push(`rb.is_active = $${values.length}`);
  }

  if (q && q.trim()) {
    values.push(`%${q.trim()}%`);
    conditions.push(`rb.name ILIKE $${values.length}`);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const countRes = await client.query(
    `SELECT COUNT(rb.id)::int AS total FROM recurring_bills rb ${whereClause}`,
    values
  );
  const total = countRes.rows[0]?.total || 0;

  const numLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const numPage = Math.max(1, Number(page) || 1);
  const offset = (numPage - 1) * numLimit;

  let targetPeriodId = 0;
  if (period && /^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    const [y, m] = period.split('-').map(Number);
    const pRes = await client.query(
      'SELECT id FROM periods WHERE year = $1 AND month = $2',
      [y, m]
    );
    targetPeriodId = pRes.rows[0]?.id || 0;
  } else {
    const curPeriod = await ensureCurrentPeriod(client);
    targetPeriodId = curPeriod.id;
  }

  const queryValues = [...values, targetPeriodId, numLimit, offset];
  const periodIdx = queryValues.length - 2;
  const limitIdx = queryValues.length - 1;
  const offsetIdx = queryValues.length;

  const sql = `
    SELECT
      rb.*,
      c.name AS category_name,
      p.name AS pocket_name,
      paid_tx.id AS paid_transaction_id,
      (paid_tx.id IS NOT NULL) AS paid_this_period
    FROM recurring_bills rb
    LEFT JOIN categories c ON c.id = rb.category_id
    LEFT JOIN pockets p ON p.id = rb.pocket_id
    LEFT JOIN LATERAL (
      SELECT t.id
      FROM transactions t
      WHERE t.bill_id = rb.id
        AND t.period_id = $${periodIdx}
        AND t.deleted_at IS NULL
      LIMIT 1
    ) paid_tx ON TRUE
    ${whereClause}
    ORDER BY rb.day_of_month ASC, rb.id ASC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const res = await client.query(sql, queryValues);
  const items = res.rows.map((r) => ({
    ...r,
    amount: BigInt(r.amount),
    paid_this_period: Boolean(r.paid_this_period),
    paid_transaction_id: r.paid_transaction_id ? Number(r.paid_transaction_id) : null,
  }));

  return {
    bills: items,
    total,
    page: numPage,
    limit: numLimit,
    totalPages: Math.ceil(total / numLimit),
  };
}

/**
 * Mengambil tagihan berulang berdasarkan ID.
 * @param {number} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function getBillById(id, client = pool) {
  const curPeriod = await ensureCurrentPeriod(client);
  const res = await client.query(
    `SELECT
       rb.*,
       c.name AS category_name,
       p.name AS pocket_name,
       paid_tx.id AS paid_transaction_id,
       (paid_tx.id IS NOT NULL) AS paid_this_period
     FROM recurring_bills rb
     LEFT JOIN categories c ON c.id = rb.category_id
     LEFT JOIN pockets p ON p.id = rb.pocket_id
     LEFT JOIN LATERAL (
       SELECT t.id
       FROM transactions t
       WHERE t.bill_id = rb.id
         AND t.period_id = $2
         AND t.deleted_at IS NULL
       LIMIT 1
     ) paid_tx ON TRUE
     WHERE rb.id = $1 AND rb.deleted_at IS NULL`,
    [id, curPeriod.id]
  );
  if (res.rows.length === 0) {
    const err = new Error(`Tagihan #${id} tidak ditemukan.`);
    err.code = 'NOT_FOUND';
    err.statusCode = 404;
    throw err;
  }
  const r = res.rows[0];
  return {
    ...r,
    amount: BigInt(r.amount),
    paid_this_period: Boolean(r.paid_this_period),
    paid_transaction_id: r.paid_transaction_id ? Number(r.paid_transaction_id) : null,
  };
}

/**
 * Memperbarui data tagihan berulang.
 * @param {number} id
 * @param {object} updates
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function updateBill(id, updates, client = pool) {
  const allowed = [
    'name',
    'amount',
    'day_of_month',
    'category_id',
    'pocket_id',
    'remind_days_before',
    'auto_post',
    'is_active',
  ];
  const setClauses = [];
  const values = [];

  for (const key of allowed) {
    const camel = key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const val = updates[camel] !== undefined ? updates[camel] : updates[key];
    if (val !== undefined) {
      if (key === 'amount') {
        values.push(BigInt(val).toString());
      } else {
        values.push(val);
      }
      setClauses.push(`${key} = $${values.length}`);
    }
  }

  if (setClauses.length === 0) {
    return getBillById(id, client);
  }

  values.push(id);
  const sql = `UPDATE recurring_bills SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`;
  const res = await client.query(sql, values);
  if (res.rows.length === 0) {
    throw new Error(`Tagihan #${id} tidak ditemukan.`);
  }
  return getBillById(id, client);
}

/**
 * Soft delete tagihan berulang.
 * @param {number} id
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object>}
 */
export async function deleteBill(id, client = pool) {
  const old = await getBillById(id, client);
  await client.query(
    `UPDATE recurring_bills SET deleted_at = now() WHERE id = $1`,
    [id]
  );
  return old;
}

/**
 * Mengambil tagihan yang akan jatuh tempo dalam rentang hari ke depan.
 * Digunakan untuk daily briefing atau laporan.
 * @param {number} [daysAhead=7]
 * @param {string} [targetDate] Format YYYY-MM-DD
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<object[]>}
 */
export async function getUpcomingBills(daysAhead = 7, targetDate = null, client = pool) {
  const dt = targetDate ? nowWib().set({ year: Number(targetDate.split('-')[0]), month: Number(targetDate.split('-')[1]), day: Number(targetDate.split('-')[2]) }) : nowWib();
  const currentDay = dt.day;

  const res = await client.query(
    `SELECT
       rb.*,
       c.name AS category_name,
       p.name AS pocket_name
     FROM recurring_bills rb
     LEFT JOIN categories c ON c.id = rb.category_id
     LEFT JOIN pockets p ON p.id = rb.pocket_id
     WHERE rb.is_active = TRUE
       AND rb.deleted_at IS NULL
     ORDER BY rb.day_of_month ASC`
  );

  const upcoming = [];
  for (const b of res.rows) {
    const diff = b.day_of_month - currentDay;
    if (diff >= 0 && diff <= daysAhead) {
      upcoming.push({
        ...b,
        amount: BigInt(b.amount),
        daysUntilDue: diff,
      });
    }
  }

  return upcoming;
}

/**
 * Mencatat pembayaran tagihan berulang (F4) dalam satu transaksi database atomik.
 * Mencegah pembayaran ganda pada periode yang sama via indeks unik uq_bill_period.
 *
 * @param {number} billId
 * @param {object} [input={}]
 * @param {number|bigint} [input.amount]
 * @param {string} [input.date] Format YYYY-MM-DD
 * @param {number} [input.pocket_id]
 * @param {object} [opts={}]
 * @param {'dashboard'|'recurring'|'teks'} [opts.source='dashboard']
 * @param {string} [opts.note]
 * @param {import('pg').PoolClient} [externalClient]
 */
export async function payBill(billId, input = {}, opts = {}, externalClient = null) {
  const manageTx = !externalClient || externalClient === pool;
  const client = manageTx ? await pool.connect() : externalClient;

  try {
    if (manageTx) {
      await client.query('BEGIN');
    }

    const billRes = await client.query(
      `SELECT * FROM recurring_bills WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [billId]
    );
    const bill = billRes.rows[0];
    if (!bill) {
      const err = new Error(`Tagihan #${billId} tidak ditemukan.`);
      err.code = 'NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }

    const txDate = input.date || getWibDateString();
    const period = await getPeriodByDate(txDate, client);
    const payAmount =
      input.amount !== undefined ? BigInt(Math.round(Number(input.amount))) : BigInt(bill.amount);
    if (payAmount <= 0n) {
      const err = new Error('Nominal pembayaran harus lebih besar dari 0.');
      err.code = 'VALIDATION_ERROR';
      err.statusCode = 400;
      throw err;
    }

    const pocketId = input.pocket_id !== undefined ? input.pocket_id : bill.pocket_id;
    const categoryId = bill.category_id;

    let tx;
    try {
      tx = await addTransaction(
        {
          periodId: period.id,
          type: 'keluar',
          amount: payAmount,
          categoryId,
          pocketId,
          note: opts.note || `Tagihan: ${bill.name}`,
          txDate,
          source: opts.source || 'dashboard',
          billId: bill.id,
        },
        client
      );
    } catch (err) {
      if (err.code === '23505') {
        const dupErr = new Error('Tagihan periode ini sudah dibayar.');
        dupErr.code = 'ALREADY_PAID';
        dupErr.statusCode = 409;
        throw dupErr;
      }
      throw err;
    }

    await client.query(`UPDATE recurring_bills SET last_posted_period = $1 WHERE id = $2`, [
      period.id,
      bill.id,
    ]);

    let pocketBalanceAfter = null;
    let warning = null;
    if (tx.pocket_id) {
      const pb = await getPocketBalance(period.id, tx.pocket_id, client);
      if (pb) {
        pocketBalanceAfter = Number(pb.balance);
        if (pb.balance < 0n) {
          warning = 'POCKET_NEGATIVE';
        }
      }
    }

    if (manageTx) {
      await client.query('COMMIT');
    }

    return {
      transaction_id: Number(tx.id),
      period_id: Number(period.id),
      pocket_balance_after: pocketBalanceAfter,
      warning,
      transaction: tx,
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
 * Memproses tagihan berulang:
 * 1. Auto-post transaksi jika auto_post = true dan hari ini adalah day_of_month (memanggil payBill).
 * 2. Mengirim pengingat H-N untuk tagihan yang mendekati jatuh tempo.
 * @param {object} [opts]
 * @param {string} [opts.targetDate] Format YYYY-MM-DD
 * @param {string} [opts.targetJid] WhatsApp JID untuk kirim notifikasi
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ posted: object[], reminded: object[] }>}
 */
export async function processRecurringBills(opts = {}, client = pool) {
  const { targetDate = null, targetJid = null } = opts;
  const dt = targetDate
    ? nowWib().set({
        year: Number(targetDate.split('-')[0]),
        month: Number(targetDate.split('-')[1]),
        day: Number(targetDate.split('-')[2]),
      })
    : nowWib();

  const todayStr = dt.toFormat('yyyy-MM-dd');
  const currentDay = dt.day;

  const res = await client.query(
    `SELECT
       rb.*,
       c.name AS category_name,
       p.name AS pocket_name
     FROM recurring_bills rb
     LEFT JOIN categories c ON c.id = rb.category_id
     LEFT JOIN pockets p ON p.id = rb.pocket_id
     WHERE rb.is_active = TRUE
       AND rb.deleted_at IS NULL
     ORDER BY rb.day_of_month ASC`
  );

  const posted = [];
  const reminded = [];

  for (const bill of res.rows) {
    const billAmount = BigInt(bill.amount);
    const amountStr = formatRupiah(billAmount);

    // 1. Cek Auto-Post: hari ini adalah tanggal tagih dan auto_post aktif
    if (bill.day_of_month === currentDay && bill.auto_post) {
      try {
        const payRes = await payBill(
          bill.id,
          { date: todayStr },
          { source: 'recurring', note: `Tagihan otomatis: ${bill.name}` },
          client === pool ? null : client
        );

        posted.push({ bill, transaction: payRes.transaction });

        if (targetJid) {
          try {
            await sendText(
              targetJid,
              `🔔 *Tagihan Otomatis Diproses*\n📌 ${bill.name}\n💰 Nominal: ${amountStr}\n💡 Transaksi telah dicatat ke pengeluaran.`
            );
          } catch (err) {
            logger.warn({ err: err.message }, 'Gagal kirim notifikasi auto-post tagihan');
          }
        }
      } catch (err) {
        if (err.code === 'ALREADY_PAID') {
          // Idempoten: sudah dibayar pada periode ini
        } else {
          logger.error({ err: err.message, billId: bill.id }, 'Gagal auto-post tagihan');
        }
      }
    }

    // 2. Cek Pengingat H-N
    const diff = bill.day_of_month - currentDay;
    if (diff >= 0 && diff <= bill.remind_days_before) {
      // Cek apakah hari ini sudah pernah dikirimi notifikasi
      const lastNotified = bill.last_notified_at ? formatWib(bill.last_notified_at, 'yyyy-MM-dd') : null;
      if (lastNotified !== todayStr) {
        reminded.push({ bill, daysUntilDue: diff });

        await client.query(
          `UPDATE recurring_bills SET last_notified_at = $1 WHERE id = $2`,
          [dt.toJSDate(), bill.id]
        );

        if (targetJid) {
          try {
            const hText = diff === 0 ? 'HARI INI' : `${diff} hari lagi (tgl ${bill.day_of_month})`;
            await sendText(
              targetJid,
              `⚠️ *Pengingat Tagihan Bulanan*\n📌 ${bill.name}\n💰 Nominal: ${amountStr}\n📅 Jatuh tempo: ${hText}` +
                (bill.auto_post ? '\n💡 Tagihan ini diatur auto-post otomatis.' : '')
            );
          } catch (err) {
            logger.warn({ err: err.message }, 'Gagal kirim pengingat tagihan');
          }
        }
      }
    }
  }

  return { posted, reminded };
}
