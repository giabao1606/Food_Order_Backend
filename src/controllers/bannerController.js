const db = require('../config/db');

exports.getAllBanners = async (req, res) => {
    try {
        const [banners] = await db.query('SELECT * FROM banners ORDER BY id DESC');
        res.status(200).json(banners);
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi server khi tải banner" }); }
};

exports.createBanner = async (req, res) => {
    try {
        const { title, image_url, target_type, target_id, redirect_link, start_date, end_date, is_active, position } = req.body;
        const finalTargetId = target_id ? parseInt(target_id) : null;
        const finalStartDate = start_date ? (start_date.includes(':') ? start_date : `${start_date} 00:00:00`) : null;
        const finalEndDate = end_date ? (end_date.includes(':') ? end_date : `${end_date} 23:59:59`) : null;

        const [result] = await db.query(
            `INSERT INTO banners (image_url, title, position, is_active, start_date, end_date, target_type, target_id, redirect_link) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [image_url, title, position || 0, is_active !== undefined ? is_active : true, finalStartDate, finalEndDate, target_type, finalTargetId, redirect_link]
        );
        res.status(201).json({ success: true, message: "Thêm Banner thành công!", id: result.insertId });
    } catch (error) { res.status(400).json({ success: false, message: "Lỗi khi thêm banner. Vui lòng kiểm tra lại dữ liệu." }); }
};

exports.updateBanner = async (req, res) => {
    try {
        const { id } = req.params;
        const { title, image_url, target_type, target_id, redirect_link, start_date, end_date, is_active, position } = req.body;
        const finalTargetId = target_id ? parseInt(target_id) : null;
        const finalStartDate = start_date ? (start_date.includes(':') ? start_date : `${start_date} 00:00:00`) : null;
        const finalEndDate = end_date ? (end_date.includes(':') ? end_date : `${end_date} 23:59:59`) : null;

        const [result] = await db.query(
            `UPDATE banners SET image_url = ?, title = ?, position = ?, is_active = ?, start_date = ?, end_date = ?, target_type = ?, target_id = ?, redirect_link = ? WHERE id = ?`,
            [image_url, title, position, is_active, finalStartDate, finalEndDate, target_type, finalTargetId, redirect_link, id]
        );

        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: "Không tìm thấy Banner để cập nhật" });
        res.status(200).json({ success: true, message: "Cập nhật Banner thành công!" });
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi server khi cập nhật banner" }); }
};

exports.deleteBanner = async (req, res) => {
    try {
        const { id } = req.params;
        await db.query('DELETE FROM banners WHERE id = ?', [id]);
        res.status(200).json({ success: true, message: "Đã xóa Banner thành công!" });
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi khi xóa banner" }); }
};

exports.toggleStatus = async (req, res) => {
    try {
        const { id } = req.params;
        await db.query('UPDATE banners SET is_active = NOT is_active WHERE id = ?', [id]);
        res.status(200).json({ success: true, message: "Đã cập nhật trạng thái Banner!" });
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi khi cập nhật trạng thái banner" }); }
};

exports.getActiveBanners = async (req, res) => {
    try {
        // ĐÃ SỬA: Cho phép hiển thị nếu ngày tháng bị NULL (Không giới hạn)
        const [banners] = await db.query(`
            SELECT * FROM banners 
            WHERE is_active = TRUE 
            AND (start_date IS NULL OR NOW() >= start_date) 
            AND (end_date IS NULL OR NOW() <= end_date) 
            ORDER BY position ASC, id DESC
        `);
        res.status(200).json(banners);
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi server" }); }
};

exports.interactBanner = async (req, res) => {
    try {
        const { id } = req.params; 
        const userId = req.user.id;

        const [banners] = await db.query('SELECT target_type, target_id FROM banners WHERE id = ?', [id]);
        if (banners.length === 0) return res.status(404).json({ success: false, message: "Banner không tồn tại." });

        const banner = banners[0];
        if (banner.target_type === 'VOUCHER') {
            const voucherId = banner.target_id;
            const [vouchers] = await db.query('SELECT quantity FROM vouchers WHERE id = ?', [voucherId]);
            if (vouchers.length === 0) return res.status(404).json({ success: false, message: "Voucher này không tồn tại." });
            if (vouchers[0].quantity !== null && vouchers[0].quantity <= 0) return res.status(400).json({ success: false, message: "Voucher này đã hết lượt phát hành." });

            const [existing] = await db.query('SELECT id FROM user_vouchers WHERE user_id = ? AND voucher_id = ?', [userId, voucherId]);
            if (existing.length > 0) return res.status(400).json({ success: false, message: "Bạn đã lưu mã giảm giá này rồi." });

            await db.query('INSERT INTO user_vouchers (user_id, voucher_id, is_used) VALUES (?, ?, FALSE)', [userId, voucherId]);
            if (vouchers[0].quantity !== null) await db.query('UPDATE vouchers SET quantity = quantity - 1 WHERE id = ?', [voucherId]);

            return res.status(200).json({ success: true, message: "Lưu mã giảm giá thành công!" });
        }
        res.status(200).json({ success: true, target_type: banner.target_type, target_id: banner.target_id });
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi server khi tương tác." }); }
};

exports.getBannerById = async (req, res) => {
    try {
        const [banners] = await db.query(`SELECT * FROM banners WHERE id = ?`, [req.params.id]);
        res.status(200).json(banners[0] || {});
    } catch (error) { res.status(500).json({ success: false, message: "Lỗi server" }); }
};