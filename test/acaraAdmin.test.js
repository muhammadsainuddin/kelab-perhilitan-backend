import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import * as config from '../src/utils/acaraConfig.js';
import { statusYuranSQL } from '../src/utils/yuranStatus.js';
import { acaraSaveError } from '../src/utils/acaraMigration.js';

// Jalankan controller sebenar dengan database simulasi; tiada sambungan ke database pengguna.
async function controller(query, connection) {
    const context = vm.createContext({ console });
    const modules = {
        '../utils/yuranStatus.js': new vm.SyntheticModule(['statusYuranSQL'], function () { this.setExport('statusYuranSQL', statusYuranSQL); }, { context }),
        '../utils/acaraMigration.js': new vm.SyntheticModule(['acaraSaveError'], function () { this.setExport('acaraSaveError', acaraSaveError); }, { context }),
        '../utils/acaraRuntime.js': new vm.SyntheticModule(['ensurePenyertaanSchema'], function () { this.setExport('ensurePenyertaanSchema', async () => {}); }, { context }),
        './acaraPendaftaranController.js': new vm.SyntheticModule(['daftarPeserta','batalPendaftaran','daftarPesertaAdmin'], function () { this.setExport('daftarPeserta', async () => {}); this.setExport('batalPendaftaran', async () => {}); this.setExport('daftarPesertaAdmin', async () => {}); }, { context }),
        '../config/db.js': new vm.SyntheticModule(['default'], function () { this.setExport('default', { query, getConnection: async () => connection }); }, { context }),
        '../utils/keahlianHelper.js': new vm.SyntheticModule(['semakStatusBerbayar'], function () { this.setExport('semakStatusBerbayar', async () => true); }, { context }),
        '../utils/acaraConfig.js': new vm.SyntheticModule(Object.keys(config), function () { for (const [name, value] of Object.entries(config)) this.setExport(name, value); }, { context }),
    };
    const module = new vm.SourceTextModule(await readFile(new URL('../src/controllers/acaraController.js', import.meta.url), 'utf8'), { context });
    await module.link(name => modules[name]);
    await module.evaluate();
    return module.namespace;
}
function response() {
    return { code: 200, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
}
test('cipta QR: SQL menyimpan QR berasingan daripada poster', async () => {
    let saved;
    const api = await controller(async (sql, params) => {
        if (/INSERT INTO acara/.test(sql)) {
            assert.equal((sql.match(/\?/g) || []).length, params.length);
            const names = sql.match(/INSERT INTO acara\s*\(([^)]+)\)/)[1].split(',').map(name => name.trim()).filter(name => name !== 'status');
            saved = Object.fromEntries(names.map((name, index) => [name, params[index]]));
            return [{ insertId: 42 }];
        }
        return [[]];
    });
    const res = response();
    await api.ciptaAcara({ body: { nama_acara: 'HARI KELUARGA PERHILITAN 2027', kategori_acara: 'HARI_KELUARGA', jenis_acara: 'SUKAN', kaedah_bayaran: 'QR_MANUAL', harga_seorang: '15', nama_penerima: 'Kelab', tarikh_acara: '2027-01-22', tarikh_tamat: '2027-01-23' }, files: [{ fieldname: 'poster', filename: 'poster.webp' }, { fieldname: 'qr_bayaran', filename: 'qr.png' }] }, res);
    assert.equal(res.code, 201);
    assert.equal(saved.poster, '["poster.webp"]');
    assert.equal(saved.qr_bayaran, 'qr.png');
    assert.equal(saved.harga_seorang, '15.00');
    assert.equal(saved.kategori_acara, 'HARI_KELUARGA');
    assert.equal(saved.jenis_acara, 'SOSIAL');
});
test('edit tanpa gambar mengekalkan QR dan kategori jantina', async () => {
    let updated;
    const existing = { id: 42, kategori_jantina: 'Perempuan', kaedah_bayaran: 'QR_MANUAL', harga_seorang: '15.00', nama_penerima: 'Kelab', qr_bayaran: 'qr.png', tarikh_acara: '2027-01-22' };
    const api = await controller(async (sql, params) => {
        if (sql === 'SELECT * FROM acara WHERE id = ?') return [[existing]];
        if (sql.startsWith('UPDATE acara SET')) {
            const names = sql.slice('UPDATE acara SET '.length).split(' WHERE')[0].split(', ').map(field => field.split(' =')[0]);
            updated = Object.fromEntries(names.map((name, index) => [name, params[index]]));
            return [{ affectedRows: 1 }];
        }
        return [[]];
    });
    const res = response();
    await api.kemaskiniAcara({ params: { id: 42 }, body: { nama_acara: 'Nama dikemas kini', qr_bayaran: 'forged.png' }, files: [] }, res);
    assert.equal(res.code, 200);
    assert.equal(updated.qr_bayaran, 'qr.png');
    assert.equal(updated.nama_acara, 'Nama dikemas kini');
    assert.equal(updated.kategori_jantina, undefined); // SQL tidak menimpa kategori asal.
});

