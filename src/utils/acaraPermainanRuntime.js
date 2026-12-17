import db from '../config/db.js';
import { ensurePenyertaanSchema } from './acaraRuntime.js';
import { createPermainanSchema, createPermainanService } from './acaraPermainan.js';
export const ensurePermainanSchema = createPermainanSchema(db, ensurePenyertaanSchema);
export const permainan = createPermainanService({ db, ready: ensurePermainanSchema });
