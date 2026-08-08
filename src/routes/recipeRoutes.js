const express = require('express');
const router = express.Router();
const recipeController = require('../controllers/recipeController');
const { verifyToken, isAdmin } = require('../middlewares/authMiddleware');

router.get('/food/:foodId', verifyToken, isAdmin, recipeController.getFoodRecipe);

router.post('/', verifyToken, isAdmin, recipeController.addRecipe);

// Sửa lại endpoint xóa để nhận 2 tham số
router.delete('/:food_id/:ingredient_id', verifyToken, isAdmin, recipeController.deleteRecipe);

module.exports = router;