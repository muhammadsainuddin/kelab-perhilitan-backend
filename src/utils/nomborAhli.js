import { tahunYuranSemasa } from './yuranStatus.js';

/**
 * Jana nombor ahli baharu dengan format KP-0001/2026.
 * Running number BERTERUSAN (tidak reset setiap tahun) — kita ambil
 * nombor tertinggi merentas SEMUA tahun, kemudian +1.
 * Tahun dalam nombor ialah tahun semasa penjanaan.
 *
 * Contoh: KP-0001/2026, KP-0002/2026, ... KP-0153/2027 (tahun berubah,
 * nombor terus menaik).
 *
 * @returns {Promise<string>} no_ahli baharu, cth: "KP-0042/2026"
 */
const janaNoAhliBaru = async db => {
    const tahun = tahunYuranSemasa();

    // Ambil nombor running tertinggi sedia ada merentas semua tahun.
    // no_ahli format: KP-<nombor>/<tahun>  -> kita ekstrak <nombor>.
    const [rows] = await db.query(`
        SELECT no_ahli
        FROM users
        WHERE no_ahli IS NOT NULL AND no_ahli != ''
    `);

    let maxNum = 0;
    for (const r of rows) {
        // Ekstrak bahagian nombor: "KP-0042/2026" -> "0042"
        const match = String(r.no_ahli).match(/KP-(\d+)\//);
        if (match) {
            const num = parseInt(match[1], 10);
            if (!isNaN(num) && num > maxNum) maxNum = num;
        }
    }

    const nextNum = maxNum + 1;
    return `KP-${nextNum.toString().padStart(4, '0')}/${tahun}`;
};

// Kunci dikongsi oleh Pendapatan, FPX dan pendaftaran admin. Ambil sebelum
// transaksi bermula supaya pembacaan MAX melihat nombor terakhir yang disimpan.
export async function transaksiAhli(db, kp, simpan) {
    if (kp != null && (typeof kp !== 'string' || !kp.trim())) {
        throw Object.assign(new Error('No. KP ahli tidak sah.'), { status: 400 });
    }
    const conn = await db.getConnection();
    let dikunci = false;
    let bermula = false;
    try {
        if (kp) {
            const [[row]] = await conn.query("SELECT GET_LOCK(CONCAT('no_ahli:', DATABASE()), 10) AS ok");
            if (!Number(row.ok)) throw Object.assign(new Error('Penjanaan nombor ahli sedang sibuk. Cuba lagi.'), { status: 503 });
            dikunci = true;
        }
        await conn.beginTransaction();
        bermula = true;
        let no_ahli = null;
        let dijana = false;
        if (kp) {
            const [rows] = await conn.query('SELECT no_ahli FROM users WHERE no_kp = ? LIMIT 2 FOR UPDATE', [kp]);
            if (rows.length !== 1) throw Object.assign(new Error(rows.length
                ? 'Lebih daripada satu rekod ahli mempunyai No. KP ini.'
                : 'Ahli tidak dijumpai.'), { status: 400 });
            no_ahli = rows[0].no_ahli;
            if (!String(no_ahli ?? '').trim()) {
                no_ahli = await janaNoAhliBaru(conn);
                await conn.query('UPDATE users SET no_ahli = ? WHERE no_kp = ?', [no_ahli, kp]);
                dijana = true;
            }
        }
        const hasil = await simpan(conn, { no_ahli, dijana });
        await conn.commit();
        return hasil;
    } catch (error) {
        if (bermula) await conn.rollback();
        throw error;
    } finally {
        try {
            if (dikunci) await conn.query("SELECT RELEASE_LOCK(CONCAT('no_ahli:', DATABASE()))");
            conn.release();
        } catch { conn.destroy(); }
    }
}
