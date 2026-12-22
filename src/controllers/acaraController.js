import { statusYuranSQL } from '../utils/yuranStatus.js';
import db from '../config/db.js';
import { ensurePenyertaanSchema } from '../utils/acaraRuntime.js';
import { daftarPeserta, batalPendaftaran, daftarPesertaAdmin } from './acaraPendaftaranController.js';
import { normalizeAcaraConfig, jenisUntukKategori, saizBajuAcara } from '../utils/acaraConfig.js';
import { acaraSaveError } from '../utils/acaraMigration.js';

// Derive jantina dari no_kp — digit akhir ganjil = Lelaki, genap = Perempuan
const deriveJantina = (no_kp) => {
    if (!no_kp) return null;
    const last = parseInt(String(no_kp).replace(/-/g, '').slice(-1));
    return isNaN(last) ? null : (last % 2 === 1 ? 'Lelaki' : 'Perempuan');
};

// Migration IIFE — tambah kolum jantina, kategori_jantina, tarikh_tamat & maklumat pergerakan
;(async () => {
    try {
        const migrations = [
            `ALTER TABLE users ADD COLUMN jantina ENUM('Lelaki','Perempuan') NULL`,
            `ALTER TABLE acara ADD COLUMN kategori_jantina ENUM('Semua','Lelaki','Perempuan') NOT NULL DEFAULT 'Semua'`,
            `ALTER TABLE acara ADD COLUMN tarikh_tamat DATE NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN jantina ENUM('Lelaki','Perempuan') NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN tarikh_pergi DATE NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN tarikh_balik DATE NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN kaedah_pergerakan ENUM('Darat','Bot','Penerbangan') NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN no_penerbangan_pergi VARCHAR(20) NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN masa_penerbangan_pergi VARCHAR(10) NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN no_penerbangan_balik VARCHAR(20) NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN masa_penerbangan_balik VARCHAR(10) NULL`,
            `ALTER TABLE penyertaan_acara ADD COLUMN bilangan_orang INT NOT NULL DEFAULT 1`,
        ];
        for (const sql of migrations) {
            try { await db.query(sql); } catch (e) { if (e.code !== 'ER_DUP_FIELDNAME') throw e; }
        }
        // Backfill jantina untuk semua users sedia ada
        await db.query(`
            UPDATE users SET jantina =
                CASE WHEN CAST(RIGHT(REPLACE(no_kp,'-',''),1) AS UNSIGNED) % 2 = 1
                     THEN 'Lelaki' ELSE 'Perempuan' END
            WHERE jantina IS NULL
        `);
        // Backfill jantina dalam penyertaan_acara sedia ada
        await db.query(`
            UPDATE penyertaan_acara pa
            JOIN users u ON pa.no_kp = u.no_kp
            SET pa.jantina = u.jantina
            WHERE pa.jantina IS NULL
        `);
    } catch (e) { console.error('Migration jantina gagal:', e.message); }
})();

const normalizeSenaraiSukan = (val) => {
    if (val === undefined || val === null || val === '') return null;
    if (Array.isArray(val)) {
        return val.length > 0 ? JSON.stringify(val) : null;
    }
    if (typeof val === 'string') {
        try {
            const parsed = JSON.parse(val);
            if (Array.isArray(parsed)) return parsed.length > 0 ? JSON.stringify(parsed) : null;
            return JSON.stringify([val]);
        } catch {
            return JSON.stringify([val]);
        }
    }
    return null;
};

const normalizeBenarkan = (val) => (val === true || val === 'true' || val === 1 || val === '1' ? 1 : 0);

// SQL fragment untuk semak status berbayar
const isPaidSQL = statusYuranSQL('u');

// =====================================================================
// BAHAGIAN A — AHLI
// =====================================================================

