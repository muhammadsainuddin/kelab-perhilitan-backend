import { chipSedia, ciptaChip, idChipSah } from '../utils/chip.js';
import { sedangCipta, amaunYuran, medanManual, liputanSQL, pilihanSukuFPX, tahunYuranSemasa } from '../utils/yuranStatus.js';
import db from '../config/db.js';
import { pautanBil } from '../utils/semakanBil.js';
import { janaBilFPX } from '../utils/toyyibpay.js';
import { semakYuran } from '../utils/paymentSync.js';
import { chipAktif, toyyibPayAktif, responsToyyibPayDitutup } from '../utils/systemSettings.js';

// ==========================================
// 1. CIPTA BIL YURAN
// ==========================================
export const ciptaBil = async (req, res) => {
    const no_kp = req.user.no_kp;
    const user_id = req.user.id;

    const { jenis_bayaran, tempoh_bulan = 12, gerbang = 'TOYYIBPAY' } = req.body;
    if (!['CHIP','TOYYIBPAY'].includes(gerbang)) return res.status(400).json({ success: false, message: 'Kaedah bayaran tidak sah.' });
    const chip = gerbang === 'CHIP';
    if (jenis_bayaran !== 'YURAN' || ![3, 6, 9, 12].includes(tempoh_bulan)) {
        return res.status(400).json({ success: false, message: 'Pilih tempoh yuran 3, 6, 9 atau 12 bulan.' });
    }

    if (sedangCipta.has(no_kp)) return res.status(409).json({ success: false, message: 'Bil sedang dijana. Sila tunggu.' });
    sedangCipta.add(no_kp);
    try {
        if (chip && (!chipSedia() || !(await chipAktif()))) {
            return res.status(503).json({ success: false, code: 'CHIP_DISABLED', message: 'Pembayaran CHIP ditutup.' });
        }
        if (!chip && !(await toyyibPayAktif())) return responsToyyibPayDitutup(res);

        // Umur bil sahaja tidak membuktikan bil telah luput.
        const [pendingBills] = await db.query(
            "SELECT billCode FROM sejarah_bayaran WHERE no_kp = ? AND status = 'PENDING' ORDER BY tarikh_cipta DESC", [no_kp]
        );
        for (const pending of pendingBills) {
            const semakan = await semakYuran(pending.billCode, no_kp);
            if (semakan?.status !== 'GAGAL') {
                return res.status(409).json({ success: false, message: semakan?.status === 'BERJAYA'
                    ? 'Bayaran sudah diterima. Semak semula baki yuran.'
                    : 'Bil terdahulu masih aktif atau sedang disemak. Semak status bil dahulu.' });
            }
        }

        const [users] = await db.query(`SELECT nama_pegawai, emel, phone, gred_penyandang_sspa, yuran_kelab_bulanan,
            jenis_potongan, is_paid_override, ${liputanSQL()} AS liputan,
            EXISTS(SELECT 1 FROM yuran_manual y WHERE y.no_kp = ? AND y.status='MENUNGGU') AS manual_pending
            FROM users u WHERE u.no_kp = ?`, [no_kp, no_kp]);
        if (users.length === 0) return res.status(404).json({ success: false, message: "Data kakitangan tidak dijumpai." });
        if (users.length > 1) return res.status(409).json({ success: false, message: 'No. KP sepadan dengan beberapa rekod. Hubungi pentadbir sebelum membuat bayaran.' });
        const user = users[0];
        if (user.manual_pending) return res.status(409).json({ success: false, message: 'Resit pindahan sedang disemak oleh AJK. Jangan bayar semula.' });

        const tahun = tahunYuranSemasa();
        const pilihan = pilihanSukuFPX(user.liputan).find(p => p.tempoh_bulan === tempoh_bulan);
        if (user.jenis_potongan === 'Potongan Biro angkasa' || Number(user.is_paid_override) === 1 ||
            !pilihan) {
            return res.status(400).json({ success: false, message: 'Tempoh ini tidak meliputi suku tahun penuh yang belum dibayar.' });
        }
        if ((req.body.bulan_mula !== undefined && req.body.bulan_mula !== pilihan.bulan_mula) ||
            (req.body.tahun_yuran !== undefined && req.body.tahun_yuran !== tahun)) {
            return res.status(409).json({ success: false, message: 'Tempoh yuran sudah berubah. Semak semula bulan bayaran.' });
        }

        const finalAmaun = amaunYuran(user, tempoh_bulan);
        const mula = pilihan.bulan_mula;
        const akhir = mula + tempoh_bulan - 1;
        const bulanFPX = ((1 << tempoh_bulan) - 1) << (mula - 1);
        const nama = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogos', 'Sep', 'Okt', 'Nov', 'Dis'];
        const keterangan = `Yuran Kelab ${tempoh_bulan} bulan ${nama[mula - 1]} hingga ${nama[akhir - 1]} ${tahun}`;

        if (!Number.isFinite(finalAmaun) || finalAmaun <= 0) return res.status(400).json({ success: false, message: "Ralat: Jumlah bayaran tidak sah (RM0.00)." });

        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
        const backendUrl  = process.env.BACKEND_URL  || 'http://localhost:5002';
        
        if (chip && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.emel?.trim() || ''))
            return res.status(400).json({ success: false, message: 'Lengkapkan alamat e-mel dalam profil untuk menggunakan CHIP.' });
        let dataBil;
        try {
            dataBil = chip ? await ciptaChip({ keterangan, amaun: finalAmaun, user }) : await janaBilFPX({
                keterangan: keterangan,
                amaun: finalAmaun,
                returnUrl: `${frontendUrl}/dashboard/yuran`,
                callbackUrl: `${backendUrl}/api/bayaran/callback`,
                referenceNo: `INV-${no_kp}-${Date.now()}`,
                user: user,
                jenis: 'YURAN'
            });
        } catch {
            return res.status(503).json({ success: false, code: gerbang + '_UNAVAILABLE',
                message: 'Bil ' + (chip ? 'CHIP' : 'ToyyibPay') + ' tidak dapat dijana. Sila cuba semula.' });
        }

        // Rekod ke DB
        await db.query(
            'INSERT INTO sejarah_bayaran (no_kp, user_id, billCode, amaun, status, keterangan, gerbang, rujukan_chip, bulan_fpx, tempoh_bulan, tarikh_cipta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))',
            [no_kp, user_id, dataBil.billCode, finalAmaun, 'PENDING', keterangan, gerbang, dataBil.reference ?? null, bulanFPX, tempoh_bulan]
        );

        res.status(200).json({ success: true, bill_url: dataBil.billUrl });

    } catch (error) {
        console.error('[FPX] Ralat cipta bil:', error.code || error.name);
        res.status(500).json({ success: false, message: "Gagal memproses pembayaran. Sila cuba lagi sebentar." });
    } finally {
        sedangCipta.delete(no_kp);
    }
};

