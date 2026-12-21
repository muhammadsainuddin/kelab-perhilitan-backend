import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPermainanService, normalizePermainan, createPermainanSchema } from '../src/utils/acaraPermainan.js';

// SQL sebenar dijalankan dalam SQLite terpencil; tiada rekod atau bayaran pengguna disentuh.
function harness() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.function('UTC_TIMESTAMP', () => '2026-12-17 00:00:00');
    sqlite.exec(`CREATE TABLE acara (id INTEGER PRIMARY KEY, nama_acara TEXT, status TEXT, tarikh_acara TEXT, tarikh_tamat TEXT);
        CREATE TABLE users (no_kp TEXT PRIMARY KEY, nama_pegawai TEXT, penempatan_id INTEGER);
        CREATE TABLE penempatan (id INTEGER PRIMARY KEY, nama_penempatan TEXT);
        CREATE TABLE penyertaan_acara (id INTEGER PRIMARY KEY, acara_id INTEGER, no_kp TEXT, peserta_json TEXT, status_bayaran TEXT, kaedah_bayaran_snapshot TEXT, tamat_bayaran TEXT, bilangan_orang INTEGER DEFAULT 2);
        CREATE TABLE acara_aktiviti (id INTEGER PRIMARY KEY AUTOINCREMENT, acara_id INTEGER, nama TEXT, jenis TEXT, umur_min INTEGER, umur_max INTEGER, kuota INTEGER, saiz_pasukan INTEGER, masa TEXT, lokasi TEXT, catatan TEXT, status TEXT);
        CREATE TABLE acara_aktiviti_peserta (id INTEGER PRIMARY KEY AUTOINCREMENT, aktiviti_id INTEGER, penyertaan_id INTEGER, peserta_id TEXT, pasukan TEXT, kedudukan INTEGER, UNIQUE(aktiviti_id, penyertaan_id, peserta_id));
        INSERT INTO acara VALUES (1, 'Hari Keluarga', 'AKTIF', '2027-01-22', '2027-01-23'), (2, 'Acara lain', 'AKTIF', NULL, NULL);
        INSERT INTO users VALUES ('A','Ali',1),('B','Bakar',2);
        INSERT INTO penempatan VALUES (1,'PTJ Selangor'),(2,'PTJ Perak');`);
    for (const [id,kp] of [[1,'A'],[2,'B']]) sqlite.prepare('INSERT INTO penyertaan_acara (id,acara_id,no_kp,peserta_json,status_bayaran,kaedah_bayaran_snapshot,tamat_bayaran) VALUES (?,1,?,?,\'PERCUMA\',\'PERCUMA\',NULL)').run(id,kp,JSON.stringify([
        { id: `${kp}-ahli`, nama: kp, hubungan: 'Ahli', umur: 35 }, { id: `${kp}-anak`, nama: `Anak ${kp}`, hubungan: 'Anak', umur: 8 }
    ]));
    const query = async (sql,args = []) => {
        const statement = sqlite.prepare(sql.replace(/ FOR UPDATE/g,''));
        return /^SELECT/i.test(sql) ? [statement.all(...args)] : [{ insertId: Number(statement.run(...args).lastInsertRowid) }];
    };
    let queue = Promise.resolve();
    const db = { query, getConnection: async () => {
        let unlock;
        return { query, beginTransaction: async () => { const previous = queue; queue = new Promise(r => { unlock = r; }); await previous; sqlite.exec('BEGIN'); },
            commit: async () => { sqlite.exec('COMMIT'); }, rollback: async () => { if (sqlite.isTransaction) sqlite.exec('ROLLBACK'); }, release: () => unlock() };
    } };
    return { service: createPermainanService({ db, ready: async () => {} }), sqlite, db };
}
const permainan = overrides => ({ nama: 'Lari guni', jenis: 'INDIVIDU', umur_min: 18, umur_max: 65, kuota: 10, ...overrides });

