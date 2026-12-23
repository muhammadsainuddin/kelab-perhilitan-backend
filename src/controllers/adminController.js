import { statusYuranSQL, manualYuranSQL } from '../utils/yuranStatus.js';
import db from '../config/db.js';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { bacaBil, simpanStatusBil } from '../utils/semakanBil.js';
import { transaksiAhli } from '../utils/nomborAhli.js';
import { semakStatusBerbayar } from '../utils/keahlianHelper.js';
import sendEmail from '../utils/sendEmail.js';
import { ccPengurusan } from '../config/kelab.js';
import { appUrl, renderEmail } from '../utils/emailTemplate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Auto-migrate: tambah kolum ke berhenti_ahli jika belum ada
(async () => {
    const migrasi = [
        { col: 'catatan_admin',             sql: `ALTER TABLE berhenti_ahli ADD COLUMN catatan_admin TEXT NULL` },
        { col: 'tarikh_berhenti',           sql: `ALTER TABLE berhenti_ahli ADD COLUMN tarikh_berhenti DATE NULL` },
        { col: 'tarikh_henti_angkasa',      sql: `ALTER TABLE berhenti_ahli ADD COLUMN tarikh_henti_angkasa DATE NULL` },
        { col: 'jumlah_lebih_potong',       sql: `ALTER TABLE berhenti_ahli ADD COLUMN jumlah_lebih_potong DECIMAL(10,2) NULL` },
        { col: 'bil_bulan_lebih',           sql: `ALTER TABLE berhenti_ahli ADD COLUMN bil_bulan_lebih INT NULL` },
        { col: 'id_transaksi_bayar_semula', sql: `ALTER TABLE berhenti_ahli ADD COLUMN id_transaksi_bayar_semula INT NULL` },
    ];
    for (const m of migrasi) {
        try { await db.query(m.sql); }
        catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') console.error(`[migrate] berhenti_ahli.${m.col}:`, e.message); }
    }
})();

// =====================================================================
// NOTA SELURUH FAIL:
// - Semua data ahli/staff diambil dari jadual `users` (bukan senarai_staff)
// - Kolum betul: emel, phone, gred_penyandang_sspa, penempatan_id (JOIN
//   penempatan), jenis_potongan, yuran_kelab_bulanan, status_ahli, no_ahli
// - status_ahli: ENUM('aktif','tidak aktif') -> HANYA suis login
// - "berbayar" dikira dinamik: Biro Angkasa = sentiasa; Manual = sejarah_bayaran
// =====================================================================


// ==========================================
// PROFIL 360: Tarik Profil Lengkap Ahli (Modular)
// ==========================================
export const getProfilAhliLengkap = async (req, res) => {
    const { no_kp } = req.params;

    try {
        const query = `
            SELECT 
                u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred_sspa, 
                p.nama_penempatan AS penempatan, u.penempatan_id,
                u.emel AS email, u.phone, u.saiz_baju, u.jenis_potongan,
                u.kod_majikan, u.yuran_kelab_bulanan, u.no_akaun_bank, u.nama_bank,
                u.nama_waris, u.no_phone_waris, u.akaun_bank_waris,
                u.nama_bank_waris, u.status_ahli, u.no_ahli,
                u.gambar, u.role
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.no_kp = ?
        `;
        const [rows] = await db.query(query, [no_kp]);

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: "Rekod kakitangan tidak ditemui." });
        }

        let profil = rows[0];

        // Guna helper modular yang sama dengan ahli untuk semak status yuran
        const isPaid = await semakStatusBerbayar(no_kp, profil.jenis_potongan);

        profil.is_paid = isPaid;
        profil.status_yuran = isPaid ? 'AHLI BERBAYAR' : 'YURAN TERTUNGGAK';

        res.status(200).json({ success: true, data: profil });
    } catch (error) {
        console.error("Ralat Tarik Profil Penuh Admin:", error);
        res.status(500).json({ success: false, message: "Ralat menarik data profil lengkap." });
    }
};
// ==========================================
// 1. PENGURUSAN BANTUAN KEBAJIKAN
// ==========================================
// SQL MIGRATION (run once):
// ALTER TABLE bantuan_kebajikan
//   ADD COLUMN IF NOT EXISTS sebab_tolak TEXT DEFAULT NULL,
//   ADD COLUMN IF NOT EXISTS catatan_admin TEXT DEFAULT NULL,
//   ADD COLUMN IF NOT EXISTS diproses_oleh VARCHAR(20) DEFAULT NULL,
//   ADD COLUMN IF NOT EXISTS tarikh_dikemukakan DATETIME DEFAULT NULL,
//   ADD COLUMN IF NOT EXISTS tarikh_keputusan DATETIME DEFAULT NULL;

export const senaraiKebajikan = async (req, res) => {
    try {
        const query = `
            SELECT
                b.id, b.no_kp, u.nama_pegawai, u.no_ahli, u.gred_penyandang_sspa AS gred,
                p.nama_penempatan AS penempatan,
                u.emel AS emel_ahli, u.phone AS no_tel,
                u.no_akaun_bank, u.nama_bank,
                b.jenis_bantuan, b.keterangan, b.dokumen_sokongan,
                b.status_permohonan, b.amaun_lulus, b.tarikh_mohon,
                b.sebab_tolak, b.catatan_admin, b.diproses_oleh,
                b.tarikh_dikemukakan, b.tarikh_keputusan,
                b.bagi_pihak, b.pemohon_admin_no_kp,
                b.nama_waris, b.no_kp_waris, b.hubungan_waris,
                b.no_akaun_waris, b.nama_bank_waris,
                b.resit_pembayaran, b.tarikh_bayaran,
                pa.nama_pegawai AS nama_pemohon_admin
            FROM bantuan_kebajikan b
            JOIN users u ON b.no_kp = u.no_kp
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            LEFT JOIN users pa ON b.pemohon_admin_no_kp = pa.no_kp
            ORDER BY
                CASE
                    WHEN b.status_permohonan IS NULL OR b.status_permohonan = 'DIPROSES' THEN 0
                    WHEN b.status_permohonan = 'DIKEMUKAKAN' THEN 1
                    ELSE 2
                END ASC,
                b.tarikh_mohon DESC
        `;
        const [senarai] = await db.query(query);
        res.status(200).json({ success: true, data: senarai });
    } catch (error) {
        console.error("Ralat Senarai Kebajikan:", error);
        res.status(500).json({ success: false, message: "Ralat pelayan." });
    }
};

