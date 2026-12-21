// ============================================================
// FAIL: src/controllers/sokonganController.js
// Sistem Tiket Sokongan — Hubungi Kelab
// ============================================================
import db from '../config/db.js';
import sendEmail from '../utils/sendEmail.js';
import { ccPengurusan } from '../config/kelab.js';
import { appUrl, renderEmail } from '../utils/emailTemplate.js';

// ── Auto-Migration ──────────────────────────────────────────
(async () => {
    try {
        await db.query(`
            CREATE TABLE IF NOT EXISTS tiket_sokongan (
                id               INT AUTO_INCREMENT PRIMARY KEY,
                no_tiket         VARCHAR(20) NOT NULL UNIQUE,
                no_kp            VARCHAR(20) NOT NULL,
                kategori         VARCHAR(80) NOT NULL DEFAULT 'Pertanyaan Umum',
                subjek           VARCHAR(200) NOT NULL,
                kandungan        TEXT NOT NULL,
                status           ENUM('BARU','DALAM_PROSES','SELESAI','DITOLAK') NOT NULL DEFAULT 'BARU',
                catatan_penutup  TEXT DEFAULT NULL,
                tarikh_hantar    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                tarikh_kemaskini DATETIME DEFAULT NULL
            )
        `);
        await db.query(`
            CREATE TABLE IF NOT EXISTS tiket_balasan (
                id               INT AUTO_INCREMENT PRIMARY KEY,
                id_tiket         INT NOT NULL,
                pengirim_no_kp   VARCHAR(20) NOT NULL,
                jenis            ENUM('AHLI','ADMIN') NOT NULL,
                kandungan        TEXT NOT NULL,
                tarikh           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (id_tiket) REFERENCES tiket_sokongan(id) ON DELETE CASCADE
            )
        `);
        // Tambah ref_id ke notifikasi jika belum ada
        await db.query(`ALTER TABLE notifikasi ADD COLUMN IF NOT EXISTS ref_id VARCHAR(50) DEFAULT NULL`);
        console.log('[Migration] Jadual tiket_sokongan & tiket_balasan disemak.');
    } catch (e) {
        console.error('[Migration sokongan]', e.message);
    }
})();

// ── Helper ──────────────────────────────────────────────────
const janaNoTiket = async () => {
    const tahun = new Date().getFullYear();
    const [[{ bil }]] = await db.query(
        `SELECT COUNT(*) AS bil FROM tiket_sokongan WHERE YEAR(tarikh_hantar) = ?`,
        [tahun]
    );
    return `SOK-${tahun}-${String(parseInt(bil) + 1).padStart(5, '0')}`;
};

const hantarNotifAdmin = async (subject, content) => {
    try {
        await sendEmail({
            email: process.env.EMAIL_USER,
            cc: ccPengurusan(),
            subject,
            message: renderEmail({
                ...content,
                action: { label: 'Buka panel sokongan', url: appUrl('admin/sokongan') },
            }),
        });
    } catch (err) { console.error('[Sokongan] E-mel pentadbir gagal:', err.message); }
};

const hantarNotifAhli = async (tiket, subject, content) => {
    if (!tiket.emel_pengirim) return;
    try {
        await sendEmail({
            email: tiket.emel_pengirim,
            subject,
            message: renderEmail({
                ...content,
                greeting: `Salam ${tiket.nama_pengirim || 'Ahli Kelab'},`,
                details: [['No. tiket', tiket.no_tiket], ['Subjek', tiket.subjek], ...content.details],
                action: { label: 'Buka profil ahli', url: appUrl('dashboard/profil') },
                note: ['Cara membalas', 'Buka tiket sokongan dalam profil anda untuk membalas. Peti masuk e-mel ini tidak dipantau.'],
            }),
        });
    } catch (err) { console.error('[Sokongan] E-mel ahli gagal:', err.message); }
};

// ── AHLI ────────────────────────────────────────────────────

