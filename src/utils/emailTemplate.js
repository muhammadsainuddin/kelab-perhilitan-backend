import { KELAB } from '../config/kelab.js';

const font = "'Segoe UI Variable Text','Segoe UI',Arial,sans-serif";
const wrap = 'overflow-wrap:anywhere;word-break:break-word;';
const layout = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const lines = value => escape(value).replace(/\r\n?|\n/g, '<br>');

export function appUrl(path) {
    const base = (process.env.FRONTEND_URL || 'https://kelabperhilitan.my').replace(/\/+$/, '');
    return base + '/#/' + path;
}

// Warna asas kekal jika klien tidak menyokong gradien.
const ribbon = [
    'radial-gradient(ellipse 37% 134% at 108% 152%,#1245b7 34%,#0975e8 63%,#42caff 75%,#b0f3ff 76%,transparent 76.6%)',
    'radial-gradient(ellipse 36% 171% at 112% 119%,#1628a8 51%,#3561eb 69%,#82caff 83%,#d8faff 84%,transparent 84.6%)',
    'radial-gradient(ellipse 36% 160% at 102% 145%,#2239be 46%,#0c83ee 64%,#68d1ff 78%,#c8f4ff 79%,transparent 79.6%)',
    'radial-gradient(ellipse 38% 166% at 110% 149%,#455be2 64%,#91aaff 87%,#d9e6ff 95%,transparent 96%)',
    'linear-gradient(115deg,#f3f9ff 3%,#dcedff 55%,#bad7ff 82%,#ddd6ff)',
].join(',');

export function resetEmail(lang, msg, name, token) {
    const greeting = lang === 'en' ? `Hello ${name || 'there'},` : `Salam ${name || 'Ahli Kelab'},`;
    return renderEmail({
        lang, title: msg.emailTitle, preview: msg.emailBody2, greeting,
        intro: msg.emailBody1, body: msg.emailBody2,
        action: { label: msg.emailBtn, url: appUrl('reset-password/' + token), fallback: msg.emailFallback },
        note: [msg.emailNotice, msg.emailIgnore],
    });
}

function detailsTable(rows) {
    if (!rows.length) return '';
    return `<table width="100%" cellspacing="0" cellpadding="0" border="0" style="table-layout:fixed;border:1px solid #dfe5ec;border-radius:8px;background-color:#f9fafc;">
      ${rows.map(([key, value], i) => {
        const cell = `padding:11px 14px;vertical-align:top;text-align:left;font:14px/21px ${font};${i ? 'border-top:1px solid #e4e9ef;' : ''}`;
        return `<tr><th scope="row" class="key" width="34%" style="${cell}color:#526173;">${escape(key)}</th>
          <td class="value" style="${cell}${wrap}font-weight:600;color:#182739;">${lines(value || '—')}</td></tr>`;
      }).join('')}
    </table>`;
}

