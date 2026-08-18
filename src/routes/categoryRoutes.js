const express = require('express');
const router = express.Router();
const { verifyAdminOrManager } = require('../middlewares/authMiddleware');
const categoryController = require('../controllers/categoryController');

// Khách hàng xem danh mục (Public)
router.get('/active', categoryController.getActiveCategories);
router.get('/:id', categoryController.getCategoryById);


// Admin quản lý danh mục
router.get('/', verifyAdminOrManager, categoryController.getAllCategories);
router.post('/create', verifyAdminOrManager, categoryController.createCategory);
router.put('/update/:id', verifyAdminOrManager, categoryController.updateCategory);
router.delete('/delete/:id', verifyAdminOrManager, categoryController.deleteCategory);

module.exports = router;