export const getSenaraiTiketAhli = async (req, res) => {
    const [rows] = await db.query(`
        SELECT t.id, t.no_tiket, t.kategori, t.subjek, t.status,
               t.tarikh_hantar, t.tarikh_kemaskini,
               (SELECT COUNT(*) FROM tiket_balasan WHERE id_tiket = t.id) AS bil_balasan,
               (SELECT tarikh FROM tiket_balasan WHERE id_tiket = t.id ORDER BY tarikh DESC LIMIT 1) AS tarikh_balasan_terkini
        FROM tiket_sokongan t
        WHERE t.no_kp = ?
        ORDER BY t.tarikh_hantar DESC
    `, [req.user.no_kp]);
    res.json({ data: rows });
};

export const hantarTiketBaru = async (req, res) => {
    const { kategori, subjek, kandungan } = req.body;
    if (!subjek?.trim() || !kandungan?.trim()) {
        return res.status(400).json({ message: 'Subjek dan kandungan diperlukan.' });
    }

    const noTiket = await janaNoTiket();
    const [r] = await db.query(`
        INSERT INTO tiket_sokongan (no_tiket, no_kp, kategori, subjek, kandungan)
        VALUES (?, ?, ?, ?, ?)
    `, [noTiket, req.user.no_kp, kategori || 'Pertanyaan Umum', subjek.trim(), kandungan.trim()]);

    const [[pengirim]] = await db.query(
        `SELECT nama_pegawai AS nama, emel FROM users WHERE no_kp = ?`, [req.user.no_kp]
    );

    // Notifikasi sistem kepada pengirim — pengesahan tiket diterima
    await db.query(
        `INSERT INTO notifikasi (no_kp, jenis, tajuk, mesej, ref_id) VALUES (?, 'SOKONGAN', ?, ?, ?)`,
        [req.user.no_kp, `Tiket ${noTiket} Diterima`,
         `Pertanyaan anda (${kategori || 'Pertanyaan Umum'}) telah berjaya dihantar. Kami akan membalas melalui sistem ini. No. Tiket: ${noTiket}`,
         r.insertId]
    );

    await hantarNotifAdmin(`[Tiket Baru] ${noTiket} — ${subjek}`, {
        title: 'Tiket sokongan baharu',
        details: [
            ['No. tiket', noTiket],
            ['Pengirim', pengirim?.nama || req.user.no_kp],
            ['Kategori', kategori],
            ['Subjek', subjek],
        ],
        quote: ['Mesej ahli', kandungan],
    });

    res.status(201).json({ message: 'Tiket berjaya dihantar.', no_tiket: noTiket, id: r.insertId });
};

export const getDetailTiketAhli = async (req, res) => {
    const [[tiket]] = await db.query(`
        SELECT t.*, u.nama_pegawai AS nama_pengirim
        FROM tiket_sokongan t
        JOIN users u ON u.no_kp = t.no_kp
        WHERE t.id = ? AND t.no_kp = ?
    `, [req.params.id, req.user.no_kp]);
    if (!tiket) return res.status(404).json({ message: 'Tiket tidak dijumpai.' });

    const [balasan] = await db.query(`
        SELECT b.*, u.nama_pegawai AS nama_pengirim
        FROM tiket_balasan b
        JOIN users u ON u.no_kp = b.pengirim_no_kp
        WHERE b.id_tiket = ?
        ORDER BY b.tarikh ASC
    `, [tiket.id]);

    res.json({ data: { ...tiket, balasan } });
};

