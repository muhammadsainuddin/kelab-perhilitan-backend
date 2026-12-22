import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcaraRegistrationService } from '../src/utils/acaraRegistrationService.js';
import { validatePendaftaran, hariMalaysia } from '../src/utils/acaraPenyertaan.js';

const acara = { id: 1, nama_acara: 'Hari keluarga', status: 'AKTIF', jenis_acara: 'SOSIAL', kaedah_bayaran: 'QR_MANUAL', harga_seorang: '15.00', kategori_jantina: 'Semua', had_peserta: 10, wajib_yuran_tahunan: 0, perlu_saiz_baju: 1, tempoh_bayaran_jam: 24 };
const orang = nama => ({ nama, hubungan: 'Ahli', saiz_baju: 'L' });
const body = (count = 2) => ({ acara_id: 1, peserta: Array.from({ length: count }, (_, i) => orang(`Peserta ${i + 1}`)) });
function harness(overrides = {}, options = {}) {
    const state = { acara: { ...acara, ...overrides }, rows: [], bills: [], ledger: [], tx: [], billCalls: 0, sql: [] };
    let queue = Promise.resolve();
    const clone = value => structuredClone(value);
    const query = async (raw, args = []) => {
        const sql = raw.replace(/\s+/g, ' ').trim(); state.sql.push(sql);
        if (sql.startsWith('SELECT no_kp, nama_pegawai') || sql.startsWith('SELECT nama_pegawai')) return [[{ no_kp: args[0], nama_pegawai: 'Ahli', jantina: 'Lelaki', jenis_potongan: 'Manual', emel: 'test@example.com', phone: '0123456789' }]];
        if (sql.startsWith('SELECT * FROM acara WHERE')) return [[clone(state.acara)]];
        if (sql.startsWith('SELECT id FROM acara WHERE')) return [[{ id: 1 }]];
        if (sql.startsWith('SELECT * FROM penyertaan_acara WHERE id')) return [[clone(state.rows.find(p => Number(p.id) === Number(args[0])))]];
        if (sql.startsWith('SELECT * FROM penyertaan_acara WHERE acara_id')) return [[clone(state.rows.find(p => Number(p.acara_id) === Number(args[0]) && p.no_kp === args[1]))]];
        if (sql.startsWith('SELECT COALESCE(SUM')) return [[{ jumlah: state.rows.filter(p => !['BATAL','TAMAT_TEMPOH'].includes(p.status_bayaran)).reduce((sum, p) => sum + p.bilangan_orang, 0) }]];
        if (sql.startsWith('SELECT p.*, a.nama_acara')) {
            const p = state.rows.find(p => Number(p.acara_id) === Number(args[0]) && p.no_kp === args[1]);
            return [[p ? { ...clone(p), ...Object.fromEntries(['qr_bayaran','nama_penerima','arahan_bayaran'].map(key => [key, state.acara[key]])) } : undefined]];
        }
        if (sql.startsWith('INSERT INTO penyertaan_acara')) {
            const names = sql.match(/\(([^)]+)\)/)[1].split(', ');
            const p = { id: state.rows.length + 1, ...Object.fromEntries(names.map((name, index) => [name, args[index]])) };
            state.rows.push(p); return [{ insertId: p.id }];
        }
        if (sql.includes('tamat_bayaran < UTC_TIMESTAMP()')) {
            state.rows.forEach(p => { if (p.kaedah_bayaran_snapshot === 'QR_MANUAL' && ['MENUNGGU_BAYARAN','DITOLAK'].includes(p.status_bayaran) && Date.parse(p.tamat_bayaran?.replace(' ', 'T') + 'Z') < Date.now()) p.status_bayaran = 'TAMAT_TEMPOH'; });
            return [{ affectedRows: 1 }];
        }
        if (sql.startsWith('SELECT id FROM acara_bil_fpx')) return [[state.bills.find(b => Number(b.penyertaan_id) === Number(args[0]))]];
        if (sql.startsWith('SELECT * FROM acara_bil_fpx WHERE billcode')) return [[clone(state.bills.find(b => b.billcode === args[0]))]];
        if (sql.includes('FROM acara_bil_fpx WHERE penyertaan_id')) return [[clone(state.bills.filter(b => Number(b.penyertaan_id) === Number(args[0])).at(-1))]];
        if (sql.startsWith('INSERT INTO acara_bil_fpx')) { state.bills.push({ id: state.bills.length + 1, penyertaan_id: args[0], billcode: args[1], bill_url: args[2], rujukan: args[3], jumlah: args[4], status: 'PENDING', tarikh_cipta: new Date().toISOString().slice(0, 19).replace('T', ' ') }); return [{ insertId: state.bills.length }]; }
        if (sql.startsWith('UPDATE acara_bil_fpx SET semakan_akhir')) return [{}];
        if (sql.startsWith('UPDATE acara_bil_fpx')) { const b = state.bills.find(b => b.id === args[0]); b.status = sql.includes('BERJAYA') ? 'BERJAYA' : 'DITUTUP'; return [{}]; }
        if (sql.startsWith('INSERT INTO transaksi_kewangan')) { if (options.failLedger) throw new Error('ledger unavailable'); state.ledger.push({ type: sql.includes("'MASUK'") ? 'MASUK' : 'KELUAR', amount: args[0] }); return [{}]; }
        if (sql.startsWith('UPDATE penyertaan_acara SET resit_file')) {
            const p = state.rows.find(p => p.id === args[4]); Object.assign(p, { resit_file: args[0], resit_mime: args[1], rujukan_bayaran: args[2], tarikh_bayaran: args[3], status_bayaran: 'MENUNGGU_SEMAKAN', sebab_tolak: null }); return [{}];
        }
        if (sql.startsWith('UPDATE penyertaan_acara SET status_bayaran = ?')) {
            const p = state.rows.find(p => p.id === args[4]); Object.assign(p, { status_bayaran: args[0], sebab_tolak: args[1], disemak_oleh: args[2] }); return [{}];
        }
        if (sql.startsWith('UPDATE penyertaan_acara SET status_bayaran')) {
            const p = state.rows.find(p => p.id === args.at(-1)); p.status_bayaran = sql.includes('DISAHKAN') ? 'DISAHKAN' : 'BATAL'; return [{}];
        }
        throw new Error(`Unhandled SQL: ${sql}`);
    };
    const db = { query, getConnection: async () => {
        let unlock, snapshot;
        return { query, beginTransaction: async () => { const previous = queue; queue = new Promise(resolve => { unlock = resolve; }); await previous; snapshot = clone({ rows: state.rows, bills: state.bills, ledger: state.ledger }); },
            commit: async () => unlock(), rollback: async () => { Object.assign(state, snapshot); unlock(); }, release() {} };
    } };
    const service = createAcaraRegistrationService({ db, ready: async () => {}, membershipPaid: async () => options.paid ?? true, enabled: async () => options.enabled ?? true,
        gateway: { create: async () => { state.billCalls++; return { billCode: `bill${state.billCalls}`, billUrl: `https://dev.toyyibpay.com/bill${state.billCalls}` }; }, transactions: async () => clone(state.tx), inactivate: async () => options.canClose ?? true } });
    return { service, state };
}
test('harga dan bilangan dihitung server; input amaun klien diabaikan', async () => {
    const { service, state } = harness();
    const p = await service.register('1231', { ...body(4), bilangan_orang: 1, jumlah_bayaran: '0.01' });
    assert.equal(p.jumlah_bayaran, '60.00'); assert.equal(p.bilangan_orang, 4);
    assert.equal(state.rows[0].status_bayaran, 'MENUNGGU_BAYARAN');
    assert.ok(state.sql.some(sql => sql.includes('FROM acara WHERE id = ? FOR UPDATE')));
});
test('dua pendaftaran serentak tidak melebihi kuota', async () => {
    const { service, state } = harness({ had_peserta: 3 });
    const results = await Promise.allSettled([service.register('1231', body(2)), service.register('1233', body(2))]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.match(results.find(r => r.status === 'rejected').reason.message, /Baki tempat/);
    assert.equal(state.rows.reduce((sum, p) => sum + p.bilangan_orang, 0), 2);
});
test('tempahan QR yang tamat dibebaskan sebelum pendaftaran seterusnya', async () => {
    const { service, state } = harness({ had_peserta: 2 });
    await service.register('1231', body(2));
    state.rows[0].tamat_bayaran = '2020-01-01 00:00:00';
    const next = await service.register('1233', body(2));
    assert.equal(state.rows[0].status_bayaran, 'TAMAT_TEMPOH'); assert.equal(next.bilangan_orang, 2);
});
test('acara FPX ditutup sementara tidak menerima pendaftaran baharu', async () => {
    await assert.rejects(harness({ kaedah_bayaran: 'TOYYIBPAY_FPX' }, { enabled: false }).service.register('1231', body()), { status: 503 });
    await harness({ kaedah_bayaran: 'PERCUMA' }, { enabled: false }).service.register('1231', body());
});
test('syarat yuran per acara, saiz tshirt dan tarikh tutup dikuatkuasakan', async () => {
    await assert.rejects(harness({ wajib_yuran_tahunan: 1 }, { paid: false }).service.register('1231', body()), { status: 403 });
    await harness({ wajib_yuran_tahunan: 0 }, { paid: false }).service.register('1231', body());
    await assert.rejects(harness({ tarikh_tutup: '2020-01-01' }).service.register('1231', body()), /ditutup/);
    await assert.rejects(harness().service.register('1231', { ...body(), peserta: [{ ...orang('A'), saiz_baju: '' }] }), /Saiz tshirt/);
});
test('pemilihan sukan divalidasi terhadap senarai admin', () => {
    const event = { ...acara, jenis_acara: 'SUKAN', senarai_sukan: '["Futsal","Dart"]', benarkan_pelbagai_sukan: 0 };
    const user = { no_kp: '1231', nama_pegawai: 'Ahli' };
    assert.throws(() => validatePendaftaran(event, { ...body(), sukan_dipilih: ['Hoki'] }, user), /senarai acara/);
    assert.throws(() => validatePendaftaran(event, { ...body(), sukan_dipilih: ['Futsal','Dart'] }, user), /satu sukan/);
});
test('nama peserta pertama diambil daripada profil walaupun klien menghantar nama lain', async () => {
    const { service } = harness();
    const result = await service.register('1231', { acara_id: 1, peserta: [{ nama: 'Nama palsu', hubungan: 'Tetamu', saiz_baju: 'XL' }, { nama: 'Nama anak', hubungan: 'Anak', saiz_baju: '8' }] });
    assert.equal(result.peserta[0].nama, 'Ahli');
    assert.equal(result.peserta[0].hubungan, 'Ahli');
    assert.equal(result.peserta[0].saiz_baju, 'XL');
    assert.equal(result.peserta[1].nama, 'Nama anak');
});
test('peserta ahli tidak perlu menghantar nama; peserta tambahan masih wajib bernama', async () => {
    const { service } = harness();
    const result = await service.register('1231', { acara_id: 1, peserta: [{ saiz_baju: 'L' }] });
    assert.equal(result.peserta[0].nama, 'Ahli');
    await assert.rejects(harness().service.register('1231', { acara_id: 1, peserta: [{ saiz_baju: 'L' }, { hubungan: 'Anak', saiz_baju: '8' }] }), /Nama setiap peserta/);
    assert.throws(() => validatePendaftaran(acara, { acara_id: 1, peserta: [{ saiz_baju: 'L' }] }, { no_kp: '1231', nama_pegawai: '' }), /profil ahli belum lengkap/);
});
test('bil FPX dijana sekali dan hanya boleh diakses pemilik', async () => {
    const { service, state } = harness({ kaedah_bayaran: 'TOYYIBPAY_FPX' });
    const p = await service.register('1231', body());
    await assert.rejects(service.createBill(p.id, 'other'), { status: 404 });
    const [first, second] = await Promise.all([service.createBill(p.id, '1231'), service.createBill(p.id, '1231')]);
    assert.equal(first.billcode, second.billcode); assert.equal(state.billCalls, 1);
});
test('FPX hanya disahkan dengan amaun DAN rujukan yang sepadan; callback berulang idempotent', async () => {
    const { service, state } = harness({ kaedah_bayaran: 'TOYYIBPAY_FPX' });
    const p = await service.register('1231', body()); await service.createBill(p.id, '1231');
    state.tx = [{ billpaymentStatus: '1', billpaymentAmount: '0.01', billExternalReferenceNo: state.bills[0].rujukan }];
    assert.equal(await service.syncBill('bill1'), 'MENUNGGU_BAYARAN');
    state.tx = [{ billpaymentStatus: '1', billpaymentAmount: '30.00', billExternalReferenceNo: 'forged' }];
    assert.equal(await service.syncBill('bill1'), 'MENUNGGU_BAYARAN');
    state.tx[0].billExternalReferenceNo = state.bills[0].rujukan; state.tx[0].transactionCharge = '1.00';
    await Promise.all([service.syncBill('bill1'), service.syncBill('bill1')]);
    assert.equal(state.rows[0].status_bayaran, 'DISAHKAN'); assert.equal(state.ledger.length, 2);
    state.tx = [{ billpaymentStatus: '3' }]; assert.equal(await service.syncBill('bill1'), 'DISAHKAN');
});
test('resit QR dihantar, ditolak, dihantar semula dan disahkan sekali sahaja', async () => {
    const { service, state } = harness(); const p = await service.register('1231', body());
    const receipt = { filename: 'private.png', mimetype: 'image/png' }, info = { rujukan_bayaran: 'BANK-123', tarikh_bayaran: hariMalaysia() };
    await assert.rejects(service.uploadReceipt(p.id, 'other', receipt, info), { status: 404 });
    await service.uploadReceipt(p.id, '1231', receipt, info);
    await service.review(p.id, 'admin', 'TOLAK', 'Resit kabur'); assert.equal(state.rows[0].status_bayaran, 'DITOLAK');
    await service.uploadReceipt(p.id, '1231', receipt, info);
    await service.review(p.id, 'admin', 'SAH'); assert.equal(state.rows[0].status_bayaran, 'DISAHKAN');
    await assert.rejects(service.review(p.id, 'admin', 'SAH'), { status: 409 }); assert.equal(state.ledger.length, 1);
});
test('ralat lejar membatalkan pengesahan; pembayaran tidak hilang', async () => {
    const { service, state } = harness({}, { failLedger: true }); const p = await service.register('1231', body());
    await service.uploadReceipt(p.id, '1231', { filename: 'receipt.png', mimetype: 'image/png' }, { rujukan_bayaran: 'BANK-1', tarikh_bayaran: hariMalaysia() });
    await assert.rejects(service.review(p.id, 'admin', 'SAH'), /ledger unavailable/);
    assert.equal(state.rows[0].status_bayaran, 'MENUNGGU_SEMAKAN'); assert.equal(state.ledger.length, 0);
});
test('bil FPX tamat boleh diperbaharui selepas bil lama ditutup; transaksi bank pending menyekat bil baharu', async () => {
    const { service, state } = harness({ kaedah_bayaran: 'TOYYIBPAY_FPX' }); const p = await service.register('1231', body()); await service.createBill(p.id, '1231');
    state.bills[0].tarikh_cipta = '2020-01-01 00:00:00'; state.tx = [{ billpaymentStatus: '2' }];
    await assert.rejects(service.createBill(p.id, '1231'), { status: 409 }); assert.equal(state.billCalls, 1);
    state.tx = []; await service.createBill(p.id, '1231'); assert.equal(state.billCalls, 2); assert.equal(state.bills[0].status, 'DITUTUP');
});
test('penyertaan percuma tidak mewujudkan lejar dan boleh dibatalkan; FPX tidak boleh dipadam sesuka hati', async () => {
    const free = harness({ kaedah_bayaran: 'PERCUMA' }); const p = await free.service.register('1231', body());
    assert.equal(p.jumlah_bayaran, '0.00'); await free.service.cancel(1, '1231'); assert.equal(free.state.rows[0].status_bayaran, 'BATAL'); assert.equal(free.state.ledger.length, 0);
    const fpx = harness({ kaedah_bayaran: 'TOYYIBPAY_FPX' }); const paid = await fpx.service.register('1231', body()); await fpx.service.createBill(paid.id, '1231');
    await assert.rejects(fpx.service.cancel(1, '1231'), { status: 409 });
});
const urusetia = { no_kp: 'admin-1', role: 'Admin' };
test('pengesahan menutup pendaftaran baharu, pembatalan dan daftar semula oleh ahli', async () => {
    const { service, state } = harness({kategori_acara:'HARI_KELUARGA',kaedah_bayaran:'PERCUMA',kunci_penyertaan:1});
    await assert.rejects(service.register('1231',{...body(),kunci_penyertaan:0}),{status:403});
    const p = await service.registerAdmin(urusetia,{...body(),no_kp:'1231',kunci_penyertaan:0});
    assert.equal(p.kunci_penyertaan,1);
    assert.equal((await service.details(1,'1231')).kunci_penyertaan,1);
    await assert.rejects(service.cancel(1,'1231'),{status:403});
    assert.equal(state.rows[0].status_bayaran,'PERCUMA');
    state.acara.kunci_penyertaan=0;
    state.rows[0].status_bayaran='TAMAT_TEMPOH';
    await assert.rejects(service.register('1231',body()),{status:403});
});

test('kunci maklumat peserta tidak menyekat penjanaan bil bayaran', async () => {
    const {service,state} = harness({kategori_acara:'HARI_KELUARGA',kaedah_bayaran:'TOYYIBPAY_FPX'});
    const p = await service.register('1231',body());
    state.rows[0].kunci_penyertaan=1;
    await service.createBill(p.id,'1231');
    assert.equal(state.billCalls,1);
    assert.equal(state.rows[0].kunci_penyertaan,1);
});
test('sukan ialah pendaftaran individu walaupun ahli memilih beberapa sukan', async () => {
    const sport = { jenis_acara:'SUKAN', kategori_acara:'SUKAN', senarai_sukan:['Futsal','Badminton'], benarkan_pelbagai_sukan:1, kaedah_bayaran:'PERCUMA' };
    const payload = { ...body(), no_kp:'1231', sukan_dipilih:sport.senarai_sukan };
    await assert.rejects(harness(sport).service.register('1231',payload), /seorang ahli/);
    await assert.rejects(harness(sport).service.registerAdmin(urusetia,payload), /seorang ahli/);
    payload.peserta = [{saiz_baju:'Kids 24'}];
    await assert.rejects(harness(sport).service.register('1231',payload), /jersi standard/);
    payload.peserta = [{saiz_baju:'XL'}];
    const result = await harness(sport).service.register('1231',payload);
    assert.equal(result.bilangan_orang,1);
    assert.deepEqual(JSON.parse(result.sukan_dipilih),sport.senarai_sukan);
});
test('Hari Keluarga memerlukan saiz sah bagi semua orang termasuk jika tetapan lama dimatikan', async () => {
    const family = { kategori_acara:'HARI_KELUARGA', perlu_saiz_baju:0, kaedah_bayaran:'PERCUMA' };
    const payload = { ...body(), no_kp:'1231' };
    payload.peserta[1].hubungan = 'Anak';
    for (const saiz of ['', '8', 'Kids 34', '6XL', '2XS', 'XXL']) {
        payload.peserta[1].saiz_baju = saiz;
        await assert.rejects(harness(family).service.register('1231', payload), /Saiz tshirt/);
        await assert.rejects(harness(family).service.registerAdmin(urusetia, payload), /Saiz tshirt/);
    }
    payload.peserta[1].saiz_baju = 'Kids 28';
    const r = await harness(family).service.registerAdmin(urusetia, payload);
    assert.deepEqual(r.peserta.map(p => p.saiz_baju), ['L','Kids 28']);
    for (const saiz_baju of ['XS','S','M','L','XL','2XL','3XL','4XL','5XL','Kids 24','Kids 26','Kids 28','Kids 30','Kids 32']) {
        const res = await harness(family).service.register('1231', {acara_id:1,peserta:[{saiz_baju}]});
        assert.equal(res.peserta[0].saiz_baju,saiz_baju);
    }
});
test('urusetia boleh daftar selepas tarikh tutup dengan keluarga bernama, caj sebenar dan jejak pendaftaran', async () => {
    const {service,state} = harness({status:'TUTUP',tarikh_tutup:'2020-01-01',tarikh_akhir_resit:'2020-01-01',wajib_yuran_tahunan:1},{paid:false});
    const result = await service.registerAdmin(urusetia,{...body(2),no_kp:'1231',jumlah_bayaran:'0.01',status_bayaran:'DISAHKAN'});
    assert.equal(result.no_kp,'1231');assert.equal(result.bilangan_orang,2);assert.equal(result.jumlah_bayaran,'30.00');
    assert.equal(result.status_bayaran,'MENUNGGU_BAYARAN');assert.equal(result.sumber_pendaftaran,'ADMIN');assert.equal(result.didaftar_oleh,'admin-1');
    assert.ok(Date.parse(result.tamat_bayaran.replace(' ','T')+'Z')>Date.now());assert.equal(state.ledger.length,0);assert.equal(state.billCalls,0);
    assert.equal(result.peserta[0].nama,'Ahli');assert.ok(result.peserta.every(p=>p.id));
    const own = await service.details(1,'1231');assert.equal(own.sumber_pendaftaran,'ADMIN');assert.equal(Object.hasOwn(own,'didaftar_oleh'),false);
    await assert.rejects(service.register('1233',{...body(),admin:true}),/ditutup/);
});
test('daftar urusetia memerlukan peranan sah dan menolak acara selesai atau tamat', async () => {
    const {service} = harness();
    for (const actor of [{no_kp:'1231',role:'Ahli'},{no_kp:'',role:'Admin'},null]) assert.throws(()=>service.registerAdmin(actor,{...body(),no_kp:'1231'}),{status:403});
    assert.throws(()=>service.registerAdmin(urusetia,{...body(),no_kp:''}),/Pilih ahli/);
    await assert.rejects(harness({status:'SELESAI'}).service.registerAdmin(urusetia,{...body(),no_kp:'1231'}),/selesai/);
    await assert.rejects(harness({tarikh_acara:'2020-01-01'}).service.registerAdmin(urusetia,{...body(),no_kp:'1231'}),/selesai/);
});
test('pendaftaran admin dan apps serentak mematuhi kuota dan tidak membenarkan pendua', async () => {
    const {service,state} = harness({kaedah_bayaran:'PERCUMA',had_peserta:3});
    const outcomes = await Promise.allSettled([service.registerAdmin(urusetia,{...body(2),no_kp:'1231'}),service.register('1233',body(2))]);
    assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);assert.equal(state.rows.length,1);assert.equal(state.rows[0].bilangan_orang,2);
    await assert.rejects(service.registerAdmin(urusetia,{...body(1),no_kp:state.rows[0].no_kp}),/sudah berdaftar/);
    assert.equal(state.rows[0].bilangan_orang,2);
});
test('admin masih mematuhi saiz baju dan syarat peserta; ahli tidak boleh memalsukan sumber atau penerima', async () => {
    const {service} = harness();
    await assert.rejects(service.registerAdmin(urusetia,{acara_id:1,no_kp:'1231',peserta:[{saiz_baju:''}]}),/Saiz tshirt/);
    await assert.rejects(harness({kategori_jantina:'Perempuan'}).service.registerAdmin(urusetia,{...body(),no_kp:'1231'}),{status:403});
    const p = await service.register('1231',{...body(),no_kp:'1233',sumber_pendaftaran:'ADMIN',didaftar_oleh:'palsu'});
    assert.equal(p.no_kp,'1231');assert.equal(p.sumber_pendaftaran,'APPS');assert.equal(p.didaftar_oleh,null);
});
