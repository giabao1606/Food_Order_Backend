const express = require('express');
const router = express.Router();
const { verifyToken, verifyAdminOrManager } = require('../middlewares/authMiddleware');
const voucherController = require('../controllers/voucherController');

router.get('/active', voucherController.getActiveVouchers);
router.get('/my-vouchers', verifyToken, voucherController.getMyVouchers);
router.post('/claim', verifyToken, voucherController.claimVoucher);
router.post('/apply', verifyToken, voucherController.applyVoucher);

router.get('/admin/all', verifyToken, verifyAdminOrManager, voucherController.getAllVouchers);
router.get('/admin/campaign', verifyToken, verifyAdminOrManager, voucherController.getVoucherCampaign);
router.post('/admin/create', verifyToken, verifyAdminOrManager, voucherController.createVoucher);
router.put('/admin/update/:id', verifyToken, verifyAdminOrManager, voucherController.updateVoucher);
router.delete('/admin/delete/:id', verifyToken, verifyAdminOrManager, voucherController.deleteVoucher);
router.get('/admin/compensation', verifyToken, verifyAdminOrManager, voucherController.getCompensationVouchers);

module.exports = router;