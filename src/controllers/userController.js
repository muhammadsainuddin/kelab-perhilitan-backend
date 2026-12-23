import db from '../config/db.js';
import bcrypt from 'bcryptjs';
import { liputanSQL, senaraiBulan, statusYuranSQL, pilihanSukuFPX, tahunYuranSemasa } from '../utils/yuranStatus.js';
import sendEmail from '../utils/sendEmail.js';
import { KELAB } from '../config/kelab.js';
import { renderEmail } from '../utils/emailTemplate.js';

// ==========================================
// 1. Ambil Profil & Logik Status Berbayar
// ==========================================
export const getMyProfile = async (req, res) => {
    const no_kp = req.user.no_kp;

    try {
        const query = `
            SELECT 
                u.no_kp, 
                u.nama_pegawai AS nama_penuh, 
                u.gred_penyandang_sspa AS gred_sspa, 
                p.nama_penempatan AS penempatan, 
                u.penempatan_id,
                u.emel AS email, 
                u.phone AS no_tel, 
                u.saiz_baju, 
                u.jenis_potongan AS pilihan_potongan,
                u.kod_majikan,
                u.yuran_kelab_bulanan,
                ${statusYuranSQL()} AS is_paid,
                CASE WHEN u.jenis_potongan = 'Potongan Biro angkasa' OR u.is_paid_override = 1
                    THEN 4095 ELSE ${liputanSQL()} END AS liputan_yuran,
                u.no_akaun_bank AS no_acc_bank, 
                u.nama_bank AS bank_ahli,
                u.nama_waris, 
                u.no_phone_waris AS no_tel_waris, 
                u.akaun_bank_waris AS no_acc_waris,
                u.nama_bank_waris AS bank_waris,
                u.status_ahli,
                u.no_ahli,
                u.gambar,
                u.role,
                u.jawatan_kelab,
                u.created_at AS tarikh_daftar
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.no_kp = ?
        `;
        const [rows] = await db.query(query, [no_kp]);

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: "Rekod kakitangan tidak ditemui." });
        }

        let profil = rows[0];

        // Tentukan status berbayar melalui helper bersama:
        //  - Potongan Biro angkasa -> sentiasa berbayar
        //  - Bayar secara manual    -> semak sejarah_bayaran tahun semasa
        const isPaid = Number(profil.is_paid) === 1;

        profil.bulan_yuran = senaraiBulan(profil.liputan_yuran);
        profil.bulan_yuran_dibayar = profil.bulan_yuran.length;
        profil.pilihan_fpx = pilihanSukuFPX(profil.liputan_yuran);
        profil.tahun_yuran = tahunYuranSemasa();
        delete profil.liputan_yuran;
        profil.is_paid = isPaid;
        profil.yuran_tertunggak = !isPaid;
        profil.status_yuran = isPaid ? 'AHLI BERBAYAR' : 'YURAN TERTUNGGAK';

        res.status(200).json({ success: true, data: profil });
    } catch (error) {
        console.error("Ralat Tarik Profil:", error);
        res.status(500).json({ success: false, message: "Ralat menarik data profil." });
    }
};

// ==========================================
// 2. Kemaskini Profil
// ==========================================
export const updateMyProfile = async (req, res) => {
    const no_kp = req.user.no_kp;
    const { 
        email, no_tel, saiz_baju, nama_waris, no_tel_waris,
        no_acc_waris, bank_waris, penempatan_id,
        no_acc_bank, bank_ahli
    } = req.body;

    try {
        const query = `
            UPDATE users 
            SET emel = ?, 
                phone = ?, 
                saiz_baju = IFNULL(?, saiz_baju), 
                nama_waris = IFNULL(?, nama_waris), 
                no_phone_waris = IFNULL(?, no_phone_waris), 
                akaun_bank_waris = IFNULL(?, akaun_bank_waris),
                nama_bank_waris = IFNULL(?, nama_bank_waris), 
                penempatan_id = IFNULL(?, penempatan_id), 
                no_akaun_bank = IFNULL(?, no_akaun_bank),
                nama_bank = IFNULL(?, nama_bank)
            WHERE no_kp = ?
        `;
        
        await db.query(query, [
            email, no_tel, saiz_baju, nama_waris, no_tel_waris,
            no_acc_waris, bank_waris, penempatan_id, 
            no_acc_bank, bank_ahli, no_kp
        ]);

        if (req.body.kata_laluan) {
            const hashedPassword = await bcrypt.hash(req.body.kata_laluan, 10);
            await db.query(`UPDATE users SET password = ? WHERE no_kp = ?`, [hashedPassword, no_kp]);
        }

        res.status(200).json({ success: true, message: "Maklumat profil anda berjaya dikemas kini." });
    } catch (error) {
        console.error("Ralat Kemaskini Profil:", error);
        res.status(500).json({ success: false, message: "Gagal mengemaskini profil." });
    }
};

