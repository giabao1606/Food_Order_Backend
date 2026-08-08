process.env.TZ = 'Asia/Ho_Chi_Minh';
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 5000;
const server = http.createServer(app);

app.use(helmet());

const apiLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // Khung thời gian: 1 phút
    max: 100, // Giới hạn tối đa 100 requests / 1 phút / 1 địa chỉ IP
    message: { success: false, message: "Hệ thống đang nhận quá nhiều yêu cầu. Vui lòng thử lại sau ít phút!" }
});
app.use('/api/', apiLimiter);
// =====================================================================

const io = new Server(server, {
    cors: {
        origin: process.env.CLIENT_URL || 'http://localhost:5173',
        methods: ['GET', 'POST', 'PUT', 'DELETE']
    }
});
app.set('io', io);

io.on('connection', (socket) => {
    console.log(`[Socket] Khách hàng/Nhân viên kết nối: ${socket.id}`);
    
    socket.on('join_user_room', (userId) => {
        socket.join(`user_${userId}`);
        console.log(`[Socket] User ${userId} đã tham gia phòng.`);
    });

    socket.on('disconnect', () => {
        console.log(`[Socket] Ngắt kết nối: ${socket.id}`);
    });
});

app.use(cors());
app.use(express.json({ limit: '50mb' })); 
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const productRoutes = require('./routes/productRoutes');
const cartRoutes = require('./routes/cartRoutes');
const orderRoutes = require('./routes/orderRoutes');
const shippingRoutes = require('./routes/shippingRoutes');
const bannerRoutes = require('./routes/bannerRoutes');
const voucherRoutes = require('./routes/voucherRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const complaintRoutes = require('./routes/complaintRoutes');
const ingredientRoutes = require('./routes/ingredientRoutes');
const recipeRoutes = require('./routes/recipeRoutes');
const stockRoutes = require('./routes/stockRoutes');
const branchRoutes = require('./routes/branchRoutes');
const toppingRoutes = require('./routes/toppingRoutes');
const memberPromotionRoutes = require('./routes/memberPromotionRoutes');
const membershipTierRoutes = require('./routes/membershipTierRoutes');
const aiRoutes = require('./routes/aiRoutes');
const feedRoutes = require('./routes/feedRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');
const campaignRoutes = require('./routes/campaignRoutes');
const uploadRoutes = require('./routes/uploadRoutes');

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/products', productRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/shipping', shippingRoutes);
app.use('/api/banners', bannerRoutes);
app.use('/api/vouchers', voucherRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/complaints', complaintRoutes);
app.use('/api/ingredients', ingredientRoutes);
app.use('/api/recipes', recipeRoutes);
app.use('/api/stock', stockRoutes);
app.use('/api/branches', branchRoutes);
app.use('/api/toppings', toppingRoutes);
app.use('/api/member-promotions', memberPromotionRoutes);
app.use('/api/membership-tiers', membershipTierRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api', feedRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api', campaignRoutes);
app.use('/api/upload', uploadRoutes);

app.get('/api/test-cron', async (req, res) => {
    try {
        const { aggregateYesterdayData } = require('./jobs/analyticsCron');
        await aggregateYesterdayData();
        res.json({ success: true, message: 'Đã tổng hợp dữ liệu thành công!' });
    } catch (e) {
        res.status(500).json({ success: false, message: 'Lỗi khi tổng hợp dữ liệu', error: e.message });
    }
});
// ----------------------------

const { startAnalyticsCron } = require('./jobs/analyticsCron');
const { startOrderCron } = require('./cron/orderCron');
const { startCampaignCron } = require('./cron/campaignCron');

startOrderCron();
startAnalyticsCron();
startCampaignCron();

server.listen(PORT, () => {
    console.log(`🚀 Server đang chạy tại cổng http://localhost:${PORT}`);
    startAnalyticsCron();
    startOrderCron();
});