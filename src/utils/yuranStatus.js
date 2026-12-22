export const tahunYuranSemasa = () => Number(new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date()));
const TAHUN_YURAN_SQL = 'YEAR(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))';

// Alias dan tahun ialah fragmen SQL dalaman; nombor kad pengenalan kekal sebagai parameter query.
export const manualYuranSQL = (alias = 'u', tahun = TAHUN_YURAN_SQL) => `EXISTS (
    SELECT 1 FROM transaksi_kewangan yuran_manual
    WHERE CONVERT(yuran_manual.no_kp_pihak USING utf8mb4) COLLATE utf8mb4_unicode_ci
        = CONVERT(${alias}.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
      AND yuran_manual.jenis_aliran = 'MASUK' AND yuran_manual.kategori = 'YURAN'
      AND yuran_manual.amaun > 0 AND YEAR(yuran_manual.tarikh_transaksi) = ${tahun}
)`;

export const bulanFPXSQL = (alias = 'u', tahun = TAHUN_YURAN_SQL) => `(
    SELECT COALESCE(SUM(sb.tempoh_bulan), 0) FROM sejarah_bayaran sb
    WHERE CONVERT(sb.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
        = CONVERT(${alias}.no_kp USING utf8mb4) COLLATE utf8mb4_unicode_ci
      AND sb.status = 'BERJAYA' AND YEAR(sb.tarikh_cipta) = ${tahun}
)`;

export const statusYuranSQL = (alias = 'u', tahun = TAHUN_YURAN_SQL, bulan = 'MONTH(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))') => `CASE
    WHEN ${alias}.is_paid_override IS NOT NULL THEN ${alias}.is_paid_override
    WHEN ${alias}.jenis_potongan = 'Potongan Biro angkasa' THEN 1
    WHEN ${bulanFPXSQL(alias, tahun)} >= ${bulan} OR ${manualYuranSQL(alias, tahun)} THEN 1
    ELSE 0 END`;

export async function validateYuranPendapatan(db, { jenis, kategori, no_kp_pihak, tarikh }) {
    if (jenis !== 'MASUK' || kategori !== 'YURAN') return null;
    // Kutipan kolektif tanpa pautan ahli kekal sebagai pendapatan biasa.
    if (no_kp_pihak == null || no_kp_pihak === '') return null;
    if (typeof no_kp_pihak !== 'string' || !no_kp_pihak.trim()) throw Object.assign(new Error('Pilih ahli yang membuat bayaran yuran keahlian.'), { status: 400 });
    const [[ahli]] = await db.query('SELECT no_kp FROM users WHERE no_kp = ? LIMIT 1', [no_kp_pihak]);
    if (!ahli) throw Object.assign(new Error('Ahli pembayar yuran tidak dijumpai.'), { status: 400 });
    if (tarikh && (typeof tarikh !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tarikh) || !Number.isFinite(Date.parse(tarikh)) || new Date(tarikh).toISOString().slice(0, 10) !== tarikh)) throw Object.assign(new Error('Tarikh bayaran yuran tidak sah.'), { status: 400 });
    return tarikh ? Number(tarikh.slice(0, 4)) : tahunYuranSemasa();
}
