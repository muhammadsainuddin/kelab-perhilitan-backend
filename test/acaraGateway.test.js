import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { renderEmail } from '../src/utils/emailTemplate.js';

async function gateway(env = {}) {
    const calls = [];
    const context = vm.createContext({ console, URLSearchParams, process: { env: { TOYYIBPAY_URL: 'https://dev.toyyibpay.com/index.php/api/createBill', SECRET_KEY: 'test-secret', CATEGORY_CODE_KEDAI: 'kedai', CATEGORY_CODE_ACARA: 'acara', ...env } } });
    const modules = {
        axios: new vm.SyntheticModule(['default'], function () { this.setExport('default', { post: async (url, body, options) => {
            calls.push({ url, body: new URLSearchParams(body), options });
            return { data: url.endsWith('createBill') ? [{ BillCode: 'sandbox123' }] : url.endsWith('inactiveBill') ? { status: 'success' } : [{ billpaymentStatus: '1', billpaymentAmount: '60.00', billExternalReferenceNo: 'ACARA-123' }] };
        } }); }, { context }),
        dotenv: new vm.SyntheticModule(['default'], function () { this.setExport('default', { config() {} }); }, { context }),
        './emailTemplate.js': new vm.SyntheticModule(['renderEmail'], function () { this.setExport('renderEmail', renderEmail); }, { context }),
    };
    const module = new vm.SourceTextModule(await readFile(new URL('../src/utils/toyyibpay.js', import.meta.url), 'utf8'), { context });
    await module.link(name => modules[name]); await module.evaluate();
    return { api: module.namespace, calls };
}
test('bil acara FPX menggunakan kategori acara, jumlah sen dan caj pemilik', async () => {
    const { api, calls } = await gateway();
    const bill = await api.janaBilFPX({ jenis: 'ACARA', amaun: '60.00', keterangan: 'Hari Keluarga: PIW & Wetland', referenceNo: 'ACARA-123', user: { nama_pegawai: 'Peserta', emel: 'test@example.com', phone: '0123456789' }, callbackUrl: 'https://backend.example/api/acara/fpx/callback', returnUrl: 'https://frontend.example/#/dashboard/aktiviti?pendaftaran=1' });
    assert.equal(bill.billUrl, 'https://dev.toyyibpay.com/sandbox123');
    assert.equal(calls[0].body.get('categoryCode'), 'acara');
    assert.equal(calls[0].body.get('billAmount'), '6000');
    assert.equal(calls[0].body.has('billContentEmail'), false);
    assert.equal(calls[0].body.get('billPaymentChannel'), '0');
    assert.equal(calls[0].body.get('billChargeToCustomer'), '');
    assert.equal(calls[0].body.get('billExternalReferenceNo'), 'ACARA-123');
    assert.match(calls[0].body.get('billReturnUrl'), /#\/dashboard\/aktiviti\?pendaftaran=1/);
    assert.match(calls[0].body.get('billDescription'), /^[a-zA-Z0-9 _]+$/);
    assert.equal(calls[0].options.timeout, 15000);
});
test('resit yuran FPX menggunakan templat ringkas tanpa lampiran atau dokumen bersarang', async () => {
    const { api, calls } = await gateway({ CATEGORY_CODE_YURAN: 'yuran' });
    await api.janaBilFPX({
        jenis: 'YURAN', amaun: 30, keterangan: 'Yuran 3 bulan', referenceNo: 'YURAN-001',
        user: { nama_pegawai: 'A & B', emel: 'ahli@example.com' },
        returnUrl: 'https://frontend.example', callbackUrl: 'https://backend.example',
    });
    const html = calls[0].body.get('billContentEmail');
    assert.match(html, /Resit rasmi pembayaran/);
    assert.match(html, /Yuran 3 bulan/);
    assert.match(html, /YURAN-001/);
    assert.match(html, /RM 30\.00/);
    assert.match(html, /A &amp; B/);
    assert.doesNotMatch(html, /cid:|<html|<body/);
});
test('semakan transaksi acara menghantar secret key pemilik; bil boleh ditutup sebelum dijana semula', async () => {
    const { api, calls } = await gateway();
    const rows = await api.transaksiBilAcara('sandbox123');
    assert.equal(rows[0].billpaymentAmount, '60.00');
    assert.equal(calls[0].body.get('userSecretKey'), 'test-secret');
    assert.equal(await api.tutupBilAcara('sandbox123'), true);
    assert.match(calls[1].url, /inactiveBill$/);
});
test('kategori acara kosong menggunakan kategori kedai; kunci kosong tidak mencipta bil', async () => {
    const data = { jenis: 'ACARA', amaun: 15, keterangan: 'Acara', referenceNo: 'ACARA-1', user: {} };
    const fallback = await gateway({ CATEGORY_CODE_ACARA: '' }); await fallback.api.janaBilFPX(data);
    assert.equal(fallback.calls[0].body.get('categoryCode'), 'kedai');
    const invalid = await gateway({ SECRET_KEY: '' });
    await assert.rejects(invalid.api.janaBilFPX(data), /belum lengkap/); assert.equal(invalid.calls.length, 0);
});
