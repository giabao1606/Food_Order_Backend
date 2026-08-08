const express = require('express');
const router = express.Router();
const membershipTierController = require('../controllers/membershipTierController');
const { verifyToken, isAdmin } = require('../middlewares/authMiddleware');

// GET /api/membership-tiers - Lấy danh sách cấu hình bậc thăng hạng (Ai cũng có thể xem để biết thông tin)
router.get('/', membershipTierController.getAllTiers);

// PUT /api/membership-tiers - Cập nhật danh sách cấu hình (Chỉ Admin)
router.put('/', verifyToken, isAdmin, membershipTierController.updateTiers);

// POST /api/membership-tiers - Thêm bậc hạng mới (Chỉ Admin)
router.post('/', verifyToken, isAdmin, membershipTierController.addTier);

// DELETE /api/membership-tiers/:tier - Xóa bậc hạng (Chỉ Admin)
router.delete('/:tier', verifyToken, isAdmin, membershipTierController.deleteTier);

module.exports = router;
