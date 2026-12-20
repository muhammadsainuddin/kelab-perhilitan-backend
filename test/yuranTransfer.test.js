import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { statusYuranSQL, manualYuranSQL, validateYuranPendapatan } from '../src/utils/yuranStatus.js';
import * as yuranStatus from '../src/utils/yuranStatus.js';

test('bil FPX menggunakan kadar ahli dan tempoh sah dalam baki tahun', async () => {
    const context = vm.createContext({ console, process: { env: {} } });
    const ahli = { yuran_kelab_bulanan: '7.50', bulan_dibayar: 0 };
    const bil = [], rekod = [];
    const db = { async query(sql, params) {
        if (sql.includes('TIMESTAMPDIFF')) return [[]];
        if (sql.includes('SELECT nama_pegawai')) return [[ahli]];
        if (sql.includes('INSERT INTO sejarah_bayaran')) rekod.push(params);
        else throw Error(sql);
    } };
    const imports = {
        '../utils/yuranStatus.js': yuranStatus,
        '../config/db.js': { default: db },
        '../utils/toyyibpay.js': { janaBilFPX: async data => {
            bil.push(data);
            return { billCode: 'FPX', billUrl: '/test' };
        }, semakTransaksiBil: null },
        '../utils/paymentSync.js': { prosesYuranBerjaya: null },
        '../utils/systemSettings.js': { toyyibPayAktif: async () => true, responsToyyibPayDitutup: null }
    };
    const source = await readFile(new URL('../src/controllers/bayaranController.js', import.meta.url), 'utf8');
    const controller = new vm.SourceTextModule(source, { context });
    await controller.link(name => new vm.SyntheticModule(Object.keys(imports[name]), function () {
        for (const [key, value] of Object.entries(imports[name])) this.setExport(key, value);
    }, { context }));
    await controller.evaluate();
    const cuba = async tempoh_bulan => {
        const res = { status(code) { this.code = code; return this; }, json() {} };
        await controller.namespace.ciptaBil({ user: { no_kp: 'A' }, body: { jenis_bayaran: 'YURAN', amaun: 1, tempoh_bulan } }, res);
        return res.code;
    };
    for (const bulan of [3, 6, 9, 12]) {
        assert.equal(await cuba(bulan), 200);
        assert.equal(bil.at(-1).amaun, bulan * 7.5);
        assert.equal(rekod.at(-1).at(-1), bulan);
    }
    ahli.bulan_dibayar = 9;
    for (const bulan of [0, 1, 4, 6, 9, 12, -3, '3', null]) assert.equal(await cuba(bulan), 400);
    assert.equal(bil.length, 4);
    assert.equal(await cuba(3), 200);
    assert.match(bil.at(-1).keterangan, /10-12/);
});