test('semakan saiz hanya mengubah peserta acara yang dipilih dan menolak data lapuk', async () => {
    const { service, sqlite } = harness();
    const data = { peserta_id:'A-anak', saiz_asal:null, saiz_baju:'Kids 24' };
    await assert.rejects(service.updateSize(2,1,data), /tidak dijumpai/);
    await assert.rejects(service.updateSize(1,2,data), /tidak dijumpai/);
    await assert.rejects(service.updateSize(1,1,{...data,saiz_baju:'22'}), /saiz baju/);
    await service.updateSize(1,1,data);
    await assert.rejects(service.updateSize(1,1,data), /berubah/);
    const roster = (await service.list(1,'A')).pendaftaran[0].peserta;
    assert.equal(roster[0].saiz_baju,undefined);
    assert.equal(roster[1].saiz_baju,'Kids 24');
    assert.equal(roster[1].umur,8);
    sqlite.exec("UPDATE penyertaan_acara SET status_bayaran = 'BATAL' WHERE id=1");
    await assert.rejects(service.updateSize(1,1,data), /tidak dijumpai/);
});

test('konfigurasi menolak tarikh palsu, umur terbalik, kuota dan saiz tidak sah', () => {
    for (const value of [{ umur_min: 50, umur_max: 8 },{ kuota: 0 },{ kuota: true },{ jenis: 'PASUKAN', saiz_pasukan: 1 },{ masa: '2027-02-30T09:00' }]) assert.throws(() => normalizePermainan(permainan(value)), { status: 400 });
    assert.equal(normalizePermainan(permainan({ masa:'2027-01-22T09:00' })).masa, '2027-01-22T09:00');
});
test('ahli hanya boleh menyertakan peserta keluarga sendiri yang layak umur', async () => {
    const {service} = harness(); const {id} = await service.save(1,null,permainan());
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:['B-ahli']}), /daripada pendaftaran/);
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:['A-anak']}), /syarat permainan/);
    await service.enroll(1,id,'A',{peserta_ids:['A-ahli','A-ahli'],penyertaan_id:2});
    const result = await service.list(1,'A'); assert.equal(result.aktiviti[0].jumlah,1); assert.equal(result.aktiviti[0].penyertaan[0].penyertaan_id,1);
    await assert.rejects(service.enroll(2,id,'A',{peserta_ids:['A-ahli']}), {status:404});
});
test('kuota serentak tidak terlebih; pembatalan membebaskan tempat', async () => {
    const {service} = harness(); const {id} = await service.save(1,null,permainan({kuota:1}));
    const outcomes = await Promise.allSettled(['A','B'].map(kp => service.enroll(1,id,kp,{peserta_ids:[`${kp}-ahli`]})));
    assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1);
    await service.enroll(1,id,'A',{peserta_ids:[]});
    await service.enroll(1,id,'B',{peserta_ids:['B-ahli']});
    assert.equal((await service.list(1,'B')).aktiviti[0].jumlah,1);
});
test('pasukan merentas keluarga menguatkuasakan saiz dan menggabungkan nama tanpa beza huruf', async () => {
    const {service} = harness(); const {id} = await service.save(1,null,permainan({jenis:'PASUKAN',saiz_pasukan:2,umur_min:0}));
    await service.enroll(1,id,'A',{peserta_ids:['A-ahli'],pasukan:'Merah'});
    await service.enroll(1,id,'B',{peserta_ids:['B-ahli'],pasukan:'merah'});
    await assert.rejects(service.enroll(1,id,'B',{peserta_ids:['B-ahli','B-anak'],pasukan:'MERAH'}), /saiz maksimum/);
    const result = await service.list(1,'A',true);
    assert.deepEqual(result.aktiviti[0].pasukan,[{nama:'Merah',jumlah:2}]);
    await service.result(1,id,{peserta_id:result.aktiviti[0].penyertaan[0].id,kedudukan:1});
    assert.ok((await service.list(1,'A',true)).aktiviti[0].penyertaan.every(e=>e.kedudukan===1));
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:[]}), /keputusan/);
});
test('batal, tamat tempoh dan pendaftaran semula tidak mengekalkan kuota permainan lama', async () => {
    const {service,sqlite} = harness(); const {id} = await service.save(1,null,permainan({kuota:1}));
    await service.enroll(1,id,'A',{peserta_ids:['A-ahli']});
    sqlite.exec("UPDATE penyertaan_acara SET status_bayaran = 'BATAL' WHERE id = 1");
    assert.equal((await service.list(1,'A')).aktiviti[0].jumlah,0);
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:['A-ahli']}), {status:409});
    sqlite.prepare("UPDATE penyertaan_acara SET status_bayaran = 'PERCUMA', peserta_json = ? WHERE id = 1").run(JSON.stringify([{id:'baru',nama:'A',umur:35}]));
    assert.equal((await service.list(1,'A')).aktiviti[0].jumlah,0);
    sqlite.exec("UPDATE penyertaan_acara SET kaedah_bayaran_snapshot='QR_MANUAL', status_bayaran='MENUNGGU_BAYARAN', tamat_bayaran='2020-01-01 00:00:00' WHERE id=1");
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:['baru']}),{status:409});
    await service.enroll(1,id,'B',{peserta_ids:['B-ahli']});
});
test('umur boleh dilengkapkan untuk pendaftaran lama dan dikawal selepas penyertaan', async () => {
    const {service,sqlite} = harness(); const {id} = await service.save(1,null,permainan());
    sqlite.prepare('UPDATE penyertaan_acara SET peserta_json = ? WHERE id=1').run(JSON.stringify([{nama:'Ali',hubungan:'Ahli'}]));
    await service.ages(1,'A',{peserta:[{id:'legacy-0',umur:35}]});
    await service.enroll(1,id,'A',{peserta_ids:['legacy-0']});
    await assert.rejects(service.ages(1,'A',{peserta:[{id:'legacy-0',umur:8}]}),/syarat permainan/);
    assert.equal((await service.list(1,'A')).pendaftaran[0].peserta[0].umur,35);
});
test('keputusan unik, boleh dibetulkan dan ahli tidak melihat butiran keluarga lain', async () => {
    const {service} = harness(); const {id} = await service.save(1,null,permainan());
    for (const kp of ['A','B']) await service.enroll(1,id,kp,{peserta_ids:[`${kp}-ahli`]});
    const list = await service.list(1,'A',true); const entries = list.aktiviti[0].penyertaan;
    await service.result(1,id,{peserta_id:entries[0].id,kedudukan:1});
    await assert.rejects(service.result(1,id,{peserta_id:entries[1].id,kedudukan:1}),/telah diberikan/);
    await service.result(1,id,{peserta_id:entries[0].id,kedudukan:null});
    await service.result(1,id,{peserta_id:entries[1].id,kedudukan:1});
    const own = await service.list(1,'A');
    assert.equal(own.pendaftaran.length,1); assert.equal(own.aktiviti[0].penyertaan.length,1); assert.equal(own.aktiviti[0].keputusan[0].nama,'B');
    assert.equal(own.aktiviti[0].penyertaan[0].peserta_json,undefined);
});
test('atur cara tidak menerima peserta; admin boleh daftar pada permainan ditutup', async () => {
    const {service} = harness(); const {id} = await service.save(1,null,permainan({jenis:'ATUR_CARA'}));
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:['A-ahli']}),/Atur cara/);
    const game = await service.save(1,null,permainan({status:'TUTUP'}));
    await assert.rejects(service.enroll(1,game.id,'A',{peserta_ids:['A-ahli']}),/ditutup/);
    await service.enroll(1,game.id,'A',{penyertaan_id:2,peserta_ids:['B-ahli']},true);
    assert.equal((await service.list(1,'B')).aktiviti.find(a=>a.id===game.id).jumlah,1);
});
test('sunting kuota atau syarat dan padam tidak merosakkan penyertaan', async () => {
    const {service} = harness(); const {id} = await service.save(1,null,permainan());
    for (const kp of ['A','B']) await service.enroll(1,id,kp,{peserta_ids:[`${kp}-ahli`]});
    await assert.rejects(service.save(1,id,permainan({kuota:1})),/Kuota/);
    await assert.rejects(service.save(1,id,permainan({umur_min:30})),/dikunci/);
    await assert.rejects(service.remove(1,id),/Kosongkan/);
    await service.save(1,id,permainan({masa:'2027-01-22T09:00'}));
    for (const kp of ['A','B']) await service.enroll(1,id,kp,{peserta_ids:[]});
    await service.remove(1,id); assert.equal((await service.list(1,'A')).aktiviti.length,0);
});
test('migrasi permainan dikongsi dan kegagalan boleh dicuba semula', async () => {
    let calls = 0, fail = true;
    const ready = createPermainanSchema({query:async () => {calls++; if(fail) throw new Error('permission');}}, async()=>{});
    await assert.rejects(ready(),/permission/); fail=false;
    await Promise.all([ready(),ready()]); assert.equal(calls,3);
});

