import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { pool } from '../../db/pool.js';
import {
  COOKIE_NAME,
  requireAuth,
  signAuthToken,
  getAuthCookieOptions,
} from '../middleware/auth.js';
import { changePassword } from '../../services/auth.js';

const router = Router();

// Rate limit login: 5 percobaan per 15 menit per IP
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Terlalu banyak percobaan login yang gagal. Silakan coba lagi setelah 15 menit.',
    },
  },
});

const loginSchema = z.object({
  email: z.string().email('Format email tidak valid'),
  password: z.string().min(1, 'Password wajib diisi'),
});

router.post('/login', loginLimiter, async (req, res) => {
  const parseResult = loginSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parseResult.error.issues[0]?.message || 'Input tidak valid',
      },
    });
  }

  const { email, password } = parseResult.data;

  try {
    const { rows } = await pool.query(
      'SELECT id, email, password_hash FROM admin_users WHERE email = $1',
      [email.toLowerCase().trim()]
    );

    const user = rows[0];
    if (!user) {
      return res.status(401).json({
        ok: false,
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Email atau password salah.',
        },
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        ok: false,
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Email atau password salah.',
        },
      });
    }

    // Perbarui last_login_at
    await pool.query('UPDATE admin_users SET last_login_at = now() WHERE id = $1', [user.id]);

    const token = signAuthToken({ id: user.id, email: user.email });
    res.cookie(COOKIE_NAME, token, getAuthCookieOptions());

    return res.json({
      ok: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
        },
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: err.message,
      },
    });
  }
});

router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE_NAME, { path: '/' });
  return res.json({
    ok: true,
    data: {
      message: 'Logout berhasil.',
    },
  });
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({
    ok: true,
    data: {
      user: {
        id: req.user.id,
        email: req.user.email,
      },
    },
  });
});

// Rate limit ganti sandi: 5 percobaan per 15 menit per IP (F5a)
export const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Terlalu banyak percobaan mengganti kata sandi. Silakan coba lagi dalam 15 menit.',
    },
  },
});

const changePasswordSchema = z
  .object({
    current_password: z.string().min(1, 'Kata sandi saat ini wajib diisi.'),
    new_password: z
      .string()
      .min(12, 'Kata sandi baru minimal 12 karakter.')
      .max(128, 'Kata sandi baru maksimal 128 karakter.'),
  })
  .refine((d) => d.current_password !== d.new_password, {
    message: 'Kata sandi baru tidak boleh sama dengan kata sandi lama.',
    path: ['new_password'],
  });

// POST /api/auth/password (F5a)
router.post('/password', requireAuth, changePasswordLimiter, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Input kata sandi tidak valid.',
      },
    });
  }

  try {
    const result = await changePassword(
      req.user.id,
      parsed.data.current_password,
      parsed.data.new_password
    );
    const issuedAtSec = Math.floor(result.passwordChangedAt.getTime() / 1000) + 1;
    const newToken = signAuthToken(
      { id: result.id, email: result.email },
      { issuedAtSec }
    );
    res.cookie(COOKIE_NAME, newToken, getAuthCookieOptions());

    return res.json({
      ok: true,
      data: { changed: true },
    });
  } catch (err) {
    if (err.code === 'VALIDATION_ERROR') {
      return res.status(400).json({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: err.message },
      });
    }
    if (err.code === 'UNAUTHORIZED') {
      return res.status(401).json({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: err.message },
      });
    }
    return res.status(500).json({
      ok: false,
      error: { code: 'INTERNAL_SERVER_ERROR', message: err.message },
    });
  }
});

export default router;

