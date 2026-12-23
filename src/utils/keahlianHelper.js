import db from '../config/db.js';
import { statusYuranSQL } from './yuranStatus.js';

// Status bulan semasa merangkumi yuran manual, FPX, Biro dan tetapan pentadbir.
export const semakStatusBerbayar = async (no_kp, jenis_potongan) => {
    const [[ahli]] = await db.query(`SELECT ${statusYuranSQL('u')} AS is_paid FROM users u WHERE u.no_kp = ? LIMIT 1`, [no_kp]);
    return Number(ahli?.is_paid) === 1;
};
