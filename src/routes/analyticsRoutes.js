const express = require('express');
const router = express.Router();
const analyticsController = require('../controllers/analyticsController');
const { verifyAdminOrManagerOnly } = require('../middlewares/authMiddleware');

router.get('/overview', verifyAdminOrManagerOnly, analyticsController.getOverview);
router.get('/revenue-chart', verifyAdminOrManagerOnly, analyticsController.getRevenueChart);
router.get('/peak-hours', verifyAdminOrManagerOnly, analyticsController.getPeakHours);
router.get('/customer-clv', verifyAdminOrManagerOnly, analyticsController.getCLV);
router.get('/top-items', verifyAdminOrManagerOnly, analyticsController.getTopItems);

module.exports = router;
