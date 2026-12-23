import axios from 'axios';

// Semakan sahaja. Jangan panggil inactiveBill untuk mendapatkan status.
export function keputusanBil(transaksi, halaman = '') {
    if (!Array.isArray(transaksi)) throw new Error('Respons transaksi tidak sah.');
    const kod = transaksi.map(t => String(t.billpaymentStatus));
    if (kod.includes('1')) return 'BERJAYA';
    const tutup = transaksi.length > 0 && transaksi.every(t => String(t.billStatus) === '0');
    if (tutup || /<b[^>]*>\s*This bill is inactive\s*<\/b>/i.test(halaman)) return 'TIDAK_AKTIF';
    if (kod.includes('2')) return 'DIPROSES';
    if (kod.some(k => k !== '3' && k !== '4')) return 'TIDAK_PASTI';
    if (transaksi.length && transaksi.every(t => String(t.billStatus) === '1')) return 'AKTIF';
    return 'TIDAK_PASTI';
}

export function pautanBil(kod) {
    if (!/^[a-zA-Z0-9]{1,50}$/.test(kod)) throw new Error('Kod bil tidak sah.');
    const url = new URL(process.env.TOYYIBPAY_URL || 'https://dev.toyyibpay.com/index.php/api/createBill');
    if (!['https://toyyibpay.com', 'https://dev.toyyibpay.com'].includes(url.origin)) throw new Error('Hos ToyyibPay tidak sah.');
    return url.origin + '/' + kod;
}

export async function bacaBil(kod, http = axios) {
    const url = pautanBil(kod);
    const options = { timeout: 6500, maxRedirects: 0, maxContentLength: 1024 * 1024 };
    // Halaman bayaran kadangkala sudah luput sebelum status API disegarkan.
    // Baca transaksi terakhir supaya bayaran berjaya sentiasa diutamakan.
    const halaman = await http.get(url, options).then(r => r.data).catch(() => '');
    const { data } = await http.post(new URL('/index.php/api/getBillTransactions', url).href,
        new URLSearchParams({ billCode: kod }), options);
    const rows = typeof data === 'string' && data.trim() === 'No data found!' ? [] : data;
    return keputusanBil(rows, halaman);
}

export async function simpanStatusBil(db, jenis, kod, status) {
    if (!['TIDAK_AKTIF', 'AKTIF', 'DIPROSES'].includes(status)) return;
    if (jenis === 'KEDAI') {
        await db.query(`UPDATE pesanan_kedai SET status_bil = ?,
            status_pesanan = CASE WHEN ? = 'TIDAK_AKTIF' THEN 'DIBATALKAN' ELSE status_pesanan END
            WHERE billCode = ? AND status_pesanan IN ('PENDING','DIBATALKAN')`, [status, status, kod]);
        return;
    }
    // Jangan ubah transaksi berjaya atau hilangkan sejarah cubaan gagal.
    await db.query(`UPDATE sejarah_bayaran SET status_bil = ?,
        status = CASE WHEN status = 'PENDING' AND ? = 'TIDAK_AKTIF' THEN 'GAGAL' ELSE status END
        WHERE billCode = ? AND status IN ('PENDING','GAGAL')`, [status, status, kod]);
}
