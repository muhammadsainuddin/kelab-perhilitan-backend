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
    await ensureColumns(db, 'transaksi_kewangan', {
        no_kp_pihak: 'VARCHAR(50) NULL',
        tahun_yuran: 'SMALLINT UNSIGNED NULL',
        bulan_yuran: 'TINYINT UNSIGNED NULL',
        tempoh_bulan: 'TINYINT UNSIGNED NULL',
    });
    await ensureColumns(db, 'sejarah_bayaran', {
        no_resit: 'VARCHAR(20) NULL UNIQUE',
        gerbang: "VARCHAR(16) NOT NULL DEFAULT 'TOYYIBPAY'",
        rujukan_chip: 'VARCHAR(40) NULL',
        bulan_fpx: 'SMALLINT UNSIGNED NULL',
        status_bil: 'VARCHAR(20) NULL',
    });
    await ensureColumns(db, 'pesanan_kedai', { status_bil: 'VARCHAR(20) NULL' });
    // Simpan bukti di luar direktori awam. NULL membenarkan pembetulan selepas ditolak.
    await db.query(`CREATE TABLE IF NOT EXISTS yuran_manual (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        no_kp VARCHAR(50) NOT NULL,
        tahun_yuran SMALLINT UNSIGNED NOT NULL,
        bulan_yuran TINYINT UNSIGNED NOT NULL,
        tempoh_bulan TINYINT UNSIGNED NOT NULL,
        amaun DECIMAL(10,2) NOT NULL,
        tarikh DATE NOT NULL,
        rujukan VARCHAR(100) NOT NULL,
        resit MEDIUMBLOB NOT NULL,
        cap_resit BINARY(32) NOT NULL,
        status ENUM('MENUNGGU','LULUS','DITOLAK') NOT NULL DEFAULT 'MENUNGGU',
        sebab VARCHAR(300) NULL,
        penyemak VARCHAR(50) NULL,
        transaksi_id INT NULL,
        dihantar DATETIME NOT NULL,
        disemak DATETIME NULL,
        menunggu TINYINT GENERATED ALWAYS AS (IF(status='MENUNGGU',1,NULL)) STORED,
        sah TINYINT GENERATED ALWAYS AS (IF(status='DITOLAK',NULL,1)) STORED,
        UNIQUE KEY satu_menunggu (no_kp,menunggu),
        UNIQUE KEY satu_rujukan (rujukan,sah),
        UNIQUE KEY satu_resit (cap_resit,sah),
        KEY senarai (status,id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // Seragamkan rekod imbasan terdahulu. Status bil disimpan sebagai sebab kegagalan.
    await db.query(`UPDATE sejarah_bayaran SET status = 'GAGAL', status_bil = 'TIDAK_AKTIF'
        WHERE status = 'TIDAK_AKTIF' OR (status = 'PENDING' AND status_bil = 'TIDAK_AKTIF')`);
    await db.query(`UPDATE pesanan_kedai SET status_pesanan = 'DIBATALKAN'
        WHERE status_pesanan = 'PENDING' AND status_bil = 'TIDAK_AKTIF'`);
}
