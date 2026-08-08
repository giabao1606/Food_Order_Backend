const express = require('express');
const router = express.Router();
const ingredientController = require('../controllers/ingredientController');
const { verifyToken, isAdmin } = require('../middlewares/authMiddleware');

// Route Đọc dữ liệu (Cho Quản lý chi nhánh)
router.get('/', verifyToken, ingredientController.getAllIngredients);
router.get('/conversions/all', verifyToken, ingredientController.getConversions);
router.get('/conversions/:id', verifyToken, ingredientController.getConversionsByIngredient);
router.get('/bom/:id', verifyToken, ingredientController.getIngredientBOM);
router.get('/:id', verifyToken, ingredientController.getIngredientById);

// Route Ghi dữ liệu (Chỉ dành cho Admin Tổng)
router.post('/bulk', verifyToken, isAdmin, ingredientController.createBulkIngredients);
router.post('/', verifyToken, isAdmin, ingredientController.createIngredient);
router.put('/conversions/:id', verifyToken, isAdmin, ingredientController.updateConversions);
router.put('/bom/:id', verifyToken, isAdmin, ingredientController.updateIngredientBOM);
router.put('/:id', verifyToken, isAdmin, ingredientController.updateIngredient);
router.delete('/:id', verifyToken, isAdmin, ingredientController.deleteIngredient);

module.exports = router;