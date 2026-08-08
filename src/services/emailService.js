const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

exports.sendAlertEmail = async (subject, htmlContent) => {
    try {
        const mailOptions = {
            from: `"Food Order System Alerts" <${process.env.EMAIL_USER}>`,
            to: process.env.ADMIN_EMAIL, // Can be configured in .env
            subject: subject,
            html: htmlContent
        };
        
        await transporter.sendMail(mailOptions);
        console.log(`[Email Alert] Sent: ${subject}`);
    } catch (error) {
        console.error('[Email Alert] Lỗi gửi email:', error.message);
    }
};
