import { Router } from 'express';
import fs from 'fs';
import { getReceiptById } from '../../services/receipts.js';
import { logger } from '../../utils/logger.js';

export const receiptsRouter = Router();

// GET /api/receipts/:id
receiptsRouter.get('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID struk tidak valid.' },
    });
  }

  try {
    const receipt = await getReceiptById(id);
    if (!receipt) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'Struk tidak ditemukan.' },
      });
    }
    res.json({ ok: true, data: receipt });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: { code: 'GET_RECEIPT_FAILED', message: err.message },
    });
  }
});

// GET /api/receipts/:id/image
receiptsRouter.get('/:id/image', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    return res.status(400).json({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'ID struk tidak valid.' },
    });
  }

  try {
    const receipt = await getReceiptById(id);
    if (!receipt || !receipt.file_path) {
      return res.status(404).json({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'Berkas struk tidak ditemukan.' },
      });
    }

    if (!fs.existsSync(receipt.file_path)) {
      return res.status(404).json({
        ok: false,
        error: { code: 'FILE_NOT_FOUND', message: 'Berkas gambar fisik struk tidak ada di disk.' },
      });
    }

    res.setHeader('Content-Type', 'image/jpeg');
    const readStream = fs.createReadStream(receipt.file_path);
    readStream.pipe(res);
  } catch (err) {
    logger.error({ err: err.message, receiptId: id }, 'Gagal streaming gambar struk');
    res.status(500).json({
      ok: false,
      error: { code: 'STREAM_RECEIPT_FAILED', message: err.message },
    });
  }
});

export default receiptsRouter;