// A1. Senarai acara AKTIF + tanda jika ahli ini sudah daftar + status penuh
export const senaraiAcaraAktif = async (req, res) => {
    const no_kp = req.user.no_kp;
    try {
        await ensurePenyertaanSchema();
        await db.query("UPDATE penyertaan_acara SET status_bayaran = 'TAMAT_TEMPOH' WHERE kaedah_bayaran_snapshot = 'QR_MANUAL' AND status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND tamat_bayaran < UTC_TIMESTAMP()");
        const [[user]] = await db.query(`SELECT jantina FROM users WHERE no_kp = ?`, [no_kp]);
        const jantinaSaya = user?.jantina || deriveJantina(no_kp);

        const [acara] = await db.query(`
            SELECT a.*,
                (SELECT p3.id FROM penyertaan_acara p3 WHERE p3.acara_id = a.id AND p3.no_kp = ? ORDER BY p3.id DESC LIMIT 1) AS pendaftaran_id,
                (SELECT COUNT(*) FROM penyertaan_acara p WHERE p.acara_id = a.id AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')) AS jumlah_pendaftaran,
                (SELECT COALESCE(SUM(GREATEST(COALESCE(p.bilangan_orang, 1), 1)), 0) FROM penyertaan_acara p WHERE p.acara_id = a.id AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')) AS jumlah_orang,
                EXISTS (
                    SELECT 1 FROM penyertaan_acara p2
                    WHERE p2.acara_id = a.id AND p2.no_kp = ? AND p2.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
                ) AS sudah_daftar
            FROM acara a
            WHERE a.status = 'AKTIF' OR EXISTS (SELECT 1 FROM penyertaan_acara own WHERE own.acara_id = a.id AND own.no_kp = ? AND own.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH'))
            ORDER BY a.tarikh_acara ASC
        `, [no_kp, no_kp, no_kp]);

        const data = acara.map(a => ({
            ...a,
            pendaftaran_ditutup: !!Number(a.kunci_penyertaan) || a.status !== 'AKTIF' || !!((a.tarikh_tamat || a.tarikh_acara) && (a.tarikh_tamat || a.tarikh_acara) < new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)) || !!(a.tarikh_tutup && a.tarikh_tutup < new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)),
            jumlah_pendaftaran: Number(a.jumlah_pendaftaran),
            jumlah_orang: Number(a.jumlah_orang),
            jumlah_peserta: Number(a.jumlah_orang), // alias keserasian paparan lama
            acara_penuh: a.had_peserta !== null && Number(a.jumlah_orang) >= Number(a.had_peserta),
            jantina_sesuai: a.kategori_jantina === 'Semua' || a.kategori_jantina === jantinaSaya
        }));

        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error("Ralat Senarai Acara:", error);
        res.status(500).json({ success: false, message: "Ralat menarik senarai acara." });
    }
};

// A2. Ahli daftar acara
export const sertaiAcara = daftarPeserta;
export const batalSertai = batalPendaftaran;

// =====================================================================
// BAHAGIAN B — ADMIN
// =====================================================================

// B1. Cipta acara baru
export const ciptaAcara = async (req, res) => {
    const {
        nama_acara, jenis_acara, keterangan, lokasi,
        tarikh_acara, tarikh_tamat, tarikh_tutup, emel_urusetia, no_tel_urusetia,
        senarai_sukan, benarkan_pelbagai_sukan, had_peserta, kategori_jantina, link_google_form
    } = req.body;

    let posterString = null;
    const posterFiles = (req.files || []).filter(file => file.fieldname === 'poster');
    if (posterFiles.length > 0) {
        const posterArray = posterFiles.map(file => file.filename);
        posterString = JSON.stringify(posterArray);
    }

    if (!nama_acara || nama_acara.trim() === '') {
        return res.status(400).json({ success: false, message: "Nama acara wajib diisi." });
    }

    const senaraiSukanStr = normalizeSenaraiSukan(senarai_sukan);
    const benarkanPelbagai = normalizeBenarkan(benarkan_pelbagai_sukan);
    const hadPesertaVal = had_peserta && Number(had_peserta) > 0 ? Number(had_peserta) : null;

    try {
        await ensurePenyertaanSchema();
        const config = normalizeAcaraConfig({ ...req.body, qr_bayaran: null }, req.files?.find(file => file.fieldname === 'qr_bayaran'));
        const kategoriJantina = ['Lelaki', 'Perempuan'].includes(kategori_jantina) ? kategori_jantina : 'Semua';

        const [result] = await db.query(`
            INSERT INTO acara
            (nama_acara, jenis_acara, keterangan, lokasi, tarikh_acara, tarikh_tamat, tarikh_tutup, poster, emel_urusetia, no_tel_urusetia, status, senarai_sukan, benarkan_pelbagai_sukan, had_peserta, kategori_jantina, link_google_form, ${Object.keys(config).join(', ')})
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AKTIF', ?, ?, ?, ?, ?, ${Object.keys(config).map(() => '?').join(', ')})
        `, [
            nama_acara, jenisUntukKategori(config.kategori_acara), keterangan || null, lokasi || null,
            tarikh_acara || null, tarikh_tamat || null, tarikh_tutup || null, posterString,
            emel_urusetia || null, no_tel_urusetia || null,
            senaraiSukanStr, benarkanPelbagai, hadPesertaVal, kategoriJantina, link_google_form || null, ...Object.values(config)
        ]);

        res.status(201).json({ success: true, message: "Acara berjaya dicipta!", id_acara: result.insertId });
    } catch (error) {
        console.error("Ralat Cipta Acara:", error);
        const failure = acaraSaveError(error);
        res.status(failure.status).json({ success: false, code: failure.code, message: failure.message });
    }
};

