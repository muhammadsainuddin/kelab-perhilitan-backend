import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureAhliSchema } from '../src/utils/schema.js';
import { manualYuranSQL, statusYuranSQL } from '../src/utils/yuranStatus.js';

test('migrasi ahli hanya menambah kolum yang tiada dan melaporkan ralat akses', async () => {
    const changes = [];
    const db = { query: async sql => {
        if (sql.startsWith('SHOW')) return [[{ Field: 'jawatan_kelab' }, { Field: 'no_kp_pihak' }]];
        changes.push(sql);
        return [{}];
    }};
    await ensureAhliSchema(db);
    assert.deepEqual(changes.filter(sql => sql.startsWith('ALTER')).map(sql => sql.split('`')[3]), ['is_paid_override', 'tahun_yuran', 'bulan_yuran', 'tempoh_bulan', 'no_resit', 'gerbang', 'rujukan_chip', 'bulan_fpx', 'status_bil', 'status_bil']);
    const denied = Object.assign(new Error('permission denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
    await assert.rejects(ensureAhliSchema({ query: async sql => {
        if (sql.startsWith('SHOW')) return [[]];
        throw denied;
    }}), { code: denied.code });
});

test('skema lama dan collation KP berbeza mengekalkan status yuran selepas restart', {
    skip: process.env.TEST_AHLI_DB !== '1',
}, async t => {
    const { default: db } = await import('../src/config/db.js');
    const c = await db.getConnection();
    t.after(async () => { c.destroy(); await db.end(); });
    await c.query(`CREATE TEMPORARY TABLE users (
        no_kp VARCHAR(20) COLLATE utf8mb4_unicode_ci, jenis_potongan VARCHAR(50))`);
    await c.query('CREATE TEMPORARY TABLE pesanan_kedai (id INT, status_pesanan VARCHAR(20))');
    await c.query(`CREATE TEMPORARY TABLE sejarah_bayaran (
        no_kp VARCHAR(20) COLLATE utf8mb4_general_ci, status VARCHAR(20), tarikh_cipta DATE, tempoh_bulan INT)`);
    await c.query(`CREATE TEMPORARY TABLE transaksi_kewangan (
        jenis_aliran VARCHAR(10), kategori VARCHAR(20), amaun DECIMAL(10,2), tarikh_transaksi DATE)`);
    await c.query("INSERT INTO users VALUES ('A',NULL),('B',NULL),('C','Potongan Biro angkasa'),('D',NULL)");
    await c.query("INSERT INTO sejarah_bayaran VALUES ('A','BERJAYA','2026-01-01',12)");
    await c.query("INSERT INTO sejarah_bayaran VALUES ('B','TIDAK_AKTIF','2026-01-01',3)");
    await ensureAhliSchema({ query: sql => c.query(sql.replace('CREATE TABLE', 'CREATE TEMPORARY TABLE')) });
    const [[bil]] = await c.query("SELECT status, status_bil FROM sejarah_bayaran WHERE no_kp='B'");
    assert.deepEqual(bil, { status: 'GAGAL', status_bil: 'TIDAK_AKTIF' });
    await c.query("UPDATE users SET is_paid_override = 0 WHERE no_kp = 'C'");
    await c.query("INSERT INTO transaksi_kewangan (jenis_aliran,kategori,amaun,tarikh_transaksi,no_kp_pihak) VALUES ('MASUK','YURAN',60,'2026-01-01','B')");
    await ensureAhliSchema({ query: sql => c.query(sql.replace('CREATE TABLE', 'CREATE TEMPORARY TABLE')) });
    const [rows] = await c.query(`SELECT ${statusYuranSQL('u','2026','12')} AS paid,
        ${manualYuranSQL('u','2026')} AS manual_paid FROM users u ORDER BY u.no_kp`);
    assert.deepEqual(rows.map(r => [r.paid, r.manual_paid]), [[1,0],[1,1],[0,0],[0,0]]);
});
