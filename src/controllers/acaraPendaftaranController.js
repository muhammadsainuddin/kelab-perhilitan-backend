import db from '../config/db.js';
import path from 'node:path';
import { registration, ensurePenyertaanSchema } from '../utils/acaraRuntime.js';
import { acaraReceiptDir } from '../middleware/acaraReceipt.js';

export const acaraHandler = callback => async (req, res) => {
    try { await callback(req, res); }
    catch (e) {
        if (!e.status) console.error('[ACARA]', e.message);
        res.status(e.status || 500).json({ success: false, message: e.status ? e.message : 'Permintaan acara gagal. Sila cuba semula.' });
    }
};
export const daftarPeserta = acaraHandler(async (req, res) => {
    const data = await registration.register(req.user.no_kp, req.body || {});
    res.status(201).json({ success: true, data, message: data.status_bayaran === 'PERCUMA' ? 'Pendaftaran disahkan.' : 'Pendaftaran disimpan. Sila lengkapkan bayaran.' });
});
export const daftarPesertaAdmin = acaraHandler(async (req, res) => {
    const data = await registration.registerAdmin(req.user, req.body || {});
    res.status(201).json({ success: true, data, message: data.status_bayaran === 'PERCUMA' ? 'Peserta dan keluarga berjaya didaftarkan oleh urusetia.' : 'Peserta dan keluarga telah didaftarkan. Bayaran acara masih perlu dilengkapkan.' });
});
export const pendaftaranSaya = acaraHandler(async (req, res) => {
    res.json({ success: true, data: await registration.details(req.params.acaraId, req.user.no_kp) });
});
export const bilAcara = acaraHandler(async (req, res) => {
    res.json({ success: true, ...await registration.createBill(req.params.id, req.user.no_kp) });
});
export const semakFpxAcara = acaraHandler(async (req, res) => {
    await ensurePenyertaanSchema();
    const [[bill]] = await db.query(`SELECT b.billcode FROM acara_bil_fpx b JOIN penyertaan_acara p ON p.id = b.penyertaan_id
        WHERE b.penyertaan_id = ? AND p.no_kp = ? ORDER BY b.id DESC LIMIT 1`, [req.params.id, req.user.no_kp]);
    if (!bill) return res.status(404).json({ success: false, message: 'Bil FPX tidak dijumpai.' });
    res.json({ success: true, status: await registration.syncBill(bill.billcode) });
});
export const callbackFpxAcara = acaraHandler(async (req, res) => {
    const code = req.body?.billcode;
    if (typeof code !== 'string' || !/^[a-zA-Z0-9]{1,100}$/.test(code)) return res.status(400).send('Invalid billcode');
    await registration.syncBill(code);
    res.send('OK');
});
export const hantarResitAcara = acaraHandler(async (req, res) => {
    await registration.uploadReceipt(req.params.id, req.user.no_kp, req.file, req.body);
    res.json({ success: true, message: 'Resit dihantar untuk semakan urusetia.' });
});
export const semakResitAcara = acaraHandler(async (req, res) => {
    await registration.review(req.params.id, req.user.no_kp, req.body.keputusan, req.body.sebab);
    res.json({ success: true, message: 'Keputusan semakan resit disimpan.' });
});
export const batalPendaftaran = acaraHandler(async (req, res) => {
    await registration.cancel(req.params.acara_id, req.user.no_kp);
    res.json({ success: true, message: 'Pendaftaran dibatalkan.' });
});
export const bacaResitAcara = acaraHandler(async (req, res) => {
    await ensurePenyertaanSchema();
    const [[p]] = await db.query('SELECT no_kp, resit_file, resit_mime FROM penyertaan_acara WHERE id = ?', [req.params.id]);
    if (!p || !p.resit_file || (p.no_kp !== req.user.no_kp && !['Admin','Super Admin','Bendahari'].includes(req.user.role))) return res.status(404).json({ success: false, message: 'Resit tidak dijumpai.' });
    res.setHeader('Content-Type', p.resit_mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(acaraReceiptDir, path.basename(p.resit_file)));
});