// B2. Senarai SEMUA acara (untuk admin) + jumlah peserta
export const senaraiSemuaAcara = async (req, res) => {
    try {
        await ensurePenyertaanSchema();
        const [acara] = await db.query(`
            SELECT
                a.*,
                (SELECT COUNT(*) FROM penyertaan_acara p WHERE p.acara_id = a.id AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')) AS jumlah_pendaftaran,
                (SELECT COALESCE(SUM(GREATEST(COALESCE(p.bilangan_orang, 1), 1)), 0) FROM penyertaan_acara p WHERE p.acara_id = a.id AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')) AS jumlah_orang
            FROM acara a
            ORDER BY a.created_at DESC
        `);
        const data = acara.map(a => ({
            ...a,
            jumlah_pendaftaran: Number(a.jumlah_pendaftaran),
            jumlah_orang: Number(a.jumlah_orang),
            jumlah_peserta: Number(a.jumlah_orang),
        }));
        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error("Ralat Senarai Semua Acara:", error);
        res.status(500).json({ success: false, message: "Ralat menarik senarai acara." });
    }
};

// B3. Kemaskini acara (termasuk tukar status: AKTIF/TUTUP/SELESAI)
export const kemaskiniAcara = async (req, res) => {
    const { id } = req.params;
    const {
        nama_acara, jenis_acara, keterangan, lokasi,
        tarikh_acara, tarikh_tamat, tarikh_tutup, emel_urusetia, no_tel_urusetia, status,
        senarai_sukan, benarkan_pelbagai_sukan, had_peserta, kategori_jantina, link_google_form
    } = req.body;

    try {
        await ensurePenyertaanSchema();
        const [[existing]] = await db.query('SELECT * FROM acara WHERE id = ?', [id]);
        if (!existing) return res.status(404).json({ success: false, message: 'Acara tidak dijumpai.' });
        const config = normalizeAcaraConfig({ ...existing, ...req.body, qr_bayaran: existing.qr_bayaran }, req.files?.find(file => file.fieldname === 'qr_bayaran'));
        const fields = Object.keys(config).map(name => `${name} = ?`);
        const values = Object.values(config);
        const posterFiles = (req.files || []).filter(file => file.fieldname === 'poster');

        if (nama_acara !== undefined)      { fields.push('nama_acara = ?');      values.push(nama_acara); }
        if (jenis_acara !== undefined || req.body.kategori_acara !== undefined) { fields.push('jenis_acara = ?'); values.push(jenisUntukKategori(config.kategori_acara)); }
        if (keterangan !== undefined)      { fields.push('keterangan = ?');      values.push(keterangan || null); }
        if (lokasi !== undefined)          { fields.push('lokasi = ?');          values.push(lokasi || null); }
        if (tarikh_acara !== undefined)    { fields.push('tarikh_acara = ?');    values.push(tarikh_acara || null); }
        if (tarikh_tamat !== undefined)    { fields.push('tarikh_tamat = ?');    values.push(tarikh_tamat || null); }
        if (tarikh_tutup !== undefined)    { fields.push('tarikh_tutup = ?');    values.push(tarikh_tutup || null); }
        if (emel_urusetia !== undefined)   { fields.push('emel_urusetia = ?');   values.push(emel_urusetia || null); }
        if (no_tel_urusetia !== undefined) { fields.push('no_tel_urusetia = ?'); values.push(no_tel_urusetia || null); }
        if (status !== undefined)          { fields.push('status = ?');          values.push(status); }
        if (had_peserta !== undefined) {
            fields.push('had_peserta = ?');
            values.push(had_peserta && Number(had_peserta) > 0 ? Number(had_peserta) : null);
        }

        if (senarai_sukan !== undefined) {
            fields.push('senarai_sukan = ?');
            values.push(normalizeSenaraiSukan(senarai_sukan));
        }
        if (benarkan_pelbagai_sukan !== undefined) {
            fields.push('benarkan_pelbagai_sukan = ?');
            values.push(normalizeBenarkan(benarkan_pelbagai_sukan));
        }
        if (kategori_jantina !== undefined) {
            fields.push('kategori_jantina = ?');
            values.push(['Lelaki', 'Perempuan'].includes(kategori_jantina) ? kategori_jantina : 'Semua');
        }
        if (link_google_form !== undefined) {
            fields.push('link_google_form = ?');
            values.push(link_google_form || null);
        }

        if (posterFiles.length > 0) {
            // Gambar baru dimuat naik — gantikan semua
            const posterArray = posterFiles.map(f => f.filename);
            fields.push('poster = ?');
            values.push(JSON.stringify(posterArray));
        } else if (req.body.gambar_kekal !== undefined) {
            // Tiada gambar baru, tapi user ubah senarai gambar sedia ada
            let kekal = [];
            try { kekal = JSON.parse(req.body.gambar_kekal); } catch { kekal = []; }
            fields.push('poster = ?');
            values.push(kekal.length ? JSON.stringify(kekal) : null);
        }

        if (fields.length === 0) {
            return res.status(400).json({ success: false, message: "Tiada maklumat untuk dikemas kini." });
        }

        values.push(id);
        await db.query(`UPDATE acara SET ${fields.join(', ')} WHERE id = ?`, values);

        res.status(200).json({ success: true, message: "Acara berjaya dikemas kini." });
    } catch (error) {
        console.error("Ralat Kemaskini Acara:", error);
        const failure = acaraSaveError(error);
        res.status(failure.status).json({ success: false, code: failure.code, message: failure.message });
    }
};

