import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import sharp from 'sharp';
import path from 'node:path';
import { unlink, stat } from 'node:fs/promises';
import { uploadAcaraReceipt, acaraReceiptDir } from '../src/middleware/acaraReceipt.js';

test('muat naik resit sebenar disimpan di luar public; fail palsu ditolak', async () => {
    const app = express(), saved = [];
    app.post('/', uploadAcaraReceipt, (req, res) => { saved.push(req.file); res.json({ mime: req.file.mimetype }); });
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
        const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: 'white' } }).png().toBuffer();
        const body = new FormData(); body.append('resit', new Blob([png], { type: 'image/png' }), 'receipt.png');
        const response = await fetch(url, { method: 'POST', body });
        assert.equal(response.status, 200); assert.equal((await response.json()).mime, 'image/png');
        assert.equal(path.dirname(saved[0].path), path.resolve(acaraReceiptDir));
        assert.ok(!saved[0].path.includes(`${path.sep}public${path.sep}`));
        assert.ok((await stat(saved[0].path)).size > 0);
        const invalid = new FormData(); invalid.append('resit', new Blob(['not-an-image'], { type: 'image/png' }), 'receipt.png');
        assert.equal((await fetch(url, { method: 'POST', body: invalid })).status, 400);
    } finally {
        await new Promise(resolve => server.close(resolve));
        await Promise.all(saved.map(file => unlink(file.path)));
    }
});
