import axios from 'axios';
import { randomUUID } from 'node:crypto';

const endpoint = 'https://gate.chip-in.asia/api/v1/purchases/';
export const idChipSah = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);

export function chipSedia() {
    try {
        const backend = new URL(process.env.BACKEND_URL);
        const frontend = new URL(process.env.FRONTEND_URL);
        return !!process.env.CHIP_SECRET_KEY?.trim() && idChipSah(process.env.CHIP_BRAND_ID) &&
            [backend, frontend].every(u => u.protocol === 'https:' && !u.username && !u.password) && !backend.port;
    } catch { return false; }
}

function pilihanHttp() {
    if (!process.env.CHIP_SECRET_KEY?.trim() || !idChipSah(process.env.CHIP_BRAND_ID)) throw Error('Konfigurasi CHIP tidak lengkap.');
    return { timeout: 12000, maxRedirects: 0, headers: { Authorization: 'Bearer ' + process.env.CHIP_SECRET_KEY.trim() } };
}

function pautanChip(data) {
    const url = new URL(data.checkout_url);
    if (url.origin !== 'https://gate.chip-in.asia' || url.username || url.password) throw Error('Pautan CHIP tidak sah.');
    return url.href;
}

function sahkanPesanan(data, id, rujukan, sen) {
    if (!idChipSah(id) || data.id !== id || data.type !== 'purchase' || data.is_test !== false ||
        data.brand_id !== process.env.CHIP_BRAND_ID || !rujukan || data.reference !== rujukan ||
        data.purchase?.currency !== 'MYR' || data.purchase.total !== sen || !Number.isSafeInteger(sen) || sen <= 0)
        throw Error('Butiran pesanan CHIP tidak sepadan.');
}

export async function ciptaChip({ user, amaun, keterangan }, http = axios) {
    if (!chipSedia()) throw Error('CHIP belum dikonfigurasi.');
    const reference = randomUUID().replaceAll('-', '');
    const price = Math.round(amaun * 100);
    const kembali = new URL('/#/dashboard/yuran', process.env.FRONTEND_URL).href;
    const { data } = await http.post(endpoint, {
        brand_id: process.env.CHIP_BRAND_ID, reference,
        client: { email: user.emel.trim(), full_name: user.nama_pegawai?.trim().slice(0, 128) },
        purchase: { currency: 'MYR', products: [{ name: keterangan, price }], due_strict: true },
        due: Math.floor(Date.now() / 1000) + 86400,
        success_redirect: kembali, failure_redirect: kembali, cancel_redirect: kembali,
        success_callback: new URL('/api/bayaran/chip/callback', process.env.BACKEND_URL).href,
        send_receipt: false,
    }, pilihanHttp());
    sahkanPesanan(data, data.id, reference, price);
    return { billCode: data.id, billUrl: pautanChip(data), reference };
}

export async function bacaChip(row, http = axios) {
    if (!idChipSah(row.billCode)) throw Error('ID CHIP tidak sah.');
    const { data } = await http.get(endpoint + row.billCode + '/', pilihanHttp());
    const sen = Math.round(Number(row.amaun) * 100);
    sahkanPesanan(data, row.billCode, row.rujukan_chip, sen);
    if (['paid', 'cleared', 'settled'].includes(data.status)) {
        const bayaran = data.payment;
        if (data.marked_as_paid || bayaran?.amount !== sen || bayaran.currency !== 'MYR' || bayaran.is_outgoing)
            throw Error('Bayaran CHIP tidak sepadan.');
        const caj = bayaran.fee_amount ?? 0;
        if (!Number.isSafeInteger(caj) || caj < 0 || caj > sen) throw Error('Caj CHIP tidak sah.');
        return { status_bil: 'BERJAYA', caj: caj / 100 };
    }
    if (['cancelled', 'expired', 'released'].includes(data.status)) return { status_bil: 'TIDAK_AKTIF' };
    if (['created', 'sent', 'viewed', 'overdue', 'error'].includes(data.status))
        return { status_bil: 'AKTIF', bill_url: pautanChip(data) };
    return { status_bil: 'DIPROSES' };
}