export const balasTiketAhli = async (req, res) => {
    const { kandungan } = req.body;
    if (!kandungan?.trim()) return res.status(400).json({ message: 'Kandungan balasan diperlukan.' });

    const [[tiket]] = await db.query(
        `SELECT * FROM tiket_sokongan WHERE id = ? AND no_kp = ?`,
        [req.params.id, req.user.no_kp]
    );
    if (!tiket) return res.status(404).json({ message: 'Tiket tidak dijumpai.' });
    if (tiket.status === 'SELESAI' || tiket.status === 'DITOLAK') {
        return res.status(400).json({ message: 'Tiket ini telah ditutup. Buka tiket baru untuk pertanyaan lanjut.' });
    }

    await db.query(`
        INSERT INTO tiket_balasan (id_tiket, pengirim_no_kp, jenis, kandungan)
        VALUES (?, ?, 'AHLI', ?)
    `, [tiket.id, req.user.no_kp, kandungan.trim()]);
    await db.query(`UPDATE tiket_sokongan SET tarikh_kemaskini = NOW() WHERE id = ?`, [tiket.id]);

    const [[pengirim]] = await db.query(`SELECT nama_pegawai AS nama FROM users WHERE no_kp = ?`, [req.user.no_kp]);
    await hantarNotifAdmin(`[Balasan Ahli] ${tiket.no_tiket} — ${tiket.subjek}`, {
        title: 'Balasan baharu daripada ahli',
        details: [['No. tiket', tiket.no_tiket], ['Subjek', tiket.subjek], ['Pengirim', pengirim?.nama || req.user.no_kp]],
        quote: ['Balasan ahli', kandungan],
    });

    res.json({ message: 'Balasan berjaya dihantar.' });
};

// ── ADMIN ────────────────────────────────────────────────────

export const getSenaraiTiketAdmin = async (req, res) => {
    const { status, kategori, cari } = req.query;
    let where = '1=1';
    const params = [];
    if (status) { where += ' AND t.status = ?'; params.push(status); }
    if (kategori) { where += ' AND t.kategori = ?'; params.push(kategori); }
    if (cari) {
        where += ' AND (t.no_tiket LIKE ? OR t.subjek LIKE ? OR u.nama LIKE ?)';
        const q = `%${cari}%`;
        params.push(q, q, q);
    }

    const [rows] = await db.query(`
        SELECT t.id, t.no_tiket, t.kategori, t.subjek, t.status,
               t.tarikh_hantar, t.tarikh_kemaskini,
               u.nama_pegawai AS nama_pengirim, u.no_kp,
               (SELECT COUNT(*) FROM tiket_balasan WHERE id_tiket = t.id) AS bil_balasan,
               (SELECT jenis FROM tiket_balasan WHERE id_tiket = t.id ORDER BY tarikh DESC LIMIT 1) AS jenis_balasan_terkini
        FROM tiket_sokongan t
        JOIN users u ON u.no_kp = t.no_kp
        WHERE ${where}
        ORDER BY FIELD(t.status,'BARU','DALAM_PROSES','SELESAI','DITOLAK'), t.tarikh_hantar DESC
    `, params);

    const [[{ bil_baru }]] = await db.query(
        `SELECT COUNT(*) AS bil_baru FROM tiket_sokongan WHERE status = 'BARU'`
    );
    res.json({ data: rows, bil_baru: parseInt(bil_baru) });
};

export const getDetailTiketAdmin = async (req, res) => {
    const [[tiket]] = await db.query(`
        SELECT t.*, u.nama_pegawai AS nama_pengirim, u.emel AS emel_pengirim, u.phone AS no_tel_pengirim
        FROM tiket_sokongan t
        JOIN users u ON u.no_kp = t.no_kp
        WHERE t.id = ?
    `, [req.params.id]);
    if (!tiket) return res.status(404).json({ message: 'Tiket tidak dijumpai.' });

    const [balasan] = await db.query(`
        SELECT b.*, u.nama_pegawai AS nama_pengirim
        FROM tiket_balasan b
        JOIN users u ON u.no_kp = b.pengirim_no_kp
        WHERE b.id_tiket = ?
        ORDER BY b.tarikh ASC
    `, [tiket.id]);

    res.json({ data: { ...tiket, balasan } });
};

