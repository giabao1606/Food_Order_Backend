const cron = require('node-cron');
const db = require('../config/db');

const startCampaignCron = () => {
    // Chạy mỗi phút
    cron.schedule('* * * * *', async () => {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            // 1. KÍCH HOẠT CAMPAIGN ĐẾN GIỜ (SCHEDULED -> RUNNING)
            const [campaignsToStart] = await conn.query(`
                SELECT id, name FROM campaigns 
                WHERE status = 'SCHEDULED' AND start_time <= NOW()
            `);

            if (campaignsToStart.length > 0) {
                console.log(`[Campaign Cron] Kích hoạt ${campaignsToStart.length} campaign.`);
                for (const camp of campaignsToStart) {
                    await conn.query('UPDATE campaigns SET status = "RUNNING" WHERE id = ?', [camp.id]);
                    
                    // Lấy notification text
                    const [notifItems] = await conn.query(`
                        SELECT id, notification_text FROM campaign_items 
                        WHERE campaign_id = ? AND item_type = 'NOTIFICATION' AND notification_sent = 0
                    `, [camp.id]);

                    if (notifItems.length > 0) {
                        for (const nItem of notifItems) {
                            if (nItem.notification_text) {
                                // Gửi thông báo cho TẤT CẢ user (có thể tối ưu sau)
                                await conn.query(`
                                    INSERT INTO notifications (user_id, title, message, type, campaign_id, is_read, created_at)
                                    SELECT id, 'Chiến dịch mới bắt đầu!', ?, 'SYSTEM', ?, FALSE, NOW() FROM users
                                `, [nItem.notification_text, camp.id]);

                                await conn.query('UPDATE campaign_items SET notification_sent = 1 WHERE id = ?', [nItem.id]);
                            }
                        }
                    }

                    // Kích hoạt Banner nếu cần (ví dụ update banners table)
                    await conn.query(`
                        UPDATE banners SET is_active = 1 
                        WHERE id IN (SELECT item_id FROM campaign_items WHERE campaign_id = ? AND item_type = 'BANNER')
                    `, [camp.id]);

                    // Kích hoạt Feed (nếu có trường status)
                    await conn.query(`
                        UPDATE posts SET status = 'ACTIVE' 
                        WHERE id IN (SELECT item_id FROM campaign_items WHERE campaign_id = ? AND item_type = 'FEED')
                        AND status = 'HIDDEN'
                    `, [camp.id]);

                    // Tự động phát Voucher vào ví của tất cả người dùng
                    const [voucherItems] = await conn.query(`
                        SELECT item_id FROM campaign_items 
                        WHERE campaign_id = ? AND item_type = 'VOUCHER'
                    `, [camp.id]);

                    if (voucherItems.length > 0) {
                        for (const v of voucherItems) {
                            await conn.query(`
                                INSERT IGNORE INTO user_vouchers (user_id, voucher_id, is_used)
                                SELECT id, ?, FALSE FROM users
                            `, [v.item_id]);
                        }
                    }
                }
            }

            // 2. KẾT THÚC CAMPAIGN HẾT GIỜ (RUNNING -> COMPLETED)
            const [campaignsToEnd] = await conn.query(`
                SELECT id, name FROM campaigns 
                WHERE status = 'RUNNING' AND end_time <= NOW()
            `);

            if (campaignsToEnd.length > 0) {
                console.log(`[Campaign Cron] Kết thúc ${campaignsToEnd.length} campaign.`);
                for (const camp of campaignsToEnd) {
                    await conn.query('UPDATE campaigns SET status = "COMPLETED" WHERE id = ?', [camp.id]);

                    // Ẩn Banner
                    await conn.query(`
                        UPDATE banners SET is_active = 0 
                        WHERE id IN (SELECT item_id FROM campaign_items WHERE campaign_id = ? AND item_type = 'BANNER')
                    `, [camp.id]);
                }
            }

            await conn.commit();
        } catch (error) {
            console.error('[Campaign Cron] Lỗi:', error);
            await conn.rollback();
        } finally {
            conn.release();
        }
    });
};

module.exports = { startCampaignCron };
