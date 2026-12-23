import { manualAktif } from '../utils/systemSettings.js';
import { createHash } from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';
import db from '../config/db.js';
import { transaksiAhli } from '../utils/nomborAhli.js';
import { amaunYuran, liputanSQL, medanManual, pilihanSukuFPX, sedangCipta, tahunYuranSemasa } from '../utils/yuranStatus.js';

const muat = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fileSize: 5 * 1024 * 1024, fields: 8, fieldSize: 512 },
}).single('resit');

const gagal = (status, message) => { throw Object.assign(new Error(message), { status }); };
const terkawal = tindakan => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        if (!req.user.no_kp) gagal(403, 'Sila log masuk semula.');
        if (req.params.id && !/^[1-9]\d{0,9}$/.test(req.params.id)) gagal(400, 'ID resit tidak sah.');
        await tindakan(req, res);
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false,
            message: 'Resit atau rujukan sudah dihantar. Semak status atau hubungi AJK.' });
        if (!err.status) console.error('[Yuran manual]', err.code || err.name);
        res.status(err.status || 500).json({ success: false, message: err.status ? err.message : 'Gagal memproses resit pindahan.' });
    }
};

export const muatResit = (req, res, next) => muat(req, res, err => {
    if (!err) return next();
    res.status(400).json({ success: false, message: 'Muat naik satu tangkap layar sahaja, maksimum 5 MB.' });
});

async function bacaImej(fail) {
    if (!fail) gagal(400, 'Sertakan tangkap layar resit.');
    try {
        const imej = sharp(fail.buffer, { limitInputPixels: 20000000, failOn: 'warning' });
        const meta = await imej.metadata();
        if (!['jpeg','png','webp'].includes(meta.format) || meta.pages > 1) throw new Error();
        // Nyahkod dan buang metadata kamera sebelum disimpan.
        return await imej.rotate().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#fff' }).jpeg({ quality: 90 }).toBuffer();
    } catch {
        gagal(400, 'Pilih imej resit JPG, PNG atau WebP yang sah sehingga 20 megapiksel.');
    }
}

const bilTertunda = `SELECT status_bil FROM sejarah_bayaran WHERE no_kp=? AND status='PENDING'`;

async function semakTempoh(conn, kp, tahun, mula, tempoh) {
    // Tahun permohonan kekal walaupun AJK menyemak selepas 31 Disember.
    if (!Number.isInteger(tahun) || tahun < 1900 || tahun > 9999) gagal(400, 'Tahun tidak sah.');
    const [rows] = await conn.query(`SELECT jenis_potongan, is_paid_override, yuran_kelab_bulanan,
        gred_penyandang_sspa, ${liputanSQL('u', String(tahun))} AS liputan
        FROM users u WHERE no_kp=? LIMIT 2 FOR UPDATE`, [kp]);
    if (rows.length !== 1) gagal(409, 'Rekod ahli tidak dapat disahkan. Hubungi AJK.');
    const ahli = rows[0];
    if (ahli.jenis_potongan === 'Potongan Biro angkasa' || Number(ahli.is_paid_override) === 1 ||
        !pilihanSukuFPX(ahli.liputan).some(p => p.bulan_mula === mula && p.tempoh_bulan === tempoh)) {
        gagal(409, 'Tempoh bertindih atau tidak lagi tersedia. Semak rekod yuran sebelum meneruskan.');
    }
    return amaunYuran(ahli, tempoh);
}

export const hantarManual = terkawal(async (req, res) => {
    if (!await manualAktif()) gagal(403, 'Pindahan manual ditutup. Jika sudah membuat pindahan, hubungi AJK.');
    const kp = req.user.no_kp;
    const { tarikh, tahun_yuran, bulan_yuran, tempoh_bulan, amaun } = req.body || {};
    const rujukan = typeof req.body?.rujukan === 'string' ? req.body.rujukan.trim() : '';
    const kini = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (typeof tarikh !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tarikh) || tarikh > kini ||
        tarikh < '1900-01-01' || !Number.isFinite(Date.parse(tarikh)) || new Date(tarikh).toISOString().slice(0, 10) !== tarikh)
        gagal(400, 'Tarikh pindahan tidak sah.');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9 ./_-]{1,99}$/.test(rujukan)) gagal(400, 'Masukkan nombor rujukan transaksi bank yang sah.');
    const tahun = Number(tahun_yuran), mula = Number(bulan_yuran), tempoh = Number(tempoh_bulan);
    if (tahun !== tahunYuranSemasa()) gagal(409, 'Sila semak tahun yuran semasa.');
    if (sedangCipta.has(kp)) gagal(409, 'Bayaran sedang diproses. Sila tunggu.');
    sedangCipta.add(kp);
    try {
        const imej = await bacaImej(req.file);
        const id = await transaksiAhli(db, null, async conn => {
            const jumlah = await semakTempoh(conn, kp, tahun, mula, tempoh);
            if (!(jumlah > 0) || jumlah !== Number(amaun)) gagal(409, 'Amaun berubah. Semak dengan AJK sebelum meneruskan.');
            const [bil] = await conn.query(bilTertunda, [kp]);
            if (bil.some(b => b.status_bil === 'DIPROSES') || (bil.length && req.body.tiada_debit !== '1'))
                gagal(409, 'Semak dahulu sama ada wang telah ditolak melalui bayaran dalam talian.');
            const [hasil] = await conn.execute(`INSERT INTO yuran_manual
                (no_kp,tahun_yuran,bulan_yuran,tempoh_bulan,amaun,tarikh,rujukan,resit,cap_resit,dihantar)
                VALUES (?,?,?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))`,
                [kp,tahun,mula,tempoh,jumlah,tarikh,rujukan,imej,createHash('sha256').update(imej).digest()]);
            return hasil.insertId;
        });
        res.status(201).json({ success: true, id, message: 'Resit diterima untuk semakan AJK.' });
    } finally { sedangCipta.delete(kp); }
});

