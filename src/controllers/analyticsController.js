const db = require('../config/db');

const getOverview = async (req, res) => {
    try {
        const { branch_id, startDate, endDate } = req.query;
        let whereClause = '1=1';
        let params = [];

        if (branch_id) {
            whereClause += ' AND branch_id = ?';
            params.push(branch_id);
        }
        
        // For today, we query `orders`. For past, we query `daily_statistics`
        // But for simplicity of this overview, we can sum `daily_statistics` 
        // AND add today's live data.
        
        // Let's just query everything from daily_statistics and live data
        let statsQuery = `
            SELECT 
                SUM(total_revenue) as total_revenue,
                SUM(successful_orders) as successful_orders,
                SUM(cancelled_orders) as cancelled_orders,
                SUM(new_customers) as new_customers
            FROM daily_statistics
            WHERE ${whereClause}
        `;
        
        let liveQuery = `
            SELECT 
                SUM(CASE WHEN status = 'COMPLETED' THEN total_amount ELSE 0 END) as total_revenue,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) as successful_orders,
                SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_orders
            FROM orders
            WHERE DATE(created_at) = CURDATE() AND ${whereClause}
        `;
        
        if (startDate && endDate) {
            statsQuery += ' AND date >= ? AND date <= ?';
            params.push(startDate, endDate);
            
            // If date range doesn't include today, skip live query
            const isTodayInRange = new Date() >= new Date(startDate) && new Date(new Date().toDateString()) <= new Date(endDate);
            if (!isTodayInRange) {
                liveQuery = null;
            } else {
                liveQuery = `
                    SELECT 
                        SUM(CASE WHEN status = 'COMPLETED' THEN total_amount ELSE 0 END) as total_revenue,
                        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) as successful_orders,
                        SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_orders
                    FROM orders
                    WHERE DATE(created_at) = CURDATE() AND ${whereClause}
                `;
            }
        }

        const [stats] = await db.query(statsQuery, params);
        
        let liveData = { total_revenue: 0, successful_orders: 0, cancelled_orders: 0, new_customers: 0 };
        if (liveQuery) {
            // params for live query is only branch_id if provided
            const liveParams = branch_id ? [branch_id] : [];
            const [live] = await db.query(liveQuery, liveParams);
            if (live.length > 0) liveData = live[0];
            
            // new customers live
            const newCustLiveQuery = `
                SELECT COUNT(DISTINCT user_id) as new_customers
                FROM orders o
                WHERE DATE(created_at) = CURDATE()
                AND user_id IS NOT NULL
                AND user_id NOT IN (
                    SELECT user_id FROM orders WHERE DATE(created_at) < CURDATE() AND user_id IS NOT NULL
                )
                ${branch_id ? 'AND branch_id = ?' : ''}
            `;
            const [newCustLive] = await db.query(newCustLiveQuery, branch_id ? [branch_id] : []);
            liveData.new_customers = newCustLive[0]?.new_customers || 0;
        }

        const historical = stats[0] || {};
        
        res.status(200).json({
            success: true,
            data: {
                total_revenue: Number(historical.total_revenue || 0) + Number(liveData.total_revenue || 0),
                successful_orders: Number(historical.successful_orders || 0) + Number(liveData.successful_orders || 0),
                cancelled_orders: Number(historical.cancelled_orders || 0) + Number(liveData.cancelled_orders || 0),
                new_customers: Number(historical.new_customers || 0) + Number(liveData.new_customers || 0)
            }
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

const getRevenueChart = async (req, res) => {
    try {
        const { branch_id, days = 7 } = req.query;
        let whereClause = '1=1';
        let params = [];

        if (branch_id) {
            whereClause += ' AND branch_id = ?';
            params.push(branch_id);
        }

        params.push(Number(days));

        const query = `
            SELECT date, SUM(total_revenue) as revenue
            FROM daily_statistics
            WHERE ${whereClause} AND date >= SUBDATE(CURDATE(), ?)
            GROUP BY date
            ORDER BY date ASC
        `;
        const [data] = await db.query(query, params);
        
        // Get today's live data
        let liveParams = [];
        if (branch_id) liveParams.push(branch_id);
        const [live] = await db.query(`
            SELECT CURDATE() as date, SUM(total_amount) as revenue
            FROM orders
            WHERE DATE(created_at) = CURDATE() AND status = 'COMPLETED' ${branch_id ? 'AND branch_id = ?' : ''}
        `, liveParams);

        if (live[0] && live[0].revenue !== null) {
            data.push(live[0]);
        }

        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

const getPeakHours = async (req, res) => {
    try {
        const { branch_id, days = 30 } = req.query;
        let whereClause = '1=1';
        let params = [];

        if (branch_id) {
            whereClause += ' AND branch_id = ?';
            params.push(branch_id);
        }
        params.push(Number(days));

        const query = `
            SELECT hour, SUM(order_count) as total_orders
            FROM hourly_statistics
            WHERE ${whereClause} AND date >= SUBDATE(CURDATE(), ?)
            GROUP BY hour
            ORDER BY hour ASC
        `;
        const [data] = await db.query(query, params);

        // Lấy thêm dữ liệu live của ngày hôm nay
        let liveParams = [];
        if (branch_id) liveParams.push(branch_id);
        const liveQuery = `
            SELECT HOUR(created_at) as hour, COUNT(id) as total_orders
            FROM orders
            WHERE DATE(created_at) = CURDATE() AND status = 'COMPLETED'
            ${branch_id ? 'AND branch_id = ?' : ''}
            GROUP BY HOUR(created_at)
        `;
        const [liveData] = await db.query(liveQuery, liveParams);

        // Gộp dữ liệu
        const hourMap = {};
        data.forEach(d => { hourMap[d.hour] = Number(d.total_orders); });
        liveData.forEach(d => {
            if (hourMap[d.hour]) hourMap[d.hour] += Number(d.total_orders);
            else hourMap[d.hour] = Number(d.total_orders);
        });

        const combinedData = Object.keys(hourMap)
            .map(h => ({ hour: Number(h), total_orders: hourMap[h] }))
            .sort((a,b) => a.hour - b.hour);

        res.status(200).json({ success: true, data: combinedData });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

const getCLV = async (req, res) => {
    try {
        const { branch_id, limit = 10 } = req.query;
        
        // Top customers by total spent
        let query = `
            SELECT u.id, u.full_name as name, u.phone as phone, SUM(o.total_amount) as total_spent, COUNT(o.id) as total_orders
            FROM orders o
            JOIN users u ON o.user_id = u.id
            WHERE o.status = 'COMPLETED' ${branch_id ? 'AND o.branch_id = ?' : ''}
            GROUP BY u.id
            ORDER BY total_spent DESC
            LIMIT ?
        `;
        
        let params = [];
        if (branch_id) params.push(branch_id);
        params.push(Number(limit));

        const [data] = await db.query(query, params);
        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

const getTopItems = async (req, res) => {
    try {
        const { branch_id, days = 30, limit = 5 } = req.query;
        
        let query = `
            SELECT f.id, f.Name as name, SUM(oi.quantity) as total_quantity, SUM(oi.quantity * oi.price) as revenue
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            JOIN foods f ON oi.food_id = f.id
            WHERE o.status = 'COMPLETED' AND o.created_at >= SUBDATE(CURDATE(), ?)
            ${branch_id ? 'AND o.branch_id = ?' : ''}
            GROUP BY f.id
            ORDER BY total_quantity DESC
            LIMIT ?
        `;
        
        let params = [Number(days)];
        if (branch_id) params.push(branch_id);
        params.push(Number(limit));

        const [data] = await db.query(query, params);
        res.status(200).json({ success: true, data });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

module.exports = {
    getOverview,
    getRevenueChart,
    getPeakHours,
    getCLV,
    getTopItems
};
