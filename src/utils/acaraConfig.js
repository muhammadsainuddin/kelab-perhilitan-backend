import { ensureAcaraColumns } from './acaraMigration.js';

export const saizBajuAcara = ['XS','S','M','L','XL','2XL','3XL','4XL','5XL','Kids 24','Kids 26','Kids 28','Kids 30','Kids 32'];

// Tetapan acara digunakan oleh borang admin; jumlah wang disimpan dengan dua perpuluhan.
export const acaraColumns = {
    link_google_form: 'VARCHAR(500) NULL',
    tarikh_tamat: 'DATE NULL',
    kategori_jantina: "ENUM('Semua','Lelaki','Perempuan') NOT NULL DEFAULT 'Semua'",
    senarai_sukan: 'TEXT NULL',
    benarkan_pelbagai_sukan: 'TINYINT(1) NOT NULL DEFAULT 0',
    had_peserta: 'INT NULL',
    kategori_acara: 'VARCHAR(30) NULL',
    kunci_penyertaan: 'TINYINT(1) NOT NULL DEFAULT 0',
    nama_urusetia: 'VARCHAR(150) NULL',
    senarai_aktiviti: 'TEXT NULL',
    pakej_peserta: 'TEXT NULL',
    perlu_saiz_baju: 'TINYINT(1) NOT NULL DEFAULT 0',
    wajib_yuran_tahunan: 'TINYINT(1) NOT NULL DEFAULT 1',
    kaedah_bayaran: "VARCHAR(20) NOT NULL DEFAULT 'PERCUMA'",
    harga_seorang: 'DECIMAL(10,2) NOT NULL DEFAULT 0.00',
    qr_bayaran: 'VARCHAR(255) NULL',
    nama_penerima: 'VARCHAR(150) NULL',
    arahan_bayaran: 'TEXT NULL',
    tarikh_akhir_resit: 'DATE NULL',
    tempoh_bayaran_jam: 'INT NOT NULL DEFAULT 24',
};

export function createAcaraSchema(db) {
    let pending;
    return () => {
        if (!pending) pending = ensureAcaraColumns(db, 'acara', acaraColumns)
            .catch(error => { pending = undefined; throw error; });
        return pending;
    };
}

const fail = message => { const error = new Error(message); error.status = 400; throw error; };
export const jenisUntukKategori = kategori => ({ HARI_KELUARGA: 'SOSIAL', JAMUAN: 'SOSIAL', REKREASI: 'SOSIAL', KURSUS: 'MESYUARAT' }[kategori] || kategori);
const bool = (value, fallback) => {
    if (value === undefined) return fallback;
    if ([true, 1, '1', 'true'].includes(value)) return 1;
    if ([false, 0, '0', 'false'].includes(value)) return 0;
    return fail('Nilai pilihan acara tidak sah.');
};
const text = (value, max, label) => {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value.trim().length > max) fail(`${label} tidak sah atau terlalu panjang.`);
    return value.trim() || null;
};
export function validateAcaraDates(data) {
    for (const name of ['tarikh_acara', 'tarikh_tamat', 'tarikh_tutup', 'tarikh_akhir_resit']) {
        const value = data[name];
        if (!value) continue;
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
            || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) fail('Format tarikh tidak sah.');
    }
    if (data.tarikh_acara && data.tarikh_tamat && data.tarikh_tamat < data.tarikh_acara) fail('Tarikh tamat mesti pada atau selepas tarikh mula acara.');
    if (data.tarikh_tutup && data.tarikh_acara && data.tarikh_tutup > data.tarikh_acara) fail('Tarikh tutup pendaftaran mesti pada atau sebelum tarikh mula acara.');
    if (data.tarikh_akhir_resit && data.tarikh_tutup && data.tarikh_akhir_resit < data.tarikh_tutup) fail('Tarikh akhir resit mesti pada atau selepas tarikh tutup pendaftaran.');
    if (data.tarikh_akhir_resit && (data.tarikh_tamat || data.tarikh_acara) && data.tarikh_akhir_resit > (data.tarikh_tamat || data.tarikh_acara)) fail('Tarikh akhir resit mesti pada atau sebelum acara tamat.');
}

export function normalizeAcaraConfig(data, qrFile) {
    const kategori = data.kategori_acara || data.jenis_acara || 'SOSIAL';
    if (!['HARI_KELUARGA', 'SUKAN', 'JAMUAN', 'REKREASI', 'MESYUARAT', 'KURSUS', 'KEBAJIKAN', 'SOSIAL'].includes(kategori)) fail('Sila pilih kategori acara yang sah.');
    const kaedah = data.kaedah_bayaran ?? 'PERCUMA';
    if (!['PERCUMA', 'QR_MANUAL', 'TOYYIBPAY_FPX'].includes(kaedah)) fail('Kaedah bayaran tidak sah.');
    let aktiviti = data.senarai_aktiviti ?? [];
    if (typeof aktiviti === 'string') {
        try { aktiviti = JSON.parse(aktiviti); } catch { fail('Senarai aktiviti tidak sah.'); }
    }
    if (!Array.isArray(aktiviti) || aktiviti.length > 50 || aktiviti.some(item => typeof item !== 'string' || !item.trim() || item.trim().length > 200)) fail('Senarai aktiviti mesti mengandungi maksimum 50 aktiviti (200 aksara setiap satu).');
    const config = {
        kategori_acara: kategori,
        nama_urusetia: text(data.nama_urusetia, 150, 'Nama urusetia'),
        senarai_aktiviti: JSON.stringify([...new Set(aktiviti.map(item => item.trim()))]),
        pakej_peserta: text(data.pakej_peserta, 5000, 'Pakej peserta'),
        perlu_saiz_baju: kategori === 'HARI_KELUARGA' ? 1 : bool(data.perlu_saiz_baju, 0),
        wajib_yuran_tahunan: bool(data.wajib_yuran_tahunan, 1),
        kaedah_bayaran: kaedah,
        harga_seorang: '0.00', qr_bayaran: null, nama_penerima: null, arahan_bayaran: null,
        tarikh_akhir_resit: null, tempoh_bayaran_jam: 24,
    };
    if (kaedah !== 'PERCUMA') {
        const amount = String(data.harga_seorang ?? '');
        if (!/^\d{1,8}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) fail('Harga setiap peserta mesti melebihi RM0 dan maksimum dua tempat perpuluhan.');
        config.harga_seorang = Number(amount).toFixed(2);
    }
    if (kaedah === 'QR_MANUAL') {
        // Filename sedia ada hanya boleh datang daripada rekod database, bukan input klien.
        config.qr_bayaran = qrFile?.filename || data.qr_bayaran || null;
        config.nama_penerima = text(data.nama_penerima, 150, 'Nama penerima');
        config.arahan_bayaran = text(data.arahan_bayaran, 5000, 'Arahan bayaran');
        if (!config.qr_bayaran) fail('Sila muat naik gambar QR bayaran.');
        if (!config.nama_penerima) fail('Nama penerima bayaran wajib diisi.');
        config.tarikh_akhir_resit = data.tarikh_akhir_resit || null;
        config.tempoh_bayaran_jam = Number(data.tempoh_bayaran_jam ?? 24);
        if (!Number.isInteger(config.tempoh_bayaran_jam) || config.tempoh_bayaran_jam < 1 || config.tempoh_bayaran_jam > 168) fail('Tempoh penghantaran resit mestilah antara 1 hingga 168 jam.');
    }
    validateAcaraDates({ ...data, tarikh_akhir_resit: config.tarikh_akhir_resit });
    return config;
}
