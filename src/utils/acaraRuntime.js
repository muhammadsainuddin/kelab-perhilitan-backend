import db from '../config/db.js';
import { createAcaraSchema } from './acaraConfig.js';
import { createPenyertaanSchema } from './acaraPenyertaan.js';
import { createAcaraRegistrationService } from './acaraRegistrationService.js';
import { semakStatusBerbayar } from './keahlianHelper.js';
import { janaBilFPX, transaksiBilAcara, tutupBilAcara } from './toyyibpay.js';
import { toyyibPayAktif } from './systemSettings.js';

export const ensurePenyertaanSchema = createPenyertaanSchema(db, createAcaraSchema(db));
export const registration = createAcaraRegistrationService({
    db, ready: ensurePenyertaanSchema, membershipPaid: semakStatusBerbayar, enabled: toyyibPayAktif,
    gateway: {
        create: ({ p, user, referenceNo }) => janaBilFPX({
            jenis: 'ACARA', user, referenceNo, amaun: p.jumlah_bayaran,
            keterangan: `Penyertaan Acara ${p.acara_id} Daftar ${p.id} ${p.bilangan_orang} peserta`,
            returnUrl: `${(process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '')}/#/dashboard/aktiviti?pendaftaran=${p.acara_id}`,
            callbackUrl: `${(process.env.BACKEND_URL || 'http://localhost:5002').replace(/\/$/, '')}/api/acara/fpx/callback`,
        }),
        transactions: transaksiBilAcara, inactivate: tutupBilAcara,
    },
});
