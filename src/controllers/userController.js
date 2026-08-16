const db = require('../config/db');
const bcrypt = require('bcrypt');
const admin = require('../config/firebase-admin');

const getProfile = async (req, res) => {
    try {
        const userId = req.user.id; 
        const [users] = await db.query(
            `SELECT id, email, phone, is_phone_verified, full_name, role, reward_points,
                    total_spent, member_tier,
                    address, latitude, longitude, is_active, created_at 
              FROM users WHERE id = ?`, 
             [userId]
        );
        const [checkinLog] = await db.query(
            `SELECT id FROM user_points_log WHERE user_id = ? AND action = 'DAILY_CHECKIN' AND DATE(created_at) = CURDATE()`,
            [userId]
        );
        const hasCheckedInToday = checkinLog.length > 0;     
        if (users.length === 0) return res.status(404).json({ success: false, message: "Không tìm thấy thông tin tài khoản." });        
        res.status(200).json({ success: true, user: users[0], has_checked_in_today: hasCheckedInToday });
    } catch (error) {
        console.error("Lỗi lấy profile:", error);
        res.status(500).json({ success: false, message: "Lỗi hệ thống khi tải thông tin" });
    }
};

const updateProfile = async (req, res) => {
    try {
        const userId = req.user.id;
        const { full_name, phone, address, latitude, longitude } = req.body;

        let finalPhone = phone ? phone.trim() : null;
        let finalName = full_name ? full_name.trim() : null;
        let finalAddress = address ? address.trim() : null;
        
        if (finalPhone) {
            const phoneRegex = /^(0[3|5|7|8|9])+([0-9]{8})\b/;
            if (!phoneRegex.test(finalPhone)) {
                return res.status(400).json({ success: false, message: "Số điện thoại không đúng định dạng!" });
            }
        }

        await db.query(
            `UPDATE users 
             SET full_name = ?, phone = ?, address = ?, latitude = ?, longitude = ? 
             WHERE id = ?`, 
            [finalName, finalPhone, finalAddress, latitude || null, longitude || null, userId]
        );

        res.status(200).json({ success: true, message: "Cập nhật thông tin hồ sơ thành công!" });
    } catch (error) {
        console.error("Lỗi cập nhật profile:", error);
        res.status(500).json({ success: false, message: "Lỗi máy chủ khi lưu thông tin" });
    }
};

const getAllUsers = async (req, res) => {
    try {
        const [users] = await db.query(`
            SELECT u.id, u.email, u.full_name, u.phone, u.role, u.is_active, u.created_at, u.branch_id, b.name as branch_name 
            FROM users u 
            LEFT JOIN branches b ON u.branch_id = b.id 
            ORDER BY u.id DESC
        `);
        res.status(200).json(users);
    } catch (error) {
        res.status(500).json({ success: false, message: "Lỗi máy chủ" });
    }
};

const updateUserStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { is_active } = req.body;         
        
        if (req.user.id == id) return res.status(400).json({ success: false, message: 'Không thể tự khóa tài khoản của chính mình!' });

        if (!is_active) {
            const [activeOrders] = await db.query(
                `SELECT id FROM orders WHERE user_id = ? AND status IN ('PENDING', 'PREPARING', 'DELIVERING')`, [id]
            );
            if (activeOrders.length > 0) return res.status(400).json({ success: false, message: "Không thể khóa! Khách hàng này đang có đơn hàng chưa hoàn tất." });
        }

        await db.query('UPDATE users SET is_active = ? WHERE id = ?', [is_active, id]);
        res.status(200).json({ success: true, message: "Cập nhật trạng thái thành công!" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Lỗi máy chủ" });
    }
};

