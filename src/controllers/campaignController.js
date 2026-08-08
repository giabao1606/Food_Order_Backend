const db = require('../config/db');
const axios = require('axios');
const { callCohere } = require('../services/cohereService');
// ─────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────
const STATUS_BADGE = {
    DRAFT: 'Nháp', SCHEDULED: 'Đã lên lịch', RUNNING: 'Đang chạy',
    COMPLETED: 'Đã kết thúc', CANCELLED: 'Đã hủy'
};

async function getFullCampaign(id) {
    const [[campaign]] = await db.query(`
        SELECT c.*, u.full_name as creator_name
        FROM campaigns c
        LEFT JOIN users u ON c.created_by = u.id
        WHERE c.id = ?
    `, [id]);
    if (!campaign) return null;

    const [branches] = await db.query(`
        SELECT cb.branch_id, b.name as branch_name
        FROM campaign_branches cb
        LEFT JOIN branches b ON cb.branch_id = b.id
        WHERE cb.campaign_id = ?
    `, [id]);

    const [items] = await db.query(`
        SELECT ci.*,
            CASE
                WHEN ci.item_type = 'BANNER' THEN (SELECT title FROM banners WHERE id = ci.item_id)
                WHEN ci.item_type = 'FEED'   THEN (SELECT title FROM posts   WHERE id = ci.item_id)
                WHEN ci.item_type = 'VOUCHER'THEN (SELECT code  FROM vouchers WHERE id = ci.item_id)
                ELSE NULL
            END as item_name
        FROM campaign_items ci WHERE ci.campaign_id = ? 
    `, [id]);
    return { ...campaign, branches, items };
}

// ─────────────────────────────────────────────────────────
// ADMIN — CAMPAIGN CRUD
// ─────────────────────────────────────────────────────────

