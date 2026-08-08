// File: src/controllers/voucherController.js
const db = require('../config/db');

// 1. Lấy danh sách Voucher (Dành cho Admin)
const getAllVouchers = async (req, res) => {
    try {
        const [vouchers] = await db.query('SELECT * FROM vouchers ORDER BY id DESC');
        res.status(200).json(vouchers);
    } catch (error) {
        console.error("Lỗi khi lấy danh sách voucher:", error);
        res.status(500).json({ success: false, message: "Lỗi server khi lấy voucher" });
    }
};
const getVoucherCampaign = async (req,res) =>{
    try{
        const [vouchers] = await db.query('SELECT * FROM vouchers WHERE is_campaign_only = TRUE ORDER BY id DESC');
        res.status(200).json(vouchers);
    }
    catch(error){
        console.error("Lỗi khi lấy danh sách voucher:", error);
        res.status(500).json({ success: false, message: "Lỗi server khi lấy voucher" });
    }
}

// 2. Thêm mới Voucher
const createVoucher = async (req, res) => {
    try {
        const { 
            code, name, discount_type, discount_value, 
            min_order_value, max_discount_amount, required_points, 
            quantity, start_date, end_date,is_compensation, is_rank_up, is_campaign_only
        } = req.body;

        if (!code || !name || !discount_value) {
            return res.status(400).json({ success: false, message: "Vui lòng điền đầy đủ các trường bắt buộc" });
        }

        const startDate = new Date(start_date);
        const endDate = new Date(end_date);
        if (endDate <= startDate) {
            return res.status(400).json({ success: false, message: "Thời gian kết thúc phải lớn hơn thời gian bắt đầu" });
        }

        if (discount_value <= 0) {
             return res.status(400).json({ success: false, message: "Mức giảm phải lớn hơn 0" });
        }

        const [existing] = await db.query('SELECT id FROM vouchers WHERE code = ?', [code.toUpperCase()]);
        if (existing.length > 0) {
            return res.status(409).json({ success: false, message: "Mã code đã tồn tại" });
        }

        const finalStartDate = start_date ? (start_date.includes(':') ? start_date : `${start_date} 00:00:00`) : null;
        const finalEndDate = end_date ? (end_date.includes(':') ? end_date : `${end_date} 23:59:59`) : null;

        const [result] = await db.query(
            `INSERT INTO vouchers (code, name, discount_value, discount_type, required_points, min_order_value, max_discount_amount, quantity, start_date, end_date, is_active, is_compensation, is_rank_up, is_campaign_only) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?, ?, ?)`,
            [
                code.toUpperCase(), name, discount_value, discount_type || 'PERCENT', 
                required_points || 0, min_order_value || 0, max_discount_amount || null, 
                quantity, finalStartDate, finalEndDate, is_compensation || false, is_rank_up || false, is_campaign_only || false
            ]
        );

        res.status(201).json({ success: true, message: "Thêm khuyến mãi thành công!", id: result.insertId });
    } catch (error) {
        console.error("Lỗi tạo voucher:", error);
        res.status(500).json({ success: false, message: "Lỗi server khi tạo voucher" });
    }
};

// 3. Cập nhật Voucher
const updateVoucher = async (req, res) => {
    try {
        const { id } = req.params;
        const { 
            code, name, discount_type, discount_value, 
            min_order_value, max_discount_amount, required_points, 
            quantity, start_date, end_date, is_active, is_compensation, is_rank_up, is_campaign_only 
        } = req.body;

        if (discount_value <= 0) {
             return res.status(400).json({ success: false, message: "Mức giảm phải lớn hơn 0" });
        }
        
        const startDate = new Date(start_date);
        const endDate = new Date(end_date);
        if (endDate <= startDate) {
            return res.status(400).json({ success: false, message: "Thời gian kết thúc phải lớn hơn thời gian bắt đầu" });
        }

        const [existing] = await db.query('SELECT id FROM vouchers WHERE code = ? AND id != ?', [code.toUpperCase(), id]);
        if (existing.length > 0) {
            return res.status(409).json({ success: false, message: "Mã code đã tồn tại ở chiến dịch khác." });
        }

        const finalStartDate = start_date ? (start_date.includes(':') ? start_date : `${start_date} 00:00:00`) : null;
        const finalEndDate = end_date ? (end_date.includes(':') ? end_date : `${end_date} 23:59:59`) : null;

        const [result] = await db.query(
            `UPDATE vouchers 
             SET code = ?, name = ?, discount_value = ?, discount_type = ?, 
                 required_points = ?, min_order_value = ?, max_discount_amount = ?, 
                 quantity = ?, start_date = ?, end_date = ?, is_active = ?, is_compensation = ?, is_rank_up = ?, is_campaign_only = ? 
             WHERE id = ?`,
            [
                code.toUpperCase(), name, discount_value, discount_type, 
                required_points || 0, min_order_value || 0, max_discount_amount || null, 
                quantity, finalStartDate, finalEndDate, is_active, is_compensation || false, is_rank_up || false, is_campaign_only || false, id
            ]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: "Không tìm thấy voucher để cập nhật" });
        }

        res.status(200).json({ success: true, message: "Cập nhật khuyến mãi thành công!" });
    } catch (error) {
        console.error("Lỗi cập nhật voucher:", error);
        res.status(500).json({ success: false, message: "Lỗi server khi cập nhật voucher" });
    }
};

