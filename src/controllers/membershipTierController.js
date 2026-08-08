const db = require('../config/db');

// Lấy danh sách cấu hình bậc thăng hạng
exports.getAllTiers = async (req, res) => {
    try {
        const [rows] = await db.query('SELECT * FROM membership_tiers_config ORDER BY min_spent ASC');
        res.json({
            success: true,
            data: rows
        });
    } catch (error) {
        console.error('Lỗi khi lấy danh sách bậc thăng hạng:', error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

// Cập nhật cấu hình bậc thăng hạng
exports.updateTiers = async (req, res) => {
    const { tiers } = req.body;
    // tiers is expected to be an array of objects: [{ tier: 'BRONZE', min_spent: 500000, point_multiplier: 0.01 }, ...]

    if (!Array.isArray(tiers)) {
        return res.status(400).json({ success: false, message: 'Dữ liệu không hợp lệ' });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        for (const t of tiers) {
            await conn.query(
                'UPDATE membership_tiers_config SET name = ?, min_spent = ?, point_multiplier = ?, color = ? WHERE tier = ?',
                [t.name || t.tier, t.min_spent || 0, t.point_multiplier || 0, t.color || '#006a6a', t.tier]
            );
        }

        await conn.commit();
        res.json({ success: true, message: 'Cập nhật cấu hình bậc thăng hạng thành công!' });
    } catch (error) {
        await conn.rollback();
        console.error('Lỗi khi cập nhật bậc thăng hạng:', error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi cập nhật cấu hình' });
    } finally {
        conn.release();
    }
};

// Thêm mới cấu hình bậc thăng hạng
exports.addTier = async (req, res) => {
    const { tier, name, min_spent, point_multiplier, color } = req.body;
    if (!tier || !name) return res.status(400).json({ success: false, message: 'Thiếu mã hoặc tên hạng' });

    try {
        await db.query(
            'INSERT INTO membership_tiers_config (tier, name, min_spent, point_multiplier, color) VALUES (?, ?, ?, ?, ?)',
            [tier.toUpperCase(), name, min_spent || 0, point_multiplier || 0, color || '#006a6a']
        );
        res.json({ success: true, message: 'Thêm hạng thành công!' });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') return res.status(400).json({ success: false, message: 'Mã hạng đã tồn tại!' });
        console.error('Lỗi khi thêm bậc thăng hạng:', error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

// Xóa bậc thăng hạng
exports.deleteTier = async (req, res) => {
    const { tier } = req.params;
    if (tier === 'NONE') return res.status(400).json({ success: false, message: 'Không thể xóa hạng mặc định NONE' });

    try {
        // Kiểm tra xem có user nào đang ở hạng này không
        const [users] = await db.query('SELECT id FROM users WHERE member_tier = ? LIMIT 1', [tier]);
        if (users.length > 0) {
            return res.status(400).json({ success: false, message: 'Không thể xóa do đang có khách hàng thuộc hạng này!' });
        }

        await db.query('DELETE FROM membership_tiers_config WHERE tier = ?', [tier]);
        res.json({ success: true, message: 'Xóa hạng thành công!' });
    } catch (error) {
        console.error('Lỗi khi xóa bậc thăng hạng:', error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};
