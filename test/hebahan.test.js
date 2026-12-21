import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bacaKandungan, ciptaServisHebahan, emelHebahan, hadHebahan, sediaJadual, tapisPenerima } from '../src/utils/hebahan.js';

const isi = { tajuk: 'Mesyuarat agung', mesej: 'Salam\n<ahli> & AJK' };

test('Had harian, validasi alamat dan kandungan hebahan', () => {
    assert.equal(hadHebahan('300'), 80);
    assert.equal(hadHebahan('55'), 55);
    const { ahli, ringkasan } = tapisPenerima(['', 'bad@@a.com', 'A@B.MY ', ' a@b.my', 'a@-b.com', 'a@a.my,b@b.my', 'a@x..my']
        .map((emel, id) => ({ id, emel })));
    assert.deepEqual(ahli, [{ id: 2, emel: 'a@b.my' }]);
    assert.equal(ringkasan.pendua, 1);
    assert.equal(ringkasan.tidakSah, 4);
    assert.equal(ringkasan.kosong, 1);
    assert.deepEqual(ringkasan.domain, [['b.my', 1]]);
    assert.throws(() => bacaKandungan({ ...isi, tajuk: 'A\nB' }));
    assert.throws(() => bacaKandungan({ ...isi, mesej: ' ' }));
    assert.match(emelHebahan(isi), /Salam<br>&lt;ahli&gt; &amp; AJK/);
});

test('Tiada penghantaran tanpa Resend dan pengesahan pentadbir', async () => {
    const s = ciptaServisHebahan({ configured:false });
    assert.equal(await s.langkah(), 60000);
    await assert.rejects(s.cipta(isi, 1), /Resend/);
    await assert.rejects(ciptaServisHebahan({}).cipta({ ...isi, ujian:false, permintaan:randomUUID() }, 1), /Sahkan/);
});

// Jalankan dengan TEST_HEBAHAN_DB=1. Semua jadual ujian hanya wujud dalam satu sesi.
// Tiada pembekal sebenar dipanggil, walaupun RESEND_API_KEY ditetapkan.
test('Giliran MariaDB, transaksi, sela Resend dan had merentas kempen', { skip: process.env.TEST_HEBAHAN_DB !== '1' }, async t => {
    const { default: db } = await import('../src/config/db.js');
    const c = await db.getConnection();
    t.after(async () => { c.destroy(); await db.end(); });
    await c.query('CREATE TEMPORARY TABLE users (id INT PRIMARY KEY, emel VARCHAR(254), status_ahli VARCHAR(32))');
    await sediaJadual(c, true);
    await c.query(`INSERT INTO users VALUES (1,'satu@example.com','aktif'),(2,'dua@example.com','aktif'),
        (3,'tiga@example.com','aktif'),(4,'empat@example.com','tidak aktif'),(5,NULL,'aktif')`);
    const pool = { query: c.query.bind(c), getConnection: async () => ({
        query:c.query.bind(c), beginTransaction:c.beginTransaction.bind(c), commit:c.commit.bind(c),
        rollback:c.rollback.bind(c), release() {},
    }) };
    const sent = [], responses = [];
    const deliver = async (job, emel, key) => {
        sent.push({ emel, key });
        return responses.shift() || { type: 'sent', id: 'dummy' };
    };
    const servis = () => ciptaServisHebahan({ pool, deliver, had:2 });
    const s = servis();
    const { ringkasan } = await s.senarai();
    assert.equal(ringkasan.layak, 3);
    const data = { ...isi, versi:ringkasan.versi, ujian:false, sahkan:true, permintaan:randomUUID() };
    await assert.rejects(s.cipta({ ...data, versi:'lama' }, 1), /berubah/);
    const { id } = await s.cipta(data, 1);
    await assert.rejects(s.cipta(data, 1), /sudah dijadualkan/);
    await s.ubah(id, 'JEDA');
    await s.langkah();
    assert.equal(sent.length, 0);
    await s.cipta({ ...data, ujian:true, permintaan:randomUUID() }, 2);
    await s.langkah();
    assert.equal(sent[0].emel,'dua@example.com');
    await s.langkah();
    await s.ubah(id, 'AKTIF');
    responses.push({ type:'daily' });
    await s.langkah();
    assert.ok((await s.senarai()).kuota.sela);
    await s.langkah();
    assert.equal(sent.length, 2);
    await c.query('DELETE FROM hebahan_sela');
    await servis().langkah();
    assert.equal(sent[1].key, sent[2].key);
    assert.equal((await s.senarai()).kuota.baki, 0);
    await s.langkah();
    assert.equal(sent.length, 3);
    await c.query('UPDATE hebahan_penerima SET dikira=DATE_SUB(dikira,INTERVAL 1 DAY)');
    await c.query("UPDATE users SET status_ahli='tidak aktif' WHERE id=2");
    await s.langkah();
    responses.push({type:'unknown'});
    await s.langkah();
    await c.query('DELETE FROM hebahan_sela');
    await servis().langkah();
    assert.equal(sent[3].key, sent[4].key);
    assert.equal(sent[4].emel, 'tiga@example.com');
    await s.langkah();
    const row = (await s.senarai()).rekod.find(r => r.id === id);
    assert.equal(row.status,'SELESAI');
    assert.equal(row.langkau,1);
    assert.equal(row.diterima,2);
    const next = await s.cipta({ ...data, ujian:true, permintaan:randomUUID() },1);
    await s.ubah(next.id,'BATAL');
    await assert.rejects(s.ubah(next.id, 'AKTIF'), /berubah/);
    await s.langkah();
    assert.equal(sent.length,5);

    // Simulasi 194 penerima dalam tiga hari. Semua alamat di sini menggunakan domain contoh.
    await c.query('DELETE FROM users');
    await c.query('UPDATE hebahan_penerima SET dikira=NULL');
    await c.query('INSERT INTO users VALUES ?', [Array.from({length:194}, (_, i) => [i+1, 'ahli'+i+'@example.com', 'aktif'])]);
    const batch = ciptaServisHebahan({ pool, deliver, had:80 });
    const audience = (await batch.senarai()).ringkasan;
    const campaign = await batch.cipta({ ...data, versi:audience.versi, permintaan:randomUUID() }, 1);
    const awal = sent.length;
    for (const n of [80, 80, 34]) {
        const mula = sent.length;
        for (let i=0; i<=n; i++) await batch.langkah();
        assert.equal(sent.length - mula, n);
        await c.query('UPDATE hebahan_penerima SET dikira=DATE_SUB(dikira,INTERVAL 1 DAY)');
    }
    assert.equal(new Set(sent.slice(awal).map(r => r.emel)).size, 194);
    const akhir = (await batch.senarai()).rekod.find(r => r.id === campaign.id);
    assert.equal(akhir.status,'SELESAI');
    assert.equal(akhir.diterima,194);
});
