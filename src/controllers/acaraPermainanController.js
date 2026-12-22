import { permainan } from '../utils/acaraPermainanRuntime.js';
import { acaraHandler } from './acaraPendaftaranController.js';
// Laluan admin disekat oleh adminOnly; laluan ahli sentiasa menggunakan identiti sesi.
const admin = req => req.path.startsWith('/admin/');
const id = value => {
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw Object.assign(new Error('ID tidak sah.'), { status: 400 });
    return Number(value);
};
export const senaraiPermainan = acaraHandler(async (req, res) => res.json({ success: true, data: await permainan.list(id(req.params.acaraId), req.user.no_kp, admin(req)) }));
export const simpanPermainan = acaraHandler(async (req, res) => res.json({ success: true, data: await permainan.save(id(req.params.acaraId), req.params.id ? id(req.params.id) : null, req.body || {}) }));
export const padamPermainan = acaraHandler(async (req, res) => { await permainan.remove(id(req.params.acaraId), id(req.params.id)); res.json({ success: true }); });
export const sertaiPermainan = acaraHandler(async (req, res) => { await permainan.enroll(id(req.params.acaraId), id(req.params.id), req.user.no_kp, req.body || {}, admin(req)); res.json({ success: true }); });
export const umurPesertaPermainan = acaraHandler(async (req, res) => { await permainan.ages(id(req.params.acaraId), req.user.no_kp, req.body || {}, admin(req)); res.json({ success: true }); });
export const kunciPenyertaan = acaraHandler(async (req, res) => {
    const { acaraId, pendaftaranId } = req.params;
    await permainan.setLock(id(acaraId), pendaftaranId === undefined ? null : id(pendaftaranId), req.body?.kunci);
    res.json({ success:true });
});
export const butiranPesertaSaya = acaraHandler(async (req, res) => {
    await permainan.updateMyParticipant(id(req.params.acaraId), id(req.params.pendaftaranId), req.user.no_kp, req.body || {});
    res.json({ success: true });
});
export const aktivitiPesertaAcara = acaraHandler(async (req, res) => {
    await permainan.updateParticipant(id(req.params.acaraId), id(req.params.pendaftaranId), req.body || {});
    res.json({ success: true });
});
export const saizPesertaAcara = acaraHandler(async (req, res) => {
    await permainan.updateSize(id(req.params.acaraId), id(req.params.pendaftaranId), req.body || {});
    res.json({ success: true });
});
export const keputusanPermainan = acaraHandler(async (req, res) => { await permainan.result(id(req.params.acaraId), id(req.params.id), req.body || {}); res.json({ success: true }); });
