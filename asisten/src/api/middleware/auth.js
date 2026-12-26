import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';

export const COOKIE_NAME = 'jwt';

/**
 * Middleware untuk memverifikasi autentikasi JWT pengguna (via cookie atau Authorization header).
 * Juga menolak token yang terbit sebelum `password_changed_at` (F5a).
 */
export async function requireAuth(req, res, next) {
  let token = null;

  // 1. Cek cookie httpOnly
  if (req.cookies && req.cookies[COOKIE_NAME]) {
    token = req.cookies[COOKIE_NAME];
  }
  // 2. Cek Authorization header (Bearer token) untuk kemudahan pengujian / CLI
  else if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }

  if (!token) {
    return res.status(401).json({
      ok: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.',
      },
    });
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);

    if (decoded?.id) {
      const userRes = await pool.query(
        'SELECT id, password_changed_at FROM admin_users WHERE id = $1',
        [decoded.id]
      );
      if (userRes.rows.length === 0) {
        return res.status(401).json({
          ok: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Sesi tidak valid. Silakan login kembali.',
          },
        });
      }

      const changedAt = userRes.rows[0].password_changed_at;
      if (changedAt) {
        const changedMs = new Date(changedAt).getTime();
        const issuedMs = Number(decoded.iat || 0) * 1000;
        if (issuedMs < changedMs) {
          return res.status(401).json({
            ok: false,
            error: {
              code: 'UNAUTHORIZED',
              message: 'Kata sandi telah diubah. Silakan login kembali.',
            },
          });
        }
      }
    }

    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({
      ok: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Token otentikasi tidak valid atau sudah kedaluwarsa.',
      },
    });
  }
}

/**
 * Middleware proteksi CSRF untuk metode ubah-data (POST, PUT, PATCH, DELETE).
 * Memverifikasi header Origin jika ada agar sesuai dengan Host aplikasi.
 */
export function verifyOrigin(req, res, next) {
  const mutatingMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];
  if (!mutatingMethods.includes(req.method)) {
    return next();
  }

  const origin = req.headers.origin;
  if (!origin) {
    return next();
  }

  try {
    const originUrl = new URL(origin);
    const hostHeader = req.headers.host;

    if (originUrl.host !== hostHeader) {
      return res.status(403).json({
        ok: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Origin tidak diizinkan (proteksi CSRF).',
        },
      });
    }
  } catch (e) {
    return res.status(403).json({
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Header Origin tidak valid.',
      },
    });
  }

  next();
}

/**
 * Helper untuk menandatangani JWT token sesi admin (12 jam).
 * Mendukung `issuedAtSec` opsional untuk memastikan token baru pasca-ganti sandi > password_changed_at.
 */
export function signAuthToken(payload, opts = {}) {
  const body = { ...payload };
  if (opts.issuedAtSec !== undefined) {
    body.iat = opts.issuedAtSec;
  }
  return jwt.sign(body, env.JWT_SECRET, { expiresIn: '12h' });
}

/**
 * Helper untuk opsi cookie sesi.
 */
export function getAuthCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.COOKIE_SECURE,
    maxAge: 12 * 60 * 60 * 1000, // 12 jam
    path: '/',
  };
}
