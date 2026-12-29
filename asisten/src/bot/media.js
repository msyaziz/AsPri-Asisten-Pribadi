import path from 'path';
import fs from 'fs/promises';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import PQueue from 'p-queue';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import env from '../config/env.js';
import { logger, baileysLogger } from '../utils/logger.js';
import { nowWib } from '../utils/time.js';

export const receiptQueue = new PQueue({ concurrency: 1 });

sharp.concurrency(1);
sharp.cache(false);

export async function processAndSaveReceiptImage(buffer, opts = {}) {
  const dt = nowWib();
  const folderMonth = `${dt.year}-${String(dt.month).padStart(2, '0')}`;
  const receiptsDir = path.resolve(env.DATA_DIR, 'receipts', folderMonth);

  await fs.mkdir(receiptsDir, { recursive: true });

  const filename = opts.filename || `${randomUUID()}.jpg`;
  const filePath = path.join(receiptsDir, filename);

  const processed = await sharp(buffer)
    .rotate()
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
