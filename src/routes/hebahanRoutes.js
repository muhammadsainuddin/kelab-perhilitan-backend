import express from 'express';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import db from '../config/db.js';
import { KELAB } from '../config/kelab.js';
import { requireRole } from '../middleware/authMiddleware.js';
import { bacaKandungan, ciptaServisHebahan, emelHebahan, HebahanError, sediaJadual } from '../utils/hebahan.js';

const logo = readFileSync(new URL('../utils/kelab.png', import.meta.url), 'base64');
const key = process.env.RESEND_API_KEY?.trim();

async function deliver(job, emel, idempotencyKey) {
    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
            from: `${KELAB.namaPendek} <${KELAB.emelPengirim}>`,
            to: [emel],
            subject: (job.ujian ? '[Ujian] ' : '') + job.tajuk,
            html: emelHebahan(job),
            attachments: [{ filename: 'kelab.png', content: logo, content_id: 'logo@kelabperhilitan.my' }],
        }),
    });
    const data = await response.json();
    if (response.ok && data.id) return { type: 'sent', id: data.id };
    if (data.name === 'daily_quota_exceeded') return { type: 'daily' };
    if (data.name === 'monthly_quota_exceeded') return { type: 'monthly' };
    if (response.status === 429) return { type: 'rate' };
    if (response.ok || response.status >= 500 || [408,409].includes(response.status)) return { type: 'unknown' };
    if (response.status === 422 && /invalid .?to.? field|invalid recipient/i.test(data.message)) return { type: 'invalid' };
    return { type: 'config' };
}

const servis = ciptaServisHebahan({ pool: db, deliver, configured: Boolean(key) });
const router = express.Router();
router.use(requireRole(['Admin', 'Super Admin']));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/', async (req, res) => res.json(await servis.senarai()));
router.post('/pratonton', (req, res) => {
    const html = emelHebahan(bacaKandungan(req.body || {}));
    res.json({ html: html.replace('cid:logo@kelabperhilitan.my', 'data:image/png;base64,' + logo), permintaan: randomUUID() });
});
router.post('/', async (req, res) => res.status(201).json(await servis.cipta(req.body || {}, req.user.id)));
router.patch('/:id', async (req, res) => {
    await servis.ubah(Number(req.params.id), req.body?.status);
    res.json({ success: true });
});
router.use((err, req, res, next) => {
    if (err instanceof HebahanError) return res.status(err.status).json({ message: err.message });
    console.error('[Hebahan]', err.code || err.name);
    res.status(500).json({ message: 'Tidak dapat memproses hebahan. Semak sambungan pelayan.' });
});

export function mulaHebahan() {
    let ready = false;
    async function run() {
        let delay = 60000;
        try {
            if (!ready) { await sediaJadual(db); ready = true; }
            delay = await servis.langkah();
        } catch (err) { console.error('[Hebahan]', err.code || err.name); }
        setTimeout(run, delay).unref();
    }
    run();
}

export default router;
