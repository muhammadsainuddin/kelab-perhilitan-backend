import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import express from 'express';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';

test('resit hanya boleh dibaca pemilik atau admin; callback menyemak bil walaupun status palsu dihantar', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'acara-receipt-test-'));
    const callbacks = [];
    const context = vm.createContext({ console });
    const modules = {
        '../config/db.js': new vm.SyntheticModule(['default'], function () { this.setExport('default', { query: async () => [[{ no_kp: 'owner', resit_file: 'receipt.pdf', resit_mime: 'application/pdf' }]] }); }, { context }),
        'node:path': new vm.SyntheticModule(['default'], function () { this.setExport('default', path); }, { context }),
        '../utils/acaraRuntime.js': new vm.SyntheticModule(['registration','ensurePenyertaanSchema'], function () { this.setExport('ensurePenyertaanSchema', async () => {}); this.setExport('registration', { syncBill: async code => { callbacks.push(code); return 'MENUNGGU_BAYARAN'; } }); }, { context }),
        '../middleware/acaraReceipt.js': new vm.SyntheticModule(['acaraReceiptDir'], function () { this.setExport('acaraReceiptDir', dir); }, { context }),
    };
    const module = new vm.SourceTextModule(await readFile(new URL('../src/controllers/acaraPendaftaranController.js', import.meta.url), 'utf8'), { context });
    await module.link(name => modules[name]); await module.evaluate();
    const api = module.namespace;
    const app = express();
    app.get('/resit/:id', (req, res, next) => { req.user = { no_kp: req.headers['x-user'], role: req.headers['x-role'] || 'Ahli' }; next(); }, api.bacaResitAcara);
    app.post('/callback', express.urlencoded({ extended: false }), api.callbackFpxAcara);
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
        await writeFile(path.join(dir, 'receipt.pdf'), '%PDF-1.4\nprivate receipt');
        assert.equal((await fetch(`${url}/resit/1`, { headers: { 'x-user': 'other' } })).status, 404);
        const owner = await fetch(`${url}/resit/1`, { headers: { 'x-user': 'owner' } });
        assert.equal(owner.status, 200); assert.match(owner.headers.get('cache-control'), /no-store/); assert.match(await owner.text(), /private receipt/);
        assert.equal((await fetch(`${url}/resit/1`, { headers: { 'x-user': 'admin', 'x-role': 'Bendahari' } })).status, 200);
        const callback = await fetch(`${url}/callback`, { method: 'POST', body: new URLSearchParams({ billcode: 'bill123', status_id: '1', amount: '0.01' }) });
        assert.equal(callback.status, 200); assert.deepEqual(callbacks, ['bill123']);
        assert.equal((await fetch(`${url}/callback`, { method: 'POST', body: new URLSearchParams({ status_id: '1' }) })).status, 400);
    } finally {
        await new Promise(resolve => server.close(resolve));
        assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep + 'acara-receipt-test-'));
        await rm(dir, { recursive: true });
    }
});