// B4. Senarai peserta bagi satu acara (dengan status is_paid)
export const senaraiPesertaAcara = async (req, res) => {
    const { id } = req.params;
    try {
        await ensurePenyertaanSchema();
        const [peserta] = await db.query(`
            SELECT
                p.id, p.kategori, p.catatan, p.tarikh_daftar, p.sukan_dipilih,
                p.peserta_json, p.kaedah_bayaran_snapshot, p.status_bayaran, p.jumlah_bayaran, p.resit_file, p.resit_mime, p.rujukan_bayaran, p.tarikh_bayaran, p.sebab_tolak,
                GREATEST(COALESCE(p.bilangan_orang, 1), 1) AS bilangan_orang,
                COALESCE(p.jantina, u.jantina) AS jantina,
                u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred_sspa,
                u.emel AS email, u.phone AS no_tel, u.no_ahli, u.saiz_baju,
                u.jenis_potongan,
                pt.nama_penempatan AS penempatan,
                p.tarikh_pergi, p.tarikh_balik, p.kaedah_pergerakan,
                p.no_penerbangan_pergi, p.masa_penerbangan_pergi,
                p.no_penerbangan_balik, p.masa_penerbangan_balik,
                ${isPaidSQL} AS is_paid
            FROM penyertaan_acara p
            JOIN users u ON p.no_kp = u.no_kp
            LEFT JOIN penempatan pt ON u.penempatan_id = pt.id
            WHERE p.acara_id = ? AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
            ORDER BY p.tarikh_daftar ASC
        `, [id]);

        const jumlahOrang = peserta.reduce((jumlah, p) => jumlah + Number(p.bilangan_orang || 1), 0);
        res.status(200).json({ success: true, count: peserta.length, jumlah_pendaftaran: peserta.length, jumlah_orang: jumlahOrang, data: peserta });
    } catch (error) {
        console.error("Ralat Senarai Peserta:", error);
        res.status(500).json({ success: false, message: "Ralat menarik senarai peserta." });
    }
};

