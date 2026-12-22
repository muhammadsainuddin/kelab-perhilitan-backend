import { senaraiPermainan, simpanPermainan, padamPermainan, sertaiPermainan, umurPesertaPermainan, keputusanPermainan, saizPesertaAcara, aktivitiPesertaAcara, butiranPesertaSaya, kunciPenyertaan } from '../controllers/acaraPermainanController.js';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { pendaftaranSaya, bilAcara, semakFpxAcara, callbackFpxAcara, hantarResitAcara, semakResitAcara, bacaResitAcara } from '../controllers/acaraPendaftaranController.js';
import { uploadAcaraReceipt } from '../middleware/acaraReceipt.js';
import {
    // Ahli
    senaraiAcaraAktif,
    sertaiAcara,
    batalSertai,
    // Admin
    ciptaAcara,
    senaraiSemuaAcara,
    kemaskiniAcara,
    senaraiPesertaAcara,
    padamAcara,
    padamPesertaAcara,
    kemaskiniPergerakanPeserta,
    kemaskiniBilanganOrang,
    analisisAcara,
    kemaskiniJersi,
    tambahPesertaAdmin,
    cariAhliUntukAcara
} from '../controllers/acaraController.js';
import { verifyToken, requireRole } from '../middleware/authMiddleware.js';
import { mampatGambar } from '../middleware/uploadMiddleware.js';
import { uploadAcara } from '../middleware/acaraUpload.js';

const router = express.Router();
router.post('/fpx/callback', express.urlencoded({ extended: false, limit: '20kb' }), callbackFpxAcara);

// Semua laluan memerlukan log masuk
router.use(verifyToken);

// ------------------------------------------
// LALUAN AHLI
// ------------------------------------------
router.get('/:acaraId/aktiviti', senaraiPermainan);
router.put('/:acaraId/pendaftaran/:pendaftaranId/peserta', butiranPesertaSaya);
router.put('/:acaraId/aktiviti/umur', umurPesertaPermainan);
router.put('/:acaraId/aktiviti/:id/penyertaan', sertaiPermainan);
router.get('/aktif', senaraiAcaraAktif);            // senarai acara aktif
router.post('/daftar', sertaiAcara);                // daftar acara
router.delete('/batal/:acara_id', batalSertai);     // batal pendaftaran

const paymentLimit = rateLimit({ windowMs: 60000, max: 12, standardHeaders: true, legacyHeaders: false });
router.get('/pendaftaran/:acaraId', pendaftaranSaya);
router.post('/pendaftaran/:id/fpx', paymentLimit, bilAcara);
router.post('/pendaftaran/:id/semak-fpx', paymentLimit, semakFpxAcara);
router.post('/pendaftaran/:id/resit', paymentLimit, uploadAcaraReceipt, hantarResitAcara);
router.get('/pendaftaran/:id/resit', bacaResitAcara);

// ------------------------------------------
// LALUAN ADMIN (Admin / Super Admin / Bendahari)
// ------------------------------------------
const adminOnly = requireRole(['Admin', 'Super Admin', 'Bendahari']);
router.get('/admin/:acaraId/aktiviti', adminOnly, senaraiPermainan);
const pengesahanAdmin = requireRole(['Admin', 'Super Admin']);
router.put('/admin/:acaraId/kunci-penyertaan', pengesahanAdmin, kunciPenyertaan);
router.put('/admin/:acaraId/pendaftaran/:pendaftaranId/kunci-penyertaan', pengesahanAdmin, kunciPenyertaan);
router.put('/admin/:acaraId/pendaftaran/:pendaftaranId/saiz', adminOnly, saizPesertaAcara);
router.put('/admin/:acaraId/pendaftaran/:pendaftaranId/aktiviti', adminOnly, aktivitiPesertaAcara);
router.post('/admin/:acaraId/aktiviti', adminOnly, simpanPermainan);
router.put('/admin/:acaraId/aktiviti/umur', adminOnly, umurPesertaPermainan);
router.put('/admin/:acaraId/aktiviti/:id/penyertaan', adminOnly, sertaiPermainan);
router.put('/admin/:acaraId/aktiviti/:id/keputusan', adminOnly, keputusanPermainan);
router.put('/admin/:acaraId/aktiviti/:id', adminOnly, simpanPermainan);
router.delete('/admin/:acaraId/aktiviti/:id', adminOnly, padamPermainan);
router.put('/admin/semak-resit/:id', adminOnly, semakResitAcara);

router.post('/admin/cipta',          adminOnly, uploadAcara, mampatGambar, ciptaAcara);
router.get('/admin/semua',           adminOnly, senaraiSemuaAcara);
router.put('/admin/kemaskini/:id',   adminOnly, uploadAcara, mampatGambar, kemaskiniAcara);
router.get('/admin/peserta/:id',     adminOnly, senaraiPesertaAcara);
router.delete('/admin/padam/:id',    adminOnly, padamAcara);
router.get('/admin/analisis/:id',    adminOnly, analisisAcara);
router.put('/admin/jersi',           adminOnly, kemaskiniJersi);
router.post('/admin/tambah-peserta',    adminOnly, tambahPesertaAdmin);
router.delete('/admin/padam-peserta/:id',      adminOnly, padamPesertaAcara);
router.put('/admin/pergerakan-peserta/:id',   adminOnly, kemaskiniPergerakanPeserta);
router.put('/admin/bilangan-orang/:id',        adminOnly, kemaskiniBilanganOrang);
router.get('/admin/cari-ahli',               adminOnly, cariAhliUntukAcara);

export default router;
