import { randomUUID } from 'node:crypto';
import { STATUS_AKTIF_SQL, hariMalaysia, ralatAcara, validatePendaftaran, parseArrayAcara, semakKunciAhli } from './acaraPenyertaan.js';

const inactive = ['BATAL', 'TAMAT_TEMPOH'];
export function createAcaraRegistrationService({ db, ready, membershipPaid, gateway, enabled }) {
    const transaction = async callback => {
        await ready();
        const conn = await db.getConnection();
        try { await conn.beginTransaction(); const value = await callback(conn); await conn.commit(); return value; }
        catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    };
    const own = async (conn, id, noKp) => {
        const [[p]] = await conn.query('SELECT * FROM penyertaan_acara WHERE id = ? FOR UPDATE', [id]);
        if (!p || p.no_kp !== noKp) throw ralatAcara('Pendaftaran tidak dijumpai.', 404);
        return p;
    };
    const expireQr = async (conn, acaraId) => conn.query(`UPDATE penyertaan_acara SET status_bayaran = 'TAMAT_TEMPOH'
        WHERE acara_id = ? AND kaedah_bayaran_snapshot = 'QR_MANUAL' AND status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK')
        AND tamat_bayaran < UTC_TIMESTAMP()`, [acaraId]);
    const ledger = async (conn, p, ref, fee = 0) => {
        await conn.query(`INSERT INTO transaksi_kewangan (jenis_aliran, kategori, amaun, rujukan, nota, no_kp_pihak)
            VALUES ('MASUK','ACARA',?,?,?,?)`, [p.jumlah_bayaran, ref, `Bayaran acara #${p.acara_id} / pendaftaran #${p.id}`, p.no_kp]);
        if (fee > 0) await conn.query(`INSERT INTO transaksi_kewangan (jenis_aliran, kategori, amaun, rujukan, nota)
            VALUES ('KELUAR','KOS_OPERASI_FPX',?,?,?)`, [fee, ref, `Caj FPX acara #${p.acara_id}`]);
    };
    const performRegister = async (noKp, body, actor = null) => {
        const admin = actor !== null;
        if (!body || !['number','string'].includes(typeof body.acara_id) || !Number.isSafeInteger(Number(body.acara_id)) || Number(body.acara_id) < 1) throw ralatAcara('ID acara tidak sah.');
        await ready();
        const [[user]] = await db.query('SELECT no_kp, nama_pegawai, jenis_potongan, jantina FROM users WHERE no_kp = ?', [noKp]);
        if (!user) throw ralatAcara('Profil ahli tidak dijumpai.', 404);
        // Semakan ini menggunakan pool sendiri; selesaikan sebelum menempah sambungan transaksi.
        const isPaid = admin || await membershipPaid(noKp, user.jenis_potongan);
        const fpxEnabled = await enabled();
        return transaction(async conn => {
        const [[acara]] = await conn.query('SELECT * FROM acara WHERE id = ? FOR UPDATE', [body.acara_id]);
        if (!acara) throw ralatAcara('Acara tidak dijumpai.', 404);
        if (!admin) semakKunciAhli(acara);
        const ended = (acara.tarikh_tamat || acara.tarikh_acara) && (acara.tarikh_tamat || acara.tarikh_acara) < hariMalaysia();
        if (admin ? (!['AKTIF','TUTUP'].includes(acara.status) || ended)
            : (acara.status !== 'AKTIF' || (acara.tarikh_tutup && acara.tarikh_tutup < hariMalaysia()) || ended)) throw ralatAcara('Pendaftaran acara telah ditutup atau acara telah selesai.');
        if (!['PERCUMA','QR_MANUAL','TOYYIBPAY_FPX'].includes(acara.kaedah_bayaran)) throw ralatAcara('Kaedah bayaran acara tidak disokong.');
        if (acara.kaedah_bayaran === 'TOYYIBPAY_FPX' && !fpxEnabled) throw ralatAcara('FPX ToyyibPay ditutup sementara. Sila cuba kemudian.', 503);
        if (Number(acara.wajib_yuran_tahunan) && !isPaid) throw ralatAcara('Sila jelaskan yuran tahunan sebelum mendaftar acara ini.', 403);
        const data = validatePendaftaran(acara, body, user);
        await expireQr(conn, acara.id);
        const [[existing]] = await conn.query('SELECT * FROM penyertaan_acara WHERE acara_id = ? AND no_kp = ? FOR UPDATE', [acara.id, noKp]);
        if (!admin) semakKunciAhli(existing);
        if (existing && !inactive.includes(existing.status_bayaran)) throw ralatAcara(admin ? 'Ahli ini sudah berdaftar. Buka pendaftaran sedia ada untuk menyemak penyertaan atau bayaran.' : 'Anda sudah mendaftar. Buka pendaftaran untuk meneruskan bayaran.', 409);
        const [[count]] = await conn.query(`SELECT COALESCE(SUM(bilangan_orang),0) AS jumlah FROM penyertaan_acara WHERE acara_id = ? AND ${STATUS_AKTIF_SQL}`, [acara.id]);
        if (acara.had_peserta !== null && Number(count.jumlah) + data.bilangan > Number(acara.had_peserta)) throw ralatAcara(`Baki tempat hanya ${Math.max(0, Number(acara.had_peserta) - Number(count.jumlah))} orang.`);
        const paid = acara.kaedah_bayaran !== 'PERCUMA';
        let deadline = null;
        if (acara.kaedah_bayaran === 'QR_MANUAL') {
            let end = Date.now() + Number(acara.tempoh_bayaran_jam || 24) * 3600000;
            if (!admin && acara.tarikh_akhir_resit) end = Math.min(end, Date.parse(`${acara.tarikh_akhir_resit}T23:59:59+08:00`));
            if (end <= Date.now()) throw ralatAcara('Tarikh akhir penghantaran resit telah berlalu.');
            deadline = new Date(end).toISOString().slice(0, 19).replace('T', ' ');
        }
        const fields = {
            acara_id: acara.id, no_kp: noKp, sumber_pendaftaran: admin ? 'ADMIN' : 'APPS', didaftar_oleh: actor?.no_kp || null, kategori: data.sukan.length ? data.sukan.join(', ') : 'Penyertaan umum',
            catatan: data.catatan, sukan_dipilih: JSON.stringify(data.sukan), jantina: data.jantina, bilangan_orang: data.bilangan,
            peserta_json: JSON.stringify(data.peserta), kaedah_bayaran_snapshot: acara.kaedah_bayaran,
            kunci_penyertaan: Number(acara.kunci_penyertaan) || Number(existing?.kunci_penyertaan) || 0,
            harga_seorang: data.harga, jumlah_bayaran: data.jumlah,
            status_bayaran: paid ? 'MENUNGGU_BAYARAN' : 'PERCUMA', tamat_bayaran: deadline,
            resit_file: null, resit_mime: null, sebab_tolak: null, rujukan_bayaran: null, tarikh_bayaran: null,
        };
        let id = existing?.id;
        if (existing) {
            // Pendaftaran FPX yang pernah mempunyai bil tidak digunakan semula.
            const [[bill]] = await conn.query('SELECT id FROM acara_bil_fpx WHERE penyertaan_id = ? LIMIT 1', [id]);
            if (bill) throw ralatAcara('Sila hubungi urusetia untuk mendaftar semula acara FPX ini.');
            await conn.query(`UPDATE penyertaan_acara SET ${Object.keys(fields).map(key => `${key} = ?`).join(', ')} WHERE id = ?`, [...Object.values(fields), id]);
        } else {
            const [result] = await conn.query(`INSERT INTO penyertaan_acara (${Object.keys(fields).join(', ')}) VALUES (${Object.keys(fields).map(() => '?').join(', ')})`, Object.values(fields));
            id = result.insertId;
        }
        return { id, ...fields, peserta: data.peserta };
        });
    };

    const register = (noKp, body) => performRegister(noKp, body);
    const registerAdmin = (actor, body) => {
        if (!actor || !['Admin','Super Admin','Bendahari'].includes(actor.role) || typeof actor.no_kp !== 'string' || !actor.no_kp.trim() || actor.no_kp.length > 30) throw ralatAcara('Hanya urusetia dibenarkan mendaftarkan peserta.', 403);
        if (!body || typeof body.no_kp !== 'string' || !body.no_kp.trim() || body.no_kp.length > 30) throw ralatAcara('Pilih ahli yang hendak didaftarkan.');
        return performRegister(body.no_kp.trim(), body, actor);
    };

    const details = async (acaraId, noKp) => {
        await ready();
        await db.query(`UPDATE penyertaan_acara SET status_bayaran = 'TAMAT_TEMPOH' WHERE acara_id = ? AND no_kp = ?
            AND kaedah_bayaran_snapshot = 'QR_MANUAL' AND status_bayaran IN ('MENUNGGU_BAYARAN','DITOLAK') AND tamat_bayaran < UTC_TIMESTAMP()`, [acaraId, noKp]);
        const [[p]] = await db.query(`SELECT p.*, a.nama_acara, a.qr_bayaran, a.nama_penerima, a.arahan_bayaran, a.link_google_form
            FROM penyertaan_acara p JOIN acara a ON a.id = p.acara_id WHERE p.acara_id = ? AND p.no_kp = ?`, [acaraId, noKp]);
        if (!p) throw ralatAcara('Pendaftaran tidak dijumpai.', 404);
        const [[bill]] = await db.query('SELECT billcode, bill_url, status FROM acara_bil_fpx WHERE penyertaan_id = ? ORDER BY id DESC LIMIT 1', [p.id]);
        const { didaftar_oleh, ...safe } = p;
        return { ...safe, peserta: parseArrayAcara(p.peserta_json), bill: bill || null };
    };
    const createBill = async (id, noKp) => {
        if (!(await enabled())) throw ralatAcara('FPX ToyyibPay ditutup sementara.', 503);
        return transaction(async conn => {
        const p = await own(conn, id, noKp);
        if (p.kaedah_bayaran_snapshot !== 'TOYYIBPAY_FPX' || inactive.includes(p.status_bayaran)) throw ralatAcara('Pendaftaran ini tidak menerima bayaran FPX.');
        if (p.status_bayaran === 'DISAHKAN') throw ralatAcara('Bayaran pendaftaran ini sudah disahkan.');
        const [[existing]] = await conn.query('SELECT * FROM acara_bil_fpx WHERE penyertaan_id = ? ORDER BY id DESC LIMIT 1', [p.id]);
        if (existing) {
            const created = Date.parse(String(existing.tarikh_cipta).replace(' ', 'T') + 'Z');
            const transactions = await gateway.transactions(existing.billcode);
            if (transactions.some(t => ['1','2'].includes(String(t.billpaymentStatus)))) throw ralatAcara('Bank mungkin sedang memproses bayaran. Tekan Semak status bayaran dahulu.', 409);
            if (Date.now() - created < 15 * 60000) return { bill_url: existing.bill_url, billcode: existing.billcode };
            if (!(await gateway.inactivate(existing.billcode))) throw ralatAcara('Bil lama masih diproses oleh bank. Cuba semak status bayaran sebentar lagi.', 409);
            // Tutup bil lama sebelum mengeluarkan bil baharu untuk mengelakkan dua bil aktif.
            await conn.query("UPDATE acara_bil_fpx SET status = 'DITUTUP' WHERE id = ?", [existing.id]);
        }
        const [[user]] = await conn.query('SELECT nama_pegawai, emel, phone FROM users WHERE no_kp = ?', [noKp]);
        const referenceNo = `ACARA-${p.id}-${randomUUID()}`;
        const bill = await gateway.create({ p, user, referenceNo });
        await conn.query(`INSERT INTO acara_bil_fpx (penyertaan_id, billcode, bill_url, rujukan, jumlah, tarikh_cipta) VALUES (?,?,?,?,?,UTC_TIMESTAMP())`, [p.id, bill.billCode, bill.billUrl, referenceNo, p.jumlah_bayaran]);
        return { bill_url: bill.billUrl, billcode: bill.billCode };
        });
    };
    const syncBill = async billcode => {
        await ready();
        const [[bill]] = await db.query('SELECT * FROM acara_bil_fpx WHERE billcode = ?', [billcode]);
        if (!bill) throw ralatAcara('Bil acara tidak dijumpai.', 404);
        await db.query('UPDATE acara_bil_fpx SET semakan_akhir = UTC_TIMESTAMP() WHERE id = ?', [bill.id]);
        const transactions = await gateway.transactions(billcode);
        const success = transactions.find(t => String(t.billpaymentStatus) === '1'
            && Math.round(Number(t.billpaymentAmount) * 100) === Math.round(Number(bill.jumlah) * 100)
            && t.billExternalReferenceNo === bill.rujukan);
        return transaction(async conn => {
            const [[p]] = await conn.query('SELECT * FROM penyertaan_acara WHERE id = ? FOR UPDATE', [bill.penyertaan_id]);
            if (!p) throw ralatAcara('Pendaftaran bil tidak dijumpai.', 404);
            if (p.status_bayaran === 'DISAHKAN') return 'DISAHKAN';
            if (success) {
                if (inactive.includes(p.status_bayaran)) throw ralatAcara('Bayaran diterima untuk pendaftaran tidak aktif. Sila hubungi urusetia.', 409);
                await ledger(conn, p, billcode, Number(success.transactionCharge || 0));
                await conn.query("UPDATE acara_bil_fpx SET status = 'BERJAYA' WHERE id = ?", [bill.id]);
                await conn.query("UPDATE penyertaan_acara SET status_bayaran = 'DISAHKAN', tarikh_semakan = UTC_TIMESTAMP(), rujukan_bayaran = ? WHERE id = ?", [success.billpaymentInvoiceNo || billcode, p.id]);
                return 'DISAHKAN';
            }
            // Bayaran gagal boleh dicuba semula pada bil yang sama; jangan bebaskan kuota ketika bank masih memproses.
            return p.status_bayaran;
        });
    };
    const uploadReceipt = (id, noKp, file, body) => transaction(async conn => {
        const p = await own(conn, id, noKp);
        if (p.kaedah_bayaran_snapshot !== 'QR_MANUAL' || !['MENUNGGU_BAYARAN','DITOLAK'].includes(p.status_bayaran)) throw ralatAcara('Resit tidak boleh dihantar untuk status pendaftaran ini.');
        if (p.tamat_bayaran && Date.parse(p.tamat_bayaran.replace(' ', 'T') + 'Z') < Date.now()) throw ralatAcara('Tempoh penghantaran resit telah tamat.');
        if (!file) throw ralatAcara('Sila pilih resit bayaran.');
        if (typeof body.rujukan_bayaran !== 'string' || !body.rujukan_bayaran.trim() || body.rujukan_bayaran.length > 100) throw ralatAcara('Nombor rujukan transaksi wajib diisi (maksimum 100 aksara).');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(body.tarikh_bayaran || '') || !Number.isFinite(Date.parse(body.tarikh_bayaran)) || new Date(body.tarikh_bayaran).toISOString().slice(0, 10) !== body.tarikh_bayaran || body.tarikh_bayaran > hariMalaysia()) throw ralatAcara('Tarikh bayaran tidak sah.');
        await conn.query(`UPDATE penyertaan_acara SET resit_file = ?, resit_mime = ?, rujukan_bayaran = ?, tarikh_bayaran = ?,
            status_bayaran = 'MENUNGGU_SEMAKAN', sebab_tolak = NULL WHERE id = ?`, [file.filename, file.mimetype, body.rujukan_bayaran.trim(), body.tarikh_bayaran, p.id]);
        return 'MENUNGGU_SEMAKAN';
    });
    const review = (id, reviewer, keputusan, sebab) => transaction(async conn => {
        const [[p]] = await conn.query('SELECT * FROM penyertaan_acara WHERE id = ? FOR UPDATE', [id]);
        if (!p || p.kaedah_bayaran_snapshot !== 'QR_MANUAL') throw ralatAcara('Pendaftaran QR tidak dijumpai.', 404);
        if (p.status_bayaran !== 'MENUNGGU_SEMAKAN') throw ralatAcara('Resit ini sudah diproses atau belum dihantar.', 409);
        if (!['SAH','TOLAK'].includes(keputusan)) throw ralatAcara('Keputusan semakan tidak sah.');
        if (keputusan === 'TOLAK' && (typeof sebab !== 'string' || !sebab.trim() || sebab.length > 1000)) throw ralatAcara('Isi sebab penolakan resit (maksimum 1000 aksara).');
        if (keputusan === 'SAH') await ledger(conn, p, `ACARA-QR-${p.id}`);
        // Beri masa semula selepas ditolak supaya peserta sempat membetulkan resit.
        await conn.query(`UPDATE penyertaan_acara SET status_bayaran = ?, sebab_tolak = ?, disemak_oleh = ?, tarikh_semakan = UTC_TIMESTAMP(),
            tamat_bayaran = CASE WHEN ? = 'DITOLAK' THEN DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR) ELSE tamat_bayaran END WHERE id = ?`,
        [keputusan === 'SAH' ? 'DISAHKAN' : 'DITOLAK', keputusan === 'TOLAK' ? sebab.trim() : null, reviewer, keputusan === 'SAH' ? 'DISAHKAN' : 'DITOLAK', p.id]);
    });
    const cancel = (acaraId, noKp) => transaction(async conn => {
        await conn.query('SELECT id FROM acara WHERE id = ? FOR UPDATE', [acaraId]);
        const [[p]] = await conn.query('SELECT * FROM penyertaan_acara WHERE acara_id = ? AND no_kp = ? FOR UPDATE', [acaraId, noKp]);
        if (!p) throw ralatAcara('Pendaftaran tidak dijumpai.', 404);
        semakKunciAhli(p);
        if (p.resit_file || p.status_bayaran === 'DISAHKAN') throw ralatAcara('Bayaran atau resit telah direkodkan. Hubungi urusetia untuk pembatalan.', 409);
        const [[bill]] = await conn.query('SELECT id FROM acara_bil_fpx WHERE penyertaan_id = ? LIMIT 1', [p.id]);
        if (bill) throw ralatAcara('Bil FPX telah dijana. Sila semak bayaran dan hubungi urusetia untuk pembatalan.', 409);
        await conn.query("UPDATE penyertaan_acara SET status_bayaran = 'BATAL' WHERE id = ?", [p.id]);
    });
    return { register, registerAdmin, details, createBill, syncBill, uploadReceipt, review, cancel, expireQr };
}
