const express = require('express');
const router = express.Router();
const { verifyToken, verifyAdminOrManager } = require('../middlewares/authMiddleware');
const notificationController = require('../controllers/notificationController');

// ===============================================
// Khách hàng xem và đánh dấu đã đọc
// ===============================================
// Đổi thành '/' thay vì '/my-notifications' để khớp với FE
router.get('/', verifyToken, notificationController.getMyNotifications);

// Đổi thành '/read' để khớp với lệnh axiosClient.put('/notifications/read') ở Header.jsx
router.put('/read', verifyToken, notificationController.markAllAsRead);

// Giữ nguyên API đánh dấu 1 thông báo (dành cho update sau này)
router.put('/read/:id', verifyToken, notificationController.markAsRead);


// ===============================================
// Admin quản lý (Push thông báo hàng loạt)
// ===============================================
router.get('/admin/all', verifyAdminOrManager, notificationController.getAllNotifications);
router.post('/admin/send', verifyAdminOrManager, notificationController.sendNotification);

module.exports = router;