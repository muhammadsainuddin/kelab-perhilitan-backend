-- MariaDB, untuk pangkalan data yang sudah mempunyai keempat-empat jadual acara.
-- Untuk MySQL atau jika jadual aktiviti belum wujud, jalankan node scripts/migrate-acara.js.

-- Acara dan pendaftaran sedia ada kekal terbuka sehingga dikunci oleh admin.
ALTER TABLE acara
    ADD COLUMN IF NOT EXISTS kunci_penyertaan TINYINT(1) NOT NULL DEFAULT 0;

ALTER TABLE penyertaan_acara
    ADD COLUMN IF NOT EXISTS kunci_penyertaan TINYINT(1) NOT NULL DEFAULT 0;

-- NULL mengekalkan pilihan lalai aktiviti dan tiada pilihan bagi peserta lama.
ALTER TABLE acara_aktiviti
    ADD COLUMN IF NOT EXISTS sub_sukaneka TEXT NULL;

ALTER TABLE acara_aktiviti_peserta
    ADD COLUMN IF NOT EXISTS sub_sukaneka TEXT NULL;
