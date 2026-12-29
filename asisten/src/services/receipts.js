import { pool } from '../db/pool.js';
import fs from 'fs/promises';
import path from 'path';
import { logger } from '../utils/logger.js';

export async function createReceipt(params, client = pool) {
  const {
    filePath,
    merchant = null,
    total = null,
    receiptDate = null,
    items = null,
    rawJson = null,
    status = 'pending',
  } = params;

  const totalBigInt = total !== null && total !== undefined ? BigInt(total) : null;

  const res = await client.query(
    `INSERT INTO receipts (
       file_path, merchant, total, receipt_date, items, raw_json, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      filePath,
      merchant,
      totalBigInt ? totalBigInt.toString() : null,
      receiptDate,
      items ? JSON.stringify(items) : null,
      rawJson ? JSON.stringify(rawJson) : null,
      status,
    ]
  );

  return res.rows[0];
}

export async function getReceiptById(id, client = pool) {
  const res = await client.query('SELECT * FROM receipts WHERE id = $1', [id]);
  return res.rows[0] || null;
}

export async function updateReceipt(id, patch, client = pool) {
  const updates = [];
  const values = [];

  if (patch.status !== undefined) {
    values.push(patch.status);
    updates.push(`status = $${values.length}`);
  }
  if (patch.merchant !== undefined) {
    values.push(patch.merchant);
    updates.push(`merchant = $${values.length}`);
  }
  if (patch.total !== undefined) {
    values.push(patch.total !== null ? BigInt(patch.total).toString() : null);
    updates.push(`total = $${values.length}`);
  }
  if (patch.receiptDate !== undefined) {
    values.push(patch.receiptDate);
    updates.push(`receipt_date = $${values.length}`);
  }
  if (patch.items !== undefined) {
    values.push(patch.items ? JSON.stringify(patch.items) : null);
    updates.push(`items = $${values.length}`);
  }

  if (updates.length === 0) {
    return getReceiptById(id, client);
  }

  values.push(id);
  const sql = `UPDATE receipts SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`;
  const res = await client.query(sql, values);
  if (res.rows.length === 0) {
    throw new Error(`Struk #${id} tidak ditemukan.`);
  }
  return res.rows[0];
}

export async function cleanOldReceipts(months = 12) {
  const res = await pool.query(
    `SELECT id, file_path
     FROM receipts
     WHERE created_at < now() - ($1 || ' months')::interval`,
    [months]
  );

  let cleaned = 0;
  for (const r of res.rows) {
    try {
      await fs.unlink(r.file_path);
      cleaned++;
    } catch (err) {
      logger.warn({ err: err.message, filePath: r.file_path }, 'Gagal menghapus berkas struk lama');
    }
  }
  return cleaned;
}
