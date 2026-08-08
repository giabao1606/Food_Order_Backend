const db = require('../config/db');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const admin = require('../config/firebase-admin');
const nodemailer = require('nodemailer');
const crypto = require('crypto');

// 1. API ĐĂNG KÝ 
const register = async (req, res) => {
    try {
        const { email, password, full_name, phone } = req.body;
        const trimmedEmail = email.trim().toLowerCase();
        
        // Đã khôi phục: Kiểm tra định dạng Email bằng Regex của em
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(trimmedEmail)) {
            return res.status(400).json({ success: false, message: "Địa chỉ email không hợp lệ!" });
        }
        
        const [existingUser] = await db.query('SELECT id FROM users WHERE email = ?', [trimmedEmail]);
        if (existingUser.length > 0) return res.status(400).json({ success: false, message: "Email đã được sử dụng!" });

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const [result] = await db.query(
            'INSERT INTO users (email, password_hash, full_name, phone, role, is_active, auth_provider) VALUES (?, ?, ?, ?, ?, TRUE, ?)', 
            [trimmedEmail, hashedPassword, full_name || null, phone || null, 'CUSTOMER', 'LOCAL']
        );
        const newUserId = result.insertId;
        const token = jwt.sign({ id: newUserId, role: 'CUSTOMER' }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.status(201).json({ success: true, message: "Đăng ký thành công!", token: token, user: { id: newUserId, email: trimmedEmail, role: 'CUSTOMER', full_name, phone } });
    } catch (error) {
        console.error("Lỗi đăng ký:", error);
        res.status(500).json({ success: false, message: "Lỗi máy chủ!" });
    }
};

// 2. API ĐĂNG NHẬP 
const login = async (req, res) => {
    try {
        const { email, password } = req.body;
        const [users] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
        if (users.length === 0) return res.status(400).json({ success: false, message: "Email hoặc mật khẩu sai!" });        
        const user = users[0];
        if (!user.is_active) return res.status(403).json({ success: false, message: "Tài khoản bị khóa!" });
        if (user.auth_provider === 'GOOGLE' && !user.password_hash) {
            return res.status(400).json({ success: false, message: "Vui lòng chọn Đăng nhập bằng Google!" });
        }
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) return res.status(400).json({ success: false, message: "Email hoặc mật khẩu sai!" });
        const token = jwt.sign({ id: user.id, role: user.role, branch_id: user.branch_id }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.status(200).json({ 
            success: true, 
            message: "Đăng nhập thành công!", 
            token, 
            user: { 
                id: user.id, 
                email: user.email, 
                role: user.role,
                branch_id: user.branch_id, 
                full_name: user.full_name
            } 
        });
    } catch (error) {
        console.error("Lỗi đăng nhập:", error);
        res.status(500).json({ success: false, message: "Lỗi máy chủ!" });
    }
};

// 3. API ĐĂNG NHẬP BẰNG GOOGLE
const googleLogin = async (req, res) => {
    try {
        const { firebaseToken } = req.body;
        if (!firebaseToken) return res.status(400).json({ success: false, message: "Thiếu token từ Google!" });

        const decodedToken = await admin.auth().verifyIdToken(firebaseToken);
        const { email, uid, name } = decodedToken;

        const [users] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
        let user;

        if (users.length === 0) {
            const [result] = await db.query(
                'INSERT INTO users (email, full_name, role, is_active, auth_provider, id_google) VALUES (?, ?, ?, TRUE, ?, ?)', 
                [email, name, 'CUSTOMER', 'GOOGLE', uid]
            );
            user = { id: result.insertId, email, role: 'CUSTOMER' };
        } else {
            user = users[0];
            
            // Đã khôi phục: Chặn quyền Quản trị (Admin/Manager/Staff) đăng nhập bằng Google của em
            if (user.role === 'ADMIN' || user.role === 'MANAGER' || user.role === 'STAFF') {
                return res.status(403).json({ 
                    success: false, 
                    message: "Tài khoản quản trị không được phép đăng nhập bằng Google. Vui lòng sử dụng mật khẩu!" 
                });
            }

            if (!user.is_active) return res.status(403).json({ success: false, message: "Tài khoản bị khóa!" });
            
            // Cập nhật lại auth_provider nếu trước đó tạo bằng Local
            if (user.auth_provider === 'LOCAL') {
                await db.query('UPDATE users SET auth_provider = ?, id_google = ? WHERE id = ?', ['GOOGLE', uid, user.id]);
            }
        }

        const token = jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.status(200).json({ success: true, message: "Đăng nhập Google thành công!", token, user: { id: user.id, email: user.email, role: user.role } });
    } catch (error) {
        console.error("Lỗi Google Login:", error);
        res.status(500).json({ success: false, message: "Xác thực Google thất bại!" });
    }
};

