import { randomUUID } from 'node:crypto';
import { ensureAcaraColumns } from './acaraMigration.js';
import { saizBajuAcara } from './acaraConfig.js';
export { saizBajuAcara };
export const hubunganPeserta = ['Ahli','Pasangan','Anak','Tetamu'];

export const STATUS_AKTIF_SQL = "status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')";
// Klien lama masih boleh mendaftar untuk acara selain Hari Keluarga.
const saizLama = ['2XS','XXL','6XL','2','4','6','8','10','12','14','16'];
export const ralatAcara = (message, status = 400) => Object.assign(new Error(message), { status });
// Semak selepas SELECT ... FOR UPDATE supaya kebenaran lama tidak boleh digunakan selepas pengesahan.
export function semakKunciAhli(rekod) {
    if (Number(rekod?.kunci_penyertaan))
        throw ralatAcara('Penyertaan telah disahkan dan dikunci oleh admin. Hubungi urus setia untuk membenarkan perubahan.', 403);
}
export const hariMalaysia = (now = new Date()) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
export const parseArrayAcara = value => {
    if (Array.isArray(value)) return value;
    try { const parsed = JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};
export function validatePendaftaran(acara, body, user) {
    const peserta = body.peserta;
    if (!Array.isArray(peserta) || peserta.length < 1 || peserta.length > 100) throw ralatAcara('Isi maklumat 1 hingga 100 peserta.');
    if (typeof user.nama_pegawai !== 'string' || !user.nama_pegawai.trim()) throw ralatAcara('Nama dalam profil ahli belum lengkap. Sila kemas kini profil sebelum mendaftar.', 409);
    const kategori = acara.kategori_acara || acara.jenis_acara;
    const sukanIndividu = kategori === 'SUKAN';
    const keluarga = kategori === 'HARI_KELUARGA';
    const cleaned = peserta.map((participant, index) => {
        if (!participant || typeof participant !== 'object' || Array.isArray(participant)) throw ralatAcara('Maklumat peserta tidak sah.');
        // Peserta pertama sentiasa ahli yang disahkan melalui sesi, bukan nama daripada klien.
        const p = index === 0 ? { ...participant, nama: user.nama_pegawai, hubungan: 'Ahli' } : participant;
        if (!p || typeof p.nama !== 'string' || !p.nama.trim() || p.nama.trim().length > 150) throw ralatAcara('Nama setiap peserta wajib diisi (maksimum 150 aksara).');
        if (!hubunganPeserta.includes(p.hubungan)) throw ralatAcara('Pilih hubungan setiap peserta.');
        if (p.saiz_baju && !saizBajuAcara.includes(p.saiz_baju) && (keluarga || sukanIndividu || !saizLama.includes(p.saiz_baju))) throw ralatAcara('Saiz tshirt tidak sah. Pilih saiz daripada senarai.');
        if ((keluarga || Number(acara.perlu_saiz_baju)) && !p.saiz_baju) throw ralatAcara('Saiz tshirt wajib diisi untuk setiap peserta.');
        if (p.umur != null && p.umur !== '' && (!['number','string'].includes(typeof p.umur) || (typeof p.umur === 'string' && !p.umur.trim()) || !Number.isInteger(Number(p.umur)) || Number(p.umur) < 0 || Number(p.umur) > 120)) throw ralatAcara('Umur peserta mesti antara 0 hingga 120 tahun.');
        return { id: randomUUID(), nama: p.nama.trim(), hubungan: p.hubungan, saiz_baju: p.saiz_baju || null, umur: p.umur == null || p.umur === '' ? null : Number(p.umur) };
    });
    const sukan = body.sukan_dipilih ?? [];
    if (!Array.isArray(sukan) || sukan.some(s => typeof s !== 'string')) throw ralatAcara('Pilihan sukan tidak sah.');
    const allowed = parseArrayAcara(acara.senarai_sukan);
    const selected = [...new Set(sukan)];
    if (sukanIndividu && allowed.length) {
        if (!selected.length || selected.some(s => !allowed.includes(s))) throw ralatAcara('Pilih sukan daripada senarai acara.');
        if (!Number(acara.benarkan_pelbagai_sukan) && selected.length > 1) throw ralatAcara('Acara ini membenarkan satu sukan sahaja.');
    } else if (selected.length) throw ralatAcara('Acara ini tidak menerima pilihan sukan.');
    if (sukanIndividu && cleaned.length !== 1) throw ralatAcara('Pendaftaran sukan hanya untuk seorang ahli pada satu masa.');
    if (sukanIndividu && cleaned[0].saiz_baju?.startsWith('Kids ')) throw ralatAcara('Pilih saiz jersi standard untuk acara sukan.');
    const jantina = user.jantina || (Number(String(user.no_kp).replace(/\D/g, '').slice(-1)) % 2 ? 'Lelaki' : 'Perempuan');
    if (acara.kategori_jantina && acara.kategori_jantina !== 'Semua' && acara.kategori_jantina !== jantina) throw ralatAcara(`Acara ini hanya untuk pendaftar ${acara.kategori_jantina}.`, 403);
    if (body.catatan != null && (typeof body.catatan !== 'string' || body.catatan.length > 2000)) throw ralatAcara('Nota maksimum 2000 aksara.');
    const cents = acara.kaedah_bayaran === 'PERCUMA' ? 0 : Math.round(Number(acara.harga_seorang) * 100);
    const total = cents * cleaned.length;
    if (!Number.isSafeInteger(total) || total < 0 || total > 9999999999 || (acara.kaedah_bayaran !== 'PERCUMA' && total === 0)) throw ralatAcara('Jumlah bayaran acara tidak sah. Sila hubungi urusetia.');
    if (acara.kaedah_bayaran === 'TOYYIBPAY_FPX' && total < 100) throw ralatAcara('Jumlah minimum pembayaran FPX ialah RM1.00.');
    return { peserta: cleaned, bilangan: cleaned.length, jantina, sukan: selected, harga: (cents / 100).toFixed(2), jumlah: (total / 100).toFixed(2), catatan: body.catatan?.trim() || null };
}

export function createPenyertaanSchema(db, readyAcara) {
    let pending;
    return () => pending ||= (async () => {
        await readyAcara();
        const columns = {
            kunci_penyertaan: 'TINYINT(1) NOT NULL DEFAULT 0',
            bilangan_orang: 'INT NOT NULL DEFAULT 1', jantina: "ENUM('Lelaki','Perempuan') NULL",
            sumber_pendaftaran: "VARCHAR(10) NOT NULL DEFAULT 'APPS'", didaftar_oleh: 'VARCHAR(30) NULL',
            peserta_json: 'LONGTEXT NULL', kaedah_bayaran_snapshot: "VARCHAR(20) NOT NULL DEFAULT 'PERCUMA'",
            harga_seorang: 'DECIMAL(10,2) NOT NULL DEFAULT 0', jumlah_bayaran: 'DECIMAL(10,2) NOT NULL DEFAULT 0',
            status_bayaran: "VARCHAR(30) NOT NULL DEFAULT 'PERCUMA'", tamat_bayaran: 'DATETIME NULL',
            resit_file: 'VARCHAR(255) NULL', resit_mime: 'VARCHAR(100) NULL', rujukan_bayaran: 'VARCHAR(100) NULL',
            tarikh_bayaran: 'DATE NULL', sebab_tolak: 'TEXT NULL', disemak_oleh: 'VARCHAR(30) NULL', tarikh_semakan: 'DATETIME NULL',
        };
        await ensureAcaraColumns(db, 'penyertaan_acara', columns);
        const [tables] = await db.query('SHOW TABLES LIKE ?', ['acara_bil_fpx']);
        if (!tables.length) await db.query(`CREATE TABLE IF NOT EXISTS acara_bil_fpx (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, penyertaan_id BIGINT NOT NULL,
            billcode VARCHAR(100) UNIQUE NOT NULL, bill_url VARCHAR(500) NOT NULL, rujukan VARCHAR(100) UNIQUE NOT NULL,
            jumlah DECIMAL(10,2) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
            tarikh_cipta DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, semakan_akhir DATETIME NULL, INDEX idx_penyertaan (penyertaan_id)
        ) ENGINE=InnoDB`);
        await ensureAcaraColumns(db, 'acara_bil_fpx', { semakan_akhir: 'DATETIME NULL' });
    })().catch(e => { pending = undefined; throw e; });
}