// GET /admin/campaigns
exports.getCampaigns = async (req, res) => {
    try {
        const { status, page = 1, limit = 20 } = req.query;
        const offset = (page - 1) * limit;
        const whereClause = status && status !== 'ALL' ? `WHERE c.status = '${status}'` : '';

        const [campaigns] = await db.query(`
            SELECT c.*, u.full_name as creator_name,
                (SELECT COUNT(*) FROM campaign_items ci WHERE ci.campaign_id = c.id) as item_count,
                (SELECT COUNT(*) FROM campaign_branches cb WHERE cb.campaign_id = c.id) as branch_count
            FROM campaigns c
            LEFT JOIN users u ON c.created_by = u.id
            ${whereClause}
            ORDER BY c.created_at DESC
            LIMIT ? OFFSET ?
        `, [parseInt(limit), offset]);

        const [[{ total }]] = await db.query(
            `SELECT COUNT(*) as total FROM campaigns c ${whereClause}`
        );

        // Status summary counts
        const [counts] = await db.query(`
            SELECT status, COUNT(*) as count FROM campaigns GROUP BY status
        `);
        const summary = {};
        counts.forEach(r => { summary[r.status] = r.count; });

        res.json({ success: true, data: campaigns, total, summary });
    } catch (err) {
        console.error('[Campaign] getCampaigns error:', err);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// GET /admin/campaigns/calendar
exports.getCalendar = async (req, res) => {
    try {
        const { month, year } = req.query;
        const m = parseInt(month) || new Date().getMonth() + 1;
        const y = parseInt(year) || new Date().getFullYear();

        const startOfMonth = `${y}-${String(m).padStart(2, '0')}-01 00:00:00`;
        const endOfMonth = new Date(y, m, 0);
        const endStr = `${y}-${String(m).padStart(2, '0')}-${endOfMonth.getDate()} 23:59:59`;

        const [campaigns] = await db.query(`
            SELECT id, name, type, status, start_time, end_time
            FROM campaigns
            WHERE status NOT IN ('CANCELLED') 
            AND start_time <= ? AND end_time >= ?
            ORDER BY start_time ASC
        `, [endStr, startOfMonth]);

        res.json({ success: true, data: campaigns });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// GET /admin/campaigns/:id
exports.getCampaignById = async (req, res) => {
    try {
        const campaign = await getFullCampaign(req.params.id);
        if (!campaign) return res.status(404).json({ success: false, message: 'Không tìm thấy chiến dịch' });
        res.json({ success: true, data: campaign });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// POST /admin/campaigns
exports.createCampaign = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const {
            name, description, type, discount_percent, discount_amount,
            start_time, end_time, target_scope,
            branch_ids = [], items = [], notification_text,
            gift_food_ids, buy_qty, get_food_id,
            status: reqStatus,
            min_tier
        } = req.body;

        const now = new Date();
        const startDate = new Date(start_time);
        let finalStatus = reqStatus || 'DRAFT';
        if (finalStatus === 'SCHEDULED' && startDate <= now) finalStatus = 'RUNNING';

        const [result] = await connection.query(`
            INSERT INTO campaigns (name, description, type, discount_percent, discount_amount, start_time, end_time, target_scope, status, created_by, gift_food_ids, buy_qty, get_food_id, min_tier)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [name, description, type || 'CUSTOM', discount_percent || null, discount_amount || null, start_time, end_time, target_scope || 'ALL', finalStatus, req.user.id, gift_food_ids || null, buy_qty || null, get_food_id || null, min_tier || null]);

        const campaignId = result.insertId;

        // Insert branch associations
        if (target_scope === 'BRANCH' && branch_ids.length > 0) {
            const branchValues = branch_ids.map(bid => [campaignId, bid]);
            await connection.query('INSERT INTO campaign_branches (campaign_id, branch_id) VALUES ?', [branchValues]);
        }

        // Insert items (Banner, Feed, Voucher, Mini Game)
        const itemValues = [];
        items.forEach(item => {
            if (item.item_type && item.item_id) {
                itemValues.push([campaignId, item.item_type, item.item_id, null, 0]);
            }
        });
        // Notification
        if (notification_text && notification_text.trim()) {
            itemValues.push([campaignId, 'NOTIFICATION', null, notification_text.trim(), 0]);
        }
        if (itemValues.length > 0) {
            await connection.query(
                'INSERT INTO campaign_items (campaign_id, item_type, item_id, notification_text, notification_sent) VALUES ?',
                [itemValues]
            );
        }

        await connection.commit();
        res.json({ success: true, message: 'Tạo chiến dịch thành công', id: campaignId });
    } catch (err) {
        await connection.rollback();
        console.error('[Campaign] createCampaign error:', err);
        res.status(500).json({ success: false, message: 'Lỗi server: ' + err.message });
    } finally {
        connection.release();
    }
};

// PUT /admin/campaigns/:id
exports.updateCampaign = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const { id } = req.params;
        const [[existing]] = await connection.query('SELECT status FROM campaigns WHERE id = ?', [id]);
        if (!existing) return res.status(404).json({ success: false, message: 'Không tìm thấy' });
        if (existing.status === 'RUNNING' || existing.status === 'COMPLETED') {
            return res.status(400).json({ success: false, message: 'Không thể sửa campaign đang chạy hoặc đã kết thúc' });
        }

        const { name, description, type, discount_percent, discount_amount, start_time, end_time, target_scope, branch_ids = [], items = [], notification_text, gift_food_ids, buy_qty, get_food_id, status, min_tier } = req.body;

        await connection.query(`
            UPDATE campaigns SET name=?, description=?, type=?, discount_percent=?, discount_amount=?, start_time=?, end_time=?, target_scope=?, status=?, gift_food_ids=?, buy_qty=?, get_food_id=?, min_tier=?
            WHERE id=?
        `, [name, description, type, discount_percent || null, discount_amount || null, start_time, end_time, target_scope, status || existing.status, gift_food_ids || null, buy_qty || null, get_food_id || null, min_tier || null, id]);

        // Re-insert branches
        await connection.query('DELETE FROM campaign_branches WHERE campaign_id = ?', [id]);
        if (target_scope === 'BRANCH' && branch_ids.length > 0) {
            const branchValues = branch_ids.map(bid => [id, bid]);
            await connection.query('INSERT INTO campaign_branches (campaign_id, branch_id) VALUES ?', [branchValues]);
        }

        // Re-insert items
        await connection.query('DELETE FROM campaign_items WHERE campaign_id = ?', [id]);
        const itemValues = [];
        items.forEach(item => {
            if (item.item_type && item.item_id) {
                itemValues.push([id, item.item_type, item.item_id, null, 0]);
            }
        });
        if (notification_text && notification_text.trim()) {
            itemValues.push([id, 'NOTIFICATION', null, notification_text.trim(), 0]);
        }
        if (itemValues.length > 0) {
            await connection.query(
                'INSERT INTO campaign_items (campaign_id, item_type, item_id, notification_text, notification_sent) VALUES ?',
                [itemValues]
            );
        }

        await connection.commit();
        res.json({ success: true, message: 'Cập nhật thành công' });
    } catch (err) {
        await connection.rollback();
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

// POST /admin/campaigns/:id/cancel
exports.cancelCampaign = async (req, res) => {
    try {
        const { id } = req.params;
        const [[existing]] = await db.query('SELECT status FROM campaigns WHERE id = ?', [id]);
        if (!existing) return res.status(404).json({ success: false, message: 'Không tìm thấy' });
        if (existing.status === 'COMPLETED') {
            return res.status(400).json({ success: false, message: 'Campaign đã hoàn thành, không thể hủy' });
        }
        await db.query(
            'UPDATE campaigns SET status = ?, cancelled_by = ?, cancelled_at = NOW() WHERE id = ?',
            ['CANCELLED', req.user.id, id]
        );
        res.json({ success: true, message: 'Đã hủy chiến dịch' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// ─────────────────────────────────────────────────────────
// CAMPAIGN REPORT
// ─────────────────────────────────────────────────────────
exports.getCampaignReport = async (req, res) => {
    try {
        const { id } = req.params;
        const campaign = await getFullCampaign(id);
        if (!campaign) return res.status(404).json({ success: false, message: 'Không tìm thấy' });

        const { start_time, end_time } = campaign;

        // Revenue & orders in campaign period
        const [[{ total_revenue, total_orders }]] = await db.query(`
            SELECT 
                IFNULL(SUM(o.total_amount), 0) as total_revenue,
                COUNT(o.id) as total_orders
            FROM orders o
            WHERE o.created_at BETWEEN ? AND ? AND o.status NOT IN ('CANCELLED','PENDING')
        `, [start_time, end_time]);

        // Voucher usage
        const [[{ voucher_uses }]] = await db.query(`
            SELECT COUNT(*) as voucher_uses FROM orders
            WHERE voucher_id IS NOT NULL AND created_at BETWEEN ? AND ?
        `, [start_time, end_time]);

        // Feed views for campaign posts
        const feedIds = campaign.items.filter(i => i.item_type === 'FEED').map(i => i.item_id);
        let feed_views = 0;
        let feed_likes = 0;
        if (feedIds.length > 0) {
            const [[stats]] = await db.query(`
                SELECT 
                    (SELECT COUNT(*) FROM post_likes WHERE post_id IN (?)) as likes
            `, [feedIds]);
            feed_likes = stats.likes || 0;
            feed_views = feedIds.length * 1000; // placeholder (no view tracking yet)
        }

        // Daily revenue breakdown
        const [daily] = await db.query(`
            SELECT 
                DATE(created_at) as date,
                IFNULL(SUM(total_amount), 0) as revenue,
                COUNT(*) as orders
            FROM orders
            WHERE created_at BETWEEN ? AND ? AND status NOT IN ('CANCELLED','PENDING')
            GROUP BY DATE(created_at)
            ORDER BY date ASC
        `, [start_time, end_time]);

        res.json({
            success: true,
            data: {
                campaign,
                metrics: { total_revenue, total_orders, voucher_uses, feed_likes },
                daily
            }
        });
    } catch (err) {
        console.error('[Campaign Report] error:', err);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// ─────────────────────────────────────────────────────────
// AI INSIGHT
// ─────────────────────────────────────────────────────────
exports.getCampaignAIInsight = async (req, res) => {
    try {
        const { id } = req.params;
        const campaign = await getFullCampaign(id);
        if (!campaign) return res.status(404).json({ success: false, message: 'Không tìm thấy' });

        const { start_time, end_time, ai_insight } = campaign;
        const [[{ total_revenue, total_orders }]] = await db.query(`
            SELECT IFNULL(SUM(total_amount), 0) as total_revenue, COUNT(*) as total_orders
            FROM orders WHERE created_at BETWEEN ? AND ? AND status NOT IN ('CANCELLED','PENDING')
        `, [start_time, end_time]);

        const [[{ voucher_uses }]] = await db.query(`
            SELECT COUNT(*) as voucher_uses FROM orders
            WHERE voucher_id IS NOT NULL AND created_at BETWEEN ? AND ?
        `, [start_time, end_time]);

        if (ai_insight) {
            return res.json({ success: true, insight: ai_insight, metrics: { total_revenue, total_orders, voucher_uses } });
        }

        const cohereKey = process.env.COHERE_API_KEY;
        if (!cohereKey) {
            return res.json({
                success: true,
                insight: `Chiến dịch "${campaign.name}" ghi nhận ${total_orders} đơn hàng với doanh thu ${parseInt(total_revenue).toLocaleString('vi-VN')} VNĐ. Voucher được sử dụng ${voucher_uses} lần. Cần cấu hình COHERE_API_KEY để nhận phân tích AI chi tiết.`
            });
        }

        const prompt = `Bạn là chuyên gia phân tích marketing cho chuỗi nhà hàng. Hãy phân tích chiến dịch sau và đưa ra nhận xét ngắn gọn:

            Tên chiến dịch: ${campaign.name}
            Loại: ${campaign.type}
            Thời gian: ${new Date(start_time).toLocaleString('vi-VN')} đến ${new Date(end_time).toLocaleString('vi-VN')}
            Giảm giá: ${campaign.discount_percent ? campaign.discount_percent + '%' : 'Không có'}
            Doanh thu trong chiến dịch: ${parseInt(total_revenue).toLocaleString('vi-VN')} VNĐ
            Số đơn hàng: ${total_orders}
            Voucher sử dụng: ${voucher_uses} lần
            Nội dung gắn kèm: ${campaign.items.map(i => i.item_type).join(', ')}

            Hãy:
            1. Đánh giá hiệu quả chiến dịch (tốt/trung bình/cần cải thiện) với lý do cụ thể
            2. Phân tích điểm mạnh và điểm yếu
            3. Đề xuất 3 hành động cụ thể cho chiến dịch tiếp theo
            4. Đề xuất loại campaign hoặc khung giờ nên thử tiếp theo

            Trả lời bằng tiếng Việt, ngắn gọn, dùng bullet points, không quá 300 từ.`;

        let insight = null;
        try {
            insight = await callCohere(prompt, 500, 0.7);
        } catch (err) {
            if (err.isPaymentRequired) {
                return res.status(402).json({ success: false, message: 'Tài khoản Cohere của bạn yêu cầu nạp tiền (Payment Required) để sử dụng API.' });
            }
            throw err;
        }

        if (!insight) {
            throw new Error('Không nhận được phản hồi từ AI');
        }
        
        // Lưu lại database để không phải phân tích lại ở các lần sau
        await db.query('UPDATE campaigns SET ai_insight = ? WHERE id = ?', [insight, id]);

        res.json({ success: true, insight, metrics: { total_revenue, total_orders, voucher_uses } });
    } catch (err) {
        console.error('[Campaign AI] error:', err);
        if (err.message === 'TIMEOUT') {
            return res.status(504).json({ success: false, message: 'Hệ thống AI đang bị treo và không phản hồi. Vui lòng thử lại sau.' });
        }
        res.status(500).json({ success: false, message: 'Lỗi server khi phân tích AI' });
    }
};

// ─────────────────────────────────────────────────────────
// PROPOSALS (Manager → Admin)
// ─────────────────────────────────────────────────────────
exports.getProposals = async (req, res) => {
    try {
        const { status = 'PENDING' } = req.query;
        const whereClause = status === 'ALL' ? '' : `WHERE p.status = '${status}'`;
        const [proposals] = await db.query(`
            SELECT p.*, u.full_name as proposer_name, b.name as branch_name,
                   rv.full_name as reviewer_name
            FROM campaign_proposals p
            JOIN users u ON p.proposed_by = u.id
            JOIN branches b ON p.branch_id = b.id
            LEFT JOIN users rv ON p.reviewed_by = rv.id
            ${whereClause}
            ORDER BY p.created_at DESC
        `);
        res.json({ success: true, data: proposals });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.reviewProposal = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, review_note } = req.body;
        if (!['APPROVED', 'REJECTED'].includes(status)) {
            return res.status(400).json({ success: false, message: 'Trạng thái không hợp lệ' });
        }
        await db.query(
            'UPDATE campaign_proposals SET status=?, reviewed_by=?, review_note=?, reviewed_at=NOW() WHERE id=?',
            [status, req.user.id, review_note || null, id]
        );
        res.json({ success: true, message: status === 'APPROVED' ? 'Đã duyệt đề xuất' : 'Đã từ chối đề xuất' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// ─────────────────────────────────────────────────────────
// MANAGER ROUTES
// ─────────────────────────────────────────────────────────
exports.getManagerCampaigns = async (req, res) => {
    try {
        const branchId = req.user.branch_id;
        const [campaigns] = await db.query(`
            SELECT c.* FROM campaigns c
            WHERE c.status = 'RUNNING'
            AND (
                c.target_scope = 'ALL'
                OR EXISTS (SELECT 1 FROM campaign_branches cb WHERE cb.campaign_id = c.id AND cb.branch_id = ?)
            )
            ORDER BY c.start_time DESC
        `, [branchId]);
        res.json({ success: true, data: campaigns });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getManagerUpcomingCampaigns = async (req, res) => {
    try {
        const branchId = req.user.branch_id;
        const [campaigns] = await db.query(`
            SELECT c.* FROM campaigns c
            WHERE c.status = 'SCHEDULED'
            AND (
                c.target_scope = 'ALL'
                OR EXISTS (SELECT 1 FROM campaign_branches cb WHERE cb.campaign_id = c.id AND cb.branch_id = ?)
            )
            ORDER BY c.start_time ASC
            LIMIT 5
        `, [branchId]);
        res.json({ success: true, data: campaigns });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.createProposal = async (req, res) => {
    try {
        const { title, description, suggested_type, suggested_discount_type, suggested_discount_value, suggested_start, suggested_end, reason } = req.body;
        if (!title) return res.status(400).json({ success: false, message: 'Tiêu đề không được rỗng' });
        await db.query(
            'INSERT INTO campaign_proposals (branch_id, proposed_by, title, description, suggested_type, suggested_discount_type, suggested_discount_value, suggested_start, suggested_end, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [req.user.branch_id, req.user.id, title, description, suggested_type, suggested_discount_type || null, suggested_discount_value || null, suggested_start || null, suggested_end || null, reason]
        );
        res.json({ success: true, message: 'Đề xuất đã được gửi đến Admin' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// ─────────────────────────────────────────────────────────
// PUBLIC — Active discount for price calculation
// ─────────────────────────────────────────────────────────
exports.getActiveDiscount = async (req, res) => {
    try {
        const { branch_id } = req.query;
        const [campaigns] = await db.query(`
            SELECT id, name, type, discount_percent, discount_amount, end_time, min_tier FROM campaigns
            WHERE status = 'RUNNING'
            AND (discount_percent IS NOT NULL OR discount_amount IS NOT NULL)
            AND (
                target_scope = 'ALL'
                OR EXISTS (SELECT 1 FROM campaign_branches cb WHERE cb.campaign_id = campaigns.id AND cb.branch_id = ?)
            )
            ORDER BY discount_percent DESC, discount_amount DESC
            LIMIT 1
        `, [branch_id || 0]);
        res.json({ success: true, data: campaigns[0] || null });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getActiveAutoPromotions = async (req, res) => {
    try {
        const { branch_id } = req.query;
        const [campaigns] = await db.query(`
            SELECT id, name, type, discount_percent, discount_amount, gift_food_ids, buy_qty, get_food_id, min_tier
            FROM campaigns
            WHERE status = 'RUNNING'
              AND (gift_food_ids IS NOT NULL OR (buy_qty IS NOT NULL AND get_food_id IS NOT NULL) OR discount_percent > 0 OR discount_amount > 0)
              AND start_time <= NOW() AND end_time >= NOW()
              AND (
                  target_scope = 'ALL'
                  OR EXISTS (SELECT 1 FROM campaign_branches cb WHERE cb.campaign_id = campaigns.id AND cb.branch_id = ?)
              )
        `, [branch_id || 0]);
        res.json({ success: true, data: campaigns });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};
