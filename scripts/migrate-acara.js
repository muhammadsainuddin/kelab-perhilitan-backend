import { ensurePermainanSchema } from '../src/utils/acaraPermainanRuntime.js';
import db from '../src/config/db.js';
import { ensurePenyertaanSchema } from '../src/utils/acaraRuntime.js';

try {
    await ensurePenyertaanSchema();
    await ensurePermainanSchema();
    console.log('Migrasi acara berjaya: kolum acara, penyertaan, jadual bil FPX dan aktiviti permainan tersedia.');
} catch (error) {
    console.error('Migrasi acara gagal:', error.code || 'UNKNOWN', error.sqlMessage || error.message);
    process.exitCode = 1;
} finally {
    await db.end();
}
