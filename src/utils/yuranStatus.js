export const tahunYuranSemasa = () => Number(new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()));
const TAHUN_YURAN_SQL = 'YEAR(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))';

const BULAN_SQL = 'MONTH(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))';

// Satu bit bagi setiap bulan (Januari = 1, Disember = 2048). BIT_OR mengira
// bulan bertindih sekali sahaja. Bayaran lama tanpa tempoh kekal setahun.
const manualSQL = (alias, tahun) => `(
    SELECT COALESCE(BIT_OR(CASE
        WHEN m.tahun_yuran IS NULL THEN 4095
        ELSE (((1 << m.tempoh_bulan) - 1) << (m.bulan_yuran - 1))
            >> (CASE WHEN m.tahun_yuran < ${tahun} THEN 12 ELSE 0 END)
        END), 0) & 4095
    FROM transaksi_kewangan m
    WHERE CONVERT(m.no_kp_pihak USING utf8mb4) COLLATE utf8mb4_unicode_ci
        = CONVERT(${alias}.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
      AND m.jenis_aliran = 'MASUK' AND m.kategori = 'YURAN' AND m.amaun > 0
      AND (m.tahun_yuran IN (${tahun}, ${tahun} - 1)
        OR (m.tahun_yuran IS NULL AND YEAR(m.tarikh_transaksi) = ${tahun}))
)`;

// Bil lama dikumpul dari Januari. Bil baru mengunci bulan sebenar ketika
// invois dibuat supaya suntingan yuran manual tidak mengalihkan bayaran FPX.
const fpxSQL = (alias, tahun) => `(
    SELECT COALESCE(BIT_OR(sb.bulan_fpx), 0) |
        ((1 << LEAST(12, COALESCE(SUM(CASE WHEN sb.bulan_fpx IS NULL THEN sb.tempoh_bulan ELSE 0 END), 0))) - 1)
    FROM sejarah_bayaran sb
    WHERE CONVERT(sb.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
        = CONVERT(${alias}.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
      AND sb.status = 'BERJAYA' AND YEAR(sb.tarikh_cipta) = ${tahun}
)`;

export const liputanSQL = (alias = 'u', tahun = TAHUN_YURAN_SQL) =>
    `(${manualSQL(alias, tahun)} | ${fpxSQL(alias, tahun)})`;

export const senaraiBulan = liputan => Array.from({ length: 12 }, (_, i) => i + 1)
    .filter(bulan => Number(liputan) & (1 << (bulan - 1)));

// Ambil suku tertunggak paling awal dan hanya gabungkan suku kosong berturutan.
// Kutipan manual sebahagian suku perlu diselesaikan dengan bendahari.
export function pilihanSukuFPX(liputan) {
    const mask = Number(liputan);
    if (!Number.isInteger(mask) || mask < 0 || mask > 4095) return [];
    const pilihan = [];
    let mula;
    for (let i = 0; i < 12; i += 3) {
        const suku = (mask >> i) & 7;
        if (mula === undefined && suku === 7) continue;
        if (suku !== 0) break;
        mula ??= i + 1;
        pilihan.push({ bulan_mula: mula, tempoh_bulan: i + 4 - mula });
    }
    return pilihan;
}

const meliputi = (liputan, bulan) => `((${liputan} & (1 << (${bulan} - 1))) <> 0)`;

export const manualYuranSQL = (alias = 'u', tahun = TAHUN_YURAN_SQL, bulan = BULAN_SQL) =>
    meliputi(manualSQL(alias, tahun), bulan);

export const statusYuranSQL = (alias = 'u', tahun = TAHUN_YURAN_SQL, bulan = BULAN_SQL) => `CASE
    WHEN ${alias}.is_paid_override IS NOT NULL THEN ${alias}.is_paid_override
    WHEN ${alias}.jenis_potongan = 'Potongan Biro angkasa' THEN 1
    WHEN ${meliputi(liputanSQL(alias, tahun), bulan)} THEN 1
    ELSE 0 END`;

const tidakSah = message => Object.assign(new Error(message), { status: 400 });

export function tempohYuran(body, jenis, asal = {}) {
    const { kategori, no_kp_pihak, tarikh, tahun_yuran, bulan_yuran, tempoh_bulan } = body;
    const adaTempoh = [tahun_yuran, bulan_yuran, tempoh_bulan].some(v => v != null);
    if (jenis !== 'MASUK' || kategori !== 'YURAN' || !no_kp_pihak) {
        if (adaTempoh) throw tidakSah('Tempoh yuran hanya untuk pendapatan yuran ahli individu.');
        return { tahun_yuran: null, bulan_yuran: null, tempoh_bulan: null };
    }
    if (typeof no_kp_pihak !== 'string' || !no_kp_pihak.trim()) throw tidakSah('Pilih ahli yang membuat bayaran.');
    if (tarikh && (typeof tarikh !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tarikh) ||
        !Number.isFinite(Date.parse(tarikh)) || new Date(tarikh).toISOString().slice(0, 10) !== tarikh)) {
        throw tidakSah('Tarikh bayaran yuran tidak sah.');
    }
    // Klien lama tidak menghantar tempoh. Kekalkan tempoh asal jika disunting.
    if (!adaTempoh) return {
        tahun_yuran: asal.tahun_yuran ?? (tarikh ? Number(tarikh.slice(0, 4)) : tahunYuranSemasa()),
        bulan_yuran: asal.bulan_yuran ?? 1,
        tempoh_bulan: asal.tempoh_bulan ?? 12,
    };
    const sah = (v, min, max) => ['string', 'number'].includes(typeof v) && /^\d+$/.test(v) && v >= min && v <= max;
    if (!sah(tahun_yuran, 1900, 9999) || !sah(bulan_yuran, 1, 12) || !sah(tempoh_bulan, 1, 12)) {
        throw tidakSah('Pilih tahun, bulan mula dan tempoh 1 hingga 12 bulan yang sah.');
    }
    return { tahun_yuran: Number(tahun_yuran), bulan_yuran: Number(bulan_yuran), tempoh_bulan: Number(tempoh_bulan) };
}

export const sedangCipta = new Set();

export function amaunYuran(user, tempoh) {
    let kadar = Number(user.yuran_kelab_bulanan);
    if (!(kadar > 0)) {
        const gred = (user.gred_penyandang_sspa || '').toUpperCase();
        const nombor = Number(gred.match(/\d+/)?.[0]);
        kadar = /JUSA|VU|VK|UTAMA/.test(gred) ? 15 : nombor >= 9 && nombor <= 14 ? 10 : 5;
    }
    return Math.round(kadar * 100) * tempoh / 100;
}

export const medanManual = `y.id, y.tahun_yuran, y.bulan_yuran, y.tempoh_bulan, y.amaun,
    DATE_FORMAT(y.tarikh,'%Y-%m-%d') AS tarikh, y.rujukan, y.status, y.sebab, y.transaksi_id`;
