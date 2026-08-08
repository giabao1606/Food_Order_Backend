const jwt = require('jsonwebtoken');
const db = require('../config/db');

const verifyToken = async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    
    if (!token) return res.status(401).json({ success: false, message: "Thiếu mã xác thực!" });
    
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        
        // SỬA LỖI NGHIÊM TRỌNG: Phải SELECT thêm branch_id để phân quyền chi nhánh
        const [users] = await db.query('SELECT id, email, role, is_active, branch_id FROM users WHERE id = ?', [decoded.id]);
        
        if (users.length === 0) {
            return res.status(404).json({ success: false, message: "Tài khoản không tồn tại." });
        }        
        if (!users[0].is_active) {
            return res.status(403).json({ success: false, message: "Tài khoản này đã bị khóa." });
        }
        
        // Gán data real-time từ DB vào req.user (Lúc này đã có đủ id, role và branch_id)
        req.user = users[0]; 
        next();
    } catch (error) {
        return res.status(403).json({ success: false, message: "Mã xác thực không hợp lệ hoặc đã hết hạn!" });
    }
};

const verifyAdminOrManager = (req, res, next) => {
    if (req.user) {
        if (req.user.role === 'ADMIN' || req.user.role === 'MANAGER' || req.user.role === 'STAFF') {
            return next();
        }
        return res.status(403).json({ success: false, message: 'Từ chối truy cập! Tính năng dành cho bộ phận vận hành.' });
    }
    verifyToken(req, res, () => {
        if (req.user && (req.user.role === 'ADMIN' || req.user.role === 'MANAGER' || req.user.role === 'STAFF')) {
            next();
        } else {
            return res.status(403).json({ success: false, message: 'Từ chối truy cập! Tính năng dành cho bộ phận vận hành.' });
        }
    });
};

// Chỉ ADMIN và MANAGER (không bao gồm STAFF) — dùng cho các thao tác nhạy cảm
const verifyAdminOrManagerOnly = (req, res, next) => {
    if (req.user) {
        if (req.user.role === 'ADMIN' || req.user.role === 'MANAGER') {
            return next();
        }
        return res.status(403).json({ success: false, message: 'Từ chối truy cập! Chức năng này chỉ dành cho Quản lý và Admin.' });
    }
    verifyToken(req, res, () => {
        if (req.user && (req.user.role === 'ADMIN' || req.user.role === 'MANAGER')) {
            next();
        } else {
            return res.status(403).json({ success: false, message: 'Từ chối truy cập! Chức năng này chỉ dành cho Quản lý và Admin.' });
        }
    });
};

const verifyAdminOnly = (req, res, next) => {
    if (req.user) {
        if (req.user.role === 'ADMIN') return next();
        return res.status(403).json({ success: false, message: 'Từ chối truy cập! Tính năng dành riêng cho Admin.' });
    }

    verifyToken(req, res, () => {
        if (req.user && req.user.role === 'ADMIN') {
            next();
        } else {
            return res.status(403).json({ success: false, message: 'Từ chối truy cập! Tính năng dành riêng cho Admin.' });
        }
    });
};

const verifyManagerOnly = (req, res, next) => {
    if (req.user) {
        if (req.user.role === 'MANAGER') {
            if (!req.user.branch_id) {
                return res.status(403).json({ success: false, message: 'Lỗi: Quản lý này chưa được phân bổ vào chi nhánh cụ thể.' });
            }
            return next();
        }
        return res.status(403).json({ success: false, message: 'Từ chối truy cập! Chức năng này chỉ dành cho Quản lý chi nhánh.' });
    }
    verifyToken(req, res, () => {
        if (req.user && req.user.role === 'MANAGER') {
            if (!req.user.branch_id) {
                return res.status(403).json({ success: false, message: 'Lỗi: Quản lý này chưa được phân bổ vào chi nhánh cụ thể.' });
            }
            next();
        } else {
            return res.status(403).json({ success: false, message: 'Từ chối truy cập! Chức năng này chỉ dành cho Quản lý chi nhánh.' });
        }
    });
};

const isAdmin = verifyAdminOnly;
const isBranchManagerOrStaff = verifyAdminOrManager;

// Optional auth: sets req.user if token present and valid, but doesn't block if missing
const optionalVerifyToken = async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return next(); // no token — proceed as guest
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const [users] = await db.query('SELECT id, email, role, is_active, branch_id, member_tier FROM users WHERE id = ?', [decoded.id]);
        if (users.length > 0 && users[0].is_active) {
            req.user = users[0];
        }
    } catch (_) { /* invalid token — treat as guest */ }
    next();
};

module.exports = { 
    verifyToken, 
    verifyAdminOrManager, 
    verifyAdminOrManagerOnly,
    verifyAdminOnly,
    verifyManagerOnly, 
    isAdmin,
    isBranchManagerOrStaff,
    optionalVerifyToken
};