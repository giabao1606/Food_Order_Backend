const cron = require('node-cron');
const db = require('../config/db');

// Helper for sending messages to Telegram
const sendTelegramMessage = async (message) => {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    
    if (!token || !chatId) {
        console.log("Telegram Bot Token or Chat ID is missing. Skipping telegram report.");
        return;
    }

    try {
        const axios = require('axios');
        await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
            chat_id: chatId,
            text: message,
            parse_mode: 'HTML'
        });
    } catch (error) {
        console.error("Failed to send Telegram message:", error.message);
    }
};

const aggregateYesterdayData = async () => {
    console.log("[CRON] Bắt đầu tổng hợp dữ liệu doanh thu ngày hôm qua...");
    
    try {
        // Query to get data for yesterday (including branches with 0 orders)
        const query = `
            SELECT 
                b.id AS branch_id,
                b.name AS branch_name,
                COUNT(o.id) AS total_orders,
                SUM(CASE WHEN o.status = 'COMPLETED' THEN 1 ELSE 0 END) AS successful_orders,
                SUM(CASE WHEN o.status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled_orders,
                SUM(CASE WHEN o.status = 'COMPLETED' THEN o.total_amount ELSE 0 END) AS total_revenue
            FROM branches b
            LEFT JOIN orders o ON b.id = o.branch_id AND DATE(o.created_at) = SUBDATE(CURDATE(), 1)
            WHERE b.is_active = 1
            GROUP BY b.id;
        `;
        
        const [dailyStats] = await db.query(query);

        // Get new customers for yesterday by branch
        const newCustQuery = `
            SELECT branch_id, COUNT(DISTINCT user_id) as new_customers
            FROM orders o
            WHERE DATE(created_at) = SUBDATE(CURDATE(), 1)
            AND user_id IS NOT NULL
            AND user_id NOT IN (
                SELECT user_id FROM orders WHERE DATE(created_at) < SUBDATE(CURDATE(), 1) AND user_id IS NOT NULL
            )
            GROUP BY branch_id;
        `;
        const [newCustomersStats] = await db.query(newCustQuery);
        const date = new Date();
        date.setDate(date.getDate()-1);
        const formatted = date.toLocaleDateString('vi-VN');
        let reportMessage = `📊 <b>BÁO CÁO DOANH THU NGÀY ${formatted} </b>\n\n`;

        // Upsert into daily_statistics
        for (const stat of dailyStats) {
            let newCustCount = 0;
            const custMatch = newCustomersStats.find(c => c.branch_id === stat.branch_id);
            if (custMatch) newCustCount = custMatch.new_customers;

            await db.query(`
                INSERT INTO daily_statistics 
                (date, branch_id, total_revenue, total_orders, successful_orders, cancelled_orders, new_customers)
                VALUES (SUBDATE(CURDATE(), 1), ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE 
                total_revenue = VALUES(total_revenue),
                total_orders = VALUES(total_orders),
                successful_orders = VALUES(successful_orders),
                cancelled_orders = VALUES(cancelled_orders),
                new_customers = VALUES(new_customers)
            `, [stat.branch_id, stat.total_revenue || 0, stat.total_orders, stat.successful_orders, stat.cancelled_orders, newCustCount]);

            reportMessage += `🏨 <b>Chi nhánh ${stat.branch_id}</b>\n`;
            reportMessage += `- Doanh thu: ${Number(stat.total_revenue || 0).toLocaleString('vi-VN')}đ\n`;
            reportMessage += `- Đơn thành công: ${stat.successful_orders}\n`;
            reportMessage += `- Đơn bị hủy: ${stat.cancelled_orders}\n`;
            reportMessage += `- Khách hàng mới: ${newCustCount}\n\n`;
        }

        // Aggregate Peak Hours for yesterday
        const hourlyQuery = `
            SELECT 
                branch_id,
                HOUR(created_at) AS hour,
                COUNT(id) AS order_count,
                SUM(total_amount) AS revenue
            FROM orders
            WHERE DATE(created_at) = SUBDATE(CURDATE(), 1) AND status = 'COMPLETED'
            GROUP BY branch_id, HOUR(created_at);
        `;
        const [hourlyStats] = await db.query(hourlyQuery);

        for (const stat of hourlyStats) {
            await db.query(`
                INSERT INTO hourly_statistics (date, hour, branch_id, order_count, revenue)
                VALUES (SUBDATE(CURDATE(), 1), ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                order_count = VALUES(order_count),
                revenue = VALUES(revenue)
            `, [stat.hour, stat.branch_id, stat.order_count, stat.revenue || 0]);
        }
        
        console.log("[CRON] Tổng hợp dữ liệu thành công.");
        
        if (dailyStats.length > 0) {
            await sendTelegramMessage(reportMessage);
        }

    } catch (error) {
        console.error("[CRON] Lỗi tổng hợp dữ liệu:", error);
        await sendTelegramMessage(`❌ Lỗi chạy Cronjob tổng hợp dữ liệu: ${error.message}`);
    }
};

// Schedule job to run at 02:00 AM every day
const startAnalyticsCron = () => {
    cron.schedule('0 2 * * *', () => {
        aggregateYesterdayData();
    });
    console.log("[CRON] Analytics job scheduled at 02:00 AM daily.");
};

module.exports = { startAnalyticsCron, aggregateYesterdayData };
