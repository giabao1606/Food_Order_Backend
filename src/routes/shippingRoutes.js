const express = require('express');
const router = express.Router();
const shippingController = require('../controllers/shippingController');

router.post('/check-distance', shippingController.checkDistance);
router.post('/suggest-branches', shippingController.suggestBranches);
module.exports = router;