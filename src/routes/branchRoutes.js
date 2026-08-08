const express = require('express');
const router = express.Router();
const branchController = require('../controllers/branchController');
const { verifyToken, isAdmin } = require('../middlewares/authMiddleware');

// PUBLIC API: Để khách vãng lai và Component BranchSelectorBar có thể lấy danh sách
router.get('/', branchController.getAllBranches);
router.get('/:id', branchController.getBranchById); // Cả cái này cũng public nếu cần

// ADMIN API (Bảo mật Thêm/Sửa/Xóa)
router.post('/', verifyToken, isAdmin, branchController.createBranch);
router.put('/:id', verifyToken, isAdmin, branchController.updateBranch);
router.delete('/:id', verifyToken, isAdmin, branchController.deleteBranch);

module.exports = router;