export const kemaskiniStatusKebajikan = async (req, res) => {
    const { id } = req.params;
    const { status_permohonan, amaun_lulus, sebab_tolak, catatan_admin } = req.body;
    const admin_no_kp = req.user?.no_kp || 'ADMIN';

    if (!status_permohonan) {
        return res.status(400).json({ success: false, message: 'Status permohonan wajib dihantar.' });
    }
    if (status_permohonan === 'DITOLAK' && !sebab_tolak?.trim()) {
        return res.status(400).json({ success: false, message: 'Sebab penolakan wajib dinyatakan.' });
    }
    if (status_permohonan === 'LULUS' && (!amaun_lulus || parseFloat(amaun_lulus) <= 0)) {
        return res.status(400).json({ success: false, message: 'Amaun lulus wajib diisi.' });
    }

    // Hanya Yang Dipertua boleh meluluskan permohonan
    if (status_permohonan === 'LULUS') {
        const [[admin]] = await db.query('SELECT jawatan_kelab FROM users WHERE no_kp = ?', [admin_no_kp]);
        if (!admin || admin.jawatan_kelab !== 'Yang Dipertua') {
            return res.status(403).json({ success: false, message: 'Hanya Yang Dipertua Kelab sahaja yang boleh meluluskan permohonan bantuan kebajikan.' });
        }
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const fields = ['status_permohonan = ?', 'diproses_oleh = ?'];
        const values = [status_permohonan, admin_no_kp];

        if (amaun_lulus !== undefined)    { fields.push('amaun_lulus = ?');       values.push(amaun_lulus || null); }
        if (sebab_tolak !== undefined)    { fields.push('sebab_tolak = ?');        values.push(sebab_tolak || null); }
        if (catatan_admin !== undefined)  { fields.push('catatan_admin = ?');      values.push(catatan_admin || null); }

        if (status_permohonan === 'DIKEMUKAKAN') {
            fields.push('tarikh_dikemukakan = NOW()');
        }
        if (status_permohonan === 'LULUS' || status_permohonan === 'DITOLAK') {
            fields.push('tarikh_keputusan = NOW()');
        }

        values.push(id);
        await conn.query(`UPDATE bantuan_kebajikan SET ${fields.join(', ')} WHERE id = ?`, values);

        await conn.commit();

        const msg = {
            DIKEMUKAKAN: 'Permohonan berjaya dikemukakan kepada Jawatankuasa.',
            LULUS: 'Permohonan diluluskan. Sila muat naik resit pembayaran untuk merekod ke buku tunai.',
            DITOLAK: 'Permohonan telah ditolak.',
        };
        res.status(200).json({ success: true, message: msg[status_permohonan] || 'Berjaya dikemaskini.' });
    } catch (error) {
        await conn.rollback();
        console.error("Ralat kemaskini kebajikan:", error);
        res.status(500).json({ success: false, message: "Ralat pada pelayan. Gagal mengemaskini status." });
    } finally {
        conn.release();
    }
};

// ==========================================
// 1b. UPLOAD RESIT PEMBAYARAN KEBAJIKAN
// ==========================================
export const uploadResitBayaran = async (req, res) => {
    const { id } = req.params;
    const admin_no_kp = req.user?.no_kp || 'ADMIN';

    const [[bantuan]] = await db.query(`
        SELECT b.*, u.emel, u.nama_pegawai AS nama_penuh
        FROM bantuan_kebajikan b
        JOIN users u ON u.no_kp = b.no_kp
        WHERE b.id = ?
    `, [id]);

    if (!bantuan)
        return res.status(404).json({ success: false, message: 'Rekod tidak dijumpai.' });
    if (bantuan.status_permohonan !== 'LULUS')
        return res.status(400).json({ success: false, message: 'Hanya permohonan berstatus LULUS boleh dikemaskini dengan resit.' });
    if (!req.file)
        return res.status(400).json({ success: false, message: 'Fail resit pembayaran diperlukan.' });

    const filename = req.file.filename;
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        await conn.query(`
            UPDATE bantuan_kebajikan
            SET resit_pembayaran = ?, tarikh_bayaran = NOW(), status_permohonan = 'SELESAI'
            WHERE id = ?
        `, [filename, id]);

        await conn.query(`
            INSERT INTO transaksi_kewangan
                (jenis_aliran, kategori, amaun, rujukan, nota, no_kp_pihak, direkod_oleh, fail_dokumen)
            VALUES ('KELUAR', 'KEBAJIKAN', ?, ?, ?, ?, ?, ?)
        `, [
            bantuan.amaun_lulus,
            `BANTUAN-${id}`,
            `Sumbangan Kelab: ${bantuan.jenis_bantuan}`,
            bantuan.no_kp,
            admin_no_kp,
            JSON.stringify([filename]),
        ]);

        await conn.commit();

        if (bantuan.emel) {
            await sendEmail({
                email: bantuan.emel,
                subject: `Bantuan Kebajikan Telah Dibayar — ${bantuan.jenis_bantuan}`,
                message: renderEmail({
                    title: 'Bantuan kebajikan telah dibayar',
                    greeting: `Salam sejahtera ${bantuan.nama_penuh},`,
                    intro: 'Kelab telah memproses bayaran bantuan anda dan merekodkan resit dalam sistem.',
                    amount: Number(bantuan.amaun_lulus).toFixed(2),
                    details: [['Jenis bantuan', bantuan.jenis_bantuan]],
                    body: 'Terima kasih kerana menjadi ahli yang aktif.',
                    note: ['Pertanyaan bayaran', 'Hubungi Bendahari atau Setiausaha Kelab jika anda mempunyai pertanyaan tentang bayaran ini.'],
                }),
            }).catch(err => console.error('[Email] Gagal hantar emel kebajikan SELESAI:', err.message));
        }

        res.json({ success: true, message: 'Resit berjaya dimuat naik. Buku tunai dikemaskini dan emel dihantar kepada pemohon.' });
    } catch (err) {
        await conn.rollback();
        console.error('Ralat uploadResitBayaran:', err);
        res.status(500).json({ success: false, message: 'Ralat pelayan semasa merekod resit.' });
    } finally {
        conn.release();
    }
};

// ==========================================
// 1c. EDIT KANDUNGAN PERMOHONAN KEBAJIKAN
// ==========================================
export const editKebajikan = async (req, res) => {
    const { id } = req.params;
    const {
        jenis_bantuan, keterangan, dokumen_keep,
        nama_waris, no_kp_waris, hubungan_waris, no_akaun_waris, nama_bank_waris
    } = req.body;

    const [[rekod]] = await db.query('SELECT * FROM bantuan_kebajikan WHERE id = ?', [id]);
    if (!rekod) return res.status(404).json({ success: false, message: 'Permohonan tidak dijumpai.' });
    if (['LULUS', 'DITOLAK'].includes(rekod.status_permohonan)) {
        return res.status(400).json({ success: false, message: 'Permohonan yang sudah selesai tidak boleh diedit.' });
    }

    let keepList = [];
    try { keepList = JSON.parse(dokumen_keep || '[]'); } catch { keepList = []; }

    let existingList = [];
    try { existingList = JSON.parse(rekod.dokumen_sokongan || '[]'); } catch {
        existingList = rekod.dokumen_sokongan ? [rekod.dokumen_sokongan] : [];
    }

    const bantuanDir = path.join(__dirname, '../public/uploads/bantuan');
    const toDelete = existingList.filter(f => !keepList.includes(f));
    for (const filename of toDelete) {
        await fs.promises.unlink(path.join(bantuanDir, filename)).catch(() => {});
    }

    const newFiles = (req.files || []).map(f => f.filename);
    const finalList = [...keepList, ...newFiles];
    const dokumenString = finalList.length > 0 ? JSON.stringify(finalList) : null;

    const fields = ['dokumen_sokongan = ?'];
    const values = [dokumenString];

    if (jenis_bantuan) { fields.push('jenis_bantuan = ?'); values.push(jenis_bantuan); }
    if (keterangan !== undefined) { fields.push('keterangan = ?'); values.push(keterangan || null); }

    if (rekod.bagi_pihak) {
        if (nama_waris !== undefined) { fields.push('nama_waris = ?'); values.push(nama_waris || null); }
        if (no_kp_waris !== undefined) { fields.push('no_kp_waris = ?'); values.push(no_kp_waris || null); }
        if (hubungan_waris !== undefined) { fields.push('hubungan_waris = ?'); values.push(hubungan_waris || null); }
        if (no_akaun_waris !== undefined) { fields.push('no_akaun_waris = ?'); values.push(no_akaun_waris || null); }
        if (nama_bank_waris !== undefined) { fields.push('nama_bank_waris = ?'); values.push(nama_bank_waris || null); }
    }

    values.push(id);
    try {
        await db.query(`UPDATE bantuan_kebajikan SET ${fields.join(', ')} WHERE id = ?`, values);
        res.json({ success: true, message: 'Permohonan berjaya dikemaskini.' });
    } catch (e) {
        console.error('Ralat editKebajikan:', e);
        res.status(500).json({ success: false, message: 'Ralat pada pelayan.' });
    }
};

