const db = require('../config/db');
const { refundVNPay } = require('../services/vnpayService'); // Import hàm hoàn tiền VNPay

// ==========================================
// 1. TẠO KHIẾU NẠI (Khách hàng gọi)
// ==========================================
const createComplaint = async (req, res) => {
    try {
        const userId = req.user.id;
        const { order_id, reason, note, image_evidence } = req.body;

        if (!order_id || !reason) return res.status(400).json({ success: false, message: 'Thiếu thông tin bắt buộc' });

        const [orders] = await db.query('SELECT branch_id FROM orders WHERE id = ? AND user_id = ?', [order_id, userId]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        
        const branchId = orders[0].branch_id;

        const [result] = await db.query(
            'INSERT INTO complaints (user_id, order_id, branch_id, complaint_text, user_note, image_evidence, status, created_at) VALUES (?, ?, ?, ?, ?, ?, "PENDING", NOW())',
            [userId, order_id, branchId, reason, note || null, image_evidence || null]
        );

        const io = req.app.get('io');
        if (io) io.emit('new_complaint_admin', { branch_id: branchId, message: `Có khiếu nại mới cho đơn hàng #${order_id}` });

        res.status(201).json({ success: true, message: 'Gửi khiếu nại thành công!', id: result.insertId });
    } catch (error) {
        console.error('Lỗi createComplaint:', error);
        res.status(500).json({ success: false, message: 'Lỗi server khi tạo khiếu nại' });
    }
};

// ==========================================
// 2. LẤY KHIẾU NẠI CÁ NHÂN (Khách hàng gọi)
// ==========================================
const getMyComplaints = async (req, res) => {
    try {
        // Bí quyết: Alias c.resolution AS resolution_type để Frontend lấy dữ liệu bình thường
        const [complaints] = await db.query('SELECT c.*, c.resolution AS resolution_type FROM complaints c WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
        res.status(200).json({ success: true, data: complaints });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// ==========================================
// 3. LẤY DANH SÁCH (Cho Quản lý / Admin)
// ==========================================
const getAllComplaints = async (req, res) => {
    try {
        const managerBranchId = req.user.branch_id;
        const role = req.user.role;

        // Bí quyết: Alias c.resolution AS resolution_type để Frontend lấy dữ liệu bình thường
        let query = `
            SELECT c.*, c.resolution AS resolution_type, o.payment_method, b.name AS branch_name 
            FROM complaints c 
            JOIN orders o ON c.order_id = o.id 
            LEFT JOIN branches b ON c.branch_id = b.id
        `;
        let params = [];

        // Nếu là Manager, chỉ xem chi nhánh của mình
        if (role === 'MANAGER') {
            query += ` WHERE c.branch_id = ?`;
            params.push(managerBranchId);
        }

        query += ` ORDER BY c.created_at DESC`;

        const [complaints] = await db.query(query, params);
        res.status(200).json({ success: true, data: complaints });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// ==========================================
// 4. XỬ LÝ KHIẾU NẠI (Admin / Manager)
// ==========================================
const resolveComplaint = async (req, res) => {
    const conn = await db.getConnection();
    try {
        const { id } = req.params;
        const role = req.user.role;
        const managerBranchId = req.user.branch_id;
        
        // Nhận dữ liệu từ Frontend
        const { 
            status,             
            resolutions,       
            adminNote,          
            voucherId,          
            refundEvidence,     
            faultyItemIds,      
            refundAmount,       
            rewardPoints        
        } = req.body;

        const [checkComplaint] = await conn.query('SELECT user_id, branch_id, order_id FROM complaints WHERE id = ?', [id]);
        if (checkComplaint.length === 0) throw new Error('Không tìm thấy khiếu nại.');
        
        const complaint = checkComplaint[0];

        // Manager không được xử lý khiếu nại của chi nhánh khác
        if (role === 'MANAGER' && complaint.branch_id !== managerBranchId) {
            throw new Error('Bạn không có quyền can thiệp khiếu nại ở chi nhánh khác!');
        }

        await conn.beginTransaction();

        // Lấy thông tin đơn hàng gốc
        const [oldOrders] = await conn.query('SELECT * FROM orders WHERE id = ?', [complaint.order_id]);
        if (oldOrders.length === 0) throw new Error('Đơn hàng gốc không tồn tại.');
        const oldOrder = oldOrders[0];

        let newOrderId = null;

        // ==========================================
        // TRƯỜNG HỢP: TỪ CHỐI KHIẾU NẠI
        // ==========================================
        if (status === 'REJECTED') {
            if (!adminNote) throw new Error('Vui lòng nhập lý do từ chối để gửi cho khách.');
        } 
        
        // ==========================================
        // TRƯỜNG HỢP: PHÊ DUYỆT ĐỀN BÙ (RESOLVED)
        // ==========================================
        else if (status === 'RESOLVED') {
            
            // --- LOGIC 1: HOÀN TIỀN (Toàn bộ hoặc Một phần) ---
            if (resolutions && resolutions.includes('Refund')) {
                const amountToRefund = refundAmount ? Number(refundAmount) : Number(oldOrder.total_amount);
                
                if (amountToRefund <= 0) throw new Error('Số tiền hoàn trả phải lớn hơn 0.');
                if (amountToRefund > Number(oldOrder.total_amount)) throw new Error('Số tiền hoàn không được lớn hơn tổng giá trị đơn hàng.');

                // Nếu khách thanh toán VNPAY
                if (oldOrder.payment_method === 'VNPAY') {
                    const refundResult = await refundVNPay(oldOrder.id, amountToRefund, oldOrder.vnpay_trans_date);
                    if (refundResult.vnp_ResponseCode !== '00') {
                        throw new Error('Lỗi Cổng VNPay từ chối hoàn tiền: ' + refundResult.vnp_Message);
                    }
                } 
                // Nếu khách thanh toán COD
                else if (oldOrder.payment_method === 'COD') {
                    if (!refundEvidence) throw new Error('Vui lòng tải lên ảnh biên lai chuyển khoản thủ công cho đơn COD.');
                }

                // Cập nhật CSDL: Số tiền đã hoàn và trạng thái thanh toán (Hoàn đủ -> REFUNDED, Hoàn 1 phần -> PARTIAL_REFUND)
                const newPaymentStatus = amountToRefund >= Number(oldOrder.total_amount) ? 'REFUNDED' : 'PARTIAL_REFUND';
                await conn.query(
                    'UPDATE orders SET refund_amount = ?, payment_status = ? WHERE id = ?',
                    [amountToRefund, newPaymentStatus, oldOrder.id]
                );
            }

            // --- LOGIC 2: GIAO LẠI MÓN / ĐƠN (Tạo đơn đền bù 0đ) ---
            if (resolutions && resolutions.includes('NewOrder')) {
                if (!faultyItemIds || faultyItemIds.length === 0) {
                    throw new Error('Vui lòng tích chọn ít nhất 1 món ăn bị hỏng/thiếu để bếp chuẩn bị lại!');
                }

                // KHÔNG DÙNG CỘT is_compensation VÀ parent_order_id (Thay bằng lưu vào trường note)
                const [newOrderResult] = await conn.query(
                    `INSERT INTO orders 
                    (user_id, name, phone, branch_id, total_amount, shipping_fee, discount_amount, shipping_address, shipping_lat, shipping_lng, distance_km, status, payment_method, payment_status, note)
                    VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, 'PENDING', 'COD', 'PAID', ?)`,
                    [
                        oldOrder.user_id, oldOrder.name, oldOrder.phone, oldOrder.branch_id, 
                        oldOrder.shipping_address, oldOrder.shipping_lat, oldOrder.shipping_lng, oldOrder.distance_km, 
                        `[ĐƠN LÀM LẠI TỪ ĐƠN GỐC #${oldOrder.id} - Xử lý khiếu nại #${id}]`
                    ]
                );
                newOrderId = newOrderResult.insertId;

                // 2.2. Copy các món ăn bị lỗi sang đơn mới với giá 0đ
                const [oldItems] = await conn.query('SELECT * FROM order_items WHERE order_id = ? AND id IN (?)', [oldOrder.id, faultyItemIds]);
                for (const item of oldItems) {
                    let toppingStr = item.topping_notes;
                    if (typeof item.topping_notes === 'object' && item.topping_notes !== null) {
                        toppingStr = JSON.stringify(item.topping_notes);
                    }
                    await conn.query(
                        `INSERT INTO order_items (order_id, food_id, food_name, quantity, price, topping_notes) VALUES (?, ?, ?, ?, 0, ?)`,
                        [newOrderId, item.food_id, item.food_name, item.quantity, toppingStr]
                    );
                }

                // Bắn thông báo qua Socket cho Bếp chuẩn bị
                const io = req.app.get('io');
                if (io) {
                    io.emit('new_order_admin', { 
                        title: 'Đơn làm lại khẩn cấp!', 
                        message: `Có đơn giao bù/làm lại #${newOrderId}`, 
                        orderId: newOrderId, 
                        branchId: oldOrder.branch_id 
                    });
                }
            }

            // --- LOGIC 3: TẶNG VOUCHER ĐỀN BÙ ---
            if (resolutions && resolutions.includes('Voucher') && voucherId) {
                await conn.query(
                    'INSERT INTO user_vouchers (user_id, voucher_id, is_used, created_at) VALUES (?, ?, FALSE, NOW())',
                    [complaint.user_id, voucherId]
                );
            }

            // --- LOGIC 4: TẶNG ĐIỂM THÀNH VIÊN ---
            if (resolutions && resolutions.includes('AddPoints') && rewardPoints) {
                if (Number(rewardPoints) <= 0) throw new Error('Số điểm tặng phải lớn hơn 0.');
                await conn.query('UPDATE users SET reward_points = reward_points + ? WHERE id = ?', [Number(rewardPoints), complaint.user_id]);
            }
        }

        // ==========================================
        // CẬP NHẬT DỮ LIỆU KHIẾU NẠI VÀ GỬI THÔNG BÁO
        // ==========================================
        
        // CHỈ DÙNG CÁC CỘT ĐÃ CÓ (resolution, refund_evidence), ĐỊNH DẠNG resolution SẼ TỰ ĐỘNG CHUYỂN THÀNH JSON CHUẨN ["NewOrder"]
        const finalVoucherId = (resolutions && resolutions.includes('Voucher') && voucherId) ? voucherId : null;

        await conn.query(
            'UPDATE complaints SET status = ?, resolution = ?, admin_note = ?, refund_evidence = ?, compensation_voucher_id = ?, resolved_at = NOW() WHERE id = ?',
            [status, JSON.stringify(resolutions || []), adminNote || null, refundEvidence || null, finalVoucherId, id]
        );

        // Tạo thông điệp gửi cho Khách hàng
        let notifMsg = ``;
        if (status === 'RESOLVED') {
            notifMsg = `Khiếu nại cho đơn hàng #${complaint.order_id} đã được phê duyệt.`;
            if (resolutions.includes('Refund')) notifMsg += ' Cửa hàng đã thực hiện hoàn tiền cho bạn.';
            if (resolutions.includes('NewOrder')) notifMsg += ' Một đơn hàng làm lại (0đ) đang được chế biến.';
            if (resolutions.includes('Voucher')) notifMsg += ' Đã gửi tặng 1 Voucher xin lỗi vào ví của bạn.';
            if (resolutions.includes('AddPoints')) notifMsg += ` Tặng kèm ${rewardPoints} điểm thành viên.`;
        } else if (status === 'REJECTED') {
            notifMsg = `Khiếu nại cho đơn hàng #${complaint.order_id} không hợp lệ. Lý do: ${adminNote}`;
        }

        await conn.query(
            `INSERT INTO notifications (user_id, title, message, type, target_id, is_read, created_at) VALUES (?, ?, ?, 'COMPLAINT', ?, FALSE, NOW())`,
            [complaint.user_id, 'Cập nhật khiếu nại', notifMsg, id]
        );

        await conn.commit();

        // Đẩy thông báo Real-time cho khách
        const io = req.app.get('io');
        if (io) {
            io.to(`user_${complaint.user_id}`).emit('new_notification', { title: 'Kết quả khiếu nại', message: notifMsg });
            io.to(`user_${complaint.user_id}`).emit('complaint_updated', { orderId: complaint.order_id, status });
        }

        res.status(200).json({ success: true, message: 'Đã xử lý khiếu nại thành công!' });

    } catch (error) {
        await conn.rollback();
        console.error("Lỗi resolveComplaint:", error);
        res.status(500).json({ success: false, message: error.message || 'Lỗi hệ thống khi xử lý khiếu nại' });
    } finally {
        conn.release();
    }
};

module.exports = { 
    createComplaint, 
    getMyComplaints, 
    getAllComplaints, 
    resolveComplaint 
};