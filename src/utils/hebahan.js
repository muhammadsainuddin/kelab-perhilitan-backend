import { createHash } from 'node:crypto';
import { renderEmail } from './emailTemplate.js';

export class HebahanError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

export function hadHebahan(value = process.env.HEBAHAN_HAD_HARIAN) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= 100 ? n : 80;
}

export function tapisPenerima(rows) {
    const unique = new Map();
    let kosong = 0, tidakSah = 0, pendua = 0;
    for (const row of rows) {
        const emel = (row.emel || '').trim().toLowerCase();
        if (!emel) { kosong++; continue; }
        const [local, domain] = emel.split('@');
        if (emel.length > 254 || local.length > 64 || !/^[a-z0-9_+.'%-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(emel)
            || local.startsWith('.') || local.endsWith('.') || emel.includes('..')
            || domain.split('.').some(s => !s || s.length > 63 || s.startsWith('-') || s.endsWith('-'))) {
            tidakSah++; continue;
        }
        if (unique.has(emel)) { pendua++; continue; }
        unique.set(emel, row.id);
    }
    const ahli = [...unique].map(([emel, id]) => ({ id, emel }));
    const versi = createHash('sha256').update(JSON.stringify(ahli)).digest('hex');
    const counts = new Map();
    for (const { emel } of ahli) {
        const domain = emel.split('@')[1];
        counts.set(domain, (counts.get(domain) || 0) + 1);
    }
    const domain = [...counts].sort((a, b) => b[1] - a[1]);
    return { ahli, ringkasan: { jumlah: rows.length, layak: ahli.length, kosong, tidakSah, pendua, versi, domain } };
}

export function bacaKandungan({ tajuk, mesej }) {
    if (typeof tajuk !== 'string' || !tajuk.trim() || tajuk.length > 120 || /[\r\n\0]/.test(tajuk)
        || typeof mesej !== 'string' || !mesej.trim() || mesej.length > 5000 || mesej.includes('\0')) {
        throw new HebahanError('Isi tajuk sehingga 120 aksara dan mesej sehingga 5,000 aksara.');
    }
    return { tajuk: tajuk.trim(), mesej: mesej.trim() };
}

export function emelHebahan({ tajuk, mesej }) {
    return renderEmail({
        title: tajuk, preview: mesej.slice(0, 120), greeting: 'Salam sejahtera kepada semua ahli,',
        intro: mesej, body: 'Terima kasih.\nUrus Setia Kelab PERHILITAN',
        note: ['Makluman ahli', 'Anda menerima pengumuman ini sebagai ahli kelab. Untuk pertanyaan, gunakan tiket sokongan dalam profil anda.'],
    });
}

export async function sediaJadual(db, temporary = false) {
    const create = temporary ? 'CREATE TEMPORARY TABLE' : 'CREATE TABLE IF NOT EXISTS';
    await db.query(`${create} hebahan_emel (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        permintaan CHAR(36) NOT NULL UNIQUE, pencipta BIGINT NOT NULL,
        tajuk VARCHAR(120) NOT NULL, mesej TEXT NOT NULL, ujian TINYINT NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'AKTIF', catatan VARCHAR(160),
        dicipta DATETIME NOT NULL, INDEX(status,id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db.query(`${create} hebahan_penerima (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, hebahan_id INT UNSIGNED NOT NULL,
        ahli_id BIGINT NOT NULL, emel VARCHAR(254) CHARACTER SET ascii NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'MENUNGGU', cubaan INT NOT NULL DEFAULT 0,
        mula DATETIME, dikira DATETIME, id_resend VARCHAR(100),
        UNIQUE(hebahan_id,emel), INDEX(hebahan_id,status,id), INDEX(dikira)
    ) ENGINE=InnoDB`);
    await db.query(`${create} hebahan_sela (
        id TINYINT PRIMARY KEY, sehingga DATETIME, sebab VARCHAR(160)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

async function penerima(db, id) {
    const [rows] = await db.query(`SELECT id,emel FROM users WHERE status_ahli='aktif'
        ${id == null ? '' : 'AND id=?'} ORDER BY id`, id == null ? [] : [id]);
    return tapisPenerima(rows);
}

async function kuota(db, had) {
    const [[row]] = await db.query(`SELECT COUNT(*) bulanan, COUNT(CASE WHEN dikira>=UTC_DATE() THEN 1 END) harian
        FROM hebahan_penerima WHERE dikira>=DATE_FORMAT(UTC_DATE(),'%Y-%m-01')`);
    const [[sela]] = await db.query(`SELECT sehingga,sebab FROM hebahan_sela WHERE id=1 AND sehingga>UTC_TIMESTAMP()`);
    const baki = Math.max(0, Math.min(had - row.harian, 3000 - row.bulanan));
    return { ...row, had, baki, sela: sela || null };
}

export function ciptaServisHebahan({ pool, deliver, had = hadHebahan(), configured = true }) {
    async function senarai() {
        const { ringkasan } = await penerima(pool);
        const [rekod] = await pool.query(`SELECT h.id,h.tajuk,h.status,h.ujian,h.dicipta,h.catatan,
            COUNT(*) jumlah, COUNT(CASE WHEN p.status='DITERIMA' THEN 1 END) diterima,
            COUNT(CASE WHEN p.status='GAGAL' THEN 1 END) gagal,
            COUNT(CASE WHEN p.status='LANGKAU' THEN 1 END) langkau,
            COUNT(CASE WHEN p.status='SEMAK' THEN 1 END) semak
            FROM hebahan_emel h JOIN hebahan_penerima p ON p.hebahan_id=h.id
            GROUP BY h.id,h.tajuk,h.status,h.ujian,h.dicipta,h.catatan
            ORDER BY h.status IN ('AKTIF','JEDA') DESC,h.id DESC LIMIT 100`);
        return { ringkasan, configured, kuota: await kuota(pool, had), rekod };
    }

    async function cipta(input, admin) {
        if (!configured) throw new HebahanError('Konfigurasi Resend belum lengkap.', 503);
        const { tajuk, mesej } = bacaKandungan(input);
        const { permintaan, ujian } = input;
        if (!Number.isSafeInteger(admin) || typeof permintaan !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(permintaan)
            || typeof ujian !== 'boolean' || (!ujian && input.sahkan !== true)) {
            throw new HebahanError('Sahkan penghantaran dahulu.');
        }
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            const { ahli, ringkasan } = await penerima(conn, ujian ? admin : null);
            if (!ahli.length) throw new HebahanError(ujian ? 'Semak e-mel profil pentadbir anda.' : 'Tiada penerima yang layak.');
            if (!ujian && input.versi !== ringkasan.versi) throw new HebahanError('Senarai ahli berubah. Muat semula dan semak penerima.', 409);
            const [result] = await conn.query(`INSERT INTO hebahan_emel
                (permintaan,pencipta,tajuk,mesej,ujian,dicipta) VALUES (?,?,?,?,?,UTC_TIMESTAMP())`,
                [permintaan, admin, tajuk, mesej, ujian]);
            await conn.query('INSERT INTO hebahan_penerima (hebahan_id,ahli_id,emel) VALUES ?',
                [ahli.map(r => [result.insertId, r.id, r.emel])]);
            await conn.commit();
            return { id: result.insertId, jumlah: ahli.length };
        } catch (err) {
            await conn.rollback();
            if (err.code === 'ER_DUP_ENTRY') throw new HebahanError('Hebahan ini sudah dijadualkan. Semak sejarah.', 409);
            throw err;
        } finally { conn.release(); }
    }

    async function ubah(id, tindakan) {
        const asal = { JEDA: ['AKTIF'], AKTIF: ['JEDA'], BATAL: ['AKTIF','JEDA'] };
        if (!Number.isSafeInteger(id) || typeof tindakan !== 'string' || !Object.hasOwn(asal, tindakan)) throw new HebahanError('Tindakan tidak sah.');
        const [result] = await pool.query('UPDATE hebahan_emel SET status=?,catatan=NULL WHERE id=? AND status IN (?)',
            [tindakan, id, asal[tindakan]]);
        if (!result.affectedRows) throw new HebahanError('Status telah berubah. Semak semula senarai.', 409);
    }

    // Satu sambungan memegang kunci sepanjang satu penghantaran, termasuk jika ada beberapa proses Node.
    async function langkah() {
        if (!configured) return 60000;
        const conn = await pool.getConnection();
        let locked = false;
        try {
            const [[lock]] = await conn.query("SELECT GET_LOCK(CONCAT('hebahan:',DATABASE()),0) ok");
            if (!lock.ok) return 5000;
            locked = true;
            const [[job]] = await conn.query(`SELECT id,tajuk,mesej,permintaan,ujian FROM hebahan_emel
                WHERE status='AKTIF' ORDER BY ujian DESC,id LIMIT 1`);
            if (!job) return 15000;
            const [[r]] = await conn.query(`SELECT p.id,p.emel,p.cubaan,p.status,
                TIMESTAMPDIFF(MINUTE,p.mula,UTC_TIMESTAMP()) umur,
                (u.status_ahli='aktif' AND LOWER(TRIM(u.emel))=p.emel) layak
                FROM hebahan_penerima p LEFT JOIN users u ON u.id=p.ahli_id
                WHERE p.hebahan_id=? AND p.status IN ('MENUNGGU','MENGHANTAR') ORDER BY p.id LIMIT 1`, [job.id]);
            if (!r) {
                await conn.query("UPDATE hebahan_emel SET status='SELESAI' WHERE id=? AND status='AKTIF'", [job.id]);
                return 500;
            }
            const selesai = (status, ref = null) => conn.query(`UPDATE hebahan_penerima SET status=?,id_resend=?,
                dikira=IF(? IN ('DITERIMA','SEMAK'),UTC_TIMESTAMP(),NULL) WHERE id=?`, [status, ref, status, r.id]);
            // Jangan ulang selepas tempoh perlindungan pendua Resend atau jika penerima telah berubah.
            if (r.status === 'MENGHANTAR' && (r.umur >= 1380 || !r.layak)) {
                await selesai('SEMAK');
                return 500;
            }
            if (!r.layak) { await selesai('LANGKAU'); return 500; }
            const q = await kuota(conn, had);
            if (!q.baki || q.sela) return 60000;
            const [claim] = await conn.query(`UPDATE hebahan_penerima SET status='MENGHANTAR',
                mula=COALESCE(mula,UTC_TIMESTAMP()),cubaan=cubaan+1
                WHERE id=? AND EXISTS(SELECT 1 FROM hebahan_emel WHERE id=? AND status='AKTIF')`, [r.id, job.id]);
            if (!claim.affectedRows) return 1000;
            let res;
            try {
                res = await deliver(job, r.emel, `hebahan/${job.permintaan}/${r.id}`);
            } catch { res = { type: 'unknown' }; }
            if (res.type === 'sent') {
                await selesai('DITERIMA', res.id);
            } else if (res.type === 'invalid') {
                await selesai('GAGAL');
            } else if (res.type === 'unknown' && r.cubaan >= 2) {
                await selesai('SEMAK');
                await conn.query("UPDATE hebahan_emel SET status='JEDA',catatan=? WHERE id=? AND status='AKTIF'",
                    ['Resend tidak mengesahkan penghantaran. Semak log sebelum menyambung.', job.id]);
            } else {
                if (res.type !== 'unknown') {
                    await conn.query("UPDATE hebahan_penerima SET status='MENUNGGU',mula=NULL,cubaan=0 WHERE id=?", [r.id]);
                }
                if (res.type === 'config') {
                    await conn.query("UPDATE hebahan_emel SET status='JEDA',catatan=? WHERE id=? AND status='AKTIF'",
                        ['Resend menolak permintaan. Semak tetapan akaun dan domain.', job.id]);
                } else {
                    const cooldown = {
                        daily: ['UTC_DATE() + INTERVAL 1 DAY', 'Kuota harian Resend habis'],
                        monthly: ['UTC_TIMESTAMP() + INTERVAL 1 DAY', 'Kuota bulanan Resend habis. Semak semula esok'],
                        rate: ['UTC_TIMESTAMP() + INTERVAL 1 MINUTE', 'Had permintaan Resend'],
                        unknown: ['UTC_TIMESTAMP() + INTERVAL 2 MINUTE', 'Menunggu pengesahan Resend'],
                    }[res.type];
                    await conn.query(`REPLACE INTO hebahan_sela (id,sehingga,sebab) VALUES (1,${cooldown[0]},?)`, [cooldown[1]]);
                }
            }
            return 2000;
        } finally {
            try {
                if (locked) await conn.query("SELECT RELEASE_LOCK(CONCAT('hebahan:',DATABASE()))");
            } finally { conn.release(); }
        }
    }
    return { senarai, cipta, ubah, langkah };
}
