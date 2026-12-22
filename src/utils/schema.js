// Nama jadual, kolum dan jenis hanya datang daripada definisi skema dalaman.
export async function ensureColumns(db, table, columns) {
    const [rows] = await db.query(`SHOW COLUMNS FROM \`${table}\``);
    const existing = new Set(rows.map(row => row.Field));
    for (const [name, type] of Object.entries(columns)) {
        if (existing.has(name)) continue;
        try {
            await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${type}`);
        } catch (error) {
            // Proses lain mungkin telah menambah kolum selepas semakan.
            if (error.code !== 'ER_DUP_FIELDNAME') throw error;
        }
    }
}

export async function ensureAhliSchema(db) {
    // NULL mengekalkan pengiraan status automatik.
    await ensureColumns(db, 'users', {
        is_paid_override: 'TINYINT(1) DEFAULT NULL',
        jawatan_kelab: 'VARCHAR(100) NULL',
    });
    await ensureColumns(db, 'transaksi_kewangan', { no_kp_pihak: 'VARCHAR(50) NULL' });
}
