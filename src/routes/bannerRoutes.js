const express = require('express');
const router = express.Router();
const { verifyToken, verifyAdminOrManager } = require('../middlewares/authMiddleware');
const bannerController = require('../controllers/bannerController');

// 1. PUBLIC API (Khách hàng xem ở Trang chủ)
router.get('/active', bannerController.getActiveBanners); 

// 2. USER API (Khách hàng đăng nhập mới được dùng)
router.post('/interact/:id', verifyToken, bannerController.interactBanner);


// 3. ADMIN / MANAGER API (Quản trị viên)
router.get('/', verifyAdminOrManager, bannerController.getAllBanners);
router.get('/:id', verifyAdminOrManager, bannerController.getBannerById);
router.post('/create', verifyAdminOrManager, bannerController.createBanner);
router.put('/update/:id', verifyAdminOrManager, bannerController.updateBanner);
router.patch('/toggle-status/:id', verifyAdminOrManager, bannerController.toggleStatus);
router.delete('/delete/:id', verifyAdminOrManager, bannerController.deleteBanner);

module.exports = router;