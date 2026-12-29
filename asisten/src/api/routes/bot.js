import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../../db/pool.js';
import { env } from '../../config/env.js';
import { getStatus, getSocket, restartBot, generateQrSvg } from '../../bot/connection.js';

export const botRouter = Router();

function maskBotNumber(jid) {
  if (!jid) return null;
  const digits = String(jid).split('@')[0].split(':')[0].replace(/\D/g, '');
  if (digits.length < 7) return null;
  const head = digits.slice(0, 5);
  const tail = digits.slice(-4);
  if (head.startsWith('62')) {
    return `+62 ${head.slice(2)} **** ${tail}`;
  }
  return `+${head} **** ${tail}`;
}

function getLastBackupInfo() {
  try {
    const dir = path.join(env.DATA_DIR || './data', 'backups');
    if (!fs.existsSync(dir)) return null;
    const files = fs
      .readdirSync(dir)
      .filter((name) => !name.startsWith('.'))
      .map((name) => {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        return stat.isFile()
          ? { name, sizeBytes: stat.size, mtime: stat.mtime }
          : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
    if (files.length === 0) return null;
    const latest = files[0];
    return {
      at: latest.mtime.toISOString(),
      sizeBytes: latest.sizeBytes,
      sizeMb: Math.round((latest.sizeBytes / (1024 * 1024)) * 10) / 10,
    };
  } catch {
    return null;
  }
}

function getStorageInfo() {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const dir = path.resolve(env.DATA_DIR || './data');
    if (!fs.existsSync(dir)) return null;
    const stat = fs.statfsSync(dir);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    const availBytes = Number(stat.bavail) * Number(stat.bsize);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    const usedBytes = Math.max(0, totalBytes - availBytes);
    const gb = 1024 * 1024 * 1024;
    return {
      usedGb: Math.round((usedBytes / gb) * 10) / 10,
      totalGb: Math.round((totalBytes / gb) * 10) / 10,
    };
  } catch {
    return null;
  }
}

// GET /api/bot/status
botRouter.get('/status', async (req, res) => {
  try {
    const status = getStatus();
    const sock = getSocket();
    const botNumberMasked = maskBotNumber(sock?.user?.id);
    const whitelistCount = String(env.WHITELIST_JID || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean).length;

    let processedToday = 0;
    let dbOk = false;
    let dbConnections = 0;

    try {
      const [msgRes, connRes] = await Promise.all([
        pool.query(
          `SELECT COUNT(*)::int AS cnt
           FROM processed_messages
           WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Jakarta') AT TIME ZONE 'Asia/Jakarta')`
        ),
        pool.query(
          `SELECT COUNT(*)::int AS cnt
           FROM pg_stat_activity
           WHERE datname = current_database()`
        ),
      ]);
      processedToday = Number(msgRes.rows[0]?.cnt || 0);
      dbConnections = Number(connRes.rows[0]?.cnt || 0);
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const mem = process.memoryUsage();
    const rssMb = Math.round(mem.rss / (1024 * 1024));
    const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));

    res.json({
      ok: true,
      data: {
        state: status.state,
        since: status.since,
        droppedCount: status.droppedCount,
        lastQrAt: status.lastQrAt,
        botNumberMasked,
        processedToday,
        whitelistCount,
        system: {
          rssMb,
          heapUsedMb,
          limitMb: 450,
          uptimeSec: Math.floor(process.uptime()),
          dbOk,
          dbConnections,
          lastBackup: getLastBackupInfo(),
          storage: getStorageInfo(),
        },
      },
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'BOT_STATUS_FAILED', message: err.message },
    });
  }
});

// GET /api/bot/qr
botRouter.get('/qr', (req, res) => {
  try {
    const status = getStatus();
    if (status.state !== 'qr_ready' || !status.rawQr) {
      return res.status(404).json({
        ok: false,
        error: {
          code: 'QR_NOT_READY',
          message: 'QR code tidak tersedia atau bot sudah terhubung.',
        },
      });
    }

    if (req.query.format === 'svg') {
      res.setHeader('Content-Type', 'image/svg+xml');
      return res.send(generateQrSvg(status.rawQr));
    }

    res.json({
      ok: true,
      data: {
        qr: status.rawQr,
        svg: generateQrSvg(status.rawQr),
        lastQrAt: status.lastQrAt,
      },
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'BOT_QR_FAILED', message: err.message },
    });
  }
});

// POST /api/bot/restart
botRouter.post('/restart', async (req, res) => {
  try {
    // Jalankan restart di background tanpa menggantung request
    restartBot().catch(() => {});
    res.json({
      ok: true,
      data: { message: 'Perintah restart bot telah dikirim.' },
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'BOT_RESTART_FAILED', message: err.message },
    });
  }
});

export default botRouter;
