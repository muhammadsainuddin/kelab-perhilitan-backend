import test from 'node:test';
import assert from 'node:assert/strict';
import { bacaBil, keputusanBil, simpanStatusBil } from '../src/utils/semakanBil.js';
import { pilihanSukuFPX } from '../src/utils/yuranStatus.js';

test('suku paling awal mesti dibayar mengikut turutan tanpa pertindihan', () => {
    for (let n = 0; n <= 12; n += 3) {
        const pilihan = pilihanSukuFPX((1 << n) - 1);
        assert.deepEqual(pilihan, Array.from({ length: (12 - n) / 3 }, (_, i) =>
            ({ bulan_mula: n + 1, tempoh_bulan: 3 * (i + 1) })));
    }
    assert.deepEqual(pilihanSukuFPX(1), []);
    assert.deepEqual(pilihanSukuFPX(56), [{ bulan_mula: 1, tempoh_bulan: 3 }]);
    assert.deepEqual(pilihanSukuFPX(63 | 512), [{ bulan_mula: 7, tempoh_bulan: 3 }]);
});

test('pengesahan bank diutamakan, tiada data atau ralat tidak melepaskan bil', async () => {
    const page = '<b> This bill is inactive </b>';
    const tx = (p, s) => ({ billpaymentStatus: p, billStatus: s });
    assert.equal(keputusanBil([tx(4,0), tx('1','0')], page), 'BERJAYA');
    assert.equal(keputusanBil([tx(4,0), tx('2','0')], page), 'TIDAK_AKTIF');
    assert.equal(keputusanBil([tx(2,1)]), 'DIPROSES');
    assert.equal(keputusanBil([tx(4,1)], page), 'TIDAK_AKTIF');
    assert.equal(keputusanBil([tx(4,0)]), 'TIDAK_AKTIF');
    assert.equal(keputusanBil([tx(3,1)]), 'AKTIF');
    assert.equal(keputusanBil([],page), 'TIDAK_AKTIF');
    assert.equal(keputusanBil([]), 'TIDAK_PASTI');
    assert.equal(keputusanBil([tx(9,1)]), 'TIDAK_PASTI');
    assert.throws(() => keputusanBil({ error: true },page));
    const http = {
        get: async url => { assert.ok(url.endsWith('/bill1234')); return {data:page}; },
        post: async (url,params) => {
            assert.ok(url.endsWith('/api/getBillTransactions'));
            assert.equal(params.toString(),'billCode=bill1234');
            return { data: '  No data found!' };
        },
    };
    assert.equal(await bacaBil('bill1234',http), 'TIDAK_AKTIF');
    await assert.rejects(bacaBil('../invalid',http));
    await assert.rejects(bacaBil('bill1234',{...http, post: async()=>{throw Error('timeout')}}));
});

test('imbasan tidak boleh menulis semula resit berjaya atau menukar bil yang belum disahkan', async () => {
    const queries = [];
    const db = {query:async (sql,args)=>queries.push({sql,args})};
    for (const state of ['TIDAK_PASTI','BERJAYA']) await simpanStatusBil(db,'YURAN','code',state);
    assert.equal(queries.length,0);
    await simpanStatusBil(db,'YURAN','code','TIDAK_AKTIF');
    assert.match(queries[0].sql,/WHERE billCode = \? AND status IN \('PENDING','GAGAL'\)/);
    assert.match(queries[0].sql,/THEN 'GAGAL'/);
    assert.deepEqual(queries[0].args,['TIDAK_AKTIF','TIDAK_AKTIF','code']);
    await simpanStatusBil(db,'KEDAI','code','TIDAK_AKTIF');
    assert.match(queries[1].sql,/THEN 'DIBATALKAN'/);
});
