const express = require('express');
const router = express.Router();
const { verifyToken, verifyAdminOrManager, verifyAdminOrManagerOnly } = require('../middlewares/authMiddleware');
const orderController = require('../controllers/orderController');

// ---------------- PUBLIC API (Không cần token vì VNPAY tự động gọi về) ----------------
router.get('/vnpay_return', orderController.vnpayReturn);
router.get('/branch/current', verifyToken, orderController.getOrdersForCurrentBranch);
// ---------------- PHÂN HỆ KHÁCH HÀNG (Yêu cầu đăng nhập) ----------------
router.post('/create', verifyToken, orderController.createOrder);
router.post('/:id/retry-payment', verifyToken, orderController.retryPayment);
router.get('/my-orders', verifyToken, orderController.getMyOrders);
router.get('/:id', verifyToken, orderController.getOrderDetails);
router.post('/:id/cancel', verifyToken, orderController.cancelOrder);
router.post('/:id/reviews', verifyToken, orderController.submitReview);

// ---------------- PHÂN HỆ VẬN HÀNH (Yêu cầu quyền Admin/Manager/Staff) ----------------
router.get('/admin/all', verifyAdminOrManager, orderController.getAllOrders);
router.get('/admin/:id', verifyAdminOrManager, orderController.getAdminOrderDetails);
router.put('/:id/status', verifyAdminOrManager, orderController.updateOrderStatus);
router.put('/:id/reschedule', verifyAdminOrManager, orderController.rescheduleDineIn);
router.put('/admin/cancel/:id', verifyAdminOrManager, orderController.cancelOrderAdmin);

module.exports = router;