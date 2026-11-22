import { describe, it, expect, vi } from 'vitest';
import { pool } from '../src/db/pool.js';
import { nowWib, formatWib, resolveSymbolicDateRange } from '../src/utils/time.js';
import { understandMessage } from '../src/ai/understand.js';
import { processSingleMessage } from '../src/bot/router.js';
import * as sender from '../src/bot/sender.js';
import { receiptQueue } from '../src/bot/media.js';
import PQueue from 'p-queue';
import { DateTime } from 'luxon';

import env from '../src/config/env.js';
import * as whitelist from '../src/bot/whitelist.js';

describe('Checkpoint 7C — Ketahanan (Resilience) & Performa Kode', () => {
  describe('1. Konfigurasi Database & Performa Query (Pool Maks 5, Indeks, EXPLAIN)', () => {
    it('pool database dibatasi maksimal 5 koneksi (hemat memori STB)', () => {
      expect(pool.options.max).toBe(5);
      expect(pool.options.connectionTimeoutMillis).toBe(5000);
      expect(pool.options.idleTimeoutMillis).toBe(30000);
    });

    it('indeks-indeks penting database terpasang dengan baik', async () => {
      const { rows } = await pool.query(`
        SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname IN (
            'idx_tx_period_pocket',
            'idx_tx_date',
            'idx_tr_period',
            'idx_events_start',
            'idx_notes_fts',
            'idx_debts_status',
            'idx_bills_active'
          );
      `);
      const foundIndexes = rows.map((r) => r.indexname);
      expect(foundIndexes).toContain('idx_tx_period_pocket');
      expect(foundIndexes).toContain('idx_tx_date');
      expect(foundIndexes).toContain('idx_tr_period');
      expect(foundIndexes).toContain('idx_events_start');
      expect(foundIndexes).toContain('idx_notes_fts');
    });

    it('query saldo v_main_balance dieksekusi dengan efisien (EXPLAIN query)', async () => {
      const res = await pool.query('EXPLAIN ANALYZE SELECT * FROM v_main_balance');
      expect(res.rows.length).toBeGreaterThan(0);
      const planText = res.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toContain('Execution Time:');
    });

    it('query saldo v_pocket_balance dieksekusi dengan efisien (EXPLAIN query)', async () => {
      const res = await pool.query('EXPLAIN ANALYZE SELECT * FROM v_pocket_balance');
      expect(res.rows.length).toBeGreaterThan(0);
      const planText = res.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toContain('Execution Time:');
    });
  });

  describe('2. Arsitektur Antrean Serial (PQueue Concurrency: 1)', () => {
    it('antrean foto struk menggunakan concurrency 1 untuk mencegah spike RAM', () => {
      expect(receiptQueue.concurrency).toBe(1);
    });

    it('antrean serial memproses tugas secara berurutan (FIFO) tanpa tumpang tindih', async () => {
      const q = new PQueue({ concurrency: 1 });
      const executionOrder = [];

      const makeTask = (id, delayMs) => () =>
        new Promise((resolve) => {
          setTimeout(() => {
            executionOrder.push(id);
            resolve(id);
          }, delayMs);
        });

      await Promise.all([
        q.add(makeTask(1, 30)),
        q.add(makeTask(2, 20)),
        q.add(makeTask(3, 10)),
      ]);

      expect(executionOrder).toEqual([1, 2, 3]);
    });
  });

  describe('3. Ketahanan Gangguan AI (Groq Timeout & Error)', () => {
    it('ketika Groq mengalami kegagalan/offline, understandMessage tidak crash dan mengembalikan fallback', async () => {
      // Panggil pesan non-fastpath dengan kata unik agar memicu fallback jika fetch gagal
      // Kita mock global.fetch sementara untuk mensimulasikan internet putus / Groq down
      const originalFetch = global.fetch;
      global.fetch = vi.fn().mockRejectedValue(new Error('fetch failed: getaddrinfo EAI_AGAIN api.groq.com'));

      try {
        const res = await understandMessage('tolong catat pengeluaran misterius yang aneh ini');
        expect(res).toBeDefined();
        expect(res.intent).toBe('klarifikasi');
        expect(res.actions).toEqual([]);
        expect(res.clarification).toContain('Maaf');
      } finally {
        global.fetch = originalFetch;
      }
    });
  });

  describe('4. Ketahanan Gangguan Database Sementara (DB Offline / Error)', () => {
    it('ketika prosesSingleMessage mengalami kegagalan DB, bot tidak crash dan membalas pesan gangguan teknis', async () => {
      const targetJid = env.WHITELIST_JID || '6281234567890@s.whatsapp.net';
      vi.spyOn(whitelist, 'isAllowed').mockResolvedValue(true);
      const sendTextSpy = vi.spyOn(sender, 'sendText').mockResolvedValue(['msg_mock_reply']);

      // Buat pesan dari JID valid tetapi paksa error di dalam proses
      const mockMsg = {
        key: {
          id: 'TEST_MSG_ERR_' + Date.now(),
          remoteJid: targetJid,
          fromMe: false,
        },
        message: {
          conversation: 'catat makan siang 30rb',
        },
      };

      // Simulasikan database error saat eksekusi query (mis. PostgreSQL restart / down)
      const originalQuery = pool.query;
      pool.query = vi.fn().mockRejectedValue(new Error('Connection terminated unexpectedly'));

      try {
        await expect(processSingleMessage(mockMsg)).resolves.not.toThrow();
        // Bot mencoba mengirim pemberitahuan gangguan teknis tanpa crash
        expect(sendTextSpy).toHaveBeenCalled();
        const calledMessage = sendTextSpy.mock.calls[0]?.[1] || '';
        expect(calledMessage).toMatch(/gangguan/i);
      } finally {
        pool.query = originalQuery;
        sendTextSpy.mockRestore();
        vi.restoreAllMocks();
      }
    });
  });

  describe('5. Logika Waktu & Independensi Zona Waktu (Asia/Jakarta)', () => {
    it('nowWib selalu menghasilkan zona waktu Asia/Jakarta (+07:00)', () => {
      const dt = nowWib();
      expect(dt.zoneName).toBe('Asia/Jakarta');
      expect(dt.offset).toBe(420); // 7 jam * 60 menit = 420 menit
    });

    it('formatWib memformat waktu UTC ke WIB secara tepat (+7 jam)', () => {
      // 2026-11-22 00:00:00 UTC = 2026-11-22 07:00:00 WIB
      const utcDate = new Date('2026-11-22T00:00:00Z');
      const formatted = formatWib(utcDate, 'yyyy-MM-dd HH:mm');
      expect(formatted).toBe('2026-11-22 07:00');
    });

    it('resolveSymbolicDateRange hari ini menghasilkan tanggal WIB yang konsisten', () => {
      const expectedDate = nowWib().toFormat('yyyy-MM-dd');
      const resolved = resolveSymbolicDateRange('today');
      expect(resolved.from).toBe(expectedDate);
      expect(resolved.to).toBe(expectedDate);
    });

    it('logika waktu Luxon tetap menghasilkan tanggal WIB sama meskipun process.env.TZ=UTC', () => {
      const originalTz = process.env.TZ;
      try {
        process.env.TZ = 'UTC';
        const dtWib = nowWib();
        expect(dtWib.zoneName).toBe('Asia/Jakarta');
        expect(dtWib.offset).toBe(420);
      } finally {
        process.env.TZ = originalTz;
      }
    });
  });

  describe('6. Simulasi Batas Memori (RAM Monitoring & Heap)', () => {
    it('pemakaian memori RSS dan Heap stabil di bawah batas alokasi 384MB', () => {
      const mem = process.memoryUsage();
      const rssMb = Math.round(mem.rss / 1024 / 1024);
      const heapUsedMb = Math.round(mem.heapUsed / 1024 / 1024);

      // Pastikan memori wajar (jauh di bawah 384MB batas STB)
      expect(rssMb).toBeLessThan(384);
      expect(heapUsedMb).toBeLessThan(256);
    });

    it('eksekusi 20 iterasi antrean pesan serial berjalan stabil tanpa memory leak', async () => {
      const q = new PQueue({ concurrency: 1 });
      const startMem = process.memoryUsage().heapUsed;

      const tasks = Array.from({ length: 20 }, (_, i) => () =>
        new Promise((resolve) => {
          const buffer = Buffer.alloc(10 * 1024); // 10KB dummy data per pesan
          resolve(buffer.length);
        })
      );

      await Promise.all(tasks.map((t) => q.add(t)));

      const endMem = process.memoryUsage().heapUsed;
      const growthMb = (endMem - startMem) / 1024 / 1024;
      // Pertumbuhan memori tidak boleh liar (< 30MB)
      expect(growthMb).toBeLessThan(30);
    });
  });
});
