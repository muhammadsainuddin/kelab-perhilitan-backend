import { parseArrayAcara, ralatAcara, hariMalaysia, saizBajuAcara, hubunganPeserta, semakKunciAhli } from './acaraPenyertaan.js';
import { ensureAcaraColumns } from './acaraMigration.js';

const preset = ['Lari dalam guni', 'Bawa bola pingpong', 'Tiup tepung'];
const sukaneka = a => a.jenis !== 'ATUR_CARA' && /\bsukan\s*eka\b/i.test(a.nama);
const pilihanSub = a => !sukaneka(a) ? [] : a.sub_sukaneka == null ? preset : parseArrayAcara(a.sub_sukaneka);
function sahkanSub(values, options) {
    if (!Array.isArray(values) || values.length > 50 || values.some(v => typeof v !== 'string' || !v.trim() || v.trim().length > 100))
        throw ralatAcara('Masukkan sehingga 50 permainan sukaneka, maksimum 100 aksara setiap nama.');
    const names = values.map(v => v.trim());
    if (new Set(names.map(v => v.toLowerCase())).size !== names.length) throw ralatAcara('Nama permainan sukaneka berulang.');
    if (options && names.some(v => !options.includes(v))) throw ralatAcara('Pilihan subpermainan tidak sah untuk aktiviti ini.');
    return names;
}