// ==========================================
// 2. PENGURUSAN PERMOHONAN BERHENTI AHLI
// ==========================================
export const senaraiBerhentiAhli = async (req, res) => {
    try {
        const [senarai] = await db.query(`
            SELECT
                b.id, b.no_kp, u.nama_pegawai, u.no_ahli, u.gred_penyandang_sspa AS gred,
                p.nama_penempatan AS penempatan,
                b.sebab_berhenti, b.catatan_admin, b.status_permohonan, b.tarikh_mohon,
                b.tarikh_berhenti, b.tarikh_henti_angkasa,
                b.jumlah_lebih_potong, b.bil_bulan_lebih, b.id_transaksi_bayar_semula,
                u.jenis_potongan, u.yuran_kelab_bulanan,
                t.rujukan AS no_rujukan_bayar_semula
            FROM berhenti_ahli b
            JOIN users u ON b.no_kp = u.no_kp
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            LEFT JOIN transaksi_kewangan t ON t.id = b.id_transaksi_bayar_semula
            ORDER BY b.tarikh_mohon DESC
        `);
        res.status(200).json({ success: true, data: senarai });
    } catch (error) {
        console.error("Ralat Senarai Berhenti:", error);
        res.status(500).json({ success: false, message: "Ralat pelayan." });
    }
};

export const kemaskiniBerhentiAhli = async (req, res) => {
    const { id } = req.params;
    const { no_kp, status_permohonan, catatan_admin, tarikh_berhenti } = req.body;

    try {
        await db.query(
            `UPDATE berhenti_ahli SET status_permohonan = ?, catatan_admin = ?, tarikh_berhenti = ? WHERE id = ?`,
            [status_permohonan, catatan_admin || null, tarikh_berhenti || null, id]
        );

        if (status_permohonan === 'LULUS') {
            await db.query(`UPDATE users SET status_ahli = 'tidak aktif' WHERE no_kp = ?`, [no_kp]);
        } else if (status_permohonan === 'DITOLAK') {
            await db.query(`UPDATE users SET status_ahli = 'aktif' WHERE no_kp = ?`, [no_kp]);
        }

        res.status(200).json({ success: true, message: `Permohonan berhenti telah ${status_permohonan}.` });
    } catch (error) {
        res.status(500).json({ success: false, message: "Ralat pelayan." });
    }
};

// ==========================================
// 2b. HENTI ANGKASA — KIRA LEBIH POTONG
//     PUT /api/admin/berhenti/:id/angkasa
//     Body: { tarikh_henti_angkasa }
// ==========================================
export const kemaskiniHentiAngkasa = async (req, res) => {
    const { id } = req.params;
    const { tarikh_henti_angkasa } = req.body;

    if (!tarikh_henti_angkasa) {
        return res.status(400).json({ success: false, message: 'Tarikh henti angkasa wajib diisi.' });
    }

    try {
        const [[rekod]] = await db.query(
            `SELECT b.no_kp, b.tarikh_berhenti, u.yuran_kelab_bulanan
             FROM berhenti_ahli b
             JOIN users u ON u.no_kp = b.no_kp
             WHERE b.id = ? AND b.status_permohonan = 'LULUS'`,
            [id]
        );
        if (!rekod) return res.status(404).json({ success: false, message: 'Rekod tidak dijumpai atau belum diluluskan.' });
        if (!rekod.tarikh_berhenti) return res.status(400).json({ success: false, message: 'Tarikh berhenti belum ditetapkan. Sila lulus permohonan terlebih dahulu.' });

        // Kira bulan potong angkasa SELEPAS bulan berhenti
        const tarikhBerhentiMonth = new Date(rekod.tarikh_berhenti);
        tarikhBerhentiMonth.setDate(1);

        const [resitLebih] = await db.query(`
            SELECT COUNT(*) AS bil, COALESCE(SUM(amaun), 0) AS jumlah
            FROM resit_biro_angkasa
            WHERE no_kp = ?
              AND bulan_potongan > ?
              AND bulan_potongan <= ?
        `, [rekod.no_kp, tarikhBerhentiMonth, tarikh_henti_angkasa]);

        let bil   = parseInt(resitLebih[0].bil);
        let jumlah = parseFloat(resitLebih[0].jumlah);

        // Jika tiada resit dijana lagi, anggaran berdasarkan bilangan bulan × yuran
        if (bil === 0) {
            const mula = new Date(tarikhBerhentiMonth);
            mula.setMonth(mula.getMonth() + 1);
            const henti  = new Date(tarikh_henti_angkasa);
            henti.setDate(1);
            bil = (henti.getFullYear() - mula.getFullYear()) * 12 + (henti.getMonth() - mula.getMonth()) + 1;
            bil = Math.max(0, bil);
            jumlah = parseFloat((bil * parseFloat(rekod.yuran_kelab_bulanan || 0)).toFixed(2));
        }

        await db.query(
            `UPDATE berhenti_ahli
             SET tarikh_henti_angkasa = ?, bil_bulan_lebih = ?, jumlah_lebih_potong = ?
             WHERE id = ?`,
            [tarikh_henti_angkasa, bil, jumlah, id]
        );

        return res.json({
            success: true,
            message: `${bil} bulan lebih potong dikira. Jumlah: RM ${jumlah.toFixed(2)}`,
            bil_bulan_lebih: bil,
            jumlah_lebih_potong: jumlah,
        });
    } catch (e) {
        console.error('[BERHENTI] kemaskiniHentiAngkasa:', e.message);
        return res.status(500).json({ success: false, message: 'Ralat pelayan.' });
    }
};

// ==========================================
// 2c. BAYAR SEMULA ANGKASA — REKOD TRANSAKSI
//     POST /api/admin/berhenti/:id/bayar-semula
//     Body: { tarikh?, nota? }
// ==========================================
export const rekodBayarSemulaAngkasa = async (req, res) => {
    const { id } = req.params;
    const no_kp_admin = req.user.no_kp;
    const { tarikh, nota } = req.body;

    try {
        const [[rekod]] = await db.query(
            `SELECT b.no_kp, b.jumlah_lebih_potong, b.id_transaksi_bayar_semula, b.tarikh_berhenti,
                    u.nama_pegawai
             FROM berhenti_ahli b
             JOIN users u ON u.no_kp = b.no_kp
             WHERE b.id = ? AND b.status_permohonan = 'LULUS'`,
            [id]
        );
        if (!rekod) return res.status(404).json({ success: false, message: 'Rekod tidak dijumpai.' });
        if (rekod.id_transaksi_bayar_semula) return res.status(400).json({ success: false, message: 'Pembayaran semula sudah pernah direkodkan.' });
        if (!rekod.jumlah_lebih_potong || parseFloat(rekod.jumlah_lebih_potong) <= 0) {
            return res.status(400).json({ success: false, message: 'Jumlah lebih potong belum dikira. Sila tetapkan tarikh henti angkasa terlebih dahulu.' });
        }

        const amaun   = parseFloat(rekod.jumlah_lebih_potong);
        const rujukan = `BAYAR-SEMULA-ANGKASA-${rekod.no_kp}`;
        const notaTx  = nota || `Pembayaran semula potongan Angkasa kepada ${rekod.nama_pegawai} (berhenti ${rekod.tarikh_berhenti ? new Date(rekod.tarikh_berhenti).toLocaleDateString('ms-MY') : '—'}).`;

        const [trResult] = await db.query(`
            INSERT INTO transaksi_kewangan
                (jenis_aliran, kategori, amaun, rujukan, nota, penerima_bayaran, direkod_oleh, tarikh_transaksi)
            VALUES ('KELUAR', 'KEBAJIKAN', ?, ?, ?, ?, ?, ?)
        `, [amaun, rujukan, notaTx, rekod.nama_pegawai, no_kp_admin, tarikh ? new Date(tarikh) : new Date()]);

        await db.query(
            `UPDATE berhenti_ahli SET id_transaksi_bayar_semula = ? WHERE id = ?`,
            [trResult.insertId, id]
        );

        return res.status(201).json({
            success: true,
            message: `Pembayaran semula RM ${amaun.toFixed(2)} berjaya direkodkan ke ledjer.`,
            id_transaksi: trResult.insertId,
        });
    } catch (e) {
        console.error('[BERHENTI] rekodBayarSemulaAngkasa:', e.message);
        return res.status(500).json({ success: false, message: 'Ralat pelayan.' });
    }
};

