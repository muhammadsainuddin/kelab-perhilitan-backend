import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ensureAhliSchema } from '../src/utils/schema.js';
import { tahunYuranSemasa } from '../src/utils/yuranStatus.js';

test('resit manual hanya masuk Pendapatan sekali selepas semakan AJK', {
    skip: process.env.TEST_AHLI_DB !== '1',
}, async t => {
    const { default: db } = await import('../src/config/db.js');
    const { hantarManual, semakManual, senaraiManual } = await import('../src/controllers/yuranManualController.js');
    const c = await db.getConnection();
    t.after(async () => { c.destroy(); await db.end(); });
    // Kekalkan semua operasi transaksi pada sambungan jadual sementara.
    t.mock.method(db, 'query', c.query.bind(c));
    t.mock.method(db, 'getConnection', async () => c);
    t.mock.method(c, 'release', () => {});
    await c.query('CREATE TEMPORARY TABLE tetapan_sistem (kunci VARCHAR(50), nilai INT)');
    await c.query(`CREATE TEMPORARY TABLE users (no_kp VARCHAR(20), nama_pegawai TEXT, no_ahli TEXT,
        jenis_potongan TEXT, gred_penyandang_sspa TEXT, yuran_kelab_bulanan DECIMAL(10,2))`);
    await c.query('CREATE TEMPORARY TABLE pesanan_kedai (status_pesanan VARCHAR(20))');
    await c.query(`CREATE TEMPORARY TABLE sejarah_bayaran (
        no_kp VARCHAR(20) COLLATE utf8mb4_general_ci, status VARCHAR(20), tarikh_cipta DATE, tempoh_bulan INT)`);
    await c.query(`CREATE TEMPORARY TABLE transaksi_kewangan (id INT PRIMARY KEY AUTO_INCREMENT,
        jenis_aliran VARCHAR(10), kategori VARCHAR(20), amaun DECIMAL(10,2), tarikh_transaksi DATE,
        rujukan TEXT, nota TEXT, direkod_oleh TEXT)`);
    await ensureAhliSchema({ query: sql => c.query(sql.replace('CREATE TABLE', 'CREATE TEMPORARY TABLE')) });
    await c.query("INSERT INTO users (no_kp,nama_pegawai,yuran_kelab_bulanan) VALUES ('M','Ahli',7.5)");
    const file = { buffer: await sharp({ create: { width: 64, height: 128, channels: 3, background: 'pink' } }).png().toBuffer() };
    const form = { tarikh: '2025-02-01', rujukan: 'BANK-123', tahun_yuran: tahunYuranSemasa(), bulan_yuran: 1, tempoh_bulan: 3, amaun: '22.50' };
    async function call(fn, no_kp, body, id, expected = 200, bukti = file) {
        const res = { code: 200, set() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
        await fn({ user: { no_kp }, params: { id }, body, file: bukti }, res);
        assert.equal(res.code, expected, res.data.message);
        return res.data;
    }
    await call(hantarManual, 'M', form, null, 403);
    await c.query("INSERT INTO tetapan_sistem VALUES ('manual_enabled', 1)");
    await call(hantarManual, 'M', form, null, 400, { buffer: Buffer.from('invalid') });
    await call(hantarManual, 'M', { ...form, amaun: 1 }, null, 409);
    const awal = await call(hantarManual, 'M', form, null, 201);
    await call(hantarManual, 'M', form, null, 409);
    const [item] = (await call(senaraiManual, 'AJK')).data;
    assert.equal(item.status, 'MENUNGGU');
    assert.ok(!('resit' in item));
    const lulus = { status: 'LULUS' };
    await call(semakManual, 'M', lulus, awal.id, 403);
    await call(semakManual, 'AJK', { status: 'DITOLAK' }, awal.id, 400);
    await call(semakManual, 'AJK', { status: 'DITOLAK', sebab: 'Kabur' }, awal.id);
    const { id } = await call(hantarManual, 'M', form, null, 201);
    await c.query("INSERT INTO sejarah_bayaran (no_kp,status) VALUES ('M','PENDING')");
    await call(semakManual, 'AJK', lulus, id, 409);
    assert.equal((await c.query('SELECT no_ahli FROM users'))[0][0].no_ahli, null);
    await c.query("UPDATE sejarah_bayaran SET status='GAGAL' WHERE no_kp='M'");
    await c.query("UPDATE tetapan_sistem SET nilai=0 WHERE kunci='manual_enabled'");
    await call(semakManual, 'AJK', lulus, id);
    await call(semakManual, 'AJK', lulus, id, 409);
    assert.ok((await c.query('SELECT no_ahli FROM users'))[0][0].no_ahli);
    const [rows] = await c.query('SELECT * FROM transaksi_kewangan');
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].amaun), 22.5);
    assert.equal(rows[0].tempoh_bulan, 3);
    assert.equal(rows[0].direkod_oleh, 'AJK');
});
