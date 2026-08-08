const express = require('express');
const router = express.Router();
const campaignController = require('../controllers/campaignController');
const { verifyToken, isAdmin, verifyManagerOnly } = require('../middlewares/authMiddleware');

// === ADMIN ROUTES ===
const adminOnly = [verifyToken, isAdmin];

router.get('/admin/campaigns', adminOnly, campaignController.getCampaigns);
router.post('/admin/campaigns', adminOnly, campaignController.createCampaign);
router.get('/admin/campaigns/calendar', adminOnly, campaignController.getCalendar);
router.get('/admin/campaigns/proposals', adminOnly, campaignController.getProposals);
router.patch('/admin/campaigns/proposals/:id', adminOnly, campaignController.reviewProposal);
router.get('/admin/campaigns/ai-insight/:id', adminOnly, campaignController.getCampaignAIInsight);
router.get('/admin/campaigns/:id', adminOnly, campaignController.getCampaignById);
router.put('/admin/campaigns/:id', adminOnly, campaignController.updateCampaign);
router.post('/admin/campaigns/:id/cancel', adminOnly, campaignController.cancelCampaign);
router.get('/admin/campaigns/:id/report', adminOnly, campaignController.getCampaignReport);

// === MANAGER ROUTES ===
const managerOnly = [verifyToken, verifyManagerOnly];

router.get('/manager/campaigns', managerOnly, campaignController.getManagerCampaigns);
router.get('/manager/campaigns/upcoming', managerOnly, campaignController.getManagerUpcomingCampaigns);
router.post('/manager/campaigns/proposals', managerOnly, campaignController.createProposal);

// === PUBLIC ROUTES ===
router.get('/campaigns/active-discount', campaignController.getActiveDiscount);
router.get('/campaigns/active-auto-promotions', campaignController.getActiveAutoPromotions);

module.exports = router;
