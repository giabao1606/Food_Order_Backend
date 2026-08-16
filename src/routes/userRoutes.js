const express = require('express');
const router = express.Router();
const { verifyToken, verifyAdminOrManager, verifyAdminOnly, verifyStaffOnly, verifyStaffOrManager } = require('../middlewares/authMiddleware');
const userController = require('../controllers/userController');

// Cá nhân tự quản lý hồ sơ
router.get('/profile', verifyToken, userController.getProfile);
router.put('/profile', verifyToken, userController.updateProfile);
router.post('/verify-phone', verifyToken, userController.verifyPhone);
router.post('/daily-checkin', verifyToken, userController.dailyCheckin);
// Admin / Manager theo dõi và khóa tài khoản khách hàng gian lận
router.get('/admin/all', verifyAdminOrManager, userController.getAllUsers);
router.put('/admin/status/:id', verifyAdminOrManager, userController.updateUserStatus);
router.post('/admin/create-staff', verifyAdminOrManager, userController.createStaff);
router.put('/admin/:id', verifyAdminOrManager, userController.updateUserAdmin);
// Chỉ ADMIN cấp cao mới được phân quyền nội bộ (RBAC)
router.put('/admin/role/:id', verifyAdminOnly, userController.updateUserRole); 

module.exports = router;