// 4. Xóa/Vô hiệu hóa Voucher
const deleteVoucher = async (req, res) => {
    try {
        await db.query('UPDATE vouchers SET is_active = FALSE WHERE id = ?', [req.params.id]);
        res.status(200).json({ success: true, message: "Đã vô hiệu hóa voucher" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Lỗi server" });
    }
};

// 5. Lấy danh sách Voucher đang hiển thị (Cho trang Ưu Đãi)
const getActiveVouchers = async (req, res) => {
    try {
        const [vouchers] = await db.query(`
            SELECT * FROM vouchers
            WHERE quantity > 0
              AND is_active = TRUE
              AND is_compensation = FALSE
              AND is_rank_up = FALSE
              AND is_campaign_only = FALSE
              AND (start_date IS NULL OR NOW() >= start_date)
              AND (end_date IS NULL OR NOW() <= end_date)
            ORDER BY id DESC
        `);
        res.status(200).json(vouchers);
    } catch (error) {
        console.error("Lỗi lấy voucher active:", error);
        res.status(500).json({ success: false, message: "Lỗi server" });
    }
};

// 6. Khách hàng Lưu mã (Claim) hoặc Đổi điểm
const claimVoucher = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const userId = req.user.id;
        const { voucher_id } = req.body;

        const [vouchers] = await conn.query('SELECT quantity, required_points, end_date FROM vouchers WHERE id = ?', [voucher_id]);
        if (vouchers.length === 0) throw new Error("Voucher không tồn tại");

        const voucher = vouchers[0];

        if (voucher.quantity !== null && voucher.quantity <= 0) {
            throw new Error("Voucher này đã hết lượt phát hành");
        }

        if (voucher.end_date && new Date(voucher.end_date) < new Date()) {
            throw new Error("Voucher này đã hết hạn");
        }

        const [existing] = await conn.query('SELECT id FROM user_vouchers WHERE user_id = ? AND voucher_id = ?', [userId, voucher_id]);
        if (existing.length > 0) throw new Error("Bạn đã lưu mã này rồi");

        // Xử lý trừ điểm nếu Voucher yêu cầu đổi bằng điểm (Quy trình Tích điểm thưởng)
        if (voucher.required_points > 0) {
            const [users] = await conn.query('SELECT reward_points FROM users WHERE id = ?', [userId]);
            if (users[0].reward_points < voucher.required_points) {
                throw new Error("Bạn không đủ điểm để đổi mã này");
            }
            await conn.query('UPDATE users SET reward_points = reward_points - ? WHERE id = ?', [voucher.required_points, userId]);
        }

        // Lưu vào ví user
        await conn.query('INSERT INTO user_vouchers (user_id, voucher_id, is_used) VALUES (?, ?, FALSE)', [userId, voucher_id]);

        // Giảm số lượng voucher
        if (voucher.quantity !== null) {
            await conn.query('UPDATE vouchers SET quantity = quantity - 1 WHERE id = ?', [voucher_id]);
        }

        await conn.commit();
        res.status(200).json({ success: true, message: "Lưu mã thành công" });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi lưu voucher:", error);
        res.status(400).json({ success: false, message: error.message || "Lỗi server" });
    } finally {
        conn.release();
    }
};