// B4b. Padam satu peserta dari acara
export const padamPesertaAcara = async (req, res) => {
    const { id } = req.params;
    let conn;
    try {
        await ensurePenyertaanSchema();
        conn = await db.getConnection();
        await conn.beginTransaction();
        const [[p]] = await conn.query('SELECT kaedah_bayaran_snapshot FROM penyertaan_acara WHERE id = ? FOR UPDATE', [id]);
        if (p && p.kaedah_bayaran_snapshot !== 'PERCUMA') return res.status(409).json({ success: false, message: 'Rekod acara berbayar perlu dikekalkan untuk semakan bayaran.' });
        const [hasil] = await conn.query("UPDATE penyertaan_acara SET status_bayaran = 'BATAL' WHERE id = ?", [id]);
        if (hasil.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Rekod peserta tidak dijumpai.' });
        }
        await conn.commit();
        res.status(200).json({ success: true, message: 'Peserta berjaya dibuang dari acara.' });
    } catch (error) {
        console.error('Ralat Padam Peserta:', error);
        res.status(500).json({ success: false, message: 'Gagal memadam peserta.' });
    } finally { if (conn) { await conn.rollback(); conn.release(); } }
};

// B4c. Kemaskini maklumat pergerakan peserta
export const kemaskiniPergerakanPeserta = async (req, res) => {
    const { id } = req.params;
    const {
        tarikh_pergi, tarikh_balik, kaedah_pergerakan,
        no_penerbangan_pergi, masa_penerbangan_pergi,
        no_penerbangan_balik, masa_penerbangan_balik
    } = req.body;

    const kaedahSah = ['Darat', 'Bot', 'Penerbangan'];
    const kaedah = kaedahSah.includes(kaedah_pergerakan) ? kaedah_pergerakan : null;

    try {
        const [hasil] = await db.query(`
            UPDATE penyertaan_acara SET
                tarikh_pergi           = ?,
                tarikh_balik           = ?,
                kaedah_pergerakan      = ?,
                no_penerbangan_pergi   = ?,
                masa_penerbangan_pergi = ?,
                no_penerbangan_balik   = ?,
                masa_penerbangan_balik = ?
            WHERE id = ?
        `, [
            tarikh_pergi   || null,
            tarikh_balik   || null,
            kaedah,
            kaedah === 'Penerbangan' ? (no_penerbangan_pergi   || null) : null,
            kaedah === 'Penerbangan' ? (masa_penerbangan_pergi || null) : null,
            kaedah === 'Penerbangan' ? (no_penerbangan_balik   || null) : null,
            kaedah === 'Penerbangan' ? (masa_penerbangan_balik || null) : null,
            id
        ]);
        if (hasil.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Rekod peserta tidak dijumpai.' });
        }
        res.json({ success: true, message: 'Maklumat pergerakan berjaya dikemas kini.' });
    } catch (error) {
        console.error('Ralat Kemaskini Pergerakan:', error);
        res.status(500).json({ success: false, message: 'Gagal mengemaskini maklumat pergerakan.' });
    }
};

