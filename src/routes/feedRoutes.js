const express = require('express');
const router = express.Router();
const feedController = require('../controllers/feedController');
const aiController = require('../controllers/aiController');
const { verifyToken, isAdmin, isManager } = require('../middlewares/authMiddleware');

// === ADMIN ROUTES ===
// Manager/Admin can manage feed
const adminOrManager = [verifyToken, (req, res, next) => {
    if (req.user.role === 'ADMIN' || req.user.role === 'MANAGER') {
        next();
    } else {
        res.status(403).json({ success: false, message: 'Forbidden' });
    }
}];

router.post('/admin/feed', adminOrManager, feedController.createPost);
router.get('/admin/feed', adminOrManager, feedController.getAdminFeed);
router.delete('/admin/feed/:id', adminOrManager, feedController.deletePost);
router.patch('/admin/feed/:id/status', adminOrManager, feedController.updatePostStatus);
router.put('/admin/feed/:id/ai-reply', adminOrManager, feedController.toggleAiReply);
router.put('/admin/feed/:id', adminOrManager, feedController.updatePost);
router.get('/admin/feed/statistics', adminOrManager, feedController.getFeedStatistics);

// AI Escalation routes
router.get('/admin/feed/escalations', adminOrManager, aiController.getEscalations);
router.patch('/admin/feed/escalations/:id/resolve', adminOrManager, aiController.resolveEscalation);
router.patch('/admin/feed/comments/:commentId/unhide', adminOrManager, aiController.unhideComment);
router.get('/admin/feed/sentiment-stats', adminOrManager, aiController.getSentimentStats);

// === USER ROUTES ===
// feedController.getFeed uses optional auth
const optionalAuth = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
        // If there is a token, try to verify it
        verifyToken(req, res, next);
    } else {
        // No token, proceed anonymously without sending 401
        next();
    }
};

router.get('/feed', optionalAuth, feedController.getFeed);
router.get('/feed/:id/comments', optionalAuth, feedController.getComments);

// Actions require authentication
router.post('/feed/:id/like', verifyToken, feedController.toggleLike);
router.post('/feed/:id/comment', verifyToken, feedController.addComment);
router.post('/feed/:id/share', verifyToken, feedController.sharePost);

module.exports = router;