export const senaraiManual = terkawal(async (req, res) => {
    const [rows] = await db.query(`SELECT ${medanManual}, u.nama_pegawai, u.no_ahli,
        EXISTS(SELECT 1 FROM sejarah_bayaran b WHERE CONVERT(b.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci = y.no_kp AND b.status='PENDING') AS ada_bil
        FROM yuran_manual y LEFT JOIN users u ON CONVERT(u.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci = y.no_kp
        ORDER BY y.status='MENUNGGU' DESC, y.id DESC`);
    res.json({ success: true, data: rows });
});

export const lihatManual = terkawal(async (req, res) => {
    const [[row]] = await db.query('SELECT resit FROM yuran_manual WHERE id=?', [req.params.id]);
    if (!row) gagal(404, 'Resit tidak dijumpai.');
    res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(row.resit);
});

export const semakManual = terkawal(async (req, res) => {
    const { id } = req.params;
    const { status, sebab } = req.body || {};
    const oleh = req.user.no_kp;
    const [[asal]] = await db.query("SELECT no_kp FROM yuran_manual WHERE id=? AND status='MENUNGGU'", [id]);
    if (!asal) gagal(409, 'Resit telah disemak atau tidak dijumpai.');
    if (asal.no_kp === oleh) gagal(403, 'Minta AJK lain menyemak resit sendiri.');
    const kemasKini = async (conn, tx, alasan) => {
        const [hasil] = await conn.query(`UPDATE yuran_manual SET status=?, transaksi_id=?, sebab=?,
            penyemak=?, disemak=DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR)
            WHERE id=? AND status='MENUNGGU'`, [status, tx, alasan, oleh, id]);
        if (!hasil.affectedRows) gagal(409, 'Resit telah disemak.');
    };
    if (status === 'DITOLAK') {
        if (typeof sebab !== 'string' || !sebab.trim() || sebab.length > 300) gagal(400, 'Nyatakan sebab penolakan sehingga 300 aksara.');
        await kemasKini(db, null, sebab.trim());
        return res.json({ success: true, message: 'Resit ditolak. Sebab dipaparkan kepada ahli.' });
    }
    if (status !== 'LULUS') gagal(400, 'Pilih keputusan semakan.');
    await transaksiAhli(db, asal.no_kp, async conn => {
        const [[y]] = await conn.query(`SELECT ${medanManual} FROM yuran_manual y
            WHERE y.id=? AND y.status='MENUNGGU' FOR UPDATE`, [id]);
        if (!y) gagal(409, 'Resit telah disemak.');
        await semakTempoh(conn, asal.no_kp, y.tahun_yuran, y.bulan_yuran, y.tempoh_bulan);
        const [bil] = await conn.query(bilTertunda, [asal.no_kp]);
        if (bil.length) gagal(409, 'Selesaikan semakan bil dalam talian dahulu untuk mengelakkan bayaran berganda.');
        const [sama] = await conn.query("SELECT id FROM transaksi_kewangan WHERE jenis_aliran='MASUK' AND rujukan=? LIMIT 1", [y.rujukan]);
        if (sama.length) gagal(409, 'Rujukan bank sudah direkod dalam Pendapatan.');
        const [tx] = await conn.query(`INSERT INTO transaksi_kewangan
            (jenis_aliran,kategori,amaun,rujukan,nota,no_kp_pihak,direkod_oleh,tarikh_transaksi,tahun_yuran,bulan_yuran,tempoh_bulan)
            VALUES ('MASUK','YURAN',?,?,?,?,?,?,?,?,?)`, [y.amaun,y.rujukan,'Pindahan Maybank #'+id,
                asal.no_kp,oleh,y.tarikh,y.tahun_yuran,y.bulan_yuran,y.tempoh_bulan]);
        await kemasKini(conn, tx.insertId, null);
    });
    res.json({ success: true, message: 'Resit diluluskan dan yuran direkod dalam Pendapatan.' });
});
