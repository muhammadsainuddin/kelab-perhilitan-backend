// src/utils/toyyibpay.js
import axios from 'axios';
import dotenv from 'dotenv';
import { KELAB, footerEmelHTML } from '../config/kelab.js';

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
        contentEmail = `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden;">
                <div style="background-color: #08151D; color: #87BCB5; padding: 24px; text-align: center;">
                    <h2 style="margin: 0; font-size: 18px; text-transform: uppercase;">Resit Rasmi Pembayaran</h2>
                    <p style="margin: 6px 0 0; font-size: 11px; color: #D0D7D7; line-height: 1.4;">${KELAB.nama}</p>
                    <p style="margin: 3px 0 0; font-size: 10px; color: #9fb3b3;">No. Pendaftaran: ${KELAB.noPertubuhan}</p>
                </div>
                <div style="padding: 24px; color: #333333; line-height: 1.5; font-size: 13px;">
                    <p>Salam Sejahtera <b>${user.nama_pegawai}</b>,</p>
                    <p>Transaksi anda telah berjaya diproses secara selamat menerusi gerbang FPX ToyyibPay.</p>
                    <div style="background-color: #f8f9fa; border: 1px solid #eaeded; border-radius: 8px; padding: 16px; margin: 20px 0;">
                        <table style="width: 100%; font-size: 12px; border-collapse: collapse;">
                            <tr><td style="padding: 4px 0; color: #7f8c8d; font-weight: bold;">BUTIRAN BIL:</td><td style="padding: 4px 0; font-weight: bold; text-align: right;">${keterangan}</td></tr>
                            <tr><td style="padding: 4px 0; color: #7f8c8d; font-weight: bold;">JUMLAH:</td><td style="padding: 4px 0; font-weight: bold; text-align: right; color: #08151D; font-size: 14px;">RM ${parseFloat(amaun).toFixed(2)}</td></tr>
                        </table>
                    </div>
                </div>
                ${footerEmelHTML()}
            </div>
        `;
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
        billExpiryDate: billExpiryDate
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
