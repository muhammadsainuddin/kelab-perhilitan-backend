import { chipSedia } from '../utils/chip.js';
import db from '../config/db.js';
import { invalidateMaintenanceCache } from '../middleware/maintenanceMiddleware.js';

(async () => {
    try {
        await db.query(`
            CREATE TABLE IF NOT EXISTS tetapan_sistem (
                kunci      VARCHAR(50)  NOT NULL PRIMARY KEY,
                nilai      TINYINT(1)   NOT NULL DEFAULT 1,
                label      VARCHAR(100) NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);
        // Tambah kolum nilai_teks (selamat — tangkap ER_DUP_FIELDNAME)
        try {
            await db.query(`ALTER TABLE tetapan_sistem ADD COLUMN nilai_teks VARCHAR(255) NULL`);
        } catch (e) {
            if (e.code !== 'ER_DUP_FIELDNAME') console.error('[Migration] tetapan nilai_teks:', e.message);
        }
        // Tetapan boolean (toggle modul)
        const defaults = [
            ['modul_kedai',      1, 'Kedai Merchandise'],
            ['modul_bantuan',    1, 'Bantuan Kebajikan'],
            ['modul_acara',      1, 'Acara & Aktiviti'],
            ['toyyibpay_enabled', 1, 'Pembayaran ToyyibPay'],
            ['manual_enabled', 0, 'Pindahan manual yuran ahli'],
            ['chip_enabled', 0, 'Pembayaran CHIP untuk yuran ahli'],
            ['maintenance_mode', 0, 'Mod Penyelenggaraan'],
        ];
        for (const [kunci, nilai, label] of defaults) {
            await db.query(
                'INSERT IGNORE INTO tetapan_sistem (kunci, nilai, label) VALUES (?, ?, ?)',
                [kunci, nilai, label]
            );
        }
        // Tetapan teks (konfigurasi FPX dll)
        await db.query(
            `INSERT IGNORE INTO tetapan_sistem (kunci, nilai, label, nilai_teks) VALUES (?, ?, ?, ?)`,
            ['category_code_sumbangan', 1, 'Kod Kategori FPX Sumbangan', '']
        );
        console.log('[Migration] tetapan_sistem: siap.');
    } catch (e) {
        console.error('[Migration] tetapan_sistem gagal:', e.message);
    }
})();

export const ambilTetapan = async (req, res) => {
    try {
        const [rows] = await db.query(
            'SELECT kunci, nilai, label FROM tetapan_sistem ORDER BY kunci'
        );
        const sedia = chipSedia();
        for (const row of rows) if (row.kunci === 'chip_enabled' && !sedia) row.nilai = 0;
        res.set('Cache-Control', 'private, no-store').json({ ok: true, data: rows, chip_sedia: sedia });
    } catch (e) {
        res.status(500).json({ ok: false, mesej: 'Ralat server' });
    }
};

export const kemaskiniTetapan = async (req, res) => {
    const { kunci } = req.params;
    const nilai = Number(req.body.nilai);
    if (kunci === 'chip_enabled' && nilai === 1 && !chipSedia()) {
        return res.status(409).json({ ok: false, mesej: 'Lengkapkan konfigurasi CHIP dan URL HTTPS pada pelayan dahulu.' });
    }
    if (![0, 1].includes(nilai)) {
        return res.status(400).json({ ok: false, mesej: 'Nilai tidak sah. Gunakan 0 atau 1.' });
    }
    try {
        const [result] = await db.query(
            'UPDATE tetapan_sistem SET nilai = ? WHERE kunci = ?',
            [nilai, kunci]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ ok: false, mesej: 'Tetapan tidak dijumpai' });
        }
        if (kunci === 'maintenance_mode') invalidateMaintenanceCache();
        res.json({ ok: true, mesej: 'Tetapan berjaya dikemaskini' });
    } catch (e) {
        res.status(500).json({ ok: false, mesej: 'Ralat server' });
    }
};

// Ambil satu tetapan teks
export const ambilTetapanTeks = async (req, res) => {
    const { kunci } = req.params;
    try {
        const [[row]] = await db.query(
            'SELECT nilai_teks FROM tetapan_sistem WHERE kunci = ?', [kunci]
        );
        res.json({ ok: true, nilai_teks: row?.nilai_teks || '' });
    } catch (e) {
        res.status(500).json({ ok: false, mesej: 'Ralat server' });
    }
};

// Kemaskini tetapan teks
export const kemaskiniTetapanTeks = async (req, res) => {
    const { kunci } = req.params;
    const nilai_teks = String(req.body.nilai_teks ?? '').trim();
    try {
        await db.query(
            'UPDATE tetapan_sistem SET nilai_teks = ? WHERE kunci = ?',
            [nilai_teks, kunci]
        );
        res.json({ ok: true, mesej: 'Tetapan berjaya dikemaskini' });
    } catch (e) {
        res.status(500).json({ ok: false, mesej: 'Ralat server' });
    }
};