// B4d. Kemaskini jumlah orang di bawah satu pendaftaran
export const kemaskiniBilanganOrang = async (req, res) => {
    const { id } = req.params;
    const bilanganOrang = parseInt(req.body.bilangan_orang);
    if (!Number.isInteger(bilanganOrang) || bilanganOrang < 1) {
        return res.status(400).json({ success: false, message: 'Bilangan orang mestilah sekurang-kurangnya 1.' });
    }

    let conn;
    try {
        await ensurePenyertaanSchema();
        conn = await db.getConnection();
        await conn.beginTransaction();
        const [[managed]] = await conn.query('SELECT acara_id, peserta_json, kaedah_bayaran_snapshot FROM penyertaan_acara WHERE id = ?', [id]);
        if (managed && (managed.peserta_json || managed.kaedah_bayaran_snapshot !== 'PERCUMA')) return res.status(409).json({ success: false, message: 'Bilangan peserta dikunci bersama maklumat peserta dan jumlah bayaran.' });
        if (managed) {
            const [[acara]] = await conn.query('SELECT id, kategori_acara, jenis_acara FROM acara WHERE id = ? FOR UPDATE', [managed.acara_id]);
            if ((acara?.kategori_acara || acara?.jenis_acara) === 'SUKAN' && bilanganOrang !== 1) {
                return res.status(400).json({ success:false, message:'Pendaftaran sukan hanya untuk seorang ahli.' });
            }
            if (acara?.kategori_acara === 'HARI_KELUARGA') {
                return res.status(409).json({ success:false, message:'Daftarkan setiap peserta bersama saiz baju.' });
            }
        }
        const [[rekod]] = await conn.query(`
            SELECT p.id, p.acara_id, a.had_peserta,
                   COALESCE(SUM(CASE WHEN lain.id <> p.id THEN GREATEST(COALESCE(lain.bilangan_orang, 1), 1) ELSE 0 END), 0) AS jumlah_orang_lain
            FROM penyertaan_acara p
            JOIN acara a ON a.id = p.acara_id
            LEFT JOIN penyertaan_acara lain ON lain.acara_id = p.acara_id AND lain.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
            WHERE p.id = ?
            GROUP BY p.id, p.acara_id, a.had_peserta
        `, [id]);
        if (!rekod) return res.status(404).json({ success: false, message: 'Pendaftaran tidak dijumpai.' });

        if (rekod.had_peserta !== null && Number(rekod.jumlah_orang_lain) + bilanganOrang > Number(rekod.had_peserta)) {
            const baki = Math.max(0, Number(rekod.had_peserta) - Number(rekod.jumlah_orang_lain));
            return res.status(400).json({ success: false, message: `Bilangan maksimum untuk pendaftaran ini ialah ${baki} orang.` });
        }

        await conn.query('UPDATE penyertaan_acara SET bilangan_orang = ? WHERE id = ?', [bilanganOrang, id]);
        await conn.commit();
        return res.status(200).json({ success: true, message: 'Bilangan orang berjaya dikemaskini.' });
    } catch (error) {
        console.error('Ralat Kemaskini Bilangan Orang:', error);
        return res.status(500).json({ success: false, message: 'Gagal mengemaskini bilangan orang.' });
    } finally { if (conn) { await conn.rollback(); conn.release(); } }
};

// B5. Padam acara (akan padam penyertaan juga melalui ON DELETE CASCADE)
export const padamAcara = async (req, res) => {
    const { id } = req.params;
    let conn;
    try {
        await ensurePenyertaanSchema();
        conn = await db.getConnection();
        await conn.beginTransaction();
        await conn.query('SELECT id FROM acara WHERE id = ? FOR UPDATE', [id]);
        const [[paid]] = await conn.query("SELECT id FROM penyertaan_acara WHERE acara_id = ? AND kaedah_bayaran_snapshot <> 'PERCUMA' LIMIT 1 FOR UPDATE", [id]);
        if (paid) return res.status(409).json({ success: false, message: 'Acara dengan rekod bayaran tidak boleh dipadam. Tukar status kepada TUTUP atau SELESAI.' });
        const [hasil] = await conn.query(`DELETE FROM acara WHERE id = ?`, [id]);
        if (hasil.affectedRows === 0) {
            return res.status(404).json({ success: false, message: "Acara tidak dijumpai." });
        }
        await conn.commit();
        res.status(200).json({ success: true, message: "Acara berjaya dipadam." });
    } catch (error) {
        console.error("Ralat Padam Acara:", error);
        res.status(500).json({ success: false, message: "Gagal memadam acara." });
    } finally { if (conn) { await conn.rollback(); conn.release(); } }
};

