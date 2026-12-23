import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { statusYuranSQL, manualYuranSQL, tempohYuran, liputanSQL, senaraiBulan } from '../src/utils/yuranStatus.js';
import { transaksiAhli } from '../src/utils/nomborAhli.js';
import * as yuranStatus from '../src/utils/yuranStatus.js';

test('bil FPX menggunakan kadar ahli dan tempoh sah dalam baki tahun', async () => {
    const context = vm.createContext({ console, process: { env: {} } });
    const ahli = { yuran_kelab_bulanan: '7.50', liputan: 0 };
    const bil = [], rekod = [];
    let terdahulu;
    const db = { async query(sql, params) {
        if (sql.includes('SELECT billCode FROM sejarah_bayaran')) return [terdahulu ? [{ billCode: 'lama' }] : []];
        if (sql.includes('SELECT nama_pegawai')) return [[ahli]];
        if (sql.includes('INSERT INTO sejarah_bayaran')) rekod.push(params);
        else throw Error(sql);
    } };
    const imports = {
        '../utils/yuranStatus.js': yuranStatus,
        '../config/db.js': { default: db },
        '../utils/chip.js': { chipSedia: () => true, ciptaChip: null, idChipSah: null },
        '../utils/toyyibpay.js': { janaBilFPX: async data => {
            bil.push(data);
            return { billCode: 'FPX', billUrl: '/test' };
        }, semakTransaksiBil: null },
        '../utils/semakanBil.js': { pautanBil: null },
        '../utils/paymentSync.js': { semakYuran: async () => ({ status: terdahulu }) },
        '../utils/systemSettings.js': { chipAktif: async () => false, toyyibPayAktif: async () => true, responsToyyibPayDitutup: null }
    };
    const source = await readFile(new URL('../src/controllers/bayaranController.js', import.meta.url), 'utf8');
    const controller = new vm.SourceTextModule(source, { context });
    await controller.link(name => new vm.SyntheticModule(Object.keys(imports[name]), function () {
        for (const [key, value] of Object.entries(imports[name])) this.setExport(key, value);
    }, { context }));
    await controller.evaluate();
    const cuba = async (tempoh_bulan, mula) => {
        const res = { status(code) { this.code = code; return this; }, json() {} };
        await controller.namespace.ciptaBil({ user: { no_kp: 'A' }, body: { jenis_bayaran: 'YURAN', amaun: 1, tempoh_bulan, bulan_mula: mula } }, res);
        return res.code;
    };
    for (const bulan of [3, 6, 9, 12]) {
        assert.equal(await cuba(bulan), 200);
        assert.equal(bil.at(-1).amaun, bulan * 7.5);
        assert.equal(rekod.at(-1).at(-1), bulan);
    }
    ahli.liputan = 511;
    for (const bulan of [0, 1, 4, 6, 9, 12, -3, '3', null]) assert.equal(await cuba(bulan), 400);
    assert.equal(bil.length, 4);
    assert.equal(await cuba(3), 200);
    assert.match(bil.at(-1).keterangan, /Okt hingga Dis/);
    assert.equal(rekod.at(-1).at(-2), 3584);
    ahli.liputan = 6; // Februari & Mac sudah dibayar
    assert.equal(await cuba(3), 400);
    ahli.liputan = 7;
    assert.equal(await cuba(3, 1), 409);
    assert.equal(await cuba(6, 4), 200);
    assert.match(bil.at(-1).keterangan, /Apr hingga Sep/);
    assert.equal(rekod.at(-1).at(-2), 504);
    ahli.manual_pending = 1;
    assert.equal(await cuba(3, 4), 409);
    ahli.manual_pending = 0;
    terdahulu = 'PENDING';
    assert.equal(await cuba(3), 409);
    terdahulu = 'GAGAL';
    assert.equal(await cuba(3), 200);
    assert.equal(rekod.at(-1).at(-2), 56);
});

