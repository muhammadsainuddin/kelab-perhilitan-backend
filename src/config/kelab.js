// ============================================================
// Maklumat Rasmi Pertubuhan — Kelab PERHILITAN
// Satu sumber kebenaran untuk emel, resit FPX & dokumen rasmi.
// Kemas kini di sini sahaja jika butiran berubah.
// ============================================================

export const KELAB = {
  nama: 'Kelab Sukan dan Kebajikan Jabatan Perlindungan Hidupan Liar dan Taman Negara (Kelab PERHILITAN)',
  namaPendek: 'Kelab PERHILITAN',
  noPertubuhan: 'PPM-006-14-27071985',
  alamat: 'Ibu Pejabat Jabatan Perlindungan Hidupan Liar dan Taman Negara (PERHILITAN), KM.10 Jalan Cheras, 56100 Cheras Kuala Lumpur.',
  emel: 'kelabperhilitan@gmail.com',
  emelPengirim: 'noreply@kelabperhilitan.my',
  emelSetiausaha: 'adha@wildlife.gov.my',
  emelPenolongSU: 'ainihayati@wildlife.gov.my',
};

// Kembalikan senarai CC untuk emel rasmi pentadbiran
export const ccPengurusan = () =>
  [KELAB.emelSetiausaha, KELAB.emelPenolongSU].filter(Boolean).join(',');
