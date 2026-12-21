import test from 'node:test';
import assert from 'node:assert/strict';
import { acaraColumns, createAcaraSchema, normalizeAcaraConfig, validateAcaraDates, jenisUntukKategori } from '../src/utils/acaraConfig.js';

const family = {
    kaedah_bayaran: 'QR_MANUAL', harga_seorang: '15.00', nama_penerima: 'Kelab PERHILITAN',
    tarikh_acara: '2027-01-22', tarikh_tamat: '2027-01-23', tarikh_tutup: '2027-01-20',
    tarikh_akhir_resit: '2027-01-21', tempoh_bayaran_jam: '24',
    senarai_aktiviti: JSON.stringify(['Battle of the Band', 'Karaoke antara PTJ', 'Majlis Makan Malam', 'Sukaneka', 'Cabutan bertuah']),
    nama_urusetia: 'Abdullah Zawawi', pakej_peserta: 'Tshirt, makan malam, sarapan dan makan tengah hari',
    perlu_saiz_baju: 'true', wajib_yuran_tahunan: 'false',
};
const qr = { filename: 'IMG-qr.png' };
test('Hari Keluarga: harga, lima aktiviti dan syarat disimpan', () => {
    const value = normalizeAcaraConfig(family, qr);
    assert.equal(value.harga_seorang, '15.00');
    assert.equal(value.qr_bayaran, qr.filename);
    assert.equal(JSON.parse(value.senarai_aktiviti).length, 5);
    assert.equal(value.wajib_yuran_tahunan, 0);
    assert.equal(value.perlu_saiz_baju, 1);
    assert.equal(value.tempoh_bayaran_jam, 24);
});
test('acara lama kekal percuma dan wajib yuran tahunan', () => {
    const value = normalizeAcaraConfig({});
    assert.equal(value.kaedah_bayaran, 'PERCUMA');
    assert.equal(value.harga_seorang, '0.00');
    assert.equal(value.wajib_yuran_tahunan, 1);
});
test('FPX menyimpan harga tanpa QR, penerima atau tetapan resit manual', () => {
    const value = normalizeAcaraConfig({ ...family, kaedah_bayaran: 'TOYYIBPAY_FPX', qr_bayaran: 'old-qr.png' });
    assert.equal(value.kaedah_bayaran, 'TOYYIBPAY_FPX');
    assert.equal(value.harga_seorang, '15.00');
    assert.equal(value.qr_bayaran, null);
    assert.equal(value.nama_penerima, null);
    assert.equal(value.arahan_bayaran, null);
    assert.equal(value.tarikh_akhir_resit, null);
    assert.equal(normalizeAcaraConfig(value).harga_seorang, '15.00');
    assert.throws(() => normalizeAcaraConfig({ ...value, kaedah_bayaran: 'QR_MANUAL' }), /QR/);
});
test('FPX menolak harga kosong, sifar dan pecahan tidak sah', () => {
    for (const harga_seorang of ['', '0', '-15', '15.001', '1e2']) {
        assert.throws(() => normalizeAcaraConfig({ kaedah_bayaran: 'TOYYIBPAY_FPX', harga_seorang }), { status: 400 });
    }
});
test('harga QR, penerima dan gambar wajib sah', () => {
    for (const price of ['', '0', '-1', '15.001', 'NaN', '1e2', '100000000']) {
        assert.throws(() => normalizeAcaraConfig({ ...family, harga_seorang: price }, qr), { status: 400 });
    }
    assert.throws(() => normalizeAcaraConfig(family), /QR/);
    assert.throws(() => normalizeAcaraConfig({ ...family, nama_penerima: ' ' }, qr), /penerima/);
});
test('edit mengekalkan QR dan tukar ke percuma membersihkan tetapan bayaran', () => {
    const existing = normalizeAcaraConfig(family, qr);
    assert.equal(normalizeAcaraConfig({ ...family, ...existing }).qr_bayaran, qr.filename);
    const free = normalizeAcaraConfig({ ...family, ...existing, kaedah_bayaran: 'PERCUMA' });
    assert.equal(free.qr_bayaran, null);
    assert.equal(free.tarikh_akhir_resit, null);
    assert.equal(free.harga_seorang, '0.00');
});
test('tarikh sebenar, susunan tarikh dan tempoh bayaran disahkan', () => {
    for (const date of ['2027-02-29', '2027-13-01', '2027-01-22T00:00:00Z']) {
        assert.throws(() => validateAcaraDates({ tarikh_acara: date }), { status: 400 });
    }
    for (const override of [{ tarikh_tamat: '2027-01-21' }, { tarikh_tutup: '2027-01-24' }, { tarikh_akhir_resit: '2027-01-19' }, { tarikh_akhir_resit: '2027-01-24' }, { tempoh_bayaran_jam: '1.5' }, { tempoh_bayaran_jam: 0 }, { tempoh_bayaran_jam: 169 }]) {
        assert.throws(() => normalizeAcaraConfig({ ...family, ...override }, qr), { status: 400 });
    }
});
test('tolak aktiviti bukan senarai dan nilai boolean tidak sah', () => {
    for (const value of ['{}', 'null', '[1]', 'invalid']) assert.throws(() => normalizeAcaraConfig({ senarai_aktiviti: value }), { status: 400 });
    assert.throws(() => normalizeAcaraConfig({ wajib_yuran_tahunan: 'maybe' }), { status: 400 });
});
test('migration dikongsi antara request; duplicate column dibenarkan', async () => {
    let calls = 0;
    const ready = createAcaraSchema({ query: async sql => { if (sql.startsWith('SHOW')) return [[]]; calls++; throw Object.assign(new Error(), { code: 'ER_DUP_FIELDNAME' }); } });
    await Promise.all([ready(), ready()]);
    assert.equal(calls, Object.keys(acaraColumns).length);
    await ready();
    assert.equal(calls, Object.keys(acaraColumns).length);
});
test('kategori hari keluarga dan kursus serasi dengan jenis acara sedia ada', () => {
    assert.equal(normalizeAcaraConfig({ kategori_acara: 'HARI_KELUARGA' }).kategori_acara, 'HARI_KELUARGA');
    assert.equal(normalizeAcaraConfig({ kategori_acara:'HARI_KELUARGA', perlu_saiz_baju:'false' }).perlu_saiz_baju, 1);
    assert.equal(normalizeAcaraConfig({ kategori_acara:'JAMUAN', perlu_saiz_baju:'false' }).perlu_saiz_baju, 0);
    assert.equal(jenisUntukKategori('HARI_KELUARGA'), 'SOSIAL');
    assert.equal(jenisUntukKategori('KURSUS'), 'MESYUARAT');
    assert.equal(normalizeAcaraConfig({ jenis_acara: 'SUKAN' }).kategori_acara, 'SUKAN');
    assert.throws(() => normalizeAcaraConfig({ kategori_acara: 'tidak sah' }), { status: 400 });
});
test('migration gagal boleh dicuba semula dan ralat tidak disembunyikan', async () => {
    let failed = false;
    const ready = createAcaraSchema({ query: async () => { if (!failed) { failed = true; throw new Error('DB unavailable'); } return [[]]; } });
    await assert.rejects(ready(), /DB unavailable/);
    await ready();
});
