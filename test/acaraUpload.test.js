import test from 'node:test';
import assert from 'node:assert/strict';
import { unlink } from 'node:fs/promises';
import express from 'express';
import sharp from 'sharp';
import { uploadAcara } from '../src/middleware/acaraUpload.js';
import { mampatGambar } from '../src/middleware/uploadMiddleware.js';

test('multipart sebenar: 5 poster dan 1 QR disimpan berasingan; PDF ditolak', async () => {
    const app = express();
    const files = [];
    app.post('/', uploadAcara, mampatGambar, (req, res) => {
        files.push(...req.files);
        res.json(req.files.map(file => ({ field: file.fieldname, filename: file.filename })));
    });
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    const url = `http://127.0.0.1:${server.address().port}/`;
    try {
        const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer();
        const form = new FormData();
        for (let i = 0; i < 5; i++) form.append('poster', new Blob([png], { type: 'image/png' }), `poster${i}.png`);
        form.append('qr_bayaran', new Blob([png], { type: 'image/png' }), 'qr.png');
        const res = await fetch(url, { method: 'POST', body: form });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.filter(file => file.field === 'poster').length, 5);
        assert.match(data.find(file => file.field === 'qr_bayaran').filename, /\.png$/);
        const qr = files.find(file => file.fieldname === 'qr_bayaran');
        const metadata = await sharp(qr.path).metadata();
        assert.equal(metadata.width, 64);
        assert.equal(metadata.format, 'png');
        const invalid = new FormData();
        invalid.append('qr_bayaran', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'qr.pdf');
        const rejected = await fetch(url, { method: 'POST', body: invalid });
        assert.equal(rejected.status, 400);
        assert.match((await rejected.json()).message, /gambar/);
    } finally {
        await new Promise(resolve => server.close(resolve));
        await Promise.all(files.map(file => unlink(file.path).catch(() => {})));
    }
});
