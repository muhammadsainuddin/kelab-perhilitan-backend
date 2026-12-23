import { bacaChip } from './chip.js';
import db from '../config/db.js';
import { transaksiAhli } from './nomborAhli.js';
import { bacaBil, simpanStatusBil } from './semakanBil.js';
import { semakTransaksiBil } from './toyyibpay.js';
import { janaNoResitManual } from '../controllers/resitController.js';
import { registration, ensurePenyertaanSchema } from './acaraRuntime.js';

// ============================================================
// Modul pusat pemprosesan bayaran ToyyibPay dan CHIP.
// Semua tempat (webhook, semakan manual, sync berkala) guna fungsi
// yang sama di sini supaya logik tidak berulang & konsisten.
// ============================================================

// ── Proses YURAN berjaya: beri no ahli (jika perlu), kemaskini status, rekod buku tunai ──
const bolehSahkan = row => row.status === 'PENDING' ||
    (row.status === 'GAGAL' && row.status_bil === 'TIDAK_AKTIF');

// Satu transaksi untuk status, nombor ahli, resit, kutipan dan caj.
async function prosesYuranBerjaya(row, caj) {
    const { no_kp, amaun, keterangan, billCode, gerbang } = row;
    const chip = gerbang === 'CHIP';
    await transaksiAhli(db, no_kp, async conn => {
        const [result] = await conn.query(`UPDATE sejarah_bayaran SET status='BERJAYA', status_bil=NULL
            WHERE id=? AND gerbang=? AND billCode=? AND amaun=? AND no_kp=?
            AND (status='PENDING' OR (status='GAGAL' AND status_bil='TIDAK_AKTIF'))`,
            [row.id, gerbang, billCode, amaun, no_kp]);
        if (!result.affectedRows) return;
        await janaNoResitManual(billCode, conn);
        await conn.query(`INSERT INTO transaksi_kewangan
            (jenis_aliran, kategori, amaun, rujukan, nota, no_kp_pihak)
            VALUES ('MASUK', ?, ?, ?, ?, ?)`,
            [chip ? 'YURAN_CHIP' : 'YURAN_FPX', amaun, billCode, keterangan || 'Yuran Kelab', no_kp]);
        if (caj > 0) await conn.query(`INSERT INTO transaksi_kewangan
            (jenis_aliran, kategori, amaun, rujukan, nota)
            VALUES ('KELUAR', ?, ?, ?, ?)`,
            [chip ? 'KOS_OPERASI_CHIP' : 'KOS_OPERASI_FPX', caj, billCode,
                chip ? 'Caj transaksi CHIP' : 'Caj ToyyibPay FPX — Yuran ' + no_kp]);
    });
}

// ── Proses PESANAN KEDAI berjaya: tolak stok + rekod buku tunai (transaksi atomik) ──
export const prosesKedaiBerjaya = async (pesananId) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [[pesanan]] = await conn.query('SELECT * FROM pesanan_kedai WHERE id = ? FOR UPDATE', [pesananId]);
        // Elak proses dua kali (idempotent)
        if (!pesanan || ['DIBAYAR', 'DIPROSES', 'SELESAI'].includes(pesanan.status_pesanan)) {
            await conn.rollback();
            return;
        }

        await conn.query('UPDATE pesanan_kedai SET status_pesanan = "DIBAYAR" WHERE id = ?', [pesananId]);
        const [items] = await conn.query('SELECT produk_id, kuantiti, saiz FROM item_pesanan WHERE pesanan_id = ?', [pesananId]);

        for (const it of items) {
            const [[prod]] = await conn.query('SELECT id, is_variasi, variasi_data, stok_semasa FROM produk_kedai WHERE id = ? FOR UPDATE', [it.produk_id]);
            if (!prod) continue;

            if (prod.is_variasi) {
                let vData = [];
                try { vData = JSON.parse(prod.variasi_data || '[]'); } catch (e) {}
                let allZero = true;
                vData = vData.map(v => {
                    if (v.nama === it.saiz) v.stok = Math.max(0, parseInt(v.stok) - it.kuantiti);
                    if (parseInt(v.stok) > 0) allZero = false;
                    return v;
                });
                await conn.query('UPDATE produk_kedai SET variasi_data = ?, status = ? WHERE id = ?',
                    [JSON.stringify(vData), allZero ? 'HABIS' : 'AKTIF', prod.id]);
            } else {
                await conn.query('UPDATE produk_kedai SET stok_semasa = GREATEST(0, stok_semasa - ?) WHERE id = ?', [it.kuantiti, prod.id]);
                await conn.query('UPDATE produk_kedai SET status = "HABIS" WHERE id = ? AND stok_semasa = 0', [prod.id]);
            }
        }

        try {
            await conn.query(`
                INSERT INTO transaksi_kewangan (jenis_aliran, kategori, amaun, rujukan, nota, no_kp_pihak)
                VALUES ('MASUK','KEDAI',?,?,?,?)
            `, [pesanan.jumlah_keseluruhan, pesanan.billCode, `Jualan Kedai — Pesanan #${pesananId}`, pesanan.no_kp]);
        } catch (e) {}

        // Rekod caj ToyyibPay RM1.00 secara automatik sebagai perbelanjaan operasi FPX
        try {
            await conn.query(`
                INSERT INTO transaksi_kewangan (jenis_aliran, kategori, amaun, rujukan, nota)
                VALUES ('KELUAR', 'KOS_OPERASI_FPX', 1.00, ?, ?)
            `, [pesanan.billCode || `KEDAI-${pesananId}`, `Caj ToyyibPay FPX — Pesanan Kedai #${pesananId}`]);
        } catch (e) {
            console.error('[KEDAI] Gagal rekod caj ToyyibPay:', e.message);
        }

        await conn.commit();
    } catch (e) {
        await conn.rollback();
        console.error('[KEDAI] Gagal proses pesanan berjaya:', e.message);
    } finally {
        conn.release();
    }
};