// SQLite melaksanakan CASE/EXISTS sebenar; hanya sintaks charset MySQL dinormalkan untuk ujian.
export const sqliteSQL = sql => sql.replace(/ FOR UPDATE/g, '').replace(/CONVERT\(([^()]+) USING utf8mb4\) COLLATE utf8mb4_unicode_ci/g, '$1');
export function fixture() {
    const db = new DatabaseSync(':memory:');
    db.aggregate('BIT_OR', { start: 0, step: (mask, n) => mask | n });
    db.function('LEAST', (a, b) => Math.min(a, b));
    db.function('YEAR', value => value ? Number(String(value).slice(0, 4)) : null);
    db.function('DATE_FORMAT', (value, format) => String(value || '').slice(0, 10));
    db.exec(`CREATE TABLE users (no_kp TEXT PRIMARY KEY, jenis_potongan TEXT, is_paid_override INTEGER);
        CREATE TABLE sejarah_bayaran (no_kp TEXT, status TEXT, tarikh_cipta TEXT, tempoh_bulan INTEGER DEFAULT 12);
        CREATE TABLE transaksi_kewangan (id INTEGER PRIMARY KEY, no_kp_pihak TEXT, jenis_aliran TEXT, kategori TEXT, amaun REAL,
            tahun_yuran INTEGER, bulan_yuran INTEGER, tempoh_bulan INTEGER, tarikh_transaksi TEXT, nota TEXT, rujukan TEXT, penerima_bayaran TEXT, direkod_oleh TEXT, acara_khas_id INTEGER, fail_dokumen TEXT);
        CREATE TABLE log_edit_transaksi (transaksi_id INTEGER, diedit_oleh TEXT, sebelum TEXT, selepas TEXT);
        INSERT INTO users VALUES ('A','Bayar secara manual',NULL),('B','Bayar secara manual',NULL),('C','Potongan Biro angkasa',NULL);
        ALTER TABLE users ADD COLUMN no_ahli TEXT;
        ALTER TABLE sejarah_bayaran ADD COLUMN bulan_fpx INTEGER;`);
    const paid = (kp, bulan = 12) => Number(db.prepare(sqliteSQL(`SELECT ${statusYuranSQL('u', '2026', bulan)} AS paid FROM users u WHERE no_kp = ?`)).get(kp).paid);
    const income = (kp = 'A', category = 'YURAN', year = '2026', jenis = 'MASUK') => db.prepare('INSERT INTO transaksi_kewangan (no_kp_pihak,jenis_aliran,kategori,amaun,tarikh_transaksi) VALUES (?,?,?,?,?)').run(kp, jenis, category, 60, `${year}-12-12`);
    const adapter = {
        getConnection: async () => adapter, release() {},
        beginTransaction: () => db.exec('BEGIN'), commit: () => db.exec('COMMIT'), rollback: () => db.exec('ROLLBACK'),
        query: async (sql, args = []) => {
        if (/GET_LOCK|RELEASE_LOCK/.test(sql)) return [[{ ok: 1 }]];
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
        const row = db.prepare(sqliteSQL(`SELECT ${manualYuranSQL('u','2026',12)} AS manual FROM users u WHERE no_kp = 'A'`)).get();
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
        db.exec(`INSERT INTO sejarah_bayaran (no_kp,status,tarikh_cipta,tempoh_bulan) VALUES
            ('A','BERJAYA','2025-12-01',12), ('A','BERJAYA','2026-02-01',3),
            ('A','PENDING','2026-03-01',6), ('A','GAGAL','2026-03-01',3)`);
        assert.equal(paid('A', 3), 1);
        assert.equal(paid('A', 4), 0);
        db.exec("UPDATE sejarah_bayaran SET status = 'BERJAYA' WHERE status = 'PENDING'");
        assert.equal(paid('A', 9), 1);
        assert.equal(paid('A', 10), 0);
        db.exec("INSERT INTO sejarah_bayaran (no_kp,status,tarikh_cipta,tempoh_bulan) VALUES ('A','BERJAYA','2026-10-01',3)");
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
test('tempoh yuran hanya untuk ahli individu dan mesti sah', () => {
    const body = { kategori: 'YURAN', no_kp_pihak: 'A', tarikh: '2026-12-12', tahun_yuran: '2025', bulan_yuran: '11', tempoh_bulan: '3' };
    assert.deepEqual(tempohYuran(body, 'MASUK'), { tahun_yuran: 2025, bulan_yuran: 11, tempoh_bulan: 3 });
    for (const salah of [{ tarikh: '2026-02-30' }, { kategori: 'LAIN' }, { no_kp_pihak: '' }, { bulan_yuran: 0 }, { tempoh_bulan: 13 }, { tahun_yuran: '20' }, { tempoh_bulan: null }, { bulan_yuran: 2.5 }]) {
        assert.throws(() => tempohYuran({ ...body, ...salah }, 'MASUK'), { status: 400 });
    }
    assert.throws(() => tempohYuran(body, 'KELUAR'), { status: 400 });
    assert.equal(tempohYuran({ kategori: 'YURAN' }, 'MASUK').tahun_yuran, null);
});

test('liputan merentasi tahun, bulan bertindih dan FPX kekal pada bulan sebenar', () => {
    const { db, paid } = fixture();
    try {
        db.exec(`INSERT INTO transaksi_kewangan (no_kp_pihak,jenis_aliran,kategori,amaun,tarikh_transaksi,tahun_yuran,bulan_yuran,tempoh_bulan)
            VALUES ('A','MASUK','YURAN',15,'2024-10-01',2025,11,3), ('A','MASUK','YURAN',15,'2024-10-01',2026,1,3);
            INSERT INTO sejarah_bayaran VALUES ('A','BERJAYA','2026-01-01',3,56)`);
        const bulan = tahun => senaraiBulan(db.prepare(sqliteSQL(`SELECT ${liputanSQL('u', tahun)} AS mask FROM users u WHERE no_kp='A'`)).get().mask);
        assert.deepEqual(bulan(2024), []);
        assert.deepEqual(bulan(2025), [11, 12]);
        assert.deepEqual(bulan(2026), [1, 2, 3, 4, 5, 6]);
        assert.equal(paid('A', 6), 1);
        assert.equal(paid('A', 7), 0);
        db.exec('DELETE FROM transaksi_kewangan WHERE tahun_yuran = 2026');
        assert.deepEqual(bulan(2026), [1, 4, 5, 6]);
    } finally { db.close(); }
});

test('laluan Pendapatan sebenar menyimpan, mengedit dan memadam yuran tanpa memerlukan update status berasingan', async () => {
    const { db, paid, adapter } = fixture();
    const context = vm.createContext({ console });
    const modules = {
        '../utils/yuranStatus.js': new vm.SyntheticModule(['tempohYuran'], function () { this.setExport('tempohYuran', tempohYuran); }, { context }),
        '../utils/nomborAhli.js': new vm.SyntheticModule(['transaksiAhli'], function () { this.setExport('transaksiAhli', transaksiAhli); }, { context }),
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
        assert.match(res.data.no_ahli, /^KP-0001\/\d{4}$/);
        assert.equal(res.code, 201); assert.equal(res.data.tahun_yuran, 2026); assert.equal(paid('A'), 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaksi_kewangan').get().n, 1);
        const invalid = response(); await module.namespace.rekodTransaksi({ user: { no_kp: 'ADMIN' }, body: { ...body, no_kp_pihak: 'UNKNOWN' }, files: [] }, invalid);
        assert.equal(invalid.code, 400); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaksi_kewangan').get().n, 1);
        db.exec("UPDATE users SET no_ahli = 'KP-0234/2020' WHERE no_kp = 'B'");
        const edit = response(); await module.namespace.kemaskiniTransaksi({ user: { no_kp: 'ADMIN' }, params: { id: 1 }, body: { ...body, jenis_aliran: 'MASUK', no_kp_pihak: 'B' }, files: [] }, edit);
        assert.equal(edit.data.no_ahli, 'KP-0234/2020');
        assert.equal(edit.data.dijana, false);
        assert.equal(edit.code, 200); assert.equal(paid('A'), 0); assert.equal(paid('B'), 1);
        const log = db.prepare('SELECT sebelum, selepas FROM log_edit_transaksi').get();
        assert.equal(JSON.parse(log.sebelum).no_kp_pihak, 'A'); assert.equal(JSON.parse(log.selepas).no_kp_pihak, 'B');
        const remove = response(); await module.namespace.padamTransaksi({ params: { id: 1 } }, remove);
        assert.equal(remove.code, 200); assert.equal(paid('B'), 0);
        const bukanYuran = response();
        await module.namespace.rekodTransaksi({ user: { no_kp: 'ADMIN' }, body: { ...body, kategori: 'ACARA', no_kp_pihak: 'C' } }, bukanYuran);
        assert.equal(bukanYuran.code, 201);
        assert.equal(bukanYuran.data.no_ahli, null);
        assert.equal(bukanYuran.data.tempoh_bulan, null);
        assert.equal(db.prepare("SELECT no_ahli FROM users WHERE no_kp = 'C'").get().no_ahli, null);
        db.exec("CREATE TRIGGER gagal BEFORE INSERT ON transaksi_kewangan BEGIN SELECT RAISE(ABORT,'gagal'); END");
        const gagal = response();
        await module.namespace.rekodTransaksi({ user: { no_kp: 'ADMIN' }, body: { ...body, no_kp_pihak: 'C' } }, gagal);
        assert.equal(gagal.code, 500);
        assert.equal(db.prepare("SELECT no_ahli FROM users WHERE no_kp = 'C'").get().no_ahli, null);
    } finally { db.close(); }
});

test('No. KP pendua tidak dijana nombor atau disimpan sebagai pembayar', async () => {
    let rollback = false;
    const conn = {
        async query(sql) {
            if (sql.includes('GET_LOCK')) return [[{ ok: 1 }]];
            if (sql.includes('FOR UPDATE')) return [[{ no_ahli: null }, { no_ahli: null }]];
            assert.match(sql, /RELEASE_LOCK/);
        },
        beginTransaction() {}, rollback() { rollback = true; }, release() {},
    };
    await assert.rejects(transaksiAhli({ getConnection: async () => conn }, 'A', () => assert.fail()), { status: 400 });
    assert.equal(rollback, true);
});

test('penjanaan dari profil hanya mengisi nombor kosong dan tidak mengubah status yuran', async () => {
    const { db, paid, adapter } = fixture();
    try {
        db.exec("UPDATE users SET no_ahli = 'KP-0099/2022' WHERE no_kp = 'B'");
        const jana = kp => transaksiAhli(adapter, kp, (_, info) => info);
        const baru = await jana('A');
        assert.match(baru.no_ahli, /^KP-0100\/\d{4}$/);
        assert.equal(baru.dijana, true);
        assert.deepEqual(await jana('A'), { no_ahli: baru.no_ahli, dijana: false });
        assert.deepEqual(await jana('B'), { no_ahli: 'KP-0099/2022', dijana: false });
        assert.equal(paid('A'), 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transaksi_kewangan').get().n, 0);
    } finally { db.close(); }
});
