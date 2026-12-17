// Semak dahulu supaya database yang sudah dimigrasi tidak memerlukan ALTER pada setiap restart.
export async function ensureAcaraColumns(db, table, columns) {
    const [rows] = await db.query(`SHOW COLUMNS FROM \`${table}\``);
    const existing = new Set(rows.map(row => row.Field));
    for (const [name, type] of Object.entries(columns)) {
        if (existing.has(name)) continue;
        try { await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${type}`); }
        catch (error) { if (error.code !== 'ER_DUP_FIELDNAME') throw error; }
    }
}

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
