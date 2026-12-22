import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureAcaraColumns, acaraSaveError } from '../src/utils/acaraMigration.js';
import { createAcaraSchema, acaraColumns } from '../src/utils/acaraConfig.js';
import { createPenyertaanSchema } from '../src/utils/acaraPenyertaan.js';
import { createPermainanSchema } from '../src/utils/acaraPermainan.js';

test('migrasi acara melengkapkan skema lama dan tidak mengubah jadual selepas restart', async () => {
    const fields = new Map(['acara','penyertaan_acara','acara_bil_fpx','acara_aktiviti','acara_aktiviti_peserta']
        .map(table => [table, new Set(['id'])]));
    const changes = [];
    const db = { query: async sql => {
        if (sql.startsWith('SHOW TABLES')) return [[{ table: 'acara_bil_fpx' }]];
        if (sql.includes('information_schema.TABLES')) return [[{ nama: 'acara_aktiviti' }, { nama: 'acara_aktiviti_peserta' }]];
        const [, table, , column] = sql.split('`');
        if (sql.startsWith('SHOW COLUMNS')) return [Array.from(fields.get(table), Field => ({ Field }))];
        assert.match(sql, /^ALTER TABLE .* ADD COLUMN /);
        fields.get(table).add(column);
        changes.push(sql);
        return [{}];
    }};
    const restart = () => createPermainanSchema(db, createPenyertaanSchema(db, createAcaraSchema(db)))();
    await restart();
    for (const table of ['acara', 'penyertaan_acara']) assert.ok(fields.get(table).has('kunci_penyertaan'));
    for (const table of ['acara_aktiviti', 'acara_aktiviti_peserta']) assert.ok(fields.get(table).has('sub_sukaneka'));
    changes.length = 0;
    await restart();
    assert.deepEqual(changes, []);
});

test('schema yang lengkap tidak menjalankan ALTER selepas restart', async () => {
    const calls = [];
    const ready = createAcaraSchema({ query: async sql => { calls.push(sql); if (!sql.startsWith('SHOW')) throw new Error('ALTER permission denied'); return [Object.keys(acaraColumns).map(Field => ({ Field }))]; } });
    await ready(); await ready();
    assert.equal(calls.length, 1);
});
test('kolum lama link_google_form yang tertinggal ditambah dengan SQL serasi MySQL', async () => {
    const calls = [];
    await createAcaraSchema({ query: async sql => {
        calls.push(sql);
        if (sql.startsWith('SHOW')) return [Object.keys(acaraColumns).filter(name => name !== 'link_google_form').map(Field => ({ Field }))];
        return [{}];
    } })();
    assert.equal(calls.length, 2);
    assert.match(calls[1], /ALTER TABLE `acara` ADD COLUMN `link_google_form` VARCHAR\(500\) NULL/);
    assert.ok(!calls[1].includes('IF NOT EXISTS'));
});
test('migrasi serentak membenarkan duplicate column, tetapi ralat kebenaran tidak disembunyikan', async () => {
    await ensureAcaraColumns({ query: async sql => { if (sql.startsWith('SHOW')) return [[]]; throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_FIELDNAME' }); } }, 'acara', { contoh: 'TEXT NULL' });
    await assert.rejects(ensureAcaraColumns({ query: async sql => { if (sql.startsWith('SHOW')) return [[]]; throw Object.assign(new Error('permission denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' }); } }, 'acara', { contoh: 'TEXT NULL' }), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
});
test('jadual FPX sedia ada tidak memerlukan CREATE atau ALTER', async () => {
    const fields = ['kunci_penyertaan','sumber_pendaftaran','didaftar_oleh','bilangan_orang','jantina','peserta_json','kaedah_bayaran_snapshot','harga_seorang','jumlah_bayaran','status_bayaran','tamat_bayaran','resit_file','resit_mime','rujukan_bayaran','tarikh_bayaran','sebab_tolak','disemak_oleh','tarikh_semakan'];
    const query = async sql => {
        if (sql.startsWith('SHOW TABLES')) return [[{ table: 'acara_bil_fpx' }]];
        if (sql.includes('`acara_bil_fpx`')) return [[{ Field: 'semakan_akhir' }]];
        if (sql.startsWith('SHOW')) return [fields.map(Field => ({ Field }))];
        throw new Error('DDL not permitted');
    };
    await createPenyertaanSchema({ query }, async () => {})();
});
test('ralat admin membezakan schema, permission dan kegagalan umum tanpa mendedahkan SQL', () => {
    assert.equal(acaraSaveError({ code: 'ER_BAD_FIELD_ERROR' }).code, 'ACARA_SCHEMA_INCOMPLETE');
    assert.equal(acaraSaveError({ code: 'ER_TABLEACCESS_DENIED_ERROR' }).code, 'ACARA_DATABASE_PERMISSION');
    assert.equal(acaraSaveError({ status: 400, message: 'Nama wajib' }).message, 'Nama wajib');
    const value = acaraSaveError({ message: 'secret SQL payload' });
    assert.equal(value.status, 500); assert.ok(!value.message.includes('secret'));
});