// ==========================================
// 3. Tarik Senarai PTJ (Lokasi Penempatan)
// ==========================================
export const getSenaraiPTJ = async (req, res) => {
    try {
        // Ambil semua PTJ dengan induk_id untuk bina hierarki
        const [ptj] = await db.query(`
            SELECT id, nama_penempatan, induk_id
            FROM penempatan
            ORDER BY COALESCE(induk_id, id) ASC, induk_id IS NOT NULL ASC, nama_penempatan ASC
        `);
        res.status(200).json({ success: true, data: ptj });
    } catch (error) {
        res.status(500).json({ success: false, message: "Ralat menarik senarai PTJ." });
    }
};

// ==========================================
// 4. Permohonan Berhenti Ahli
// ==========================================
export const getStatusBerhenti = async (req, res) => {
    const no_kp = req.user.no_kp;
    try {
        const [rows] = await db.query(
            `SELECT id, status_permohonan, catatan_admin, sebab_berhenti, tarikh_mohon, tarikh_berhenti
             FROM berhenti_ahli WHERE no_kp = ? ORDER BY tarikh_mohon DESC LIMIT 1`,
            [no_kp]
        );
        res.json({ success: true, data: rows[0] || null });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Ralat pelayan.' });
    }
};

export const applyResignation = async (req, res) => {
    const no_kp = req.user.no_kp;
    const { sebab_berhenti, tarikh_berhenti } = req.body;

    if (!tarikh_berhenti) {
        return res.status(400).json({ success: false, message: 'Tarikh berhenti wajib diisi.' });
    }

    try {
        const [existing] = await db.query(
            `SELECT id FROM berhenti_ahli WHERE no_kp = ? AND status_permohonan = 'MENUNGGU'`,
            [no_kp]
        );
        if (existing.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'Anda sudah mempunyai permohonan berhenti yang sedang dalam semakan.'
            });
        }

        await db.query(
            `INSERT INTO berhenti_ahli (no_kp, sebab_berhenti, tarikh_berhenti) VALUES (?, ?, ?)`,
            [no_kp, sebab_berhenti, tarikh_berhenti]
        );

        res.status(200).json({ success: true, message: "Permohonan berhenti telah dihantar kepada urusetia untuk semakan." });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal menghantar permohonan berhenti." });
    }
};

