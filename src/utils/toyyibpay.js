// src/utils/toyyibpay.js
import axios from 'axios';
import dotenv from 'dotenv';
import { renderEmail } from './emailTemplate.js';

dotenv.config();

const TOYYIBPAY_URL         = process.env.TOYYIBPAY_URL         || 'https://dev.toyyibpay.com/index.php/api/createBill';
const SECRET_KEY            = process.env.SECRET_KEY            || '';
const CATEGORY_CODE_YURAN   = process.env.CATEGORY_CODE_YURAN   || '';
const CATEGORY_CODE_KEDAI   = process.env.CATEGORY_CODE_KEDAI   || '';
const CATEGORY_CODE_ACARA   = process.env.CATEGORY_CODE_ACARA   || CATEGORY_CODE_KEDAI;

/**
 * Fungsi Modular untuk Menjana Bil FPX ToyyibPay
 */
export const janaBilFPX = async ({
    keterangan,
    amaun,
    returnUrl,
    callbackUrl,
    referenceNo,
    user,
    jenis = 'YURAN',           // 'YURAN' | 'KEDAI' | 'SUMBANGAN'
    categoryCodeOverride = null // override kod kategori terus (untuk SUMBANGAN)
}) => {
    const amountInCents = Math.round(parseFloat(amaun) * 100);
    const billName      = jenis === 'YURAN' ? 'Yuran Kelab PERHILITAN'
                        : jenis === 'KEDAI' ? 'Kedai Kelab PERHILITAN'
                        : jenis === 'ACARA' ? 'Acara Kelab PERHILITAN'
                        : 'Sumbangan Kelab PERHILITAN';
    const categoryCode  = categoryCodeOverride
                        || (jenis === 'YURAN' ? CATEGORY_CODE_YURAN : jenis === 'ACARA' ? CATEGORY_CODE_ACARA : CATEGORY_CODE_KEDAI);
    if (jenis === 'ACARA' && (!SECRET_KEY || !categoryCode)) throw new Error('Tetapan ToyyibPay acara belum lengkap.');

    // ── Resit E-mel Tersuai (Hanya untuk Yuran) ──
    let contentEmail = "";
    if (jenis === 'YURAN') {
        contentEmail = renderEmail({
            fragment: true,
            title: 'Resit rasmi pembayaran',
            greeting: `Salam sejahtera ${user.nama_pegawai || 'Ahli Kelab'},`,
            intro: 'Bayaran yuran anda melalui FPX ToyyibPay berjaya.',
            amount: parseFloat(amaun).toFixed(2),
            details: [['Butiran bil', keterangan], ['No. rujukan', referenceNo]],
        });
    }

    // Tarikh luput bil — 15 minit dari sekarang dalam zon waktu Malaysia (UTC+8)
    const pad = n => String(n).padStart(2, '0');
    const myt = new Date(Date.now() + 15 * 60 * 1000 + 8 * 60 * 60 * 1000);
    const billExpiryDate = `${pad(myt.getUTCDate())}-${pad(myt.getUTCMonth() + 1)}-${myt.getUTCFullYear()} ${pad(myt.getUTCHours())}:${pad(myt.getUTCMinutes())}:${pad(myt.getUTCSeconds())}`;

    // ── Sediakan Data ToyyibPay ──
    const formData = new URLSearchParams({
        userSecretKey: SECRET_KEY,
        categoryCode:  categoryCode,
        billName:      billName,
        billDescription: jenis === 'ACARA' ? keterangan.replace(/[^a-zA-Z0-9 _]/g, ' ').slice(0, 100) : keterangan,
        billPriceSetting: 1,
        billPayorInfo:    1,
        billAmount:       amountInCents.toString(),
        billReturnUrl:    returnUrl,
        billCallbackUrl:  callbackUrl,
        billExternalReferenceNo: referenceNo,
        billTo:    user.nama_pegawai || 'Ahli Kelab',
        billEmail: user.emel || 'kelabperhilitan@gmail.com',
        billPhone: user.phone || '0123456789',
        billSplitPayment: 0,
        billPaymentChannel: 0,
        billChargeToCustomer: jenis === 'ACARA' ? '' : 1,
        billExpiryDate: billExpiryDate,
        billExpiryDays: 3,
        enableDuitNowQR: 1,
        chargeDuitNowQR: 0
    });

    if (contentEmail) {
        formData.append('billContentEmail', contentEmail);
    }

    // ── Hantar ke API ToyyibPay ──
    const response = await axios.post(TOYYIBPAY_URL, formData.toString(), {
        timeout: 15000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    const billCode = response.data[0]?.BillCode;
    if (!billCode) throw new Error("Gagal mendapatkan BillCode dari ToyyibPay");

    // Jika guna akaun production, buang perkataan 'dev.'
    const isDev = TOYYIBPAY_URL.includes('dev.toyyibpay');
    const billUrl = isDev ? `https://dev.toyyibpay.com/${billCode}` : `https://toyyibpay.com/${billCode}`;

    return { billCode, billUrl };
};

// Acara memerlukan amaun dan rujukan sebenar, bukan status callback yang dihantar klien.
export const transaksiBilAcara = async billCode => {
    const response = await axios.post(TOYYIBPAY_URL.replace('createBill', 'getBillTransactions'),
        new URLSearchParams({ billCode, userSecretKey: SECRET_KEY }).toString(),
        { timeout: 15000, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!Array.isArray(response.data)) throw new Error('Respons semakan bil tidak sah.');
    return response.data;
};
export const tutupBilAcara = async billCode => {
    const response = await axios.post(TOYYIBPAY_URL.replace('createBill', 'inactiveBill'),
        new URLSearchParams({ billCode, secretKey: SECRET_KEY }).toString(),
        { timeout: 15000, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    return response.data?.status === 'success' || response.data?.result === 'Bill is inactive';
};

/**
 * Sahkan status sebenar sesuatu bil terus dengan pelayan ToyyibPay.
 * JANGAN percaya status yang dihantar dalam body callback — sentiasa sahkan di sini.
 * @returns {Promise<'BERJAYA'|'GAGAL'|'PENDING'>}
 */
export const semakTransaksiBil = async (billCode) => {
    const checkUrl = TOYYIBPAY_URL.replace('createBill', 'getBillTransactions');
    const formData = new URLSearchParams({ billCode });

    const res = await axios.post(checkUrl, formData.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    if (!res.data || res.data.length === 0) return 'PENDING';
    if (res.data.find(tx => tx.billpaymentStatus == '1')) return 'BERJAYA';
    if (res.data.find(tx => tx.billpaymentStatus == '3')) return 'GAGAL';
    return 'PENDING';
};