// SQLite melaksanakan CASE/EXISTS sebenar; hanya sintaks charset MySQL dinormalkan untuk ujian.
export const sqliteSQL = sql => sql.replace(/CONVERT\(([^()]+) USING utf8mb4\) COLLATE utf8mb4_unicode_ci/g, '$1');
export function fixture() {
    const db = new DatabaseSync(':memory:');
    db.function('YEAR', value => value ? Number(String(value).slice(0, 4)) : null);
    db.function('DATE_FORMAT', (value, format) => String(value || '').slice(0, 10));
    db.exec(`CREATE TABLE users (no_kp TEXT PRIMARY KEY, jenis_potongan TEXT, is_paid_override INTEGER);
        CREATE TABLE sejarah_bayaran (no_kp TEXT, status TEXT, tarikh_cipta TEXT, tempoh_bulan INTEGER DEFAULT 12);
        CREATE TABLE transaksi_kewangan (id INTEGER PRIMARY KEY, no_kp_pihak TEXT, jenis_aliran TEXT, kategori TEXT, amaun REAL,
            tarikh_transaksi TEXT, nota TEXT, rujukan TEXT, penerima_bayaran TEXT, direkod_oleh TEXT, acara_khas_id INTEGER, fail_dokumen TEXT);
        CREATE TABLE log_edit_transaksi (transaksi_id INTEGER, diedit_oleh TEXT, sebelum TEXT, selepas TEXT);
        INSERT INTO users VALUES ('A','Bayar secara manual',NULL),('B','Bayar secara manual',NULL),('C','Potongan Biro angkasa',NULL);`);
    const paid = (kp, bulan = 12) => Number(db.prepare(sqliteSQL(`SELECT ${statusYuranSQL('u', '2026', bulan)} AS paid FROM users u WHERE no_kp = ?`)).get(kp).paid);
    const income = (kp = 'A', category = 'YURAN', year = '2026', jenis = 'MASUK') => db.prepare('INSERT INTO transaksi_kewangan (no_kp_pihak,jenis_aliran,kategori,amaun,tarikh_transaksi) VALUES (?,?,?,?,?)').run(kp, jenis, category, 60, `${year}-12-12`);
    const adapter = { query: async (sql, args = []) => {
        const statement = db.prepare(sqliteSQL(sql));
        if (/^\s*SELECT/i.test(sql)) return [statement.all(...args)];
        const result = statement.run(...args); return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
    } };
    return { db, paid, income, adapter };
}
test('pendapatan yuran ahli menjadikan ahli berbayar tanpa rekod FPX atau kutipan kedua', () => {
    const { db, paid, income } = fixture();
    try {
        assert.equal(paid('A'), 0); income(); assert.equal(paid('A'), 1); assert.equal(paid('B'), 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sejarah_bayaran').get().n, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaksi_kewangan').get().n, 1);
        const row = db.prepare(sqliteSQL(`SELECT ${manualYuranSQL('u','2026')} AS manual FROM users u WHERE no_kp = 'A'`)).get();
        assert.equal(row.manual, 1);
    } finally { db.close(); }
});
test('edit ahli, kategori atau padam pendapatan mengira semula status secara automatik', () => {
    const { db, paid, income } = fixture();
    try {
        income(); db.exec("UPDATE transaksi_kewangan SET no_kp_pihak = 'B'"); assert.equal(paid('A'), 0); assert.equal(paid('B'), 1);
        db.exec("UPDATE transaksi_kewangan SET kategori = 'ACARA'"); assert.equal(paid('B'), 0);
        db.exec("UPDATE transaksi_kewangan SET kategori = 'YURAN'"); assert.equal(paid('B'), 1);
        db.exec('DELETE FROM transaksi_kewangan'); assert.equal(paid('B'), 0);
    } finally { db.close(); }
});
test('kutipan kolektif, bayaran acara, perbelanjaan dan yuran tahun lain tidak meluluskan yuran semasa', () => {
    const { db, paid, income } = fixture();
    try {
        income(null); income('A','ACARA'); income('A','YURAN','2025'); income('A','YURAN','2026','KELUAR');
        assert.equal(paid('A'), 0);
    } finally { db.close(); }
});
test('FPX terkumpul dari Januari hingga bulan semasa dalam sesi yang sama', () => {
    const { db, paid } = fixture();
    try {
        db.exec(`INSERT INTO sejarah_bayaran VALUES
            ('A','BERJAYA','2025-12-01',12), ('A','BERJAYA','2026-02-01',3),
            ('A','PENDING','2026-03-01',6), ('A','GAGAL','2026-03-01',3)`);
        assert.equal(paid('A', 3), 1);
        assert.equal(paid('A', 4), 0);
        db.exec("UPDATE sejarah_bayaran SET status = 'BERJAYA' WHERE status = 'PENDING'");
        assert.equal(paid('A', 9), 1);
        assert.equal(paid('A', 10), 0);
        db.exec("INSERT INTO sejarah_bayaran VALUES ('A','BERJAYA','2026-10-01',3)");
        assert.equal(paid('A', 12), 1);
    } finally { db.close(); }
});
test('status Biro, FPX dan override Super Admin dikekalkan', () => {
    const { db, paid, income } = fixture();
    try {
        assert.equal(paid('C'), 1);
        db.exec("INSERT INTO sejarah_bayaran(no_kp,status,tarikh_cipta) VALUES ('A','BERJAYA','2026-01-01')"); assert.equal(paid('A'), 1);
        income('B'); db.exec("UPDATE users SET is_paid_override = 0 WHERE no_kp = 'B'"); assert.equal(paid('B'), 0);
        db.exec("UPDATE users SET is_paid_override = 1 WHERE no_kp = 'B'; DELETE FROM transaksi_kewangan"); assert.equal(paid('B'), 1);
        db.exec("DELETE FROM sejarah_bayaran; INSERT INTO sejarah_bayaran(no_kp,status,tarikh_cipta) VALUES ('A','PENDING','2026-01-01')"); assert.equal(paid('A'), 0);
    } finally { db.close(); }
});
test('pautan ahli sah dan tarikh sebenar diperiksa; kutipan kolektif kekal dibenarkan', async () => {
    const { db, adapter } = fixture();
    try {
        assert.equal(await validateYuranPendapatan(adapter, { jenis: 'MASUK', kategori: 'YURAN', no_kp_pihak: 'A', tarikh: '2026-12-12' }), 2026);
        await assert.rejects(validateYuranPendapatan(adapter, { jenis: 'MASUK', kategori: 'YURAN', no_kp_pihak: 'UNKNOWN' }), { status: 400 });
        await assert.rejects(validateYuranPendapatan(adapter, { jenis: 'MASUK', kategori: 'YURAN', no_kp_pihak: 'A', tarikh: '2026-02-30' }), { status: 400 });
        assert.equal(await validateYuranPendapatan(adapter, { jenis: 'MASUK', kategori: 'YURAN' }), null);
        assert.equal(await validateYuranPendapatan(adapter, { jenis: 'KELUAR', kategori: 'YURAN', no_kp_pihak: 'UNKNOWN' }), null);
    } finally { db.close(); }
});
test('laluan Pendapatan sebenar menyimpan, mengedit dan memadam yuran tanpa memerlukan update status berasingan', async () => {
    const { db, paid, adapter } = fixture();
    const context = vm.createContext({ console });
    const modules = {
        '../utils/yuranStatus.js': new vm.SyntheticModule(['validateYuranPendapatan'], function () { this.setExport('validateYuranPendapatan', validateYuranPendapatan); }, { context }),
        '../config/db.js': new vm.SyntheticModule(['default'], function () { this.setExport('default', adapter); }, { context }),
        fs: new vm.SyntheticModule(['default'], function () { this.setExport('default', { unlink() {} }); }, { context }),
        path: new vm.SyntheticModule(['default'], function () { this.setExport('default', path); }, { context }),
        url: new vm.SyntheticModule(['fileURLToPath'], function () { this.setExport('fileURLToPath', fileURLToPath); }, { context }),
    };
    const url = new URL('../src/controllers/kewanganController.js', import.meta.url);
    let source = await readFile(url, 'utf8');
    // Bootstrap DDL diuji secara berasingan; jalankan controller tanpa mengubah schema pengguna.
    const start = source.indexOf('(async () => {');
    source = source.slice(0, start) + source.slice(source.indexOf('export const getStatistikKewangan'));
    const module = new vm.SourceTextModule(source, { context, initializeImportMeta: meta => { meta.url = url.href; } });
    await module.link(name => modules[name]); await module.evaluate();
    const response = () => ({ code: 200, status(value) { this.code = value; return this; }, json(data) { this.data = data; return this; } });
    const body = { jenis: 'MASUK', kategori: 'YURAN', amaun: '60.00', tarikh: '2026-12-12', no_kp_pihak: 'A', rujukan: 'BANK-123' };
    try {
        const res = response(); await module.namespace.rekodTransaksi({ user: { no_kp: 'ADMIN' }, body, files: [] }, res);
        assert.equal(res.code, 201); assert.equal(res.data.tahun_yuran, 2026); assert.equal(paid('A'), 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaksi_kewangan').get().n, 1);
        const invalid = response(); await module.namespace.rekodTransaksi({ user: { no_kp: 'ADMIN' }, body: { ...body, no_kp_pihak: 'UNKNOWN' }, files: [] }, invalid);
        assert.equal(invalid.code, 400); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaksi_kewangan').get().n, 1);
        const edit = response(); await module.namespace.kemaskiniTransaksi({ user: { no_kp: 'ADMIN' }, params: { id: 1 }, body: { ...body, jenis_aliran: 'MASUK', no_kp_pihak: 'B' }, files: [] }, edit);
        assert.equal(edit.code, 200); assert.equal(paid('A'), 0); assert.equal(paid('B'), 1);
        const log = db.prepare('SELECT sebelum, selepas FROM log_edit_transaksi').get();
        assert.equal(JSON.parse(log.sebelum).no_kp_pihak, 'A'); assert.equal(JSON.parse(log.selepas).no_kp_pihak, 'B');
        const remove = response(); await module.namespace.padamTransaksi({ params: { id: 1 } }, remove);
        assert.equal(remove.code, 200); assert.equal(paid('B'), 0);
    } finally { db.close(); }
});