// ==========================================
// 3. SENARAI & PENGURUSAN AHLI
// ==========================================

// Senarai semua pengguna + status berbayar dikira dinamik
export const senaraiSemuaAhli = async (req, res) => {
    try {
        const query = `
            SELECT
                u.id, u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred_sspa,
                p.nama_penempatan AS penempatan, u.penempatan_id,
                u.emel AS email, u.phone AS no_tel,
                u.jenis_potongan, u.yuran_kelab_bulanan, u.status_ahli, u.no_ahli, u.role,
                u.gambar, u.jawatan_kelab,
                CASE WHEN u.password IS NOT NULL AND u.password != '' THEN 1 ELSE 0 END AS has_daftar,
                ${manualYuranSQL('u')} AS bayar_manual_tahun_ini,
                ${statusYuranSQL('u')} AS is_paid
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            ORDER BY u.nama_pegawai ASC
        `;
        const [ahli] = await db.query(query);
        res.status(200).json({ success: true, data: ahli });
    } catch (error) {
        console.error("Ralat Senarai Ahli:", error.code, error.sqlMessage || error.message);
        const code = /^(?:ER_[A-Z0-9_]+|ECONNREFUSED|ECONNRESET|ETIMEDOUT|PROTOCOL_CONNECTION_LOST)$/.test(error.code)
            ? error.code : 'SENARAI_AHLI_GAGAL';
        // Simpan petunjuk skema dalam log dalaman sahaja, tanpa SQL atau nilai ahli.
        const field = code === 'ER_BAD_FIELD_ERROR'
            ? error.sqlMessage?.match(/^Unknown column '((?:u|p|sb|m|yuran_manual)\.[a-z_]+)'/i)?.[1]
            : undefined;
        const table = code === 'ER_NO_SUCH_TABLE'
            ? error.sqlMessage?.match(/^Table '(?:[^']+\.)?(users|penempatan|sejarah_bayaran|transaksi_kewangan)'/i)?.[1]
            : undefined;
        res.locals.ahliError = { code, errno: error.errno, field, table };
        res.status(500).json({ success: false, code, message: "Gagal menarik senarai ahli." });
    }
};

// Senarai ahli ringkas untuk dropdown (borang bagi pihak waris)
export const senaraiAhliRingkas = async (req, res) => {
    try {
        const [ahli] = await db.query(`
            SELECT u.no_kp, u.nama_pegawai, u.no_ahli,
                   p.nama_penempatan AS penempatan,
                   u.nama_waris, u.akaun_bank_waris AS no_akaun_waris, u.nama_bank_waris
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            ORDER BY u.nama_pegawai ASC
        `);
        res.status(200).json({ success: true, data: ahli });
    } catch (error) {
        console.error("Ralat Senarai Ahli Ringkas:", error);
        res.status(500).json({ success: false, message: "Gagal menarik senarai ahli." });
    }
};

// Kemaskini maklumat ahli (no_ahli, status login, role)
export const kemaskiniAhli = async (req, res) => {
    const { no_kp } = req.params;
    const { no_ahli, status_ahli, role, jawatan_kelab } = req.body;
    try {
        // Bina query dinamik supaya hanya field yang dihantar dikemas kini
        const fields = [];
        const values = [];

        if (no_ahli !== undefined)       { fields.push('no_ahli = ?');       values.push(no_ahli || null); }
        if (status_ahli !== undefined)   { fields.push('status_ahli = ?');   values.push(status_ahli); }
        if (role !== undefined)          { fields.push('role = ?');           values.push(role); }
        if (jawatan_kelab !== undefined) { fields.push('jawatan_kelab = ?'); values.push(jawatan_kelab || null); }

        if (fields.length === 0) {
            return res.status(400).json({ success: false, message: "Tiada maklumat untuk dikemas kini." });
        }

        values.push(no_kp);
        await db.query(`UPDATE users SET ${fields.join(', ')} WHERE no_kp = ?`, values);

        res.status(200).json({ success: true, message: "Maklumat ahli berjaya dikemas kini." });
    } catch (error) {
        console.error("Ralat Kemaskini Ahli:", error);
        res.status(500).json({ success: false, message: "Gagal mengemas kini ahli." });
    }
};

// Profil 360 hanya meminta nombor. Status yuran dan pilihan potongan kekal.
export const janaNoAhliIndividu = async (req, res) => {
    const kp = req.body?.no_kp;
    if (typeof kp !== 'string' || !kp.trim()) {
        return res.status(400).json({ success: false, message: 'No. KP ahli diperlukan.' });
    }
    try {
        const ahli = await transaksiAhli(db, kp.trim(), (_, info) => info);
        return res.status(200).json({ success: true, ...ahli });
    } catch (error) {
        if (!error.status) console.error('[AHLI] Gagal menjana nombor ahli:', error.code);
        return res.status(error.status || 500).json({
            success: false, message: error.status ? error.message : 'Nombor ahli gagal dijana.',
        });
    }
};

// Daftar ahli secara manual (untuk Biro Angkasa / pendaftaran admin)
// Jana no_ahli automatik jika belum ada.
export const daftarAhliManual = async (req, res) => {
    const { no_kp, yuran_bulanan, jenis_potongan } = req.body;
    try {
        if (!no_kp) return res.status(400).json({ success: false, message: 'Pilih ahli.' });
        const noAhli = await transaksiAhli(db, no_kp, async (conn, ahli) => {
            await conn.query(
                "UPDATE users SET yuran_kelab_bulanan = ?, jenis_potongan = ?, status_ahli = 'aktif' WHERE no_kp = ?",
                [yuran_bulanan || null, jenis_potongan || 'Potongan Biro angkasa', no_kp]
            );
            return ahli.no_ahli;
        });

        res.status(200).json({ success: true, message: "Ahli berjaya didaftarkan secara manual!", no_ahli: noAhli });
    } catch (error) {
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error("Ralat Daftar Manual:", error);
        res.status(500).json({ success: false, message: "Ralat pangkalan data." });
    }
};