// 7. Lấy danh sách Ví Voucher cá nhân của User
const getMyVouchers = async (req, res) => {
    try {
        const userId = req.user.id;
        const [myVouchers] = await db.query(`
            SELECT uv.id as user_voucher_id, uv.is_used, v.*
            FROM user_vouchers uv
            JOIN vouchers v ON uv.voucher_id = v.id
            WHERE uv.user_id = ?
            ORDER BY uv.is_used ASC, uv.id DESC
        `, [userId]);
        res.status(200).json(myVouchers);
    } catch (error) {
        console.error("Lỗi lấy ví voucher:", error);
        res.status(500).json({ success: false, message: "Lỗi server" });
    }
};

// 8. Tính toán áp dụng Voucher lúc Checkout
const applyVoucher = async (req, res) => {
    try {
        const userId = req.user.id; // Lấy ID người dùng
        const { code, total_order_value,shipping_fee } = req.body;

        if (!code || total_order_value === undefined) {
            return res.status(400).json({ success: false, message: "Vui lòng cung cấp mã giảm giá và tổng giá trị đơn hàng!" });
        }

        // BẢO MẬT: Chỉ lấy Voucher nếu khách hàng ĐÃ LƯU vào ví và CHƯA SỬ DỤNG
        const [vouchers] = await db.query(`
            SELECT v.*, uv.id as user_voucher_id 
            FROM vouchers v
            JOIN user_vouchers uv ON v.id = uv.voucher_id
            WHERE v.code = ? 
              AND uv.user_id = ?
              AND uv.is_used = FALSE
              AND v.is_active = TRUE
              AND NOW() >= v.start_date 
              AND NOW() <= v.end_date
        `, [code.toUpperCase(), userId]);

        if (vouchers.length === 0) {
            return res.status(404).json({ success: false, message: "Mã giảm giá không hợp lệ, đã hết hạn hoặc bạn chưa lưu mã này vào ví!" });
        }

        const voucher = vouchers[0];

        if (Number(total_order_value) < Number(voucher.min_order_value)) {
            return res.status(400).json({ 
                success: false, 
                message: `Đơn hàng chưa đạt tối thiểu (${Number(voucher.min_order_value).toLocaleString()}đ) để dùng mã này!` 
            });
        }

        let discountValue = 0;
        
        if (voucher.discount_type === 'PERCENT') {

        discountValue =
            Number(total_order_value) *
            Number(voucher.discount_value) / 100;

        if (
            voucher.max_discount_amount &&
            discountValue > Number(voucher.max_discount_amount)
        ) {
            discountValue = Number(voucher.max_discount_amount);
        }

        }
        else if (voucher.discount_type === 'FREE_SHIPPING') {
            if (Number(voucher.discount_value) === 0) {
                // freeship toàn bộ
                discountValue = Number(shipping_fee);
            } else {
                // freeship tối đa X đồng
                discountValue = Math.min(
                    Number(shipping_fee),
                    Number(voucher.discount_value)
                );
            }
        }
            else {
                discountValue = Number(voucher.discount_value);
            }

        if (discountValue > Number(total_order_value)) {
            discountValue = Number(total_order_value);
        }

        return res.status(200).json({
            success: true,
            message: "Áp dụng mã giảm giá thành công!",
            discountValue: discountValue,
            voucher: {
                id: voucher.id,
                code: voucher.code,
                name: voucher.name
            }
        });

    } catch (error) {
        console.error("Lỗi khi áp dụng voucher:", error);
        res.status(500).json({ success: false, message: "Lỗi server khi áp dụng mã giảm giá." });
    }
};

const getCompensationVouchers = async (req, res) => {
    try {
        // Chỉ lấy các voucher còn hạn, đang active và được đánh dấu là voucher đền bù
        const [vouchers] = await db.query(
            `SELECT * FROM vouchers 
             WHERE is_active = TRUE 
             AND is_compensation = TRUE 
             AND end_date >= NOW()`
        );
        res.status(200).json({ success: true, data: vouchers });
    } catch (error) {
        console.error("Lỗi khi lấy voucher đền bù:", error);
        res.status(500).json({ success: false, message: "Lỗi server" });
    }
};

module.exports = {
    getAllVouchers, createVoucher, updateVoucher, deleteVoucher, getVoucherCampaign,
    getActiveVouchers, claimVoucher, getMyVouchers, applyVoucher, getCompensationVouchers
};