export const balasTiketAdmin = async (req, res) => {
    const { kandungan } = req.body;
    if (!kandungan?.trim()) return res.status(400).json({ message: 'Kandungan balasan diperlukan.' });

    const [[tiket]] = await db.query(`
        SELECT t.*, u.emel AS emel_pengirim, u.nama_pegawai AS nama_pengirim
        FROM tiket_sokongan t JOIN users u ON u.no_kp = t.no_kp WHERE t.id = ?
    `, [req.params.id]);
    if (!tiket) return res.status(404).json({ message: 'Tiket tidak dijumpai.' });
    if (tiket.status === 'SELESAI' || tiket.status === 'DITOLAK') {
        return res.status(400).json({ message: 'Tiket ini telah ditutup.' });
    }

    // Auto-update BARU → DALAM_PROSES pada balasan pertama admin
    if (tiket.status === 'BARU') {
        await db.query(
            `UPDATE tiket_sokongan SET status = 'DALAM_PROSES', tarikh_kemaskini = NOW() WHERE id = ?`,
            [tiket.id]
        );
    } else {
        await db.query(`UPDATE tiket_sokongan SET tarikh_kemaskini = NOW() WHERE id = ?`, [tiket.id]);
    }

    const [[admin]] = await db.query(`SELECT nama_pegawai AS nama FROM users WHERE no_kp = ?`, [req.user.no_kp]);
    await db.query(`
        INSERT INTO tiket_balasan (id_tiket, pengirim_no_kp, jenis, kandungan)
        VALUES (?, ?, 'ADMIN', ?)
    `, [tiket.id, req.user.no_kp, kandungan.trim()]);

    // Notifikasi sistem kepada ahli — ada balasan baru
    await db.query(
        `INSERT INTO notifikasi (no_kp, jenis, tajuk, mesej, ref_id) VALUES (?, 'SOKONGAN', ?, ?, ?)`,
        [tiket.no_kp, `Maklum Balas Tiket ${tiket.no_tiket}`,
         `Urusetia telah membalas pertanyaan anda: "${tiket.subjek}". Log masuk untuk melihat balasan.`,
         tiket.id]
    );

    await hantarNotifAhli(tiket, `[Maklum Balas] ${tiket.no_tiket} — ${tiket.subjek}`, {
        title: 'Urus setia membalas tiket anda',
        details: [['Dijawab oleh', admin?.nama || 'Urus setia']],
        quote: ['Maklum balas', kandungan],
    });

    res.json({ message: 'Balasan berjaya dihantar.' });
};

export const kemaskiniStatusTiket = async (req, res) => {
    const { status, catatan_penutup } = req.body;
    const statusSah = ['BARU', 'DALAM_PROSES', 'SELESAI', 'DITOLAK'];
    if (!statusSah.includes(status)) return res.status(400).json({ message: 'Status tidak sah.' });

    const [[tiket]] = await db.query(`
        SELECT t.*, u.emel AS emel_pengirim, u.nama_pegawai AS nama_pengirim
        FROM tiket_sokongan t JOIN users u ON u.no_kp = t.no_kp WHERE t.id = ?
    `, [req.params.id]);
    if (!tiket) return res.status(404).json({ message: 'Tiket tidak dijumpai.' });

    await db.query(`
        UPDATE tiket_sokongan SET status = ?, catatan_penutup = ?, tarikh_kemaskini = NOW() WHERE id = ?
    `, [status, catatan_penutup || null, tiket.id]);

    // Notifikasi sistem kepada ahli — status dikemaskini
    const labelStatus = { BARU: 'Baru', DALAM_PROSES: 'Dalam Proses', SELESAI: 'Selesai', DITOLAK: 'Ditolak' };
    await db.query(
        `INSERT INTO notifikasi (no_kp, jenis, tajuk, mesej, ref_id) VALUES (?, 'SOKONGAN', ?, ?, ?)`,
        [tiket.no_kp,
         `Status Tiket ${tiket.no_tiket} Dikemaskini`,
         `Status pertanyaan anda telah ditukar kepada "${labelStatus[status] || status}"${catatan_penutup ? `: ${catatan_penutup}` : '.'}`,
         tiket.id]
    );

    await hantarNotifAhli(tiket, `[Kemaskini Status] ${tiket.no_tiket} — ${tiket.subjek}`, {
        title: 'Status tiket dikemas kini',
        details: [['Status baharu', labelStatus[status]]],
        quote: catatan_penutup && ['Nota', catatan_penutup],
    });

    res.json({ message: 'Status tiket berjaya dikemaskini.' });
};