// 4. API TRẢ VỀ DỮ LIỆU USER HIỆN TẠI TỪ TOKEN
const getMe = async (req, res) => {
    res.status(200).json({ success: true, user: req.user });
};

const forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ success: false, message: 'Vui lòng nhập email!' });

        // 1. Kiểm tra email có tồn tại trong hệ thống không
        const [users] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
        if (users.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản với email này!' });
        }

        // 2. Tạo Token ngẫu nhiên
        const token = crypto.randomBytes(32).toString('hex');

        // 3. Lưu Token vào Database (Hạn sử dụng 15 phút)
        // Dùng ON DUPLICATE KEY UPDATE để ghi đè nếu user bấm gửi lại nhiều lần
        await db.query(`
            INSERT INTO password_resets (email, token, expires_at) 
            VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 15 MINUTE))
            ON DUPLICATE KEY UPDATE token = ?, expires_at = DATE_ADD(NOW(), INTERVAL 15 MINUTE)
        `, [email, token, token]);

        // 4. Cấu hình gửi Email
        const transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS
            }
        });

        // Link reset trỏ về giao diện React của bạn
        const resetUrl = `${process.env.CLIENT_URL}/reset-password?token=${token}&email=${encodeURIComponent(email)}`;

        const mailOptions = {
            from: `"Hệ thống đặt đồ ăn" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: 'Yêu cầu đặt lại mật khẩu',
            html: `
                <div style="font-family: Arial, sans-serif; padding: 20px;">
                    <h2>Xin chào,</h2>
                    <p>Bạn vừa yêu cầu đặt lại mật khẩu. Vui lòng bấm vào nút bên dưới để thiết lập mật khẩu mới.</p>
                    <a href="${resetUrl}" style="background: #006a6a; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">
                        ĐẶT LẠI MẬT KHẨU
                    </a>
                    <p style="color: red; margin-top: 15px;">* Lưu ý: Đường dẫn này chỉ có hiệu lực trong vòng 15 phút.</p>
                    <p>Nếu bạn không yêu cầu đổi mật khẩu, vui lòng bỏ qua email này.</p>
                </div>
            `
        };

        await transporter.sendMail(mailOptions);

        res.status(200).json({ success: true, message: 'Hướng dẫn khôi phục mật khẩu đã được gửi vào email của bạn!' });

    } catch (error) {
        console.error("Lỗi forgotPassword:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi gửi email.' });
    }
};

// ĐẶT LẠI MẬT KHẨU MỚI
const resetPassword = async (req, res) => {
    try {
        const { email, token, newPassword } = req.body;

        if (!email || !token || !newPassword) {
            return res.status(400).json({ success: false, message: 'Dữ liệu không hợp lệ!' });
        }

        // 1. Kiểm tra Token có hợp lệ và còn hạn không
        const [resetRecord] = await db.query(
            'SELECT * FROM password_resets WHERE email = ? AND token = ? AND expires_at > NOW()',
            [email, token]
        );

        if (resetRecord.length === 0) {
            return res.status(400).json({ success: false, message: 'Đường dẫn khôi phục đã hết hạn hoặc không hợp lệ!' });
        }

        // 2. Hash mật khẩu mới
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(newPassword, salt);

        // 3. Cập nhật mật khẩu vào bảng users
        await db.query('UPDATE users SET password_hash = ? WHERE email = ?', [hashedPassword, email]);
        // 4. Xóa token đã sử dụng
        await db.query('DELETE FROM password_resets WHERE email = ?', [email]);

        res.status(200).json({ success: true, message: 'Đặt lại mật khẩu thành công! Vui lòng đăng nhập lại.' });

    } catch (error) {
        console.error("Lỗi resetPassword:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi đặt lại mật khẩu.' });
    }
};

module.exports = { register, login, googleLogin, getMe, forgotPassword, resetPassword };