import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ciptaChip, bacaChip, chipSedia } from '../src/utils/chip.js';

const id = randomUUID();
const brand = randomUUID();
const url = 'https://gate.chip-in.asia/api/v1/purchases/';
const checkout_url = 'https://gate.chip-in.asia/p/' + id + '/';
const row = { billCode: id, amaun: '22.50', rujukan_chip: 'ABC' };
const pesanan = { id, brand_id: brand, reference: 'ABC', is_test: false, type: 'purchase',
    purchase: { currency: 'MYR', total: 2250 }, status: 'paid', checkout_url,
    payment: { amount: 2250, currency: 'MYR', fee_amount: 75, is_outgoing: false } };

function semak(ubah) {
    return bacaChip(row, { async get(laluan, opts) {
        assert.equal(laluan, url + id + '/');
        assert.equal(opts.headers.Authorization, 'Bearer ujian');
        return { data: { ...pesanan, ...ubah } };
    } });
}

test.before(() => {
    Object.assign(process.env, { CHIP_SECRET_KEY: 'ujian', CHIP_BRAND_ID: brand,
        FRONTEND_URL: 'https://example.test', BACKEND_URL: 'https://api.example.test' });
});

test('CHIP menggunakan amaun sen, rujukan unik dan callback backend', async () => {
    assert.ok(chipSedia());
    const bil = await ciptaChip({ user: { emel: 'member@example.test', nama_pegawai: 'Ahli' },
        amaun: 22.5, keterangan: 'Jan hingga Mac' }, {
        async post(laluan, body, opts) {
            assert.equal(laluan, url);
            assert.equal(opts.maxRedirects, 0);
            assert.equal(body.brand_id, brand);
            assert.equal(body.purchase.products[0].price, 2250);
            assert.equal(body.purchase.due_strict, true);
            assert.equal(body.success_callback, 'https://api.example.test/api/bayaran/chip/callback');
            assert.equal(body.success_redirect, 'https://example.test/#/dashboard/yuran');
            assert.match(body.reference, /^[0-9a-f]{32}$/);
            return { data: { ...pesanan, status: 'created', reference: body.reference } };
        },
    });
    assert.equal(bil.billUrl, checkout_url);
    assert.equal(bil.billCode, id);
});

test('CHIP hanya mengesahkan pesanan sebenar dengan maklumat tepat', async () => {
    for (const status of ['paid', 'settled', 'cleared']) {
        assert.deepEqual(await semak({ status }), { status_bil: 'BERJAYA', caj: 0.75 });
    }
    for (const salah of [
        { id: randomUUID() }, { is_test: true }, { brand_id: randomUUID() }, { reference: 'lain' },
        { marked_as_paid: true }, { purchase: { currency: 'USD', total: 2250 } },
        { purchase: { currency: 'MYR', total: 1 } }, { payment: null },
        { payment: { ...pesanan.payment, amount: 1 } }, { payment: { ...pesanan.payment, currency: 'USD' } },
        { payment: { ...pesanan.payment, is_outgoing: true } },
    ]) await assert.rejects(semak(salah));
});

test('bil CHIP luput gagal, bil aktif boleh disambung dan bayaran tertunda tidak dikreditkan', async () => {
    for (const status of ['cancelled', 'expired']) assert.equal((await semak({ status })).status_bil, 'TIDAK_AKTIF');
    for (const status of ['pending_execute', 'hold', 'refunded', 'unknown']) assert.equal((await semak({ status })).status_bil, 'DIPROSES');
    assert.equal((await semak({ status: 'viewed' })).bill_url, checkout_url);
    await assert.rejects(semak({ status: 'created', checkout_url: 'https://example.test' }));
});