const updateUserRole = async (req, res) => {
    try {
        const { id } = req.params;
        const { role } = req.body; 
        
        if (req.user.id == id) return res.status(400).json({ success: false, message: 'Hệ thống không cho phép tự thay đổi quyền hạn!' });
        
        await db.query('UPDATE users SET role = ? WHERE id = ?', [role.toUpperCase(), id]);
        res.status(200).json({ success: true, message: "Cập nhật phân quyền thành công!" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Lỗi máy chủ" });
    }
};

const createStaff = async (req, res) => {
    try {
        const { email, password, full_name, role, branch_id } = req.body;
        const trimmedEmail = email.trim().toLowerCase();
        if (!email || !password || !full_name || !role) {
            return res.status(400).json({ success: false, message: "Vui lòng điền đầy đủ thông tin bắt buộc" });
        }
        const [existingUser] = await db.query('SELECT id FROM users WHERE email = ?', [trimmedEmail]);
        if (existingUser.length > 0) return res.status(400).json({ success: false, message: "Email này đã tồn tại trong hệ thống!" });
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);
        let finalBranchId = null;
        if ((role === 'STAFF' || role === 'MANAGER') && branch_id) {
            finalBranchId = branch_id;
        }
        await db.query(
            'INSERT INTO users (email, password_hash, full_name, role, branch_id, is_active, auth_provider) VALUES (?, ?, ?, ?, ?, 1, \'LOCAL\')', 
            [trimmedEmail, hashedPassword, full_name, role.toUpperCase(), finalBranchId]
        );

        res.status(201).json({ success: true, message: "Thêm nhân viên thành công!" });
    } catch (error) {
        console.error("Lỗi khi thêm Staff:", error);
        res.status(500).json({ success: false, message: "Lỗi máy chủ!" });
    }
};

// Hàm xác thực số điện thoại bảo mật thông qua Firebase ID Token từ Frontend
const verifyPhone = async (req, res) => {
    try {
        const userId = req.user.id; // Lấy từ middleware verifyToken
        const { firebaseToken } = req.body; // Hứng biến firebaseToken từ Frontend gửi lên

        if (!firebaseToken) {
            return res.status(400).json({ success: false, message: "Thiếu mã xác thực Firebase Token." });
        }

        // Thực hiện giải mã và kiểm tra tính hợp lệ của token qua Firebase Admin
        const decodedToken = await admin.auth().verifyIdToken(firebaseToken);
        let phoneNumber = decodedToken.phone_number;         
        if (phoneNumber && phoneNumber.startsWith('+84')) {
            phoneNumber = '0' + phoneNumber.slice(3);
        }

        if (!phoneNumber) {
            return res.status(400).json({ success: false, message: "Mã xác thực token không chứa số điện thoại." });
        }
        await db.query(
            'UPDATE users SET phone = ?, is_phone_verified = TRUE WHERE id = ?',
            [phoneNumber, userId]
        );

        res.status(200).json({ 
            success: true, 
            message: "Xác thực số điện thoại qua Firebase thành công!",
            phone: phoneNumber 
        });
    } catch (error) {
        console.error("Lỗi kiểm tra Firebase Token tại Backend:", error);
        // Trả về lỗi 401 nếu Token không hợp lệ, giả mạo hoặc hết hạn
        res.status(401).json({ success: false, message: "Mã xác thực Firebase không hợp lệ hoặc đã hết hạn." });
    }
};

const updateUserAdmin = async (req, res) => {
    try {
        const { id } = req.params;
        const { email, password, full_name, role, branch_id } = req.body;
        
        let finalBranchId = null;
        if ((role === 'STAFF' || role === 'MANAGER') && branch_id) {
            finalBranchId = branch_id;
        }

        if (password && password.trim() !== '') {
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(password, salt);
            await db.query(
                'UPDATE users SET full_name = ?, role = ?, branch_id = ?, password_hash = ? WHERE id = ?',
                [full_name, role.toUpperCase(), finalBranchId, hashedPassword, id]
            );
        } else {
            await db.query(
                'UPDATE users SET full_name = ?, role = ?, branch_id = ? WHERE id = ?',
                [full_name, role.toUpperCase(), finalBranchId, id]
            );
        }

        res.status(200).json({ success: true, message: "Cập nhật thông tin thành công!" });
    } catch (error) {
        console.error("Lỗi khi cập nhật user (Admin):", error);
        res.status(500).json({ success: false, message: "Lỗi máy chủ!" });
    }
};

const dailyCheckin = async (req, res) => {
    const userId = req.user.id;
        const pointPerCheckin = 10; // Số điểm thưởng cho mỗi lần check-in
        const connection = await db.getConnection();
        try{
            await connection.beginTransaction();
            const [checklog]= await connection.query(`
                SELECT id FROM user_points_log WHERE user_id = ? AND action = 'DAILY_CHECKIN' AND DATE(created_at) = CURDATE()`
                , [userId]);
            if(checklog.length > 0){
                await connection.rollback();
                return res.status(400).json({ success: false, message: "Bạn đã check-in hôm nay rồi!" });
            }
            await connection.query(`
                INSERT INTO user_points_log (user_id, action, points_earned, reference_type, reference_id, created_at) VALUES (?, 'DAILY_CHECKIN', ?, 'SYSTEM', ?, NOW())`
                , [userId, pointPerCheckin, userId]);
            await connection.query(`
                UPDATE users SET reward_points = reward_points + ? WHERE id = ?`,
                [pointPerCheckin, userId]);
            await connection.commit();
            res.status(200).json({ success: true, message: `Check-in thành công! Bạn nhận được ${pointPerCheckin} điểm thưởng.`,
             points_earned: pointPerCheckin });
        }
        catch(error){
            console.error("Lỗi khi checkin:", error);
            res.status(500).json({ success: false, message: "Lỗi máy chủ!" });
        } finally {
            connection.release();
        }
}

module.exports = { 
    getProfile, 
    updateProfile, 
    getAllUsers, 
    updateUserStatus, 
    updateUserRole, 
    createStaff, 
    verifyPhone,
    updateUserAdmin,
    dailyCheckin
};