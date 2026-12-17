import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { upload } from './uploadMiddleware.js';

export const uploadAcara = (req, res, next) => {
    upload.fields([{ name: 'poster', maxCount: 5 }, { name: 'qr_bayaran', maxCount: 1 }])(req, res, async error => {
        req.files = Object.values(req.files || {}).flat();
        const cleanup = () => Promise.all(req.files.map(file => fs.unlink(file.path).catch(() => {})));
        res.once('finish', () => { if (res.statusCode >= 400) void cleanup(); });
        if (error) return res.status(400).json({ success: false, message: error.code === 'LIMIT_FILE_SIZE' ? 'Saiz gambar maksimum 20MB.' : 'Muat naik maksimum 5 poster dan 1 gambar QR sahaja.' });
        try {
            for (const file of req.files) {
                const metadata = await sharp(file.path).metadata();
                if (!['jpeg', 'png', 'webp', 'gif'].includes(metadata.format)) throw new Error('Format gambar tidak disokong.');
                if (file.fieldname === 'qr_bayaran') {
                    // PNG tanpa kehilangan kualiti; jangan kecilkan atau mampatkan QR seperti poster.
                    const target = path.join(path.dirname(file.path), `${path.parse(file.filename).name}.png`);
                    const buffer = await sharp(file.path).rotate().png().toBuffer();
                    await fs.writeFile(target, buffer);
                    if (target !== file.path) await fs.unlink(file.path);
                    file.path = target;
                    file.filename = path.basename(target);
                    file.mimetype = 'image/png';
                }
            }
            next();
        } catch {
            res.status(400).json({ success: false, message: 'Fail mesti gambar JPG, PNG, WEBP atau GIF yang sah.' });
        }
    });
};
