const express = require('express');
const router = express.Router();
const stockController = require('../controllers/stockController');
const { verifyToken, isAdmin, isBranchManagerOrStaff, verifyAdminOrManager } = require('../middlewares/authMiddleware');

// Route quản lý tồn kho và xuất nhập tồn (Dành cho Quản lý chi nhánh / Staff hoặc Admin)
router.get('/inventory/:branch_id', verifyToken, stockController.getInventory);
router.post('/transaction', verifyToken, stockController.createTransaction);
router.get('/transaction/:branch_id', verifyToken, stockController.getTransactions);
router.get('/transaction/details/:transaction_id', verifyToken, stockController.getTransactionDetails);
router.put('/inventory/min-stock', verifyToken, stockController.updateMinStock);
// Thống kê tiền nhập kho (cho Dashboard Manager)
router.get('/import-stats', verifyAdminOrManager, stockController.getImportStats);
module.exports = router;