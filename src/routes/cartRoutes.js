const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/authMiddleware');
const cartController = require('../controllers/cartController');

// Đã sửa lại tên hàm cho khớp với Controller
router.get('/items', verifyToken, cartController.getCartItems); // Sửa getCart -> getCartItems
router.get('/count', verifyToken, cartController.getCartCount); // Route đếm số lượng cho Header
router.post('/add', verifyToken, cartController.addToCart);
router.put('/update/:id_cart_item', verifyToken, cartController.updateCartItemQuantity); // Đã thêm param /:id_cart_item
router.delete('/remove/:id_cart_item', verifyToken, cartController.removeCartItem);
router.delete('/clear', verifyToken, cartController.clearCart);
router.put('/set-branch', verifyToken, cartController.setCartBranch);

module.exports = router;