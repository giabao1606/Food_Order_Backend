const express = require('express');
const router = express.Router();
const multer = require('multer');
const { uploadImage } = require('../controllers/uploadController');
const { verifyToken, verifyAdminOrManager } = require('../middlewares/authMiddleware');

// Configure multer to store file in memory
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB limit
    }
});

router.post('/image', verifyToken, verifyAdminOrManager, upload.single('image'), uploadImage);

module.exports = router;