test('cipta FPX menyimpan harga dan tidak menggunakan poster sebagai QR', async () => {
    let saved;
    const api = await controller(async (sql, params) => {
        if (/INSERT INTO acara/.test(sql)) {
            const names = sql.match(/INSERT INTO acara\s*\(([^)]+)\)/)[1].split(',').map(name => name.trim()).filter(name => name !== 'status');
            saved = Object.fromEntries(names.map((name, index) => [name, params[index]]));
            return [{ insertId: 43 }];
        }
        return [[]];
    });
    const res = response();
    await api.ciptaAcara({ body: { nama_acara: 'Hari Keluarga FPX', kategori_acara: 'HARI_KELUARGA', kaedah_bayaran: 'TOYYIBPAY_FPX', harga_seorang: '15' }, files: [{ fieldname: 'poster', filename: 'poster.webp' }] }, res);
    assert.equal(res.code, 201);
    assert.equal(saved.kaedah_bayaran, 'TOYYIBPAY_FPX');
    assert.equal(saved.harga_seorang, '15.00');
    assert.equal(saved.qr_bayaran, null);
    assert.equal(saved.poster, '["poster.webp"]');
});
test('padam acara mengunci acara dan menolak pemadaman rekod berbayar', async () => {
    const queries = []; let rolledBack = false, deleted = false;
    const connection = { beginTransaction: async () => {}, rollback: async () => { rolledBack = true; }, release() {},
        query: async sql => { queries.push(sql); if (sql.includes('kaedah_bayaran_snapshot')) return [[{ id: 7 }]]; if (sql.startsWith('DELETE')) deleted = true; return [[{ id: 1 }]]; } };
    const api = await controller(async () => [[]], connection);
    const res = response(); await api.padamAcara({ params: { id: 1 } }, res);
    assert.equal(res.code, 409); assert.equal(deleted, false); assert.equal(rolledBack, true);
    assert.match(queries[0], /FROM acara WHERE id = \? FOR UPDATE/);
});
test('admin tidak boleh membuang peserta berbayar melalui laluan lama', async () => {
    let changed = false;
    const connection = { beginTransaction: async () => {}, rollback: async () => {}, release() {},
        query: async sql => { if (sql.startsWith('SELECT')) return [[{ kaedah_bayaran_snapshot: 'QR_MANUAL' }]]; changed = true; return [{}]; } };
    const api = await controller(async () => [[]], connection);
    const res = response(); await api.padamPesertaAcara({ params: { id: 1 } }, res);
    assert.equal(res.code, 409); assert.equal(changed, false);
});


test('carian urusetia mengenal pasti pendaftaran aktif sahaja dan menolak parameter tidak sah', async () => {
    let searchSql;
    const api=await controller(async(sql,args)=>{
        if(sql.includes('AS sudah_daftar')){searchSql=sql;assert.equal(args[0],1);return [[{no_kp:'1231',nama_pegawai:'Ahli ujian',pendaftaran_id:7,sudah_daftar:1}]];}
        return [[]];
    });
    const invalid=response();await api.cariAhliUntukAcara({query:{q:['nama'],acara_id:'1'}},invalid);assert.equal(invalid.code,400);
    const wrongEvent=response();await api.cariAhliUntukAcara({query:{q:'nama',acara_id:'abc'}},wrongEvent);assert.equal(wrongEvent.code,400);
    const result=response();await api.cariAhliUntukAcara({query:{q:'Ahli',acara_id:'1'}},result);
    assert.equal(result.data.data[0].pendaftaran_id,7);assert.ok(searchSql.includes("pa.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')"));
    assert.ok(searchSql.includes('pa.tamat_bayaran < UTC_TIMESTAMP()'));assert.ok(searchSql.includes('u.saiz_baju'));
});
