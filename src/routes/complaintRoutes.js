const express = require('express');
const router = express.Router();

const { verifyToken, verifyManagerOnly } = require('../middlewares/authMiddleware');

const complaintController = require('../controllers/complaintController');

router.post('/create', verifyToken, complaintController.createComplaint);
router.get('/my-complaints', verifyToken, complaintController.getMyComplaints);
router.get('/admin/all', verifyManagerOnly, complaintController.getAllComplaints);
router.put('/admin/resolve/:id', verifyManagerOnly, complaintController.resolveComplaint);


module.exports = router;