const integer = (value, label, min, max) => {
    if ((typeof value === 'string' && !value.trim()) || value == null || !['number','string'].includes(typeof value) || !Number.isInteger(Number(value)) || Number(value) < min || Number(value) > max) throw ralatAcara(`${label} mesti antara ${min} hingga ${max}.`);
    return Number(value);
};
export function normalizePermainan(body) {
    const nama = typeof body.nama === 'string' ? body.nama.trim() : '';
    if (!nama || nama.length > 150) throw ralatAcara('Nama aktiviti wajib diisi (maksimum 150 aksara).');
    if (!['INDIVIDU', 'PASUKAN', 'ATUR_CARA'].includes(body.jenis)) throw ralatAcara('Jenis aktiviti tidak sah.');
    const min = integer(body.umur_min ?? 0, 'Umur minimum', 0, 120);
    const max = integer(body.umur_max ?? 120, 'Umur maksimum', 0, 120);
    if (min > max) throw ralatAcara('Umur maksimum mesti sama atau melebihi umur minimum.');
    const masa = body.masa || null;
    if (masa && (typeof masa !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(masa) || !Number.isFinite(Date.parse(masa)) || new Date(masa + '+08:00').toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }) !== masa.slice(0,10))) throw ralatAcara('Tarikh dan masa aktiviti tidak sah.');
    if (typeof (body.lokasi ?? '') !== 'string' || (body.lokasi || '').length > 200 || typeof (body.catatan ?? '') !== 'string' || (body.catatan || '').length > 2000) throw ralatAcara('Lokasi maksimum 200 aksara dan catatan maksimum 2000 aksara.');
    if (!['BUKA', 'TUTUP'].includes(body.status ?? 'BUKA')) throw ralatAcara('Status aktiviti tidak sah.');
    return { nama, jenis: body.jenis, umur_min: min, umur_max: max,
        kuota: integer(body.kuota ?? 100, 'Kuota peserta', 1, 10000),
        saiz_pasukan: body.jenis === 'PASUKAN' ? integer(body.saiz_pasukan, 'Saiz maksimum pasukan', 2, 100) : 1,
        masa, lokasi: (body.lokasi || '').trim(), catatan: (body.catatan || '').trim(), status: body.status ?? 'BUKA' };
}
export const rosterAcara = p => parseArrayAcara(p.peserta_json).map((orang, index) => ({ ...orang, id: orang.id || `legacy-${index}` }));
export function validatePilihan(aktiviti, roster, body) {
    if (aktiviti.jenis === 'ATUR_CARA') throw ralatAcara('Atur cara tidak memerlukan penyertaan.');
    if (!Array.isArray(body.peserta_ids) || body.peserta_ids.length > 100 || body.peserta_ids.some(id => typeof id !== 'string')) throw ralatAcara('Pilihan peserta tidak sah.');
    const ids = [...new Set(body.peserta_ids)];
    const selected = ids.map(id => {
        const p = roster.find(p => p.id === id);
        if (!p) throw ralatAcara('Peserta mesti daripada pendaftaran acara ini.');
        if (p.umur == null || !Number.isInteger(Number(p.umur)) || Number(p.umur) < Number(aktiviti.umur_min) || Number(p.umur) > Number(aktiviti.umur_max)) throw ralatAcara(`${p.nama}: lengkapkan umur dan pastikan memenuhi syarat permainan.`);
        return p;
    });
    const pasukan = typeof body.pasukan === 'string' ? body.pasukan.trim().replace(/\s+/g, ' ') : '';
    if (aktiviti.jenis === 'PASUKAN' && ids.length && (!pasukan || pasukan.length > 100)) throw ralatAcara('Nama pasukan wajib diisi (maksimum 100 aksara).');
    return { selected, pasukan: aktiviti.jenis === 'PASUKAN' ? pasukan : '' };
}
export function createPermainanSchema(db, ready) {
    let pending;
    return () => pending ||= (async () => {
        await ready();
        const [tables] = await db.query(`SELECT TABLE_NAME AS nama FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('acara_aktiviti', 'acara_aktiviti_peserta')`);
        const existing = new Set(tables.map(row => row.nama));
        if (!existing.has('acara_aktiviti')) await db.query(`CREATE TABLE IF NOT EXISTS acara_aktiviti (
            id INT AUTO_INCREMENT PRIMARY KEY, acara_id INT NOT NULL, nama VARCHAR(150) NOT NULL,
            jenis VARCHAR(20) NOT NULL, umur_min INT NOT NULL DEFAULT 0, umur_max INT NOT NULL DEFAULT 120,
            kuota INT NOT NULL DEFAULT 100, saiz_pasukan INT NOT NULL DEFAULT 1,
            masa VARCHAR(16) NULL, lokasi VARCHAR(200) NOT NULL DEFAULT '', catatan TEXT NULL,
            status VARCHAR(10) NOT NULL DEFAULT 'BUKA', sub_sukaneka TEXT NULL, INDEX idx_acara (acara_id)
        ) ENGINE=InnoDB`);
        if (!existing.has('acara_aktiviti_peserta')) await db.query(`CREATE TABLE IF NOT EXISTS acara_aktiviti_peserta (
            id INT AUTO_INCREMENT PRIMARY KEY, aktiviti_id INT NOT NULL, penyertaan_id BIGINT NOT NULL,
            peserta_id VARCHAR(50) NOT NULL, pasukan VARCHAR(100) NOT NULL DEFAULT '', kedudukan INT NULL, sub_sukaneka TEXT NULL,
            UNIQUE KEY unik_peserta (aktiviti_id, penyertaan_id, peserta_id), INDEX idx_daftar (penyertaan_id)
        ) ENGINE=InnoDB`);
        for (const table of ['acara_aktiviti','acara_aktiviti_peserta']) {
            await ensureAcaraColumns(db, table, { sub_sukaneka: 'TEXT NULL' });
        }
    })().catch(e => { pending = undefined; throw e; });
}
export function createPermainanService({ db, ready }) {
    const transaction = async (acaraId, callback) => {
        await ready();
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const [[acara]] = await conn.query('SELECT * FROM acara WHERE id = ? FOR UPDATE', [acaraId]);
            if (!acara) throw ralatAcara('Acara tidak dijumpai.', 404);
            const result = await callback(conn, acara);
            await conn.commit(); return result;
        } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    };
    const activeRows = async (conn, acaraId) => {
        const [rows] = await conn.query(`SELECT e.*, p.peserta_json FROM acara_aktiviti_peserta e
            JOIN acara_aktiviti a ON a.id = e.aktiviti_id JOIN penyertaan_acara p ON p.id = e.penyertaan_id AND p.acara_id = a.acara_id
            WHERE a.acara_id = ? AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
            AND NOT (p.kaedah_bayaran_snapshot = 'QR_MANUAL' AND p.status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND p.tamat_bayaran < UTC_TIMESTAMP())`, [acaraId]);
        return rows.filter(row => rosterAcara(row).some(p => p.id === row.peserta_id));
    };
    const list = async (acaraId, noKp, admin = false) => {
        await ready();
        const [[acara]] = await db.query('SELECT id, nama_acara, kunci_penyertaan FROM acara WHERE id = ?', [acaraId]);
        if (!acara) throw ralatAcara('Acara tidak dijumpai.', 404);
        const [activities] = await db.query('SELECT * FROM acara_aktiviti WHERE acara_id = ? ORDER BY COALESCE(masa, \'9999\'), id', [acaraId]);
        const rows = await activeRows(db, acaraId);
        const [registrations] = await db.query(`SELECT p.id, p.kunci_penyertaan, p.no_kp, p.peserta_json, p.status_bayaran, p.bilangan_orang, u.nama_pegawai ${admin ? ', u.penempatan_id AS ptj_id, pt.nama_penempatan AS ptj' : ''} FROM penyertaan_acara p
            JOIN users u ON u.no_kp = p.no_kp ${admin ? 'LEFT JOIN penempatan pt ON pt.id = u.penempatan_id' : ''} WHERE p.acara_id = ? AND p.status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
            AND NOT (p.kaedah_bayaran_snapshot = 'QR_MANUAL' AND p.status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND p.tamat_bayaran < UTC_TIMESTAMP())
            ${admin ? '' : 'AND p.no_kp = ?'}`, admin ? [acaraId] : [acaraId, noKp]);
        const allowed = new Set(registrations.map(p => Number(p.id)));
        return { acara, pendaftaran: registrations.map(p => ({ id: p.id, kunci_penyertaan:Number(p.kunci_penyertaan), nama: p.nama_pegawai, ...(admin ? { ptj_id: p.ptj_id ?? null, ptj: p.ptj || null } : {}), status_bayaran: p.status_bayaran, bilangan_orang: Number(p.bilangan_orang || rosterAcara(p).length || 1), peserta: rosterAcara(p) })),
            aktiviti: activities.map(a => ({ ...a, sub_sukaneka: pilihanSub(a), jumlah: rows.filter(e => e.aktiviti_id === a.id).length,
                pasukan: [...new Set(rows.filter(e => e.aktiviti_id === a.id && e.pasukan).map(e => e.pasukan))].map(nama => ({ nama, jumlah: rows.filter(e => e.aktiviti_id === a.id && e.pasukan === nama).length })),
                keputusan: rows.filter(e => e.aktiviti_id === a.id && e.kedudukan != null).map(e => ({ nama: a.jenis === 'PASUKAN' ? e.pasukan : rosterAcara(e).find(p => p.id === e.peserta_id)?.nama, kedudukan: e.kedudukan })).filter((e, i, all) => all.findIndex(v => v.nama === e.nama && v.kedudukan === e.kedudukan) === i).sort((x,y) => x.kedudukan - y.kedudukan),
                penyertaan: rows.filter(e => e.aktiviti_id === a.id && allowed.has(Number(e.penyertaan_id)))
                    .map(({ peserta_json, ...e }) => ({ ...e, sub_sukaneka: parseArrayAcara(e.sub_sukaneka) })) })) };
    };
    // Kunci acara mengawal pendaftaran baharu. Kunci setiap keluarga boleh dibuka secara berasingan.
    const setLock = (acaraId, registrationId, locked) => transaction(acaraId, async (conn, acara) => {
        if ((acara.kategori_acara || acara.jenis_acara) !== 'HARI_KELUARGA') throw ralatAcara('Hanya untuk acara Hari Keluarga.');
        if (typeof locked !== 'boolean') throw ralatAcara('Status kunci tidak sah.');
        const value = Number(locked);
        if (registrationId === null) {
            await conn.query('UPDATE acara SET kunci_penyertaan = ? WHERE id = ?', [value, acaraId]);
            await conn.query('UPDATE penyertaan_acara SET kunci_penyertaan = ? WHERE acara_id = ?', [value, acaraId]);
            return;
        }
        const [[p]] = await conn.query(`SELECT id FROM penyertaan_acara WHERE acara_id = ? AND id = ?
            AND status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
            AND NOT (kaedah_bayaran_snapshot = 'QR_MANUAL' AND status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND tamat_bayaran < UTC_TIMESTAMP()) FOR UPDATE`,
            [acaraId, registrationId]);
        if (!p) throw ralatAcara('Pendaftaran aktif tidak dijumpai.', 404);
        await conn.query('UPDATE penyertaan_acara SET kunci_penyertaan = ? WHERE id = ?', [value, p.id]);
    });
    const save = (acaraId, id, body) => transaction(acaraId, async (conn, acara) => {
        if ((acara.kategori_acara || acara.jenis_acara) === 'SUKAN') throw ralatAcara('Tetapkan pilihan sukan melalui borang acara.');
        const data = normalizePermainan(body);
        if (body.sub_sukaneka !== undefined) {
            data.sub_sukaneka = JSON.stringify(sahkanSub(body.sub_sukaneka, sukaneka(data) ? null : []));
        }
        if (id) {
            const [[old]] = await conn.query('SELECT * FROM acara_aktiviti WHERE id = ? AND acara_id = ?', [id, acaraId]);
            if (!old) throw ralatAcara('Aktiviti tidak dijumpai.', 404);
            const entries = (await activeRows(conn, acaraId)).filter(e => Number(e.aktiviti_id) === Number(id));
            const options = pilihanSub({ ...old, ...data });
            if (entries.some(e => parseArrayAcara(e.sub_sukaneka).some(name => !options.includes(name))))
                throw ralatAcara('Keluarkan peserta daripada subpermainan sebelum memadam atau menukar namanya.', 409);
            if (entries.length && (data.jenis !== old.jenis || data.umur_min !== old.umur_min || data.umur_max !== old.umur_max)) throw ralatAcara('Jenis dan syarat umur dikunci selepas ada penyertaan.');
            if (entries.length > data.kuota) throw ralatAcara('Kuota tidak boleh kurang daripada jumlah peserta.');
            const teams = new Map();
            for (const e of entries) teams.set(e.pasukan.toLocaleLowerCase(), (teams.get(e.pasukan.toLocaleLowerCase()) || 0) + 1);
            if (data.jenis === 'PASUKAN' && [...teams.values()].some(n => n > data.saiz_pasukan)) throw ralatAcara('Saiz pasukan kurang daripada ahli pasukan sedia ada.');
            await conn.query(`UPDATE acara_aktiviti SET ${Object.keys(data).map(k => `${k} = ?`).join(', ')} WHERE id = ? AND acara_id = ?`, [...Object.values(data), id, acaraId]);
            return { id };
        }
        const [result] = await conn.query(`INSERT INTO acara_aktiviti (acara_id, ${Object.keys(data).join(', ')}) VALUES (?, ${Object.keys(data).map(() => '?').join(', ')})`, [acaraId, ...Object.values(data)]);
        return { id: result.insertId };
    });
    const enroll = (acaraId, activityId, noKp, body, admin = false) => transaction(acaraId, async (conn, acara) => {
        if ((acara.kategori_acara || acara.jenis_acara) === 'SUKAN') throw ralatAcara('Pilih sukan semasa mendaftar acara.');
        const [[a]] = await conn.query('SELECT * FROM acara_aktiviti WHERE id = ? AND acara_id = ?', [activityId, acaraId]);
        if (!a) throw ralatAcara('Aktiviti tidak dijumpai.', 404);
        if (!admin && (a.status !== 'BUKA' || acara.status !== 'AKTIF' || ((acara.tarikh_tamat || acara.tarikh_acara) && (acara.tarikh_tamat || acara.tarikh_acara) < hariMalaysia()))) throw ralatAcara('Penyertaan permainan telah ditutup.');
        const [[p]] = await conn.query(`SELECT * FROM penyertaan_acara WHERE acara_id = ? AND ${admin ? 'id' : 'no_kp'} = ? FOR UPDATE`, [acaraId, admin ? body.penyertaan_id : noKp]);
        if (!p || ['BATAL','TAMAT_TEMPOH'].includes(p.status_bayaran) || (p.kaedah_bayaran_snapshot === 'QR_MANUAL' && ['MENUNGGU_BAYARAN','DITOLAK'].includes(p.status_bayaran) && p.tamat_bayaran && Date.parse(p.tamat_bayaran.replace(' ', 'T') + 'Z') < Date.now())) throw ralatAcara('Daftar acara dan lengkapkan bayaran dalam tempoh ditetapkan dahulu.', 409);
        if (!admin) semakKunciAhli(p);
        const { selected, pasukan } = validatePilihan(a, rosterAcara(p), body);
        const all = (await activeRows(conn, acaraId)).filter(e => Number(e.aktiviti_id) === Number(activityId));
        if (all.some(e => e.kedudukan != null)) throw ralatAcara('Penyertaan dikunci kerana keputusan telah direkodkan.', 409);
        const others = all.filter(e => Number(e.penyertaan_id) !== Number(p.id));
        if (others.length + selected.length > a.kuota) throw ralatAcara('Kuota permainan telah penuh.', 409);
        if (a.jenis === 'PASUKAN' && others.filter(e => e.pasukan.toLocaleLowerCase() === pasukan.toLocaleLowerCase()).length + selected.length > a.saiz_pasukan) throw ralatAcara('Pasukan ini telah mencapai saiz maksimum.', 409);
        const canonical = others.find(e => e.pasukan.toLocaleLowerCase() === pasukan.toLocaleLowerCase())?.pasukan || pasukan;
        await conn.query('DELETE FROM acara_aktiviti_peserta WHERE aktiviti_id = ? AND penyertaan_id = ?', [activityId, p.id]);
        for (const person of selected) {
            const existing = all.find(e => Number(e.penyertaan_id) === Number(p.id) && e.peserta_id === person.id);
            await conn.query('INSERT INTO acara_aktiviti_peserta (aktiviti_id, penyertaan_id, peserta_id, pasukan, sub_sukaneka) VALUES (?,?,?,?,?)',
                [activityId, p.id, person.id, canonical, existing?.sub_sukaneka ?? null]);
        }
    });
    const activePerson = async (conn, acaraId, registrationId, body, owner = null) => {
        const params = [acaraId, registrationId];
        if (owner !== null) params.push(owner);
        const [[p]] = await conn.query(`SELECT id, peserta_json, kunci_penyertaan FROM penyertaan_acara
            WHERE acara_id = ? AND id = ? AND status_bayaran NOT IN ('BATAL','TAMAT_TEMPOH')
            ${owner !== null ? 'AND no_kp = ?' : ''}
            AND NOT (kaedah_bayaran_snapshot = 'QR_MANUAL' AND status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND tamat_bayaran < UTC_TIMESTAMP()) FOR UPDATE`, params);
        if (!p) throw ralatAcara('Pendaftaran aktif tidak dijumpai.', 404);
        const roster = rosterAcara(p);
        const person = roster.find(item => item.id === body.peserta_id);
        if (!person) throw ralatAcara('Peserta tidak dijumpai.', 404);
        return { p, roster, person };
    };
    // Kunci acara dan pendaftaran. Hanya pilihan yang berubah bagi seorang peserta ditulis.
    const updateParticipant = (acaraId, registrationId, body, owner = null) => transaction(acaraId, async (conn, acara) => {
        if ((acara.kategori_acara || acara.jenis_acara) !== 'HARI_KELUARGA') throw ralatAcara('Hanya untuk acara Hari Keluarga.');
        const { p, roster, person } = await activePerson(conn, acaraId, registrationId, body, owner);
        if (owner !== null) semakKunciAhli(p);
        const stale = () => ralatAcara('Rekod peserta telah berubah. Muat semula dan cuba lagi.', 409);
        if ((person.umur ?? null) !== body.umur_asal) throw stale();
        // Butiran dalam rekod acara sahaja. ID peserta, pemilik pendaftaran dan profil ahli kekal.
        if (body.butiran !== undefined) {
            const fields = ['nama','hubungan','saiz_baju'];
            if (fields.some(key => (person[key] ?? null) !== body.asal?.[key])) throw stale();
            const { nama, hubungan, saiz_baju } = body.butiran || {};
            if (typeof nama !== 'string' || !nama.trim() || nama.trim().length > 150)
                throw ralatAcara('Nama peserta wajib diisi (maksimum 150 aksara).');
            if (!hubunganPeserta.includes(hubungan)) throw ralatAcara('Pilih hubungan peserta yang sah.');
            if (!saizBajuAcara.includes(saiz_baju)) throw ralatAcara('Pilih saiz baju yang sah.');
            Object.assign(person, { nama:nama.trim(), hubungan, saiz_baju });
        }
        const ageChanged = body.umur !== body.umur_asal;
        if (ageChanged) person.umur = integer(body.umur, 'Umur peserta', 0, 120);
        const updates = body.perubahan;
        // Transaksi dibatalkan sepenuhnya jika semakan umur atau penyertaan di bawah gagal.
        if (ageChanged || body.butiran) await conn.query('UPDATE penyertaan_acara SET peserta_json = ? WHERE id = ?', [JSON.stringify(roster), p.id]);
        if (!ageChanged && Array.isArray(updates) && !updates.length) return;
        const [activities] = await conn.query('SELECT * FROM acara_aktiviti WHERE acara_id = ?', [acaraId]);
        if (!Array.isArray(updates) || updates.length > activities.length ||
            new Set(updates.map(v => v?.aktiviti_id)).size !== updates.length ||
            updates.some(v => !v || typeof v.sertai !== 'boolean' || !activities.some(a => a.jenis !== 'ATUR_CARA' && a.id === v.aktiviti_id)))
            throw ralatAcara('Senarai aktiviti tidak sah.');
        const rows = await activeRows(conn, acaraId);
        for (const a of activities) {
            const edit = updates.find(v => v.aktiviti_id === a.id);
            if (!edit && !ageChanged) continue;
            const all = rows.filter(e => e.aktiviti_id === a.id);
            const old = all.find(e => Number(e.penyertaan_id) === Number(p.id) && e.peserta_id === person.id);
            if (!edit) {
                if (old) validatePilihan(a, roster, { peserta_ids:[person.id], pasukan:old.pasukan });
                continue;
            }
            if (all.some(e => e.kedudukan != null)) throw ralatAcara(`${a.nama} dikunci kerana keputusan telah direkodkan.`, 409);
            if ((old?.id ?? null) !== edit.id_asal || (old && old.pasukan !== edit.pasukan_asal) ||
                JSON.stringify(parseArrayAcara(old?.sub_sukaneka)) !== JSON.stringify(edit.sub_asal)) throw stale();
            if (!edit.sertai) {
                if (old) await conn.query('DELETE FROM acara_aktiviti_peserta WHERE id = ?', [old.id]);
                continue;
            }
            const subs = sahkanSub(edit.sub_sukaneka, pilihanSub(a));
            const { pasukan } = validatePilihan(a, roster, { peserta_ids:[person.id], pasukan:edit.pasukan });
            const others = all.filter(e => e !== old);
            if (others.length >= a.kuota) throw ralatAcara(`Kuota ${a.nama} telah penuh.`, 409);
            const team = others.filter(e => e.pasukan.toLowerCase() === pasukan.toLowerCase());
            if (a.jenis === 'PASUKAN' && team.length >= a.saiz_pasukan) throw ralatAcara('Pasukan ini telah mencapai saiz maksimum.', 409);
            const name = team[0]?.pasukan || pasukan;
            if (old) {
                await conn.query('UPDATE acara_aktiviti_peserta SET pasukan = ?, sub_sukaneka = ? WHERE id = ?', [name, JSON.stringify(subs), old.id]);
            } else {
                await conn.query('INSERT INTO acara_aktiviti_peserta (aktiviti_id, penyertaan_id, peserta_id, pasukan, sub_sukaneka) VALUES (?,?,?,?,?)',
                    [a.id, p.id, person.id, name, JSON.stringify(subs)]);
            }
        }
    });
    const updateMyParticipant = async (acaraId, registrationId, noKp, body) => {
        if (!noKp) throw ralatAcara('Sila log masuk semula.', 401);
        if (!body.butiran || (body.perubahan !== undefined && (!Array.isArray(body.perubahan) || body.perubahan.length)))
            throw ralatAcara('Hanya butiran peserta boleh dikemas kini di sini.');
        return updateParticipant(acaraId, registrationId, { ...body, perubahan:[] }, noKp);
    };
    const updateSize = (acaraId, registrationId, body) => transaction(acaraId, async (conn, acara) => {
        if (!saizBajuAcara.includes(body.saiz_baju)) throw ralatAcara('Pilih saiz baju yang sah.');
        if ((acara.kategori_acara || acara.jenis_acara) === 'SUKAN' && body.saiz_baju.startsWith('Kids ')) throw ralatAcara('Pilih saiz jersi standard.');
        const { p, roster, person } = await activePerson(conn, acaraId, registrationId, body);
        if ((person.saiz_baju ?? null) !== body.saiz_asal) throw ralatAcara('Saiz telah berubah. Muat semula laporan.', 409);
        person.saiz_baju = body.saiz_baju;
        await conn.query('UPDATE penyertaan_acara SET peserta_json = ? WHERE id = ?', [JSON.stringify(roster), p.id]);
    });
    const ages = (acaraId, noKp, body, admin = false) => transaction(acaraId, async conn => {
        const [[p]] = await conn.query(`SELECT * FROM penyertaan_acara WHERE acara_id = ? AND ${admin ? 'id' : 'no_kp'} = ? FOR UPDATE`, [acaraId, admin ? body.penyertaan_id : noKp]);
        if (!p || ['BATAL','TAMAT_TEMPOH'].includes(p.status_bayaran)) throw ralatAcara('Pendaftaran tidak dijumpai.', 404);
        if (!admin) semakKunciAhli(p);
        const roster = rosterAcara(p);
        if (!Array.isArray(body.peserta) || body.peserta.length !== roster.length || !roster.length) throw ralatAcara('Senarai peserta tidak sepadan.');
        const next = roster.map(person => ({ ...person, umur: integer(body.peserta.find(v => v && v.id === person.id)?.umur, 'Umur peserta', 0, 120) }));
        const [activities] = await conn.query('SELECT * FROM acara_aktiviti WHERE acara_id = ?', [acaraId]);
        for (const entry of (await activeRows(conn, acaraId)).filter(e => Number(e.penyertaan_id) === Number(p.id))) {
            const a = activities.find(a => a.id === entry.aktiviti_id);
            validatePilihan(a, next, { peserta_ids: [entry.peserta_id], pasukan: entry.pasukan });
        }
        await conn.query('UPDATE penyertaan_acara SET peserta_json = ? WHERE id = ?', [JSON.stringify(next), p.id]);
    });
    const remove = (acaraId, id) => transaction(acaraId, async conn => {
        const [[a]] = await conn.query('SELECT id FROM acara_aktiviti WHERE id = ? AND acara_id = ?', [id, acaraId]);
        if (!a) throw ralatAcara('Aktiviti tidak dijumpai.', 404);
        if ((await activeRows(conn, acaraId)).some(e => Number(e.aktiviti_id) === Number(id))) throw ralatAcara('Kosongkan penyertaan sebelum memadam aktiviti.', 409);
        await conn.query('DELETE FROM acara_aktiviti_peserta WHERE aktiviti_id = ?', [id]);
        await conn.query('DELETE FROM acara_aktiviti WHERE id = ? AND acara_id = ?', [id, acaraId]);
    });
    const result = (acaraId, id, body) => transaction(acaraId, async conn => {
        const [[a]] = await conn.query('SELECT * FROM acara_aktiviti WHERE id = ? AND acara_id = ?', [id, acaraId]);
        if (!a || a.jenis === 'ATUR_CARA') throw ralatAcara('Permainan tidak dijumpai.', 404);
        const entries = (await activeRows(conn, acaraId)).filter(e => Number(e.aktiviti_id) === Number(id));
        const rank = body.kedudukan == null || body.kedudukan === '' ? null : integer(body.kedudukan, 'Kedudukan', 1, 3);
        const target = entries.find(e => Number(e.id) === Number(body.peserta_id));
        if (!target) throw ralatAcara('Penyertaan tidak dijumpai.', 404);
        const same = e => a.jenis === 'PASUKAN' ? e.pasukan.toLocaleLowerCase() === target.pasukan.toLocaleLowerCase() : e.id === target.id;
        if (rank && entries.some(e => !same(e) && e.kedudukan === rank)) throw ralatAcara('Kedudukan ini telah diberikan kepada peserta atau pasukan lain.');
        for (const e of entries.filter(same)) await conn.query('UPDATE acara_aktiviti_peserta SET kedudukan = ? WHERE id = ?', [rank, e.id]);
    });
    return { list, save, setLock, enroll, ages, updateSize, updateParticipant, updateMyParticipant, remove, result };
}
