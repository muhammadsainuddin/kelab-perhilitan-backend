import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPermainanService, normalizePermainan, createPermainanSchema } from '../src/utils/acaraPermainan.js';

// SQL sebenar dijalankan dalam SQLite terpencil; tiada rekod atau bayaran pengguna disentuh.
function harness() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.function('UTC_TIMESTAMP', () => '2026-12-17 00:00:00');
    sqlite.exec(`CREATE TABLE acara (id INTEGER PRIMARY KEY, nama_acara TEXT, status TEXT, tarikh_acara TEXT, tarikh_tamat TEXT, kunci_penyertaan INTEGER DEFAULT 0);
        CREATE TABLE users (no_kp TEXT PRIMARY KEY, nama_pegawai TEXT, penempatan_id INTEGER);
        CREATE TABLE penempatan (id INTEGER PRIMARY KEY, nama_penempatan TEXT);
        CREATE TABLE penyertaan_acara (id INTEGER PRIMARY KEY, acara_id INTEGER, no_kp TEXT, peserta_json TEXT, status_bayaran TEXT, kaedah_bayaran_snapshot TEXT, tamat_bayaran TEXT, kunci_penyertaan INTEGER DEFAULT 0, bilangan_orang INTEGER DEFAULT 2);
        CREATE TABLE acara_aktiviti (id INTEGER PRIMARY KEY AUTOINCREMENT, acara_id INTEGER, nama TEXT, jenis TEXT, umur_min INTEGER, umur_max INTEGER, kuota INTEGER, saiz_pasukan INTEGER, masa TEXT, lokasi TEXT, catatan TEXT, status TEXT, sub_sukaneka TEXT);
        CREATE TABLE acara_aktiviti_peserta (id INTEGER PRIMARY KEY AUTOINCREMENT, aktiviti_id INTEGER, penyertaan_id INTEGER, peserta_id TEXT, pasukan TEXT, kedudukan INTEGER, sub_sukaneka TEXT, UNIQUE(aktiviti_id, penyertaan_id, peserta_id));
        INSERT INTO acara (id,nama_acara,status,tarikh_acara,tarikh_tamat) VALUES (1, 'Hari Keluarga', 'AKTIF', '2027-01-22', '2027-01-23'), (2, 'Acara lain', 'AKTIF', NULL, NULL);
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

const perubahan = (aktiviti_id, sub_sukaneka = [], asal) => ({
    aktiviti_id, sub_sukaneka, sertai:true, id_asal:asal?.id ?? null,
    sub_asal:asal?.sub_sukaneka || [], pasukan_asal:asal?.pasukan || ''
});
const anak = (...perubahan) => ({ peserta_id:'A-anak', umur_asal:8, umur:8, perubahan });
function keluarga() {
    const env = harness();
    env.sqlite.exec("ALTER TABLE acara ADD COLUMN kategori_acara TEXT; UPDATE acara SET kategori_acara='HARI_KELUARGA' WHERE id=1");
    return env;
}
const suntingAnak = () => ({
    peserta_id:'A-anak', umur_asal:8, umur:9,
    asal:{nama:'Anak A',hubungan:'Anak',saiz_baju:null},
    butiran:{nama:' Aina Safiya ',hubungan:'Tetamu',saiz_baju:'Kids 30'}
});
test('pengesahan semua mengunci butiran, umur dan permainan kecuali keluarga yang diberi izin', async () => {
    const {service} = keluarga();
    const {id} = await service.save(1,null,permainan({nama:'Sukaneka',umur_min:0}));
    await service.enroll(1,id,'A',{peserta_ids:['A-anak']});
    await service.setLock(1,null,true);
    const list = () => service.list(1,'A',true);
    const locked = await list();
    assert.equal(locked.acara.kunci_penyertaan,1);
    assert.deepEqual(locked.pendaftaran.map(p=>p.kunci_penyertaan),[1,1]);
    assert.equal((await service.list(1,'A')).pendaftaran[0].kunci_penyertaan,1);
    const edit = {...suntingAnak(),admin:true,kunci_penyertaan:0};
    const ages = {peserta:[{id:'A-ahli',umur:36},{id:'A-anak',umur:9}]};
    await assert.rejects(service.updateMyParticipant(1,1,'A',edit),{status:403});
    await assert.rejects(service.ages(1,'A',ages),{status:403});
    await assert.rejects(service.enroll(1,id,'A',{peserta_ids:[]}),{status:403});
    await assert.rejects(service.enroll(1,id,'B',{peserta_ids:['B-ahli']}),{status:403});
    assert.deepEqual(await list(),locked);
    await service.setLock(1,1,false);
    await service.updateMyParticipant(1,1,'A',edit);
    await service.enroll(1,id,'A',{peserta_ids:[]});
    await assert.rejects(service.enroll(1,id,'B',{peserta_ids:['B-ahli']}),{status:403});
    const permitted = await list();
    assert.equal(permitted.acara.kunci_penyertaan,1);
    assert.deepEqual(permitted.pendaftaran.map(p=>p.kunci_penyertaan),[0,1]);
    await service.setLock(1,1,true);
    await assert.rejects(service.ages(1,'A',ages),{status:403});
    await service.updateSize(1,1,{peserta_id:'A-anak',saiz_asal:'Kids 30',saiz_baju:'Kids 32'});
    assert.equal((await list()).pendaftaran[0].peserta[1].saiz_baju,'Kids 32');
    await service.setLock(1,null,false);
    await service.ages(1,'A',ages);
    assert.deepEqual((await list()).pendaftaran.map(p=>p.kunci_penyertaan),[0,0]);
});

test('kunci individu disimpan sebelum kemas kini serentak dan mesti sepadan dengan acara aktif', async () => {
    const {service,sqlite} = keluarga();
    await assert.rejects(service.setLock(1,null,'false'),{status:400});
    await assert.rejects(service.setLock(2,null,true),{status:400});
    await assert.rejects(service.setLock(1,999,true),{status:404});
    const outcome = await Promise.allSettled([service.setLock(1,1,true),service.updateMyParticipant(1,1,'A',suntingAnak())]);
    assert.equal(outcome[0].status,'fulfilled');
    assert.equal(outcome[1].reason.status,403);
    const data = await service.list(1,'A',true);
    assert.equal(data.acara.kunci_penyertaan,0);
    assert.deepEqual(data.pendaftaran.map(p=>p.kunci_penyertaan),[1,0]);
    await service.updateParticipant(1,1,{...suntingAnak(),perubahan:[]});
    assert.equal((await service.list(1,'A')).pendaftaran[0].kunci_penyertaan,1);
    sqlite.exec("UPDATE penyertaan_acara SET status_bayaran='BATAL' WHERE id=1");
    await assert.rejects(service.setLock(1,1,false),{status:404});
});

test('butiran ahli dan admin diselaraskan tanpa mengubah pemilik, ID, ahli lain atau permainan', async () => {
    const {service} = keluarga();
    const {id} = await service.save(1,null,permainan({nama:'Sukaneka',umur_min:7}));
    const request = suntingAnak();
    await service.updateParticipant(1,1,{...request,perubahan:[perubahan(id,['Tiup tepung'])]});
    const before = await service.list(1,'A');
    const [adult, child] = before.pendaftaran[0].peserta;
    assert.deepEqual(child,{id:'A-anak',nama:'Aina Safiya',hubungan:'Tetamu',saiz_baju:'Kids 30',umur:9});
    const edit = {peserta_id:child.id,umur_asal:9,umur:10,asal:child,
        butiran:{nama:'Aina',hubungan:'Anak',saiz_baju:'Kids 32',id:'baru',no_kp:'B'}};
    await service.updateMyParticipant(1,1,'A',edit);
    const after = await service.list(1,'B',true);
    const registration = after.pendaftaran.find(p=>p.id===1);
    assert.equal(registration.nama,'Ali');
    assert.deepEqual(registration.peserta,[adult,{id:'A-anak',nama:'Aina',hubungan:'Anak',saiz_baju:'Kids 32',umur:10}]);
    assert.deepEqual(after.aktiviti[0].penyertaan,before.aktiviti[0].penyertaan);
    assert.deepEqual(after.aktiviti[0].penyertaan[0].sub_sukaneka,['Tiup tepung']);
    await service.updateMyParticipant(1,1,'A',{peserta_id:adult.id,umur_asal:35,umur:35,
        asal:{...adult,saiz_baju:null},butiran:{nama:'Ali Ahmad',hubungan:'Ahli',saiz_baju:'XL'}});
    const own = (await service.list(1,'A')).pendaftaran[0];
    assert.equal(own.peserta[0].nama,'Ali Ahmad');
    assert.equal(own.nama,'Ali');
});

test('ahli hanya boleh mengubah butiran dalam pendaftaran sendiri dan tidak boleh menetapkan subpermainan', async () => {
    const {service,sqlite} = keluarga();
    const request = suntingAnak();
    await assert.rejects(service.updateMyParticipant(1,1,null,request),{status:401});
    await assert.rejects(service.updateMyParticipant(1,1,'B',{...request,no_kp:'A',admin:true}),{status:404});
    await assert.rejects(service.updateMyParticipant(1,1,'A',{...request,perubahan:[perubahan(1)]}),{status:400});
    await assert.rejects(service.updateMyParticipant(1,1,'A',{...request,peserta_id:'B-anak'}),{status:404});
    sqlite.exec("UPDATE penyertaan_acara SET status_bayaran='BATAL' WHERE id=1");
    await assert.rejects(service.updateMyParticipant(1,1,'A',request),{status:404});
});

test('butiran tidak sah, umur di luar syarat dan rekod lapuk tidak menimpa data peserta', async () => {
    const {service} = keluarga();
    const {id} = await service.save(1,null,permainan({nama:'Sukaneka',umur_min:7,umur_max:12}));
    await service.enroll(1,id,'A',{peserta_ids:['A-anak']});
    const request = suntingAnak();
    const save = body => service.updateMyParticipant(1,1,'A',{...request,...body});
    for (const fields of [{nama:' '},{nama:'X'.repeat(151)},{hubungan:'Lain'},{saiz_baju:'Kids 34'},{saiz_baju:''}])
        await assert.rejects(save({butiran:{...request.butiran,...fields}}),{status:400});
    for (const umur of [-1,121,7.5,6,13]) await assert.rejects(save({umur}),{status:400});
    await assert.rejects(service.updateParticipant(1,1,{...request,perubahan:[perubahan(999)]}),{status:400});
    const read = async () => (await service.list(1,'A')).pendaftaran[0].peserta[1];
    assert.deepEqual(await read(),{id:'A-anak',nama:'Anak A',hubungan:'Anak',umur:8});
    await service.updateSize(1,1,{peserta_id:'A-anak',saiz_asal:null,saiz_baju:'S'});
    await assert.rejects(save({}),{status:409});
    assert.equal((await read()).saiz_baju,'S');
});

test('pilihan sukaneka seorang anak kekal apabila keluarga mendaftar semula dan tidak mengubah ahli lain', async () => {
    const {service} = keluarga();
    const {id} = await service.save(1,null,permainan({nama:'Sukaneka',umur_min:0}));
    const list = async () => (await service.list(1,'A',true)).aktiviti[0];
    const subs = ['Lari dalam guni','Bawa bola pingpong','Tiup tepung'];
    assert.deepEqual((await list()).sub_sukaneka,subs);
    await service.enroll(1,id,'A',{peserta_ids:['A-ahli']});
    const update = anak(perubahan(id,subs.slice(1)));
    await service.updateParticipant(1,1,update);
    await assert.rejects(service.updateParticipant(1,1,update),{status:409});
    await service.enroll(1,id,'A',{peserta_ids:['A-ahli','A-anak']});
    const items = (await list()).penyertaan;
    assert.deepEqual(items.find(e=>e.peserta_id==='A-ahli').sub_sukaneka,[]);
    const original = items.find(e=>e.peserta_id==='A-anak');
    assert.deepEqual(original.sub_sukaneka,subs.slice(1));
    await assert.rejects(service.save(1,id,permainan({nama:'Sukaneka',umur_min:0,sub_sukaneka:[subs[0]]})),{status:409});
    await service.updateParticipant(1,1,anak(perubahan(id,[subs[0]],original)));
    await assert.rejects(service.updateParticipant(1,1,anak(perubahan(id,[],original))),{status:409});
    const edited = (await list()).penyertaan.find(e=>e.peserta_id==='A-anak');
    assert.deepEqual(edited.sub_sukaneka,[subs[0]]);
    await service.updateParticipant(1,1,anak({...perubahan(id,[],edited),sertai:false}));
    assert.deepEqual((await list()).penyertaan.map(e=>e.peserta_id),['A-ahli']);
});
test('makan malam tiada subpermainan, pilihan tidak sah membatalkan keseluruhan transaksi', async () => {
    const {service,sqlite} = keluarga();
    const game = permainan({nama:'Sukaneka kanak-kanak',umur_min:0,sub_sukaneka:['Isi air']});
    const dinner = permainan({nama:'Makan malam',umur_min:0});
    const {id} = await service.save(1,null,game);
    const {id:meal} = await service.save(1,null,dinner);
    await assert.rejects(service.save(1,null,{...dinner,sub_sukaneka:['Isi air']}),/tidak sah/);
    await assert.rejects(service.save(1,null,{...game,sub_sukaneka:['Isi air','ISI AIR']}),/berulang/);
    await assert.rejects(service.updateParticipant(1,1,anak(perubahan(id,['Tiup tepung']))),/tidak sah/);
    const req = anak(perubahan(id,['Isi air']),perubahan(meal,['Isi air']));
    await assert.rejects(service.updateParticipant(1,1,req),/tidak sah/);
    const before = (await service.list(1,'A')).aktiviti;
    assert.deepEqual(before.map(a=>a.jumlah),[0,0]);
    assert.deepEqual(before.map(a=>a.sub_sukaneka),[['Isi air'],[]]);
    await assert.rejects(service.updateParticipant(1,2,req),/Peserta tidak/);
    await assert.rejects(service.updateParticipant(2,1,req),/Hari Keluarga/);
    await service.updateParticipant(1,1,{...anak(perubahan(meal)),umur:9});
    const after = await service.list(1,'A');
    assert.equal(after.pendaftaran[0].peserta[1].umur,9);
    assert.deepEqual(after.aktiviti[1].penyertaan[0].sub_sukaneka,[]);
    sqlite.exec("UPDATE penyertaan_acara SET status_bayaran='BATAL' WHERE id=1");
    await assert.rejects(service.updateParticipant(1,1,req),/Pendaftaran aktif/);
});
test('suntingan individu mematuhi umur, kuota, pasukan dan kunci keputusan', async () => {
    const {service} = keluarga();
    const {id} = await service.save(1,null,permainan({nama:'Sukaneka',jenis:'PASUKAN',saiz_pasukan:2,umur_min:7,kuota:3}));
    const pilih = {...perubahan(id,['Tiup tepung']),pasukan:'Hijau'};
    const update = anak(pilih);
    await assert.rejects(service.updateParticipant(1,1,{...update,umur:6}),/umur/);
    await service.enroll(1,id,'B',{peserta_ids:['B-ahli','B-anak'],pasukan:'Hijau'});
    await assert.rejects(service.updateParticipant(1,1,update),/saiz maksimum/);
    await service.updateParticipant(1,1,anak({...pilih,pasukan:'Biru'}));
    const adult = {...update,peserta_id:'A-ahli',umur:35,umur_asal:35};
    await assert.rejects(service.updateParticipant(1,1,adult),/Kuota/);
    const entry = (await service.list(1,'A')).aktiviti[0].penyertaan[0];
    await service.result(1,id,{peserta_id:entry.id,kedudukan:1});
    await assert.rejects(service.updateParticipant(1,1,anak({...perubahan(id,[],entry),sertai:false})),/dikunci/);
});

test('acara sukan tidak menerima fungsi sukaneka keluarga', async () => {
    const { service, sqlite } = harness();
    sqlite.exec("ALTER TABLE acara ADD COLUMN jenis_acara TEXT; UPDATE acara SET jenis_acara='SUKAN' WHERE id=1");
    await assert.rejects(service.save(1,null,permainan()), /pilihan sukan/);
    await assert.rejects(service.enroll(1,1,'A',{}), /Pilih sukan/);
});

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
    let attempts = 0, fail = true;
    const ready = createPermainanSchema({query:async () => {if(fail) throw new Error('permission'); return [[]];}}, async()=>{attempts++;});
    await assert.rejects(ready(),/permission/); fail=false;
    await Promise.all([ready(),ready()]); assert.equal(attempts,2);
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
