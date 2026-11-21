/**
 * Modul Penanganan Media (Unduh & Resize Gambar Struk).
 * Sesuai prd.md §8.10 dan 06-fase6-fitur-lanjutan.md.
 */

import path from 'path';
import fs from 'fs/promises';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import PQueue from 'p-queue';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import env from '../config/env.js';
import { logger, baileysLogger } from '../utils/logger.js';
import { nowWib } from '../utils/time.js';

// Batasi konkurensi pemrosesan gambar menjadi 1 untuk menjaga penggunaan RAM di STB (2GB)
export const receiptQueue = new PQueue({ concurrency: 1 });

// Optimasi sharp untuk hemat RAM
sharp.concurrency(1);
sharp.cache(false);

/**
 * Memproses buffer gambar: resize maksimal 1024px, kompres JPEG kualitas 80,
 * dan simpan ke folder data/receipts/YYYY-MM/.
 *
 * @param {Buffer} buffer
 * @param {object} [opts]
 * @param {string} [opts.filename]
 * @returns {Promise<{ filePath: string, filename: string, size: number, width: number, height: number }>}
 */
export async function processAndSaveReceiptImage(buffer, opts = {}) {
  const dt = nowWib();
  const folderMonth = `${dt.year}-${String(dt.month).padStart(2, '0')}`;
  const receiptsDir = path.resolve(env.DATA_DIR, 'receipts', folderMonth);

  // Buat direktori jika belum ada
  await fs.mkdir(receiptsDir, { recursive: true });

  const filename = opts.filename || `${randomUUID()}.jpg`;
  const filePath = path.join(receiptsDir, filename);

  const processed = await sharp(buffer)
    .rotate() // Mengikuti orientasi EXIF
    .resize(1024, 1024, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80, progressive: true })
    .toBuffer({ resolveWithObject: true });

  await fs.writeFile(filePath, processed.data);

  logger.info(
    { filePath, width: processed.info.width, height: processed.info.height, size: processed.info.size },
    'Gambar struk berhasil dikompres dan disimpan'
  );

  return {
    filePath,
    filename,
    size: processed.info.size,
    width: processed.info.width,
    height: processed.info.height,
    data: processed.data,
  };
}

/**
 * Mengunduh media dari pesan WhatsApp Baileys.
 * @param {any} msg WebMessageInfo
 * @param {any} [sock]
 * @returns {Promise<Buffer>}
 */
export async function downloadReceiptMedia(msg, sock) {
  try {
    const buffer = await downloadMediaMessage(
      msg,
      'buffer',
      {},
      {
        logger: baileysLogger,
        reuploadRequest: sock?.updateMediaMessage,
      }
    );
    return buffer;
  } catch (err) {
    logger.error({ err: err.message }, 'Gagal mengunduh media dari pesan WhatsApp');
    throw new Error('Gagal mengunduh berkas gambar dari WhatsApp.');
  }
}

export default {
  receiptQueue,
  processAndSaveReceiptImage,
  downloadReceiptMedia,
};
