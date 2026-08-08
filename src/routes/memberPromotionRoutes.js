const express = require('express');
const router = express.Router();
const promotionController = require('../controllers/memberPromotionController');
const { verifyToken, verifyAdminOrManager } = require('../middlewares/authMiddleware');

router.get('/my-promotions', verifyToken, promotionController.getActivePromotionsForUser);

router.get('/', verifyToken, verifyAdminOrManager, promotionController.getAllPromotions);
router.post('/', verifyToken, verifyAdminOrManager, promotionController.createPromotion);
router.put('/:id', verifyToken, verifyAdminOrManager, promotionController.updatePromotion);
router.delete('/:id', verifyToken, verifyAdminOrManager, promotionController.deletePromotion);
router.put('/:id/status', verifyToken, verifyAdminOrManager, promotionController.toggleStatus);

module.exports = router;