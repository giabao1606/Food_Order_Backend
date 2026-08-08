const db = require('../config/db');

// 1. Lấy danh sách thông báo của user
const getMyNotifications = async (req, res) => {
    try {
        const userId = req.user.id;
        const [notifications] = await db.query(
            'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
            [userId]
        );
        res.status(200).json({ success: true, data: notifications });
    } catch (error) {
        console.error("Lỗi lấy thông báo:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// 2. Đánh dấu tất cả thông báo là đã đọc
const markAllAsRead = async (req, res) => {
    try {
        const userId = req.user.id;
        await db.query('UPDATE notifications SET is_read = TRUE WHERE user_id = ?', [userId]);
        res.status(200).json({ success: true, message: 'Đã đánh dấu đọc' });
    } catch (error) {
        console.error("Lỗi đánh dấu đã đọc:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// 3. Đánh dấu 1 thông báo cụ thể là đã đọc (HÀM BỔ SUNG)
const markAsRead = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        await db.query('UPDATE notifications SET is_read = TRUE WHERE id = ? AND user_id = ?', [id, userId]);
        res.status(200).json({ success: true, message: 'Đã cập nhật' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// 4. Admin lấy toàn bộ thông báo trên hệ thống (HÀM BỔ SUNG)
const getAllNotifications = async (req, res) => {
    try {
        const [notifications] = await db.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100');
        res.status(200).json({ success: true, data: notifications });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// 5. Admin gửi thông báo chủ động (HÀM BỔ SUNG)
const sendNotification = async (req, res) => {
    try {
        const { user_id, title, message, type } = req.body;
        
        if (!user_id || !title || !message) {
             return res.status(400).json({ success: false, message: 'Thiếu thông tin gửi thông báo' });
        }

        const [result] = await db.query(
            'INSERT INTO notifications (user_id, title, message, type, is_read, created_at) VALUES (?, ?, ?, ?, FALSE, NOW())',
            [user_id, title, message, type || 'SYSTEM']
        );

        // Bắn Socket thẳng cho user đó để hiện popup ngay lập tức
        const io = req.app.get('io');
        if (io) {
            io.to(`user_${user_id}`).emit('new_notification', {
                id: result.insertId, title, message, is_read: false, created_at: new Date()
            });
        }

        res.status(200).json({ success: true, message: 'Gửi thông báo thành công' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// Xuất (Export) đầy đủ tất cả các hàm
module.exports = { 
    getMyNotifications, 
    markAllAsRead, 
    markAsRead, 
    getAllNotifications, 
    sendNotification 
};