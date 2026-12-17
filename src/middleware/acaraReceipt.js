import multer from 'multer';
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const acaraReceiptDir = fileURLToPath(new URL('../../private/acara-resit/', import.meta.url));
const parser = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 4 } }).single('resit');
export const uploadAcaraReceipt = (req, res, next) => parser(req, res, async error => {
    if (error) return res.status(400).json({ success: false, message: 'Pilih satu resit sahaja, maksimum 20MB.' });
    if (!req.file) return res.status(400).json({ success: false, message: 'Sila pilih resit bayaran.' });
    try {
        let buffer = req.file.buffer;
        let ext, mime;
        if (req.file.mimetype === 'application/pdf' && buffer.subarray(0, 5).toString() === '%PDF-') { ext = '.pdf'; mime = 'application/pdf'; }
        else {
            buffer = await sharp(buffer).rotate().resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
            ext = '.png'; mime = 'image/png';
        }
        await fs.mkdir(acaraReceiptDir, { recursive: true });
        const filename = `${randomUUID()}${ext}`;
        const target = path.join(acaraReceiptDir, filename);
        await fs.writeFile(target, buffer);
        req.file = { filename, path: target, mimetype: mime };
        res.once('finish', () => { if (res.statusCode >= 400) void fs.unlink(target).catch(() => {}); });
        next();
    } catch { res.status(400).json({ success: false, message: 'Resit mesti gambar JPG, PNG, WEBP atau PDF yang sah.' }); }
});
