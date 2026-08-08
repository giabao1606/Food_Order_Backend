const db = require('../config/db');



exports.getAllPromotions = async (req, res) => {
    try {
        const [promotions] = await db.query(`
            SELECT p.*, GROUP_CONCAT(pt.tier) as tiers 
            FROM member_promotions p 
            LEFT JOIN promotion_tiers pt ON p.id = pt.promotion_id 
            GROUP BY p.id ORDER BY p.id DESC
        `);
        res.status(200).json(promotions);
    } catch (error) {
        res.status(500).json({ message: "Lỗi server khi lấy danh sách ưu đãi", error });
    }
};

exports.createPromotion = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        // ĐÃ FIX: Lấy thêm is_active từ Frontend
        const { name, branch_id, target_tiers, discount_percent, discount_amount, free_shipping, gift_food_ids, buy_qty, get_food_id, is_active, reward_voucher_id } = req.body;
        
        const [result] = await conn.query(
            `INSERT INTO member_promotions 
            (name, branch_id, discount_percent, discount_amount, free_shipping, gift_food_ids, buy_qty, get_food_id, is_active, reward_voucher_id) 
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                name || '', branch_id || null,
                discount_percent || 0, discount_amount || 0, free_shipping ? 1 : 0,
                gift_food_ids || null, buy_qty || null, get_food_id || null,
                is_active !== undefined ? is_active : 1, reward_voucher_id || null
            ]
        );
        
        const newId = result.insertId;
        if (target_tiers && target_tiers.length > 0) {
            for (const tier of target_tiers) {
                await conn.query('INSERT INTO promotion_tiers (promotion_id, tier) VALUES (?, ?)', [newId, tier]);
            }
        }
        
        await conn.commit();
        res.status(201).json({ success: true, message: "Tạo gói ưu đãi thành công" });
    } catch (error) {
        await conn.rollback();
        console.error("LỖI SQL KHI TẠO MỚI:", error);
        // ĐÃ FIX: Trả chính xác thông báo lỗi của MySQL về cho Frontend
        res.status(500).json({ message: `Lỗi Database: ${error.message}` });
    } finally {
        conn.release();
    }
};

exports.updatePromotion = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        // ĐÃ FIX: Lấy thêm is_active từ Frontend
        const { name, branch_id, target_tiers, discount_percent, discount_amount, free_shipping, gift_food_ids, buy_qty, get_food_id, is_active, reward_voucher_id } = req.body;

        // ĐÃ FIX: Cập nhật thêm is_active
        await conn.query(
            `UPDATE member_promotions SET 
                name=?, branch_id=?, 
                discount_percent=?, discount_amount=?, free_shipping=?, 
                gift_food_ids=?, buy_qty=?, get_food_id=?, is_active=?, reward_voucher_id=? 
            WHERE id=?`,
            [
                name || '', branch_id || null,
                discount_percent || 0, discount_amount || 0, free_shipping ? 1 : 0,
                gift_food_ids || null, buy_qty || null, get_food_id || null, 
                is_active !== undefined ? is_active : 1, reward_voucher_id || null, id
            ]
        );

        await conn.query('DELETE FROM promotion_tiers WHERE promotion_id = ?', [id]);
        if (target_tiers && target_tiers.length > 0) {
            for (const tier of target_tiers) {
                await conn.query('INSERT INTO promotion_tiers (promotion_id, tier) VALUES (?, ?)', [id, tier]);
            }
        }

        await conn.commit();
        res.status(200).json({ success: true, message: "Cập nhật thành công" });
    } catch (error) {
        await conn.rollback();
        console.error("LỖI SQL KHI CẬP NHẬT:", error);
        // ĐÃ FIX: Trả chính xác thông báo lỗi của MySQL về cho Frontend
        res.status(500).json({ message: `Lỗi Database: ${error.message}` });
    } finally {
        conn.release();
    }
};

exports.toggleStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { is_active } = req.body;
        await db.query('UPDATE member_promotions SET is_active = ? WHERE id = ?', [is_active, id]);
        res.status(200).json({ success: true });
    } catch (error) { res.status(500).json({ message: "Lỗi server" }); }
};

exports.getActivePromotionsForUser = async (req, res) => {
    try {
        const userId = req.user.id;
        
        const [userRankInfo] = await db.query('SELECT member_tier FROM users WHERE id = ?', [userId]);
        const userTier = userRankInfo[0]?.member_tier || 'NONE';

        const [activePromos] = await db.query(`
            SELECT p.*
            FROM member_promotions p 
            JOIN promotion_tiers pt ON p.id = pt.promotion_id
            WHERE pt.tier = ? AND p.is_active = 1
            GROUP BY p.id
        `, [userTier]);

        res.status(200).json({ success: true, tier: userTier, promotions: activePromos });
    } catch (error) {
        res.status(500).json({ success: false, message: "Lỗi lấy thông tin đặc quyền thành viên" });
    }
};

exports.deletePromotion = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        await conn.query('DELETE FROM promotion_tiers WHERE promotion_id = ?', [id]);
        await conn.query('DELETE FROM member_promotions WHERE id = ?', [id]);
        await conn.commit();
        res.status(200).json({ success: true, message: "Đã xóa ưu đãi" });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi xóa ưu đãi:", error);
        res.status(500).json({ message: "Lỗi server khi xóa ưu đãi" });
    } finally {
        conn.release();
    }
};