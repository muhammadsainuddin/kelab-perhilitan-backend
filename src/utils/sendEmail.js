import nodemailer from 'nodemailer';
import { readFileSync } from 'node:fs';
import dotenv from 'dotenv';
import { KELAB } from '../config/kelab.js';

dotenv.config();
const logo = readFileSync(new URL('./kelab.png', import.meta.url));

const resendKey = process.env.RESEND_API_KEY?.trim();
const pengirim = resendKey ? KELAB.emelPengirim : process.env.EMAIL_USER;
const transporter = nodemailer.createTransport(resendKey ? {
    host: 'smtp.resend.com',
    port: 465,
    secure: true,
    auth: { user: 'resend', pass: resendKey }
} : {
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

const sendEmail = async (options) => {
    const mailOptions = {
        from: `"${KELAB.namaPendek}" <${pengirim}>`,
        to: options.email,
        subject: options.subject,
        html: options.message,
        ...(options.message.includes('cid:logo@kelabperhilitan.my') && {
            attachments: [{ filename: 'kelab.png', content: logo, cid: 'logo@kelabperhilitan.my' }],
        }),
        ...(options.cc ? { cc: options.cc } : {}),
    };

    await transporter.sendMail(mailOptions);
};

export default sendEmail;