test('paparan ahli selepas dibuka semula dan admin membezakan peserta acara daripada peserta sukaneka', async () => {
    const {service,db,sqlite} = harness();
    const {id} = await service.save(1,null,permainan({umur_min:0}));
    sqlite.exec("UPDATE penyertaan_acara SET status_bayaran='MENUNGGU_SEMAKAN', kaedah_bayaran_snapshot='QR_MANUAL' WHERE id=1");
    await service.enroll(1,id,'A',{peserta_ids:['A-anak']});
    // Instance baharu membaca rekod tersimpan, bukan state halaman sebelum ditutup.
    const reopened = createPermainanService({ db, ready:async()=>{} });
    const member = await reopened.list(1,'A');
    assert.equal(member.pendaftaran.length,1);
    assert.equal(member.pendaftaran[0].bilangan_orang,2);
    assert.equal(member.pendaftaran[0].status_bayaran,'MENUNGGU_SEMAKAN');
    assert.equal(member.pendaftaran[0].peserta.length,2);
    assert.equal(member.aktiviti[0].penyertaan.length,1);
    assert.equal(member.aktiviti[0].penyertaan[0].peserta_id,'A-anak');
    assert.equal(member.pendaftaran[0].no_kp,undefined);
    const admin = await reopened.list(1,'A',true);
    assert.equal(admin.pendaftaran.length,2);
    assert.equal(admin.pendaftaran.reduce((sum,p)=>sum+p.bilangan_orang,0),4);
    assert.equal(admin.aktiviti[0].jumlah,1);
    assert.ok(admin.pendaftaran.some(p=>p.nama==='Bakar'));
    const other = await reopened.list(1,'B');
    assert.equal(other.aktiviti[0].penyertaan.length,0);
    assert.equal(other.pendaftaran[0].nama,'Bakar');
    await service.enroll(1,id,'A',{peserta_ids:[]});
    const cancelled = await reopened.list(1,'A');
    assert.equal(cancelled.aktiviti[0].penyertaan.length,0);
    assert.equal(cancelled.pendaftaran[0].bilangan_orang,2);
});

test('PTJ laporan admin mengikut pendaftar, dan tidak didedahkan dalam respons ahli', async () => {
    const {service,sqlite} = harness();
    const admin = await service.list(1,'A',true);
    assert.deepEqual(admin.pendaftaran.map(p=>p.ptj),['PTJ Selangor','PTJ Perak']);
    assert.deepEqual(admin.pendaftaran.map(p=>p.ptj_id),[1,2]);
    const member = await service.list(1,'A');
    assert.equal(Object.hasOwn(member.pendaftaran[0],'ptj'),false);
    sqlite.exec('UPDATE users SET penempatan_id = NULL WHERE no_kp = \'B\'');
    assert.equal((await service.list(1,'A',true)).pendaftaran.find(p=>p.id===2).ptj,null);
});
