export const messages = {
    ms: {
        emailExists: "E-mel ini telah didaftarkan.",
        registerSuccess: "Pendaftaran berjaya. Anda kini boleh log masuk.",
        serverError: "Ralat pelayan. Sila cuba sebentar lagi.",
        invalidCreds: "E-mel atau kata laluan tidak sah.",
        loginSuccess: "Log masuk berjaya.",
        noUser: "Tiada pengguna dengan e-mel ini.",
        resetEmailSent: "E-mel reset kata laluan telah dihantar.",
        emailFailed: "Gagal menghantar e-mel.",
        invalidToken: "Token tidak sah atau telah luput.",
        resetSuccess: "Kata laluan berjaya ditukar. Anda boleh log masuk sekarang.",
        
        // Kandungan E-mel
        emailSubject: "Kelab PERHILITAN — Tetapan Semula Kata Laluan",
        emailTitle: "Tetapkan semula kata laluan",
        emailBody1: "Kami menerima permintaan untuk menetapkan semula kata laluan akaun anda.",
        emailBody2: "Gunakan pautan ini sekali sahaja dalam masa 10 minit untuk mencipta kata laluan baharu.",
        emailBtn: "Tetapkan kata laluan baharu",
        emailFallback: "Jika butang tidak berfungsi, salin pautan ini ke pelayar anda.",
        emailNotice: "Keselamatan akaun",
        emailIgnore: "Jika anda tidak membuat permintaan ini, abaikan e-mel ini. Kata laluan anda tidak akan berubah."
    },
    en: {
        emailExists: "This email is already registered.",
        registerSuccess: "Registration successful. You can now log in.",
        serverError: "Server error. Please try again later.",
        invalidCreds: "Invalid email or password.",
        loginSuccess: "Login successful.",
        noUser: "No user found with this email.",
        resetEmailSent: "Password reset email has been sent.",
        emailFailed: "Failed to send email.",
        invalidToken: "Invalid or expired token.",
        resetSuccess: "Password reset successful. You can now log in.",
        
        // Email Content
        emailSubject: "Kelab PERHILITAN — Password Reset Request",
        emailTitle: "Reset your password",
        emailBody1: "We received a request to reset your account password.",
        emailBody2: "Use this link to create a new password. It expires in 10 minutes and can only be used once.",
        emailBtn: "Set a new password",
        emailFallback: "If the button doesn’t work, copy this link into your browser.",
        emailNotice: "Account security",
        emailIgnore: "If you didn’t request this, ignore this email. Your password will stay the same."
    }
};

/**
 * Fungsi untuk mendapatkan bahasa dari request header
 * @param {Object} req - Express request object
 * @returns {String} 'en' atau 'ms'
 */
export const getLang = (req) => {
    // Dapatkan header 'accept-language' (contoh: 'en-US,en;q=0.9', 'ms-MY')
    const langHeader = req.headers['accept-language'];
    
    // Jika ia bermula dengan 'en', kembalikan Inggeris. Jika tidak, lalai (default) kepada Melayu.
    if (langHeader && langHeader.toLowerCase().startsWith('en')) {
        return 'en';
    }
    return 'ms';
};
