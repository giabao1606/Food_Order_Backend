const express = require('express');
const router = express.Router();
const { verifyAdminOrManager, verifyToken } = require('../middlewares/authMiddleware');
const productController = require('../controllers/productController');

// ---------------- PUBLIC API (Xem danh sách món) ----------------
router.get('/', productController.getAllProducts);
router.get('/:id/details', productController.getProductById);
router.get('/:id', productController.getProductById);
//router.get('/:id/reviews', productController.getProductReviews);

// ---------------- ADMIN API (Quản lý món ăn) ----------------
router.post('/', verifyAdminOrManager, productController.createProduct);
router.put('/:id', verifyAdminOrManager, productController.updateProduct);
router.delete('/:id', verifyAdminOrManager, productController.deleteProduct);

// ---------------- STAFF / MANAGER API (Bật/tắt trạng thái món tại chi nhánh) ----------------
// Thêm API mới khớp với Frontend
router.put('/branch-status/:id', verifyToken, productController.updateBranchStatus);
router.put('/toggle-status/:id', verifyAdminOrManager, productController.toggleGlobalStatus);
module.exports = router;