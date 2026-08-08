const cron = require('node-cron');
const db = require('../config/db');

// Cron job quét mỗi phút
const startOrderCron = () => {
    cron.schedule('* * * * *', async () => {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            // Tìm các đơn hàng PENDING & UNPAID quá 15 phút
            const [ordersToCancel] = await conn.query(`
                SELECT id, user_id, branch_id, voucher_id, order_type 
                FROM orders 
                WHERE status = 'PENDING' 
                  AND (
                      (payment_method = 'VNPAY' AND payment_status = 'UNPAID') OR 
                      (payment_method = 'VNPAY_DEPOSIT' AND deposit_status = 'UNPAID')
                  )
                  AND created_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE)
            `);

            if (ordersToCancel.length > 0) {
                console.log(`[Cronjob] Hủy tự động ${ordersToCancel.length} đơn hàng quá hạn thanh toán.`);

                for (const order of ordersToCancel) {
                    const orderId = order.id;
                    const userId = order.user_id;

                    // Hủy đơn
                    await conn.query('UPDATE orders SET status = "CANCELLED", cancelled_by = "SYSTEM", cancel_reason = "Quá hạn thanh toán 15 phút" WHERE id = ?', [orderId]);

                    // Hoàn voucher nếu có
                    if (order.voucher_id) {
                        await conn.query(`UPDATE user_vouchers SET is_used = FALSE, used_date = NULL, order_id = NULL WHERE user_id = ? AND voucher_id = ? AND order_id = ?`, [userId, order.voucher_id, orderId]);
                    }

                    // Thông báo cho User
                    const title = 'Đơn hàng đã bị hủy';
                    const message = `Đơn hàng #${orderId} của bạn đã bị hệ thống tự động hủy do quá hạn thanh toán 15 phút.`;
                    const [notif] = await conn.query(`INSERT INTO notifications (user_id, title, message, type, target_id, is_read, created_at) VALUES (?, ?, ?, 'ORDER', ?, FALSE, NOW())`, [userId, title, message, orderId]);

                }
            }
            await conn.commit();
        } catch (error) {
            console.error('[Cronjob] Lỗi khi quét đơn hàng:', error);
            await conn.rollback();
        } finally {
            conn.release();
        }
    });
};

module.exports = { startOrderCron };