// ==========================================
// 5. Tukar Password
// ==========================================
export const changePassword = async (req, res) => {
    const no_kp = req.user.no_kp;
    const { oldPassword, newPassword } = req.body;

    try {
        const [user] = await db.query(`SELECT password FROM users WHERE no_kp = ?`, [no_kp]);
        
        if (user.length === 0) {
            return res.status(404).json({ success: false, message: "Akaun tidak dijumpai." });
        }

        const isMatch = await bcrypt.compare(oldPassword, user[0].password);
        if (!isMatch) return res.status(400).json({ success: false, message: "Kata laluan lama salah." });

        if (!newPassword || newPassword.length < 8) {
            return res.status(400).json({ success: false, message: "Kata laluan baru mestilah sekurang-kurangnya 8 aksara." });
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await db.query(`UPDATE users SET password = ? WHERE no_kp = ?`, [hashed, no_kp]);

        res.status(200).json({ success: true, message: "Kata laluan berjaya ditukar." });
    } catch (error) {
        res.status(500).json({ success: false, message: "Ralat menukar kata laluan." });
    }
};

// ==========================================
// 6. Muat Naik Gambar Profil
// ==========================================
export const updateGambarProfil = async (req, res) => {
    const no_kp = req.user.no_kp;

    if (!req.file) return res.status(400).json({ success: false, message: "Tiada fail gambar dijumpai." });

    try {
        await db.query(`UPDATE users SET gambar = ? WHERE no_kp = ?`, [req.file.filename, no_kp]);
        res.status(200).json({ success: true, message: "Gambar profil berjaya dikemas kini!", gambar: req.file.filename });
    } catch (error) {
        res.status(500).json({ success: false, message: "Ralat menyimpan gambar. Sila cuba lagi." });
    }
};

// ==========================================
// Hubungi Kelab — ahli hantar pertanyaan/bantuan
// ==========================================
export const hubungiKelab = async (req, res) => {
    const no_kp = req.user.no_kp;
    const { subjek, mesej } = req.body;

    if (!subjek || !mesej || !mesej.trim()) {
        return res.status(400).json({ success: false, message: 'Subjek dan mesej wajib diisi.' });
    }

    try {
        const [[ahli]] = await db.query(
            `SELECT u.nama_pegawai, u.emel, u.phone, u.no_ahli, p.nama_penempatan
             FROM users u LEFT JOIN penempatan p ON u.penempatan_id = p.id
             WHERE u.no_kp = ?`,
            [no_kp]
        );

        const tarikhHantar = new Date().toLocaleString('ms-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'full', timeStyle: 'short' });

        const htmlKelab = renderEmail({
            title: 'Pertanyaan ahli',
            details: [
                ['Nama ahli', ahli.nama_pegawai],
                ['No. ahli', ahli.no_ahli],
                ['No. kad pengenalan', no_kp],
                ['Penempatan', ahli.nama_penempatan],
                ['No. telefon', ahli.phone],
                ['E-mel', ahli.emel],
                ['Subjek', subjek],
                ['Tarikh', tarikhHantar],
            ],
            quote: ['Mesej', mesej.trim()],
        });

        await sendEmail({
            email: KELAB.emel,
            subject: `[Pertanyaan Ahli] ${subjek} — ${ahli.nama_pegawai || no_kp}`,
            message: htmlKelab,
        });

        // Hantar pengesahan kepada ahli jika ada emel
        if (ahli.emel) {
            const htmlAhli = renderEmail({
                title: 'Pertanyaan anda telah diterima',
                greeting: `Assalamualaikum ${ahli.nama_pegawai || 'Ahli'},`,
                intro: `Urus setia ${KELAB.namaPendek} telah menerima pertanyaan anda. Kami akan menghubungi anda dalam masa terdekat.`,
                details: [['Subjek', subjek], ['Tarikh diterima', tarikhHantar]],
                note: ['Perlukan bantuan segera?', `Hubungi kami di 03-9075 2872 atau melalui ${KELAB.emel}.`],
            });
            await sendEmail({ email: ahli.emel, subject: `Pertanyaan Diterima — ${subjek}`, message: htmlAhli });
        }

        res.json({ success: true, message: 'Mesej anda telah dihantar kepada pihak kelab.' });
    } catch (error) {
        console.error('Ralat hubungi kelab:', error);
        res.status(500).json({ success: false, message: 'Gagal menghantar mesej. Sila cuba lagi.' });
    }
};

// Senarai AJK — untuk paparan ahli (hanya data awam sahaja)
export const senaraiAJK = async (req, res) => {
    const hierarki = ['Yang Dipertua','Naib Yang Dipertua','Setiausaha','Penolong Setiausaha','Bendahari','Penolong Bendahari','Auditor','Ahli Jawatankuasa','Ahli Jawatankuasa Negeri'];
    try {
        const placeholders = hierarki.map(() => '?').join(',');
        const [rows] = await db.query(
            `SELECT u.nama_pegawai, u.jawatan_kelab, u.phone AS no_tel, u.emel AS email,
                    u.gambar, p.nama_penempatan AS penempatan
             FROM users u
             LEFT JOIN penempatan p ON u.penempatan_id = p.id
             WHERE u.jawatan_kelab IN (${placeholders})
               AND u.status_ahli = 'aktif'
             ORDER BY FIELD(u.jawatan_kelab, ${placeholders})`,
            [...hierarki, ...hierarki]
        );
        res.json({ success: true, data: rows });
    } catch (error) {
        console.error('Ralat senaraiAJK:', error);
        res.status(500).json({ success: false, message: 'Gagal memuatkan senarai AJK.' });
    }
};
