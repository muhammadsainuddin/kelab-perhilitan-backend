export { ensureColumns as ensureAcaraColumns } from './schema.js';

export function acaraSaveError(error) {
    if (error.status === 400) return { status: 400, message: error.message };
    if (['ER_BAD_FIELD_ERROR','ER_NO_SUCH_TABLE'].includes(error.code)) return {
        status: 500, code: 'ACARA_SCHEMA_INCOMPLETE', message: 'Struktur database acara belum lengkap. Jalankan migrasi acara pada server dan cuba semula.',
    };
    if (['ER_TABLEACCESS_DENIED_ERROR','ER_DBACCESS_DENIED_ERROR','ER_SPECIFIC_ACCESS_DENIED_ERROR'].includes(error.code)) return {
        status: 500, code: 'ACARA_DATABASE_PERMISSION', message: 'Akaun database tidak mempunyai kebenaran yang diperlukan untuk modul acara. Semak kebenaran database dan jalankan migrasi acara.',
    };
    return { status: 500, code: 'ACARA_SAVE_FAILED', message: 'Gagal menyimpan acara. Sila semak log backend "Ralat Cipta Acara" atau "Ralat Kemaskini Acara" untuk punca sebenar.' };
}