// JANA no_ahli PUKAL untuk SEMUA ahli Biro Angkasa yang belum ada nombor.
// Running number berterusan. Jalankan sekali selepas import CSV.
export const janaNoAhliBiroPukal = async (req, res) => {
    try {
        const [senarai] = await db.query(`
            SELECT no_kp FROM users 
            WHERE jenis_potongan = 'Potongan Biro angkasa'
              AND (no_ahli IS NULL OR no_ahli = '')
            ORDER BY id ASC
        `);

        if (senarai.length === 0) {
            return res.status(200).json({ success: true, message: "Tiada ahli Biro Angkasa yang perlu dijana nombor.", dijana: 0 });
        }

        let dijana = 0;
        for (const ahli of senarai) {
            if (await transaksiAhli(db, ahli.no_kp, (_, info) => info.dijana)) dijana++;
        }

        res.status(200).json({ success: true, message: `${dijana} nombor ahli Biro Angkasa berjaya dijana.`, dijana });
    } catch (error) {
        console.error("Ralat Jana Pukal:", error);
        res.status(500).json({ success: false, message: "Gagal menjana nombor ahli pukal." });
    }
};

// Jana semula no_ahli untuk SEMUA ahli Biro Angkasa — format KP-XXXX/YYYY.
// Urutan: VU* → VK* → G14* → lain-lain, setiap kumpulan ikut id ASC.
export const janaSemulaNoBiroPukal = async (req, res) => {
    try {
        const tahun = new Date().getFullYear();
        const [senarai] = await db.query(`
            SELECT no_kp
            FROM users
            WHERE jenis_potongan = 'Potongan Biro angkasa'
            ORDER BY
                CASE
                    WHEN gred_penyandang_sspa LIKE 'VU%' THEN 0
                    WHEN gred_penyandang_sspa LIKE 'VK%' THEN 1
                    WHEN gred_penyandang_sspa LIKE 'G14%' THEN 2
                    ELSE 3
                END ASC,
                id ASC
        `);

        if (senarai.length === 0) {
            return res.status(200).json({ success: true, message: "Tiada ahli Biro Angkasa dalam sistem.", dijana: 0 });
        }

        for (let i = 0; i < senarai.length; i++) {
            const noAhli = `KP-${(i + 1).toString().padStart(4, '0')}/${tahun}`;
            await db.query(`UPDATE users SET no_ahli = ? WHERE no_kp = ?`, [noAhli, senarai[i].no_kp]);
        }

        res.status(200).json({
            success: true,
            message: `${senarai.length} nombor ahli Biro Angkasa berjaya dijana semula (VU → VK → G14 → lain).`,
            dijana: senarai.length,
        });
    } catch (error) {
        console.error("Ralat Jana Semula:", error);
        res.status(500).json({ success: false, message: "Gagal menjana semula nombor ahli." });
    }
};

// ==========================================
// 4. PENGURUSAN INDUK PENGGUNA (IMPORT CSV)
// ==========================================
export const senaraiSemuaStaff = async (req, res) => {
    try {
        const query = `
            SELECT 
                u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred_sspa,
                p.nama_penempatan AS penempatan, u.status_ahli, u.no_ahli,
                u.jenis_potongan,
                CASE WHEN u.no_ahli IS NOT NULL AND u.no_ahli != '' THEN 1 ELSE 0 END AS is_ahli
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            ORDER BY u.nama_pegawai ASC
        `;
        const [staff] = await db.query(query);
        res.status(200).json({ success: true, data: staff });
    } catch (error) {
        console.error("Ralat Senarai Staff:", error);
        res.status(500).json({ success: false, message: "Gagal menarik senarai staff." });
    }
};

// Daftar kakitangan baharu secara pukal — INSERT/UPSERT + auto-aktif sebagai ahli.
export const tambahStaffBulk = async (req, res) => {
    const { staffList } = req.body;
    if (!staffList || staffList.length === 0) {
        return res.status(400).json({ success: false, message: "Tiada data dihantar." });
    }

    try {
        let berjaya = 0; const gagal = [];

        for (const s of staffList) {
            if (!s.no_kp || !s.nama_pegawai) { gagal.push(s.no_kp || '?'); continue; }

            // Resolve penempatan → penempatan_id
            let penempatanId = null;
            if (s.penempatan && String(s.penempatan).trim() !== '') {
                const namaPenempatan = String(s.penempatan).toUpperCase().trim();
                const [adaP] = await db.query(`SELECT id FROM penempatan WHERE nama_penempatan = ?`, [namaPenempatan]);
                if (adaP.length > 0) {
                    penempatanId = adaP[0].id;
                } else {
                    const [insP] = await db.query(`INSERT INTO penempatan (nama_penempatan) VALUES (?)`, [namaPenempatan]);
                    penempatanId = insP.insertId;
                }
            }

            const gred    = (s.gred_sspa || s.gred_penyandang_sspa || '').toUpperCase() || null;
            const jawatan = s.jawatan_kelab && s.jawatan_kelab !== '' ? s.jawatan_kelab : null;
            const nama    = (s.nama_pegawai || '').toUpperCase();

            await db.query(
                `INSERT INTO users (no_kp, nama_pegawai, gred_penyandang_sspa, penempatan_id,
                                    jawatan_kelab, jenis_potongan, status_ahli)
                 VALUES (?, ?, ?, ?, ?, 'Bayar secara manual', 'aktif')
                 ON DUPLICATE KEY UPDATE
                    nama_pegawai         = VALUES(nama_pegawai),
                    gred_penyandang_sspa = VALUES(gred_penyandang_sspa),
                    penempatan_id        = VALUES(penempatan_id),
                    jawatan_kelab        = COALESCE(VALUES(jawatan_kelab), jawatan_kelab),
                    status_ahli          = 'aktif'`,
                [s.no_kp, nama, gred, penempatanId, jawatan]
            );

            await transaksiAhli(db, s.no_kp, (_, info) => info.no_ahli);

            berjaya++;
        }

        const msg = gagal.length > 0
            ? `${berjaya} berjaya, ${gagal.length} gagal (No. KP: ${gagal.join(', ')}).`
            : `${berjaya} rekod kakitangan berjaya didaftarkan.`;
        res.status(200).json({ success: true, message: msg, berjaya, gagal });
    } catch (error) {
        console.error("Ralat Daftar Pukal:", error);
        res.status(500).json({ success: false, message: "Ralat pangkalan data semasa daftar pukal." });
    }
};


// ==========================================
// 5. RESIT PEMBAYARAN KESELURUHAN (ADMIN)
// ==========================================
// Imbas secara berkelompok supaya kegagalan satu bil tidak menghalang bil lain.
export const imbasBilFPX = async (req, res) => {
    const kod = req.body?.billcodes;
    if (!Array.isArray(kod) || !kod.length || kod.length > 3 ||
        !kod.every(k => typeof k === 'string' && /^[a-zA-Z0-9]{1,50}$/.test(k))) {
        return res.status(400).json({ success: false, message: 'Pilih sehingga tiga kod bil untuk setiap semakan.' });
    }
    try {
        const [rows] = await db.query(`
            SELECT 'YURAN' jenis, billCode FROM sejarah_bayaran
            WHERE gerbang='TOYYIBPAY' AND status IN ('PENDING', 'GAGAL') AND billCode IN (?)
            UNION ALL
            SELECT 'KEDAI' jenis, billCode FROM pesanan_kedai
            WHERE status_pesanan IN ('PENDING', 'DIBATALKAN') AND billCode IN (?)
        `, [kod, kod]);
        const data = await Promise.all(rows.map(async ({ jenis, billCode }) => {
            try {
                const status_bil = await bacaBil(billCode);
                await simpanStatusBil(db, jenis, billCode, status_bil);
                return { billCode, status_bil };
            } catch {
                return { billCode, status_bil: 'TIDAK_PASTI' };
            }
        }));
        return res.json({ success: true, data });
    } catch (error) {
        console.error('[FPX] Ralat imbasan:', error.code);
        return res.status(500).json({ success: false, message: 'Semakan bil gagal.' });
    }
};