function button({ label, url, fallback }) {
    if (!/^https?:\/\//i.test(url)) throw new Error('Pautan e-mel tidak sah.');
    const href = escape(url);
    return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" class="button">
      <tr><td bgcolor="#0067c0" align="center" style="border:1px solid #0059a7;border-radius:5px;box-shadow:0 2px 3px #d9e5f0;mso-padding-alt:11px 22px;">
        <a href="${href}" style="display:block;padding:11px 22px;color:#ffffff;font:600 15px/21px ${font};text-decoration:none;">${escape(label)}</a>
      </td></tr></table>
      ${fallback ? `<div style="margin-top:18px;font-size:13px;line-height:19px;color:#536377;">${escape(fallback)}<br>
        <a href="${href}" style="color:#005da9;word-break:break-all;">${href}</a></div>` : ''}`;
}

function noteBox([label, text]) {
    return `<table ${layout} style="table-layout:fixed;background-color:#edf5ff;border-radius:7px;">
      <tr><td width="36" align="right" valign="top" style="padding-top:15px;">
        <span aria-hidden="true" style="display:inline-block;background-color:#0067c0;color:white;border-radius:50%;width:18px;text-align:center;font:bold 14px/18px Georgia,serif;">i</span>
      </td><td style="padding:13px 16px 14px 12px;font:14px/21px ${font};color:#304860;${wrap}">
        <strong style="color:#153657;font-weight:600;">${escape(label)}</strong><br>${lines(text)}
      </td></tr></table>`;
}

// Semua nilai kandungan ialah teks biasa. Hanya fungsi di sini membina HTML.
export function renderEmail({
    title, preview, greeting, intro, amount, details = [], quote, body, action, note,
    lang = 'ms', fragment = false,
}) {
    const sections = [
        greeting && `<strong style="font-weight:600;color:#142b44;">${escape(greeting)}</strong>`,
        intro && lines(intro),
        amount && `<div style="font-size:13px;line-height:21px;color:#536377;">Jumlah dibayar</div>
          <strong style="font-size:30px;line-height:38px;font-weight:600;color:#0c6949;">RM ${escape(amount)}</strong>`,
        detailsTable(details),
        quote && `<div style="border-left:3px solid #137bd4;padding-left:16px;"><strong style="color:#005da9;font-size:14px;">${escape(quote[0])}</strong><br>${lines(quote[1])}</div>`,
        body && lines(body),
        action && button(action),
        note && noteBox(note),
    ].filter(Boolean);
    const card = `<table ${layout} style="max-width:600px;table-layout:fixed;border:1px solid #d6e0ec;border-radius:12px;background-color:#ffffff;box-shadow:0 6px 22px rgba(31,69,112,.09);">
      <tr><td class="pad" bgcolor="#e6f1ff" style="padding:26px 32px 28px;border-radius:11px 11px 0 0;background-color:#e6f1ff;background-image:${ribbon};">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          ${fragment ? '' : `<td style="padding-right:10px;"><img src="cid:logo@kelabperhilitan.my" alt="" width="32" height="32" style="display:block;border:0;border-radius:7px;"></td>`}
          <td style="font:600 15px/22px ${font};color:#183957;">${escape(KELAB.namaPendek)}</td>
        </tr></table>
        <h1 style="margin:20px 0 0;width:76%;color:#0b2544;font:600 28px/34px ${font};letter-spacing:-.5px;">${escape(title)}</h1>
      </td></tr>
      <tr><td class="pad" style="padding:26px 32px 30px;">
        <table ${layout} style="table-layout:fixed;">
          ${sections.map((section, i) => `<tr><td style="padding-top:${i ? 18 : 0}px;font:15px/24px ${font};color:#26374a;${wrap}">${section}</td></tr>`).join('')}
        </table>
      </td></tr>
      <tr><td class="pad" bgcolor="#f7f9fc" style="padding:20px 32px;border-top:1px solid #e3e8ef;border-radius:0 0 11px 11px;font:12px/18px ${font};color:#526377;${wrap}">
        <strong style="font-weight:600;color:#31465e;">${escape(KELAB.nama)}</strong><br>
        ${lang === 'en' ? 'Registration no.' : 'No. pendaftaran'} ${escape(KELAB.noPertubuhan)}
        <div style="margin-top:8px;">${escape(KELAB.alamat)}</div>
        <a href="mailto:${escape(KELAB.emel)}" style="color:#005da9;">${escape(KELAB.emel)}</a>
      </td></tr>
    </table>`;

    // ToyyibPay memasukkan resit ke dalam dokumennya sendiri.
    if (fragment) return card;
    return `<!doctype html>
<html lang="${escape(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>
  @media only screen and (max-width:520px) {
    .outer {padding:12px 8px!important}
    .pad {padding:20px!important}
    h1 {font-size:23px!important;line-height:29px!important;width:77%!important}
    .key,.value {display:block!important;width:auto!important}
    .key {padding:10px 12px 0!important;font-size:13px!important}
    .value {padding:2px 12px 10px!important;border:0!important}
    .button {width:100%!important}
  }
</style></head>
<body style="margin:0;padding:0;background-color:#edf3fa;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escape(preview || title)}</div>
  <table ${layout} bgcolor="#edf3fa"><tr><td align="center" class="outer" style="padding:32px 16px;">
    <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
    ${card}
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body></html>`;
}