// B6. Analisis penyertaan — ringkasan per-sukan + statistik saiz baju + kategori gred
export const analisisAcara = async (req, res) => {
    const { id } = req.params;
    try {
        await ensurePenyertaanSchema();
        const [[acara]] = await db.query(
            `SELECT id, nama_acara, jenis_acara, kategori_acara, senarai_sukan, tarikh_acara FROM acara WHERE id = ?`, [id]
        );
        if (!acara) return res.status(404).json({ success: false, message: "Acara tidak dijumpai." });

        const [peserta] = await db.query(`
            SELECT
                p.id AS penyertaan_id,
                p.sukan_dipilih, p.peserta_json,
                GREATEST(COALESCE(p.bilangan_orang, 1), 1) AS bilangan_orang,
                p.no_jersi,
                COALESCE(p.jantina, u.jantina) AS jantina,
                u.no_kp, u.nama_pegawai, u.gred_penyandang_sspa AS gred,
                u.saiz_baju, u.no_ahli,
                pt.nama_penempatan AS penempatan
            FROM penyertaan_acara p
            JOIN users u ON p.no_kp = u.no_kp
            LEFT JOIN penempatan pt ON u.penempatan_id = pt.id
            WHERE p.acara_id = ? AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
              AND NOT (p.kaedah_bayaran_snapshot = 'QR_MANUAL' AND p.status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND p.tamat_bayaran < UTC_TIMESTAMP())
            ORDER BY p.id ASC
        `, [id]);

        const isPegawai = (gred) => {
            if (!gred) return false;
            const g = gred.toUpperCase();
            if (g.includes('JUSA') || g.includes('VU') || g.includes('VK')) return true;
            const m = g.match(/^G(\d+)/);
            if (m) return parseInt(m[1]) >= 9;
            return false;
        };

        const safeArr = (v) => {
            if (!v) return [];
            try { return Array.isArray(v) ? v : JSON.parse(v); } catch { return []; }
        };

        const senaraiSukan = safeArr(acara.senarai_sukan);
        const sukanIndividu = (acara.kategori_acara || acara.jenis_acara) === 'SUKAN';
        const saizCount = new Map(saizBajuAcara.filter(s => !sukanIndividu || !s.startsWith('Kids ')).map(size => [size, 0]));
        const perSukan = {};
        senaraiSukan.forEach(s => {
            perSukan[s] = { sukan: s, jumlah: 0, pegawai: 0, sokongan: 0, peserta: [] };
        });
        perSukan['_umum'] = { sukan: 'Umum / Tanpa Sukan', jumlah: 0, pegawai: 0, sokongan: 0, peserta: [] };

        peserta.forEach(p => {
            const sukan = safeArr(p.sukan_dipilih);
            const kategori = isPegawai(p.gred) ? 'pegawai' : 'sokongan';
            const bilanganOrang = Math.max(1, Number(p.bilangan_orang || 1));
            const group = safeArr(p.peserta_json);
            const sizes = Array.isArray(group) ? group.map(person => person?.saiz_baju) : [];
            if (!sizes.length && acara.kategori_acara !== 'HARI_KELUARGA') sizes.push(p.saiz_baju);
            for (let i = 0; i < Math.max(bilanganOrang, sizes.length); i++) {
                const size = sizes[i] === 'XXL' ? '2XL' : sizes[i] || 'TIADA';
                saizCount.set(size, (saizCount.get(size) || 0) + 1);
            }
            const rekod = {
                penyertaan_id: p.penyertaan_id,
                no_kp: p.no_kp,
                nama_pegawai: p.nama_pegawai,
                jantina: p.jantina || deriveJantina(p.no_kp) || '—',
                gred: p.gred || '—',
                saiz_baju: sizes[0] || '—',
                no_ahli: p.no_ahli || '—',
                penempatan: p.penempatan || '—',
                bilangan_orang: bilanganOrang,
                kategori,
                no_jersi_map: typeof p.no_jersi === 'string' ? (() => { try { return JSON.parse(p.no_jersi); } catch { return {}; } })() : (p.no_jersi || {})
            };

            if (sukan.length === 0) {
                perSukan['_umum'].jumlah += bilanganOrang;
                perSukan['_umum'][kategori] += bilanganOrang;
                perSukan['_umum'].peserta.push({ ...rekod, no_jersi: rekod.no_jersi_map['_umum'] || '' });
            } else {
                sukan.forEach(s => {
                    if (!perSukan[s]) perSukan[s] = { sukan: s, jumlah: 0, pegawai: 0, sokongan: 0, peserta: [] };
                    perSukan[s].jumlah += bilanganOrang;
                    perSukan[s][kategori] += bilanganOrang;
                    perSukan[s].peserta.push({ ...rekod, no_jersi: rekod.no_jersi_map[s] || '' });
                });
            }
        });

        const statistikSaiz = Array.from(saizCount, ([saiz, bilangan]) => ({ saiz, bilangan }));

        const jumlahPegawai = peserta.filter(p => isPegawai(p.gred)).length;
        const jumlahLelaki = peserta.filter(p => p.jantina === 'Lelaki').length;
        const jumlahPerempuan = peserta.filter(p => p.jantina === 'Perempuan').length;

        res.status(200).json({
            success: true,
            data: {
                acara: { id: acara.id, nama_acara: acara.nama_acara, jenis_acara: acara.jenis_acara, tarikh_acara: acara.tarikh_acara },
                ringkasan: {
                    jumlah_pendaftaran: peserta.length,
                    jumlah_orang: peserta.reduce((jumlah, p) => jumlah + Number(p.bilangan_orang || 1), 0),
                    jumlah_peserta: peserta.reduce((jumlah, p) => jumlah + Number(p.bilangan_orang || 1), 0),
                    pegawai: jumlahPegawai,
                    sokongan: peserta.length - jumlahPegawai,
                    lelaki: jumlahLelaki,
                    perempuan: jumlahPerempuan
                },
                per_sukan: Object.values(perSukan).filter(s => s.jumlah > 0),
                statistik_saiz: statistikSaiz
            }
        });
    } catch (error) {
        console.error("Ralat Analisis Acara:", error);
        res.status(500).json({ success: false, message: "Ralat analisis acara." });
    }
};