export const getAllResitBayaran = async (req, res) => {
    try {
        const query = `
            SELECT billCode, gerbang, amaun, status, status_bil, keterangan,
                   DATE_FORMAT(tarikh_cipta, '%d-%m-%Y %h:%i %p') AS tarikh,
                   tarikh_cipta, nama_penuh, no_kp, email, no_tel, no_ahli
            FROM (
                SELECT 
                    sb.billCode, sb.gerbang, sb.amaun, sb.status, sb.status_bil, sb.keterangan, sb.tarikh_cipta,
                    u.nama_pegawai AS nama_penuh, u.no_kp, u.emel AS email, u.phone AS no_tel, u.no_ahli
                FROM sejarah_bayaran sb
                LEFT JOIN users u ON CONVERT(sb.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
                    = CONVERT(u.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci

                UNION ALL
                
                SELECT 
                    pk.billCode, 'TOYYIBPAY' AS gerbang, pk.jumlah_keseluruhan AS amaun,
                    CASE 
                        WHEN pk.status_pesanan IN ('DIBAYAR','DIPROSES','SELESAI') THEN 'BERJAYA'
                        WHEN pk.status_pesanan = 'DIBATALKAN' THEN 'GAGAL'
                        ELSE pk.status_pesanan 
                    END AS status,
                    CASE WHEN pk.status_pesanan IN ('PENDING','DIBATALKAN') THEN pk.status_bil END AS status_bil,
                    CONCAT('Pembelian Kedai (Pesanan #', pk.id, ')') AS keterangan, 
                    pk.tarikh_pesanan AS tarikh_cipta,
                    u.nama_pegawai AS nama_penuh, u.no_kp, u.emel AS email, u.phone AS no_tel, u.no_ahli
                FROM pesanan_kedai pk
                LEFT JOIN users u ON CONVERT(pk.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
                    = CONVERT(u.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
                WHERE pk.billCode IS NOT NULL
            ) AS gabungan
            ORDER BY tarikh_cipta DESC
        `;
        const [rows] = await db.query(query);
        res.status(200).json({ success: true, data: rows });
    } catch (error) {
        console.error("Ralat Resit Bayaran:", error);
        res.status(500).json({ success: false, message: "Gagal menarik senarai resit gabungan." });
    }
};

// ==========================================
// 6. STATISTIK KEAHLIAN (BERBAYAR vs TIDAK)
// ==========================================
export const getStatistikTunggakan = async (req, res) => {
    try {

        // Klausa "berbayar": Biro Angkasa ATAU ada bayaran BERJAYA tahun ini
        const paidExpr = `((${statusYuranSQL('u')}) = 1)`;

        const getStats = async (isPaid) => {
            const whereClause = isPaid ? `WHERE ${paidExpr}` : `WHERE NOT ${paidExpr}`;

            const [kumpulan] = await db.query(`
                SELECT 
                    CASE 
                        WHEN u.gred_penyandang_sspa LIKE '%JUSA%' OR u.gred_penyandang_sspa LIKE '%VU%' OR u.gred_penyandang_sspa LIKE '%VK%' THEN 'JUSA / PENGURUSAN TERTINGGI'
                        WHEN u.gred_penyandang_sspa IS NULL OR u.gred_penyandang_sspa = '' THEN 'TIADA REKOD'
                        ELSE CONCAT('KUMPULAN ', SUBSTRING(u.gred_penyandang_sspa, 1, 1))
                    END AS label, COUNT(*) AS jumlah
                FROM users u ${whereClause} GROUP BY label ORDER BY jumlah DESC
            `);
            const [gred] = await db.query(`
                SELECT IFNULL(u.gred_penyandang_sspa, 'TIADA REKOD') AS label, COUNT(*) AS jumlah
                FROM users u ${whereClause} GROUP BY u.gred_penyandang_sspa ORDER BY jumlah DESC
            `);
            const [cawangan] = await db.query(`
                SELECT IFNULL(p.nama_penempatan, 'TIADA REKOD') AS label, COUNT(*) AS jumlah
                FROM users u LEFT JOIN penempatan p ON u.penempatan_id = p.id 
                ${whereClause} GROUP BY p.nama_penempatan ORDER BY jumlah DESC
            `);
            const [total] = await db.query(`SELECT COUNT(*) AS total FROM users u ${whereClause}`);

            return { total: total[0].total, kumpulan, gred, cawangan };
        };

        const berbayar = await getStats(true);
        const tidakBerbayar = await getStats(false);

        res.status(200).json({ 
            success: true, 
            data: { berbayar, tidak_berbayar: tidakBerbayar } 
        });
    } catch (error) {
        console.error("Ralat Statistik:", error);
        res.status(500).json({ success: false, message: "Gagal memuatkan statistik keahlian." });
    }
};

// ==========================================
// 7. DIREKTORI BERSEPADU
// ==========================================
export const getDirektoriBersepadu = async (req, res) => {
    try {
        const query = `
            SELECT 
                u.no_kp, u.nama_pegawai AS nama_penuh, u.gred_penyandang_sspa AS gred_sspa,
                p.nama_penempatan AS penempatan, u.emel AS email, u.phone AS no_tel,
                u.jenis_potongan, u.status_ahli, u.no_ahli,
                CASE
                    WHEN (${statusYuranSQL('u')}) = 0 THEN 'BELUM BAYAR'
                    WHEN u.is_paid_override = 1 THEN 'BERBAYAR (DISAHKAN ADMIN)'
                    WHEN u.jenis_potongan = 'Potongan Biro angkasa' THEN 'BERBAYAR (BIRO)'
                    WHEN ${manualYuranSQL('u')} THEN 'BERBAYAR (TRANSFER)'
                    ELSE 'BERBAYAR (FPX)'
                END AS status_bayaran
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            ORDER BY u.nama_pegawai ASC
        `;
        const [rows] = await db.query(query);
        res.status(200).json({ success: true, data: rows });
    } catch (error) {
        console.error("Ralat Direktori:", error);
        res.status(500).json({ success: false, message: "Gagal menarik senarai direktori." });
    }
};

// ==========================================
// 8. PROFIL ADMIN
// ==========================================
export const getProfilSaya = async (req, res) => {
    const no_kp = req.user.no_kp; 
    try {
        const query = `
            SELECT 
                u.nama_pegawai AS nama_penuh, u.no_kp,
                p.nama_penempatan AS nama_majikan, u.gred_penyandang_sspa AS gred_sspa,
                u.emel AS email, u.phone AS no_tel, u.saiz_baju, u.gambar,
                u.status_ahli, u.role, u.jawatan_kelab, u.is_paid_override
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.no_kp = ?
        `;
        const [profil] = await db.query(query, [no_kp]);
        if (profil.length === 0) return res.status(404).json({ success: false, message: "Rekod tidak ditemui." });
        res.status(200).json({ success: true, data: profil[0] });
    } catch (error) {
        res.status(500).json({ success: false, message: "Ralat pelayan." });
    }
};