// ==========================================
// 3. WEBHOOK CALLBACK (DIPANGGIL OLEH BANK)
//    (Logik proses yuran kini di utils/paymentSync.js)
// ==========================================
export const toyyibpayCallback = async (req, res) => {
    const { billcode } = req.body;
    if (typeof billcode !== 'string' || !/^[a-zA-Z0-9]{1,50}$/.test(billcode)) return res.status(400).send('Bad Request');

    try {
        // Semak terus dengan ToyyibPay, termasuk pengesahan lewat.
        await semakYuran(billcode, null, 'TOYYIBPAY');
        return res.status(200).send('OK');
    } catch (error) { return res.status(500).send('Ralat Pelayan Webhook'); }
};

// Callback hanya mencetuskan semakan. Pelayan membaca pesanan terus daripada CHIP.
export const chipCallback = async (req, res) => {
    const id = req.body?.id;
    if (!idChipSah(id)) return res.sendStatus(400);
    try {
        const hasil = await semakYuran(id, null, 'CHIP');
        if (!hasil) return res.sendStatus(404);
        return res.sendStatus(200);
    } catch { return res.sendStatus(503); }
};

// ==========================================
// 4A. SEJARAH YURAN SAHAJA (Untuk Tab Yuran Ahli)
// ==========================================
export const getSejarahYuran = async (req, res) => {
    const no_kp = req.user.no_kp;
    try {
        // Nota: penyegerakan status PENDING kini dibuat secara berkala oleh utils/paymentSync.js
        // (lihat setInterval di server.js) supaya GET ini sentiasa pantas dan tidak menunggu API luar.
        const [rows] = await db.query(`
            SELECT billCode, gerbang, amaun, status, status_bil, keterangan, tempoh_bulan, bulan_fpx,
                DATE_FORMAT(tarikh_cipta, '%d-%m-%Y %h:%i %p') AS tarikh,
                tarikh_cipta
            FROM sejarah_bayaran WHERE no_kp = ? ORDER BY tarikh_cipta DESC
        `, [no_kp]);
        const [manual] = await db.query(`SELECT ${medanManual} FROM yuran_manual y
            WHERE y.no_kp = ? ORDER BY y.id DESC`, [no_kp]);
        res.set('Cache-Control', 'private, no-store').status(200).json({ success: true, data: rows, manual });
    } catch (error) {
        res.status(500).json({ success: false, message: "Gagal menarik sejarah yuran." });
    }
};

