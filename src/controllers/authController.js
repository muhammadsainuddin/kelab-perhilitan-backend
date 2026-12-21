import db from '../config/db.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import sendEmail from '../utils/sendEmail.js';
import { messages, getLang } from '../utils/lang.js';
import { KELAB, ccPengurusan } from '../config/kelab.js';
import { appUrl, renderEmail, resetEmail } from '../utils/emailTemplate.js';
import { bacaStatusMaintenance } from '../middleware/maintenanceMiddleware.js';

const PERANAN_ADMIN = ['Admin', 'Super Admin'];

// ==========================================
// 0A. Senarai Penempatan & Gred (Awam — untuk borang daftar baharu)
// ==========================================
export const senaraiGredAwam = async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT DISTINCT gred_penyandang_sspa AS gred
            FROM users
            WHERE gred_penyandang_sspa IS NOT NULL AND gred_penyandang_sspa != ''
            ORDER BY gred_penyandang_sspa ASC
        `);
        res.status(200).json({ success: true, data: rows.map(r => r.gred) });
    } catch (e) {
        res.status(500).json({ success: false, data: [] });
    }
};

export const senaraiPenempatanAwam = async (req, res) => {
    try {
        const [rows] = await db.query('SELECT id, nama_penempatan FROM penempatan ORDER BY nama_penempatan ASC');
        res.status(200).json({ success: true, data: rows });
    } catch (e) {
        res.status(500).json({ success: false, data: [] });
    }
};

// ==========================================
// 0B. Permohonan Daftar Baharu (Staff Tanpa Rekod)
// ==========================================
export const daftarBaru = async (req, res) => {
    const { nama_penuh, no_kp, gred, penempatan_id, tarikh_lapor_diri, emel, password, no_tel } = req.body;

    if (!nama_penuh || !no_kp || !gred || !penempatan_id || !tarikh_lapor_diri || !emel || !password) {
        return res.status(400).json({ message: 'Semua maklumat bertanda wajib diisi.' });
    }

    const icClean = String(no_kp).replace(/-/g, '').trim();
    if (!/^\d{12}$/.test(icClean)) {
        return res.status(400).json({ message: 'No. Kad Pengenalan mestilah 12 digit tanpa sengkang.' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(emel)) {
        return res.status(400).json({ message: 'Format e-mel tidak sah.' });
    }

    if (String(password).length < 8) {
        return res.status(400).json({ message: 'Kata laluan mestilah sekurang-kurangnya 8 aksara.' });
    }

    try {
        // Auto-migrate: tambah column tarikh_lapor_diri jika belum ada
        const [cols] = await db.query(`
            SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'tarikh_lapor_diri'
        `);
        if (cols.length === 0) {
            await db.query(`ALTER TABLE users ADD COLUMN tarikh_lapor_diri DATE NULL AFTER phone`);
        }

        // Auto-migrate: pastikan status_ahli boleh terima nilai 'menunggu_kelulusan'
        const [enumRow] = await db.query(`
            SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'status_ahli'
        `);
        if (enumRow.length > 0 && !enumRow[0].COLUMN_TYPE.includes('menunggu_kelulusan')) {
            await db.query(`ALTER TABLE users MODIFY COLUMN status_ahli VARCHAR(30) NOT NULL DEFAULT 'tidak aktif'`);
        }

        // Semak IC sudah wujud
        const [sedia] = await db.query('SELECT no_kp, status_ahli, password FROM users WHERE no_kp = ?', [icClean]);
        if (sedia.length > 0) {
            const u = sedia[0];
            if (u.password !== null) {
                return res.status(400).json({ message: 'No. Kad Pengenalan ini sudah mempunyai akaun aktif. Sila log masuk.' });
            }
            if (u.status_ahli === 'menunggu_kelulusan') {
                return res.status(400).json({ message: 'Permohonan dengan No. KP ini sedang dalam semakan. Sila tunggu makluman pentadbir.' });
            }
        }

        // Semak emel unik
        const [existEmail] = await db.query('SELECT id FROM users WHERE emel = ?', [emel]);
        if (existEmail.length > 0) {
            return res.status(400).json({ message: 'E-mel ini sudah digunakan oleh pengguna lain.' });
        }

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        await db.query(`
            INSERT INTO users (no_kp, nama_pegawai, gred_penyandang_sspa, penempatan_id, tarikh_lapor_diri, emel, phone, password, status_ahli, role, jenis_potongan)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'menunggu_kelulusan', 'Ahli', 'Bayar secara manual')
        `, [icClean, nama_penuh.trim().toUpperCase(), gred, penempatan_id, tarikh_lapor_diri, emel, no_tel || null, hashedPassword]);

        // Hantar notifikasi ke admin
        try {
            await sendEmail({
                email: KELAB.emel,
                cc: ccPengurusan(),
                subject: `[Kelab PERHILITAN] Permohonan Daftar Baharu — ${nama_penuh.trim().toUpperCase()}`,
                message: renderEmail({
                    title: 'Permohonan keahlian baharu',
                    intro: 'Semak maklumat pemohon sebelum meluluskan atau menolak permohonan di panel pentadbir.',
                    details: [
                        ['Nama', nama_penuh.trim().toUpperCase()],
                        ['No. kad pengenalan', icClean],
                        ['Gred', gred],
                        ['Tarikh lapor diri', new Date(tarikh_lapor_diri).toLocaleDateString('ms-MY', { dateStyle: 'long' })],
                        ['E-mel', emel],
                    ],
                    action: { label: 'Semak permohonan', url: appUrl('admin/ahli') },
                }),
            });
        } catch (e) { /* emel gagal tidak henti proses */ }

        res.status(201).json({ message: 'Permohonan berjaya dihantar. Sila tunggu kelulusan pentadbir sebelum mengaktifkan akaun anda.' });
    } catch (error) {
        console.error('DaftarBaru Error:', error);
        res.status(500).json({ message: 'Ralat pelayan. Sila cuba lagi.' });
    }
};

// ==========================================
// 1. Pendaftaran / Pengaktifan Akaun
// ==========================================
export const register = async (req, res) => {
    const { no_kp, email, password, no_tel } = req.body;

    // 0. Validasi input sisi pelayan (jangan bergantung pada frontend sahaja)
    if (!no_kp || !email || !password) {
        return res.status(400).json({ message: "No. Kad Pengenalan, e-mel dan kata laluan wajib diisi." });
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({ message: "Format e-mel tidak sah." });
    }
    if (String(password).length < 8) {
        return res.status(400).json({ message: "Kata laluan mestilah sekurang-kurangnya 8 aksara." });
    }

    try {
        // 1. Semak jika kakitangan wujud dalam jadual users (berdasarkan import CSV)
        const [users] = await db.query('SELECT * FROM users WHERE no_kp = ?', [no_kp]);
        if (users.length === 0) {
            return res.status(403).json({ message: "Maaf, No. Kad Pengenalan ini tiada dalam rekod kakitangan Perhilitan." });
        }

        const user = users[0];

        // 2. Semak jika masih menunggu kelulusan admin
        if (user.status_ahli === 'menunggu_kelulusan') {
            return res.status(403).json({ message: "Permohonan anda masih dalam semakan pentadbir. Sila tunggu kelulusan sebelum mengaktifkan akaun." });
        }

        // 3. Semak jika akaun telah diaktifkan sebelum ini (ada password)
        if (user.password !== null) {
            return res.status(400).json({ message: "Akaun untuk No. Kad Pengenalan ini telah diaktifkan. Sila log masuk." });
        }
        
        // 3. Semak jika emel telah digunakan oleh kakitangan lain
        const [existingEmail] = await db.query('SELECT id FROM users WHERE emel = ? AND no_kp != ?', [email, no_kp]);
        if (existingEmail.length > 0) {
            return res.status(400).json({ message: "E-mel ini telah didaftarkan oleh pengguna lain." });
        }

        // 4. Hash kata laluan
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // 5. Kemaskini jadual users (masukkan emel, no_tel, password dan set aktif)
        const queryUpdate = `
            UPDATE users 
            SET emel = ?, phone = ?, password = ?, status_ahli = 'aktif' 
            WHERE no_kp = ?
        `;
        await db.query(queryUpdate, [email, no_tel, hashedPassword, no_kp]);

        res.status(201).json({ message: "Pendaftaran berjaya! Akaun anda telah diaktifkan, sila log masuk." });
    } catch (error) {
        console.error("Register Error:", error);
        res.status(500).json({ message: "Ralat pelayan semasa pendaftaran." });
    }
};

// ==========================================
// 2. Log Masuk (Login)
// ==========================================
export const login = async (req, res) => {
    const { email, password } = req.body;

    try {
        // Carian dibuat berdasarkan 'emel' di dalam jadual 'users', join dengan 'penempatan'
        const query = `
            SELECT u.id, u.no_kp, u.password, u.role, u.status_ahli, u.nama_pegawai, u.gambar, p.nama_penempatan
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.emel = ?
        `;
        const [users] = await db.query(query, [email]);
        const user = users[0];

        if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ message: "E-mel atau kata laluan salah." });
        }

        if (user.status_ahli === 'menunggu_kelulusan') {
            return res.status(403).json({ message: "Permohonan anda masih dalam semakan. Sila tunggu kelulusan pentadbir." });
        }
        if (user.status_ahli === 'tidak aktif') {
            return res.status(403).json({ message: "Akaun anda tidak aktif. Sila hubungi Admin." });
        }

        // Sekat log masuk bukan-admin semasa penyelenggaraan
        if (!PERANAN_ADMIN.includes(user.role) && await bacaStatusMaintenance()) {
            return res.status(503).json({
                maintenance: true,
                message: 'Sistem sedang dalam penyelenggaraan. Hanya pentadbir boleh log masuk.'
            });
        }

        const token = jwt.sign({ id: user.id, role: user.role, no_kp: user.no_kp }, process.env.JWT_SECRET, { expiresIn: '1d' });

        // Jana refresh token (tahan 1 tahun) untuk biometrik
        const refreshToken = crypto.randomBytes(64).toString('hex');
        const hashedRefreshToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        const refreshExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
        await db.query('UPDATE users SET refresh_token = ?, refresh_token_expiry = ? WHERE id = ?', [hashedRefreshToken, refreshExpiry, user.id]);

        res.status(200).json({
            message: "Berjaya log masuk.",
            token,
            refreshToken,
            user: { id: user.id, no_kp: user.no_kp, name: user.nama_pegawai, role: user.role, penempatan: user.nama_penempatan, gambar: user.gambar || null }
        });
    } catch (error) {
        console.error("Login Error:", error);
        res.status(500).json({ message: "Ralat pelayan." });
    }
};

// ==========================================
// 3. Lupa Kata Laluan (Forgot Password)
// ==========================================
export const forgotPassword = async (req, res) => {
    const lang = getLang(req);
    const msg = messages[lang];

    const { email } = req.body;

    try {
        // Ambil id, emel dan nama untuk sapaan peribadi
        const query = `SELECT id, emel AS email, nama_pegawai FROM users WHERE emel = ?`;
        const [users] = await db.query(query, [email]);
        const user = users[0];

        // Elak user enumeration — balas mesej generik walaupun e-mel tidak wujud
        if (!user) {
            return res.status(200).json({ message: msg.resetEmailSent });
        }

        const resetToken = crypto.randomBytes(32).toString('hex');
        const hashedResetToken = crypto.createHash('sha256').update(resetToken).digest('hex');
        const expiryTime = new Date(Date.now() + 10 * 60 * 1000);

        await db.query('UPDATE users SET reset_token = ?, reset_token_expiry = ? WHERE id = ?', [hashedResetToken, expiryTime, user.id]);

        const emailTemplate = resetEmail(lang, msg, user.nama_pegawai, resetToken);

        await sendEmail({ email: user.email, subject: msg.emailSubject, message: emailTemplate });
        res.status(200).json({ message: msg.resetEmailSent });
    } catch (error) {
        console.error("Forgot Password Error:", error);
        res.status(500).json({ message: msg.emailFailed });
    }
};

// ==========================================
// 4. Tetapkan Semula Kata Laluan (Reset Password)
// ==========================================
export const resetPassword = async (req, res) => {
    let msg = { invalidToken: "Token tidak sah atau telah tamat tempoh.", resetSuccess: "Kata laluan berjaya ditukar.", serverError: "Ralat pelayan." };
    try {
        const lang = getLang ? getLang(req) : 'ms';
        if (messages && messages[lang]) msg = messages[lang];
    } catch(e) {}

    const { token } = req.params;
    const { newPassword } = req.body;

    try {
        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
        const [users] = await db.query('SELECT id FROM users WHERE reset_token = ? AND reset_token_expiry > NOW()', [hashedToken]);
        const user = users[0];

        if (!user) return res.status(400).json({ message: msg.invalidToken });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(newPassword, salt);

        await db.query('UPDATE users SET password = ?, reset_token = NULL, reset_token_expiry = NULL WHERE id = ?', [hashedPassword, user.id]);

        res.status(200).json({ message: msg.resetSuccess });
    } catch (error) {
        res.status(500).json({ message: msg.serverError });
    }
};

// ==========================================
// 5. Permohonan Padam Akaun
// ==========================================
export const requestDeletion = async (req, res) => {
    const { email, no_kp, sebab } = req.body;

    if (!email || !no_kp) {
        return res.status(400).json({ message: 'E-mel dan No. Kad Pengenalan wajib diisi.' });
    }

    try {
        const tarikh = new Date().toLocaleString('ms-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'full', timeStyle: 'short' });

        const emailTemplate = renderEmail({
            title: 'Permohonan pemadaman akaun',
            intro: 'Kami menerima permohonan baharu melalui borang pemadaman akaun.',
            details: [['E-mel', email], ['No. kad pengenalan', no_kp], ['Sebab', sebab], ['Tarikh dan masa', tarikh]],
            note: ['Tindakan dalam 14 hari bekerja', 'Proses permohonan ini dan maklumkan keputusannya kepada pemohon melalui e-mel.'],
        });

        await sendEmail({
            email: KELAB.emel,
            subject: `[Kelab PERHILITAN] Permohonan Padam Akaun — ${email}`,
            message: emailTemplate,
        });

        res.status(200).json({ message: 'Permohonan berjaya dihantar.' });
    } catch (error) {
        console.error('Request Deletion Error:', error);
        res.status(500).json({ message: 'Ralat pelayan. Sila cuba lagi.' });
    }
};

// ==========================================
// 6. Perbaharui Token (Biometrik Refresh)
// ==========================================
export const renewToken = async (req, res) => {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(401).json({ message: 'Token tidak sah.' });

    try {
        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        const query = `
            SELECT u.id, u.no_kp, u.role, u.nama_pegawai, p.nama_penempatan
            FROM users u
            LEFT JOIN penempatan p ON u.penempatan_id = p.id
            WHERE u.refresh_token = ? AND u.refresh_token_expiry > NOW() AND u.status_ahli = 'aktif'
        `;
        const [users] = await db.query(query, [hashedToken]);
        const user = users[0];

        if (!user) return res.status(401).json({ message: 'Sesi cap jari telah luput. Sila log masuk semula.' });

        const token = jwt.sign({ id: user.id, role: user.role, no_kp: user.no_kp }, process.env.JWT_SECRET, { expiresIn: '1d' });

        res.status(200).json({
            token,
            user: { id: user.id, no_kp: user.no_kp, name: user.nama_pegawai, role: user.role, penempatan: user.nama_penempatan }
        });
    } catch (error) {
        console.error("Renew Token Error:", error);
        res.status(500).json({ message: 'Ralat pelayan.' });
    }
};