export const kemaskiniProfilSaya = async (req, res) => {
    const no_kp = req.user.no_kp;
    const { nama_penuh, email, no_tel, saiz_baju, gambar } = req.body;
    try {
        const query = `
            UPDATE users 
            SET nama_pegawai = IFNULL(?, nama_pegawai), 
                emel = IFNULL(?, emel), 
                phone = IFNULL(?, phone), 
                saiz_baju = IFNULL(?, saiz_baju), 
                gambar = IFNULL(?, gambar)
            WHERE no_kp = ?
        `;
        await db.query(query, [nama_penuh, email, no_tel, saiz_baju, gambar, no_kp]);
        res.status(200).json({ success: true, message: "Profil berjaya dikemas kini!" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal mengemas kini profil." });
    }
};

export const tukarKatalaluan = async (req, res) => {
    const no_kp = req.user.no_kp;
    const { kata_laluan_lama, kata_laluan_baru } = req.body;
    try {
        const [users] = await db.query(`SELECT password FROM users WHERE no_kp = ?`, [no_kp]);
        if (users.length === 0) return res.status(404).json({ success: false, message: "Akaun sistem tidak ditemui." });

        const isMatch = await bcrypt.compare(kata_laluan_lama, users[0].password);
        if (!isMatch) return res.status(400).json({ success: false, message: "Kata laluan lama tidak sah." });

        if (!kata_laluan_baru || kata_laluan_baru.length < 8) {
            return res.status(400).json({ success: false, message: "Kata laluan baru mestilah sekurang-kurangnya 8 aksara." });
        }

        const hashed = await bcrypt.hash(kata_laluan_baru, 10);
        await db.query(`UPDATE users SET password = ? WHERE no_kp = ?`, [hashed, no_kp]);
        res.status(200).json({ success: true, message: "Kata laluan berjaya ditukar!" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Ralat pada pelayan." });
    }
};

export const kemaskiniTetapanAkunSendiri = async (req, res) => {
    if (req.user.role !== 'Super Admin') {
        return res.status(403).json({ success: false, message: 'Akses terhad kepada Super Admin sahaja.' });
    }
    const no_kp = req.user.no_kp;
    const { jawatan_kelab, is_paid_override } = req.body;
    try {
        const fields = [];
        const values = [];
        if (jawatan_kelab !== undefined) { fields.push('jawatan_kelab = ?'); values.push(jawatan_kelab || null); }
        if (is_paid_override !== undefined) { fields.push('is_paid_override = ?'); values.push(is_paid_override === null ? null : (is_paid_override ? 1 : 0)); }
        if (!fields.length) return res.status(400).json({ success: false, message: 'Tiada maklumat untuk dikemaskini.' });
        values.push(no_kp);
        await db.query(`UPDATE users SET ${fields.join(', ')} WHERE no_kp = ?`, values);
        res.json({ success: true, message: 'Tetapan akaun dikemaskini.' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Ralat pada pelayan.' });
    }
};

// ==========================================
// 9. REKOD BELUM DAFTAR APPS
//    (Ada dalam users tapi tiada password — belum aktifkan akaun)
// ==========================================
export const getBelumDaftar = async (req, res) => {
    try {
        const query = `
            SELECT
                u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred_sspa,
                p.nama_penempatan AS penempatan, u.emel AS email, u.phone AS no_tel,
                u.jenis_potongan, u.no_ahli, u.status_ahli
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.password IS NULL OR u.password = ''
            ORDER BY u.nama_pegawai ASC
        `;
        const [rows] = await db.query(query);
        res.status(200).json({ success: true, data: rows });
    } catch (error) {
        console.error("Ralat getBelumDaftar:", error);
        res.status(500).json({ success: false, message: "Ralat menarik senarai belum daftar." });
    }
};

// ==========================================
// 10. KEMASKINI PROFIL PENUH AHLI (OLEH ADMIN)
// ==========================================
export const kemaskiniProfilAhli = async (req, res) => {
    const { no_kp } = req.params;
    const { nama_pegawai, email, no_tel, gred_sspa, penempatan, jenis_potongan, yuran_kelab_bulanan, saiz_baju } = req.body;

    try {
        // Cari / cipta penempatan_id jika penempatan diberikan
        let penempatanId = undefined;
        if (penempatan && String(penempatan).trim() !== '') {
            const nama = String(penempatan).toUpperCase().trim();
            const [ada] = await db.query('SELECT id FROM penempatan WHERE nama_penempatan = ?', [nama]);
            if (ada.length > 0) {
                penempatanId = ada[0].id;
            } else {
                const [ins] = await db.query('INSERT INTO penempatan (nama_penempatan) VALUES (?)', [nama]);
                penempatanId = ins.insertId;
            }
        }

        const fields = [];
        const values = [];

        if (nama_pegawai !== undefined)       { fields.push('nama_pegawai = ?');        values.push(String(nama_pegawai).toUpperCase().trim()); }
        if (email !== undefined)              { fields.push('emel = ?');                values.push(email || null); }
        if (no_tel !== undefined)             { fields.push('phone = ?');               values.push(no_tel || null); }
        if (gred_sspa !== undefined)          { fields.push('gred_penyandang_sspa = ?');values.push(gred_sspa || null); }
        if (penempatanId !== undefined)       { fields.push('penempatan_id = ?');       values.push(penempatanId); }
        if (jenis_potongan !== undefined)     { fields.push('jenis_potongan = ?');      values.push(jenis_potongan || null); }
        if (yuran_kelab_bulanan !== undefined){ fields.push('yuran_kelab_bulanan = ?'); values.push(parseFloat(yuran_kelab_bulanan) || 0); }
        if (saiz_baju !== undefined)          { fields.push('saiz_baju = ?');           values.push(saiz_baju || null); }

        if (fields.length === 0) {
            return res.status(400).json({ success: false, message: "Tiada maklumat untuk dikemas kini." });
        }

        values.push(no_kp);
        await db.query(`UPDATE users SET ${fields.join(', ')} WHERE no_kp = ?`, values);
        res.status(200).json({ success: true, message: "Profil ahli berjaya dikemas kini." });
    } catch (error) {
        console.error("Ralat kemaskiniProfilAhli:", error);
        res.status(500).json({ success: false, message: "Gagal mengemaskini profil ahli." });
    }
};

export const getAcaraAhli = async (req, res) => {
    try {
        const { no_kp } = req.params;
        const [rows] = await db.query(`
            SELECT a.nama_acara, a.jenis_acara, p.kategori, p.catatan, 
                   DATE_FORMAT(a.tarikh_acara, '%d-%m-%Y') AS tarikh_acara,
                   DATE_FORMAT(p.tarikh_daftar, '%d-%m-%Y') AS tarikh_daftar
            FROM penyertaan_acara p
            JOIN acara a ON p.acara_id = a.id
            WHERE p.no_kp = ?
            ORDER BY a.tarikh_acara DESC
        `, [no_kp]);
        res.status(200).json({ success: true, data: rows });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal menarik rekod acara." });
    }
}

// =====================================================================
// PENGURUSAN PENEMPATAN (PTJ)
// =====================================================================

export const senaraiPenempatan = async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT
                p.id,
                p.nama_penempatan,
                p.induk_id,
                induk.nama_penempatan AS nama_induk,
                COUNT(DISTINCT u.no_kp) AS jumlah_ahli
            FROM penempatan p
            LEFT JOIN penempatan induk ON p.induk_id = induk.id
            LEFT JOIN users u ON u.penempatan_id = p.id
            GROUP BY p.id, p.nama_penempatan, p.induk_id, induk.nama_penempatan
            ORDER BY COALESCE(p.induk_id, p.id) ASC, p.induk_id IS NOT NULL ASC, p.nama_penempatan ASC
        `);
        res.json({ success: true, data: rows });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal menarik senarai penempatan." });
    }
};

export const tambahPenempatan = async (req, res) => {
    const { nama_penempatan, induk_id } = req.body;
    if (!nama_penempatan?.trim()) {
        return res.status(400).json({ success: false, message: "Nama penempatan wajib diisi." });
    }
    try {
        const [ada] = await db.query(
            `SELECT id FROM penempatan WHERE UPPER(TRIM(nama_penempatan)) = UPPER(TRIM(?))`,
            [nama_penempatan]
        );
        if (ada.length > 0) {
            return res.status(409).json({ success: false, message: "Nama penempatan sudah wujud." });
        }
        const [result] = await db.query(
            `INSERT INTO penempatan (nama_penempatan, induk_id) VALUES (?, ?)`,
            [nama_penempatan.trim(), induk_id || null]
        );
        res.status(201).json({ success: true, message: "Penempatan berjaya ditambah.", id: result.insertId });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal menambah penempatan." });
    }
};

export const kemaskiniPenempatan = async (req, res) => {
    const { id } = req.params;
    const { nama_penempatan, induk_id } = req.body;
    if (!nama_penempatan?.trim()) {
        return res.status(400).json({ success: false, message: "Nama penempatan wajib diisi." });
    }
    try {
        const [ada] = await db.query(
            `SELECT id FROM penempatan WHERE UPPER(TRIM(nama_penempatan)) = UPPER(TRIM(?)) AND id != ?`,
            [nama_penempatan, id]
        );
        if (ada.length > 0) {
            return res.status(409).json({ success: false, message: "Nama penempatan sudah digunakan oleh rekod lain." });
        }
        // Elak induk_id menunjuk kepada diri sendiri atau anak (cegah gelung)
        if (induk_id && Number(induk_id) === Number(id)) {
            return res.status(400).json({ success: false, message: "Penempatan tidak boleh menjadi induk kepada dirinya sendiri." });
        }
        await db.query(
            `UPDATE penempatan SET nama_penempatan = ?, induk_id = ? WHERE id = ?`,
            [nama_penempatan.trim(), induk_id || null, id]
        );
        res.json({ success: true, message: "Penempatan berjaya dikemas kini." });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal mengemaskini penempatan." });
    }
};

export const hapusPenempatan = async (req, res) => {
    const { id } = req.params;
    try {
        // Semak sama ada ada ahli menggunakan penempatan ini
        const [[{ jumlahAhli }]] = await db.query(
            `SELECT COUNT(*) AS jumlahAhli FROM users WHERE penempatan_id = ?`, [id]
        );
        if (jumlahAhli > 0) {
            return res.status(409).json({
                success: false,
                message: `Tidak dapat padam — ${jumlahAhli} ahli masih menggunakan penempatan ini.`
            });
        }
        // Semak sama ada ada anak-anak PTJ di bawah penempatan ini
        const [[{ jumlahAnak }]] = await db.query(
            `SELECT COUNT(*) AS jumlahAnak FROM penempatan WHERE induk_id = ?`, [id]
        );
        if (jumlahAnak > 0) {
            return res.status(409).json({
                success: false,
                message: `Tidak dapat padam — ${jumlahAnak} PTJ anak masih berada di bawah penempatan ini.`
            });
        }
        const [result] = await db.query(`DELETE FROM penempatan WHERE id = ?`, [id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: "Penempatan tidak dijumpai." });
        }
        res.json({ success: true, message: "Penempatan berjaya dipadam." });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal memadam penempatan." });
    }
};

// =====================================================================
// PERMOHONAN DAFTAR BAHARU (Staff tanpa rekod daftar sendiri)
// =====================================================================
export const senaraiPermohonanDaftar = async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred,
                p.nama_penempatan AS penempatan, u.emel, u.phone,
                u.tarikh_lapor_diri, u.status_ahli
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.status_ahli = 'menunggu_kelulusan'
            ORDER BY u.tarikh_lapor_diri ASC
        `);
        res.status(200).json({ success: true, data: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: 'Gagal menarik senarai permohonan.' });
    }
};

export const kemaskiniPermohonanDaftar = async (req, res) => {
    const { no_kp } = req.params;
    const { tindakan } = req.body; // 'LULUS' | 'TOLAK'

    if (!['LULUS', 'TOLAK'].includes(tindakan)) {
        return res.status(400).json({ success: false, message: 'Tindakan tidak sah.' });
    }

    try {
        const [sedia] = await db.query(
            'SELECT nama_pegawai, emel, gred_penyandang_sspa FROM users WHERE no_kp = ? AND status_ahli = "menunggu_kelulusan"',
            [no_kp]
        );
        if (sedia.length === 0) {
            return res.status(404).json({ success: false, message: 'Permohonan tidak dijumpai.' });
        }
        const pemohon = sedia[0];

        if (tindakan === 'LULUS') {
            // Terus aktif — password sudah ada sejak daftar
            await db.query('UPDATE users SET status_ahli = "aktif" WHERE no_kp = ? AND status_ahli = "menunggu_kelulusan"', [no_kp]);

            if (pemohon.emel) {
                try {
                    await sendEmail({
                        email: pemohon.emel,
                        cc: ccPengurusan(),
                        subject: `[Kelab PERHILITAN] Tahniah! Permohonan Anda Telah Diluluskan`,
                        message: renderEmail({
                            title: 'Permohonan keahlian diluluskan',
                            preview: 'Akaun anda kini aktif. Log masuk untuk membuat bayaran yuran.',
                            greeting: `Tahniah, ${pemohon.nama_pegawai}!`,
                            intro: 'Akaun anda kini aktif. Gunakan maklumat pendaftaran anda untuk log masuk.',
                            details: [
                                ['E-mel', pemohon.emel],
                                ['Kata laluan', 'Gunakan kata laluan yang anda pilih semasa mendaftar.'],
                            ],
                            body: 'Buka menu Yuran dan bayar yuran tahunan melalui FPX. Anda akan menerima nombor ahli secara automatik selepas bayaran berjaya.',
                            action: { label: 'Log masuk', url: appUrl('login') },
                            note: ['Terlupa kata laluan?', 'Pilih “Lupa Kata Laluan” pada halaman log masuk.'],
                        }),
                    });
                } catch (e) { /* senyap */ }
            }

            return res.status(200).json({ success: true, message: 'Permohonan diluluskan. Staff boleh terus log masuk.' });
        }

        if (tindakan === 'TOLAK') {
            // Padam rekod — tiada password, tiada transaksi, selamat dipadam
            await db.query('DELETE FROM users WHERE no_kp = ? AND status_ahli = "menunggu_kelulusan" AND password IS NULL', [no_kp]);

            if (pemohon.emel) {
                try {
                    await sendEmail({
                        email: pemohon.emel,
                        cc: ccPengurusan(),
                        subject: `[Kelab PERHILITAN] Makluman Permohonan Keahlian`,
                        message: renderEmail({
                            title: 'Keputusan permohonan keahlian',
                            greeting: `Salam ${pemohon.nama_pegawai},`,
                            intro: 'Dukacita dimaklumkan bahawa kami tidak dapat meluluskan permohonan keahlian anda pada masa ini.',
                            body: 'Sila hubungi pentadbir kelab untuk maklumat lanjut.',
                        }),
                    });
                } catch (e) { /* senyap */ }
            }

            return res.status(200).json({ success: true, message: 'Permohonan ditolak dan rekod dipadamkan.' });
        }
    } catch (e) {
        res.status(500).json({ success: false, message: 'Ralat pangkalan data.' });
    }
};