// ==========================================
// 4B. SEJARAH KESELURUHAN & GABUNGAN (Yuran + Kedai)
// ==========================================
export const getSejarahSemua = async (req, res) => {
    const no_kp = req.user.no_kp;
    try {
        // Nota: penyegerakan status PENDING (yuran + kedai) kini dibuat secara berkala
        // oleh utils/paymentSync.js (setInterval di server.js), bukan dalam permintaan ini.

        // UNION QUERY UNTUK GABUNG KEDUA-DUA REKOD
        const query = `
            SELECT billCode, gerbang, amaun, status, keterangan, tarikh_cipta
            FROM (
                SELECT billCode, gerbang, amaun, status, keterangan, tarikh_cipta
                FROM sejarah_bayaran WHERE no_kp = ?
                UNION ALL
                SELECT billCode, 'TOYYIBPAY' AS gerbang, jumlah_keseluruhan AS amaun,
                    CASE WHEN status_pesanan IN ('DIBAYAR','DIPROSES','SELESAI') THEN 'BERJAYA'
                         WHEN status_pesanan = 'DIBATALKAN' THEN 'GAGAL'
                         ELSE status_pesanan END AS status, 
                    CONCAT('Pembelian Kedai: Pesanan #', id) AS keterangan, tarikh_pesanan AS tarikh_cipta
                FROM pesanan_kedai WHERE no_kp = ? AND billCode IS NOT NULL
            ) AS gabungan
            ORDER BY tarikh_cipta DESC
        `;
        const [rows] = await db.query(query, [no_kp, no_kp]);
        const formattedRows = rows.map(r => {
            const dt = new Date(r.tarikh_cipta);
            return { ...r, tarikh: `${dt.toLocaleDateString('ms-MY', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${dt.toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit', hour12: true })}` };
        });
        res.status(200).json({ success: true, data: formattedRows });
    } catch (error) { res.status(500).json({ success: false, message: "Gagal menarik sejarah keseluruhan." }); }
};

// ==========================================
// 5. SEMAKAN MANUAL API (Auto-Polling)
// ==========================================
export const semakStatusBayaran = async (req, res) => {
    const { billcode } = req.params;
    if (!req.user?.no_kp) return res.status(403).json({ success: false });
    try {
        const hasil = await semakYuran(billcode, req.user.no_kp);
        if (!hasil) return res.status(404).json({ success: false, message: 'Bil tidak dijumpai.' });
        if (hasil.status === 'PENDING' && hasil.status_bil === 'AKTIF') {
            if (hasil.gerbang === 'CHIP') {
                if (!await chipAktif() || !chipSedia()) delete hasil.bill_url;
            } else if (await toyyibPayAktif()) hasil.bill_url = pautanBil(billcode);
        }
        res.set('Cache-Control', 'private, no-store');
        return res.status(200).json({ success: true, ...hasil });
    } catch {
        return res.status(503).json({ success: false, message: 'Status bil belum dapat disahkan.' });
    }
};