// ── Segerakkan SEMUA bil PENDING dengan penyedia masing-masing. ──
//    Dipanggil secara berkala (interval) sebagai jaring keselamatan jika webhook gagal sampai.
export async function semakYuran(billCode, noKp, gerbangDijangka) {
    const [rows] = await db.query(
        'SELECT id, billCode, status, status_bil, gerbang, rujukan_chip, no_kp, amaun, keterangan FROM sejarah_bayaran WHERE billCode = ?' +
            (noKp ? ' AND no_kp = ?' : ''), noKp ? [billCode, noKp] : [billCode]
    );
    if (rows.length !== 1) return null;
    const row = rows[0];
    const { gerbang, status, status_bil } = row;
    if (gerbangDijangka && gerbang !== gerbangDijangka) return null;
    if (status !== 'PENDING' && (noKp || !bolehSahkan(row))) return { gerbang, status, status_bil };
    const bil = gerbang === 'CHIP' ? await bacaChip(row) : { status_bil: await bacaBil(billCode), caj: 1 };
    if (bil.status_bil === 'BERJAYA') await prosesYuranBerjaya(row, bil.caj);
    else await simpanStatusBil(db, 'YURAN', billCode, bil.status_bil);
    const [[terkini]] = await db.query('SELECT status FROM sejarah_bayaran WHERE id = ?', [row.id]);
    const hasil = { gerbang, status: terkini.status, status_bil: bil.status_bil };
    if (terkini.status === 'PENDING' && bil.bill_url) hasil.bill_url = bil.bill_url;
    return hasil;
}

let syncRunning = false;
export const segerakSemuaPending = async () => {
    if (syncRunning) return;
    syncRunning = true;
    try {
    try {
        await ensurePenyertaanSchema();
        const [bills] = await db.query("SELECT billcode FROM acara_bil_fpx WHERE status = 'PENDING' ORDER BY semakan_akhir ASC, id ASC LIMIT 100");
        for (const bill of bills) {
            try { await registration.syncBill(bill.billcode); }
            catch (e) { console.error('[SYNC ACARA]', e.message); }
        }
    } catch (e) { console.error('[SYNC ACARA]', e.message); }
    // Yuran
    try {
        const [pendingYuran] = await db.query(`SELECT billCode FROM sejarah_bayaran WHERE status = 'PENDING'`);
        for (const item of pendingYuran) {
            try {
                await semakYuran(item.billCode);
            } catch (e) {}
        }
    } catch (e) { console.error('[SYNC] Ralat segerak yuran:', e.message); }

    // Kedai
    try {
        const [pendingKedai] = await db.query(`SELECT id, billCode FROM pesanan_kedai WHERE status_pesanan = 'PENDING' AND billCode IS NOT NULL`);
        for (const item of pendingKedai) {
            try {
                const status = await semakTransaksiBil(item.billCode);
                if (status === 'BERJAYA') await prosesKedaiBerjaya(item.id);
                else if (status === 'GAGAL') await db.query('UPDATE pesanan_kedai SET status_pesanan = "DIBATALKAN" WHERE id = ?', [item.id]);
            } catch (e) {}
        }
    } catch (e) { console.error('[SYNC] Ralat segerak kedai:', e.message); }
    } finally { syncRunning = false; }
};
