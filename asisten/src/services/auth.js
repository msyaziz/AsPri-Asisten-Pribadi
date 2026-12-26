/**
 * Service Autentikasi Admin & Penggantian Kata Sandi (F5a).
 * Cost bcrypt disamakan dengan scripts/create-admin.js (10).
 */

import bcrypt from 'bcryptjs';
import { pool } from '../db/pool.js';

const BCRYPT_COST = 10;

function createServiceError(code, statusCode, message) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * Mengganti kata sandi admin dengan verifikasi kata sandi lama dan mencatat password_changed_at.
 * @param {number} userId
 * @param {string} currentPassword
 * @param {string} newPassword
 * @param {import('pg').PoolClient} [client]
 * @returns {Promise<{ id: number, email: string, passwordChangedAt: Date }>}
 */
export async function changePassword(userId, currentPassword, newPassword, client = pool) {
  if (!currentPassword || !newPassword) {
    throw createServiceError('VALIDATION_ERROR', 400, 'Kata sandi lama dan baru wajib diisi.');
  }

  if (currentPassword === newPassword) {
    throw createServiceError(
      'VALIDATION_ERROR',
      400,
      'Kata sandi baru tidak boleh sama dengan kata sandi lama.'
    );
  }

  const userRes = await client.query(
    'SELECT id, email, password_hash FROM admin_users WHERE id = $1',
    [userId]
  );
  const user = userRes.rows[0];
  if (!user) {
    throw createServiceError('UNAUTHORIZED', 401, 'Pengguna tidak ditemukan atau tidak valid.');
  }

  const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
  if (!isMatch) {
    throw createServiceError('UNAUTHORIZED', 401, 'Kata sandi saat ini salah.');
  }

  const newHash = await bcrypt.hash(newPassword, BCRYPT_COST);

  const updRes = await client.query(
    `UPDATE admin_users
     SET password_hash = $1,
         password_changed_at = now()
     WHERE id = $2
     RETURNING id, email, password_changed_at`,
    [newHash, user.id]
  );

  return {
    id: updRes.rows[0].id,
    email: updRes.rows[0].email,
    passwordChangedAt: new Date(updRes.rows[0].password_changed_at),
  };
}
