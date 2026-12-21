import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import { renderEmail, resetEmail } from '../src/utils/emailTemplate.js';
import { messages } from '../src/utils/lang.js';

async function ujiPenghantaran(t, key) {
    const asal = process.env;
    process.env = {
        EMAIL_USER: 'admin@example.com',
        EMAIL_PASS: 'gmail-test',
        RESEND_API_KEY: key,
    };
    t.after(() => { process.env = asal; });
    t.mock.method(dotenv, 'config', () => ({}));
    const sendMail = t.mock.fn(async () => {});
    const transport = t.mock.method(nodemailer, 'createTransport', () => ({ sendMail }));
    const { default: sendEmail } = await import(`../src/utils/sendEmail.js?test=${key ? 'resend' : 'gmail'}`);
    await sendEmail({ email: 'ahli@example.com', cc: 'admin@example.com', subject: 'Ujian', message: renderEmail({ title: 'Salam' }) });
    return {
        smtp: transport.mock.calls[0].arguments[0],
        mail: sendMail.mock.calls[0].arguments[0],
    };
}

test('Resend menggunakan noreply dan mengekalkan penerima serta CC', async t => {
    const { smtp, mail } = await ujiPenghantaran(t, 're_test');
    assert.deepEqual(smtp, {
        host: 'smtp.resend.com', port: 465, secure: true,
        auth: { user: 'resend', pass: 're_test' },
    });
    assert.equal(mail.from, '"Kelab PERHILITAN" <noreply@kelabperhilitan.my>');
    assert.equal(mail.to, 'ahli@example.com');
    assert.equal(mail.cc, 'admin@example.com');
    assert.ok(mail.html.includes('cid:' + mail.attachments[0].cid));
    assert.ok(mail.attachments[0].content.length > 0);
});

test('templat memaparkan input sebagai teks termasuk aksara khas dan baris baharu', () => {
    const html = renderEmail({
        title: 'Tiket sokongan',
        details: [['Subjek', '<b>Yuran</b> & bantuan']],
        quote: ['Mesej', 'Salam\r\n<img src=x>'],
        note: ['Nota', '<a href="x">pautan</a>'],
    });
    assert.match(html, /&lt;b&gt;Yuran&lt;\/b&gt; &amp; bantuan/);
    assert.match(html, /Salam<br>&lt;img src=x&gt;/);
    assert.doesNotMatch(html, /<a href="x"|<img src=x>/);
    assert.throws(() => renderEmail({ title: 'Tiket', action: { label: 'Buka', url: 'javascript:alert(1)' } }));
});

for (const lang of ['ms', 'en']) {
    test('pautan butang dan pautan alternatif tetapan semula sepadan dalam ' + lang, () => {
        const msg = messages[lang];
        const html = resetEmail(lang, msg, 'A & B', 'test-token');
        assert.ok(html.includes('<html lang="' + lang + '">'));
        assert.ok(html.includes(msg.emailBtn));
        assert.ok(html.includes('A &amp; B'));
        assert.ok(html.includes(lang === 'ms' ? '10 minit' : '10 minutes'));
        const links = [...html.matchAll(/href="([^"]+\/#\/reset-password\/test-token)"/g)];
        assert.equal(links.length, 2);
        assert.equal(links[0][1], links[1][1]);
        assert.doesNotMatch(html, /undefined|<strong>10/);
    });
}

test('Gmail kekal sebagai pengirim apabila kunci Resend kosong', async t => {
    const { smtp, mail } = await ujiPenghantaran(t, '');
    assert.equal(smtp.service, 'gmail');
    assert.deepEqual(smtp.auth, { user: 'admin@example.com', pass: 'gmail-test' });
    assert.equal(mail.from, '"Kelab PERHILITAN" <admin@example.com>');
});