// B7. Kemaskini nombor jersi peserta untuk sukan tertentu
export const kemaskiniJersi = async (req, res) => {
    const { penyertaan_id, sukan, no_jersi } = req.body;
    if (!penyertaan_id || !sukan) {
        return res.status(400).json({ success: false, message: "penyertaan_id dan sukan wajib." });
    }
    try {
        const [[rekod]] = await db.query(`SELECT no_jersi FROM penyertaan_acara WHERE id = ?`, [penyertaan_id]);
        if (!rekod) return res.status(404).json({ success: false, message: "Rekod tidak dijumpai." });

        let jersiMap = {};
        try { jersiMap = rekod.no_jersi ? JSON.parse(rekod.no_jersi) : {}; } catch {}
        if (no_jersi === '' || no_jersi === null || no_jersi === undefined) {
            delete jersiMap[sukan];
        } else {
            jersiMap[sukan] = String(no_jersi);
        }
        await db.query(`UPDATE penyertaan_acara SET no_jersi = ? WHERE id = ?`, [JSON.stringify(jersiMap), penyertaan_id]);
        res.status(200).json({ success: true, message: "Nombor jersi dikemas kini." });
    } catch (error) {
        console.error("Ralat Kemaskini Jersi:", error);
        res.status(500).json({ success: false, message: "Gagal kemaskini nombor jersi." });
    }
};

// B8. Urusetia mendaftar ahli dan keluarga melalui aliran pendaftaran yang sama.
export const tambahPesertaAdmin = daftarPesertaAdmin;

// B9. Cari ahli untuk admin tambah peserta (carian nama / no_kp)
export const cariAhliUntukAcara = async (req, res) => {
    const { q, acara_id } = req.query;
    if (typeof q !== 'string' || q.trim().length < 2 || q.length > 150) return res.status(400).json({ success:false, message:'Masukkan 2 hingga 150 aksara untuk carian ahli.' });
    if (acara_id != null && (!/^\d+$/.test(String(acara_id)) || !Number.isSafeInteger(Number(acara_id)) || Number(acara_id) < 1)) return res.status(400).json({ success:false, message:'ID acara tidak sah.' });
    try {
        await ensurePenyertaanSchema();
        const kata = `%${q.trim()}%`;
        const [ahli] = await db.query(`
            SELECT u.no_kp, u.nama_pegawai, u.no_ahli, u.saiz_baju, u.gred_penyandang_sspa AS gred,
                pt.nama_penempatan AS penempatan, ${isPaidSQL} AS is_paid,
                ${acara_id ? 'pa.id' : 'NULL'} AS pendaftaran_id,
                ${acara_id ? '(pa.id IS NOT NULL)' : '0'} AS sudah_daftar
            FROM users u LEFT JOIN penempatan pt ON u.penempatan_id = pt.id
            ${acara_id ? `LEFT JOIN penyertaan_acara pa ON pa.no_kp = u.no_kp AND pa.acara_id = ?
                AND pa.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
                AND NOT (pa.kaedah_bayaran_snapshot = 'QR_MANUAL' AND pa.status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND pa.tamat_bayaran < UTC_TIMESTAMP())` : ''}
            WHERE (u.nama_pegawai LIKE ? OR u.no_kp LIKE ? OR u.no_ahli LIKE ?)
            ORDER BY u.nama_pegawai ASC LIMIT 20
        `, acara_id ? [Number(acara_id),kata,kata,kata] : [kata,kata,kata]);
        res.json({ success:true, data:ahli });
    } catch(error) {
        console.error('Ralat Cari Ahli Acara:',error.message);
        res.status(500).json({ success:false, message:'Ralat carian ahli.' });
    }
};
