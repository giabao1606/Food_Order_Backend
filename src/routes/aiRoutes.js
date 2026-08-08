const express = require('express');
const router = express.Router();
const aiController = require('../controllers/aiController');
const { verifyAdminOnly, optionalVerifyToken } = require('../middlewares/authMiddleware');

// POST /api/ai/chat (cũ - giữ nguyên)
router.post('/chat', aiController.chatWithAI);

// POST /api/ai/chat-action (mới - hỗ trợ đặt món & đặt bàn)
router.post('/chat-action', optionalVerifyToken, aiController.chatAction);

// POST /api/ai/recommend
router.post('/recommend', aiController.getSmartRecommendations);

// Admin Routes for AI
router.get('/settings', verifyAdminOnly, aiController.getAISettings);
router.put('/settings', verifyAdminOnly, aiController.updateAISettings);
router.get('/logs', verifyAdminOnly, aiController.getAILogs);

module.exports = router;
