const db = require('../config/db');
const { createVNPayUrl, sortObject } = require('../config/vnpay');
const qs = require('qs');
const { findNearestBranch } = require('../services/branchService');
const { refundVNPay } = require('../services/vnpayService'); 
const crypto = require('crypto');
const { checkStockAvailability, deductInventoryForOrder, restoreInventoryForOrder } = require('../services/inventoryHelper');
const { sendAlertEmail } = require('../services/emailService');
const axios = require('axios');

// Hàm kiểm tra và gửi cảnh báo hủy đơn
const checkCancelAlert = async (connection, branchId) => {
    try {
        const [rows] = await connection.query(
            `SELECT COUNT(*) as count FROM orders WHERE branch_id = ? AND status = 'CANCELLED' AND created_at >= NOW() - INTERVAL 1 HOUR`,
            [branchId]
        );
        if (rows[0].count >= 5) {
            const [branchInfo] = await connection.query(`SELECT name FROM branches WHERE id = ?`, [branchId]);
            const branchName = branchInfo.length > 0 ? branchInfo[0].name : `ID: ${branchId}`;
            const subject = `[CẢNH BÁO] Hủy Đơn Hàng Loạt - Chi Nhánh ${branchName}`;
            const content = `
                <h2>Phát hiện hủy đơn hàng loạt</h2>
                <p>Chi nhánh <strong>${branchName}</strong> đã có <strong>${rows[0].count}</strong> đơn hàng bị hủy trong vòng 1 giờ qua.</p>
                <p>Vui lòng kiểm tra lại tình hình vận hành của chi nhánh (Thiếu món, quá tải, hoặc lỗi hệ thống).</p>
            `;
            sendAlertEmail(subject, content);
        }
    } catch (e) {
        console.error('Lỗi checkCancelAlert:', e);
    }
};

const createOrder = async (req, res) => {
    const conn = await db.getConnection(); 
    try {
        const id_user = req.user.id;
        const { address, shipping_lat, shipping_lng, paymentMethod, voucher_id, note, name, phone, branch_id, order_type, reservation_time, guest_count, is_table_only, delivery_duration } = req.body;

        if (order_type === 'DELIVERY' && (!address || !shipping_lat || !shipping_lng)) {
            return res.status(400).json({ success: false, message: 'Thiếu thông tin địa chỉ hoặc tọa độ giao hàng' });
        }
        if (order_type === 'PICKUP' && !branch_id) {
            return res.status(400).json({ success: false, message: 'Thiếu thông tin chi nhánh để nhận tại quầy' });
        }

        await conn.beginTransaction();

        // 1. TÌM GIỎ HÀNG (ĐÃ FIX: Bỏ điều kiện lọc branch_id để chống lệch pha dữ liệu)
        const [carts] = await conn.query('SELECT id, branch_id FROM carts WHERE user_id = ? LIMIT 1', [id_user]);
        
        let id_cart = null;
        let finalBranchId = branch_id || 1;

        if (carts.length > 0 && !is_table_only) {
            id_cart = carts[0].id;
            // Ưu tiên lấy chính xác branch_id gắn liền với giỏ hàng trong Database
            if (carts[0].branch_id) {
                finalBranchId = carts[0].branch_id;
            }
        }
        if (!id_cart && order_type !== 'DINE_IN') {
            throw new Error('Giỏ hàng của bạn tại chi nhánh này đang trống.');
        }

        // 2. KIỂM TRA SỨC CHỨA (DÀNH CHO ĐẶT BÀN)
        if (order_type === 'DINE_IN') {
            if (!reservation_time || !guest_count) {
                throw new Error('Thiếu thời gian hoặc số lượng khách đặt bàn.');
            }
            
            const [branchInfo] = await conn.query('SELECT max_capacity, reservation_duration FROM branches WHERE id = ?', [finalBranchId]);
            if (branchInfo.length > 0) {
                const maxCapacity = branchInfo[0].max_capacity || 50;
                const durationMinutes = branchInfo[0].reservation_duration || 120;
                
                const [capacityCheck] = await conn.query(`
                    SELECT SUM(guest_count) as total_guests 
                    FROM orders 
                    WHERE branch_id = ? 
                      AND order_type = 'DINE_IN' 
                      AND status IN ('PENDING', 'CONFIRMED', 'CHECKED_IN')
                      AND reservation_time < DATE_ADD(?, INTERVAL ? MINUTE)
                      AND DATE_ADD(reservation_time, INTERVAL reservation_duration_calc MINUTE) > ?
                `.replace('reservation_duration_calc', durationMinutes), [finalBranchId, reservation_time, durationMinutes, reservation_time]);
                
                const currentGuests = capacityCheck[0].total_guests ? Number(capacityCheck[0].total_guests) : 0;
                const newGuests = Number(guest_count);
                if (currentGuests + newGuests > maxCapacity) {
                    throw new Error('Chi nhánh đã hết chỗ trong khung giờ này. Vui lòng chọn thời gian khác.');
                }
            }
        }

        // 3. TÍNH PHÍ SHIP VÀ KHOẢNG CÁCH
        let shippingFee = 0; 
        let distanceKm = 0;

        if (order_type === 'PICKUP') {
            shippingFee = 0;
            distanceKm = 0;
        } else if (order_type === 'DELIVERY') {
            const [branchInfo] = await conn.query('SELECT latitude, longitude, base_shipping_fee FROM branches WHERE id = ?', [finalBranchId]);
            if (branchInfo.length > 0) {
                shippingFee = 15000;
                const branchLat = branchInfo[0].latitude;
                const branchLng = branchInfo[0].longitude;
                if (branchInfo[0].base_shipping_fee) {
                    shippingFee = Number(branchInfo[0].base_shipping_fee);
                }
                try {
                    const TRACKASIA_API_KEY = process.env.TRACKASIA_API_KEY;
                    const url = `https://maps.track-asia.com/route/v1/moto/${shipping_lng},${shipping_lat};${branchLng},${branchLat}`;
                    const response = await axios.get(url, { params: { key: TRACKASIA_API_KEY, overview: 'false' } });

                    if (response.data && response.data.code === 'Ok' && response.data.routes.length > 0) {
                        distanceKm = parseFloat((response.data.routes[0].distance / 1000).toFixed(2));
                    } else { throw new Error("API Route lỗi"); }
                } catch (error) {
                    const R = 6371;
                    const dLat = (branchLat - shipping_lat) * (Math.PI / 180);
                    const dLon = (branchLng - shipping_lng) * (Math.PI / 180);
                    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(shipping_lat * (Math.PI / 180)) * Math.cos(branchLat * (Math.PI / 180)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
                    distanceKm = parseFloat((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
                }                
                if (distanceKm > 3) {
                    shippingFee += (Math.ceil(distanceKm - 3) * 5000);
                }
            }
        }
        let currentShippingFeeRemaining = shippingFee;
        // 3. XỬ LÝ MÓN ĂN VÀ GIÁ TOPPING
        let calculatedSubTotal = 0;
        const processedCartItems = []; 
        let calculatedDiscount = 0;

        if (id_cart) {
            const [cartItems] = await conn.query(`
                SELECT ci.food_id, ci.quantity, ci.topping_notes, f.name as food_name, f.base_price 
                FROM cart_items ci JOIN foods f ON ci.food_id = f.id WHERE ci.cart_id = ?
            `, [id_cart]);            
            
            if (cartItems.length > 0) {
                const stockCheck = await checkStockAvailability(conn, finalBranchId, cartItems);
                if (!stockCheck.isAvailable) throw new Error(stockCheck.message);

                for (let item of cartItems) {
                    let toppingPrice = 0;
                    let toppingNotesStr = '[]';                    
                    if (item.topping_notes) {
                        try {
                            let parsed = typeof item.topping_notes === 'string' ? JSON.parse(item.topping_notes) : item.topping_notes;
                            if (typeof parsed === 'string') parsed = JSON.parse(parsed);
                            toppingNotesStr = JSON.stringify(parsed);
                            if (parsed && parsed.options) {
                                parsed.options.forEach(opt => { toppingPrice += (Number(opt.price || opt.Price || 0) * Number(opt.quantity || 1)); });
                            }
                        } catch (e) {}
                    }
                    const finalUnitPrice = Number(item.base_price) + toppingPrice;
                    calculatedSubTotal += (finalUnitPrice * item.quantity);
                    processedCartItems.push({ ...item, finalUnitPrice: finalUnitPrice, toppingNotesStr: toppingNotesStr });
                }
                if (voucher_id) {
                    const [vouchers] = await conn.query('SELECT discount_value, discount_type, max_discount_amount FROM vouchers WHERE id = ?', [voucher_id]);
                    if (vouchers.length > 0) {
                        const v = vouchers[0];
                        if (v.discount_type === 'PERCENT') {
                            calculatedDiscount = (calculatedSubTotal * v.discount_value) / 100;
                            if (v.max_discount_amount) calculatedDiscount = Math.min(calculatedDiscount, v.max_discount_amount);
                        } else if (v.discount_type === 'AMOUNT') {
                            calculatedDiscount = Number(v.discount_value);
                        } 
                        else if (v.discount_type === 'FREE_SHIPPING') {
                            const shipDiscount = Number(v.discount_value);
                            let voucherShipDiscount = (shipDiscount === 0) ? currentShippingFeeRemaining : Math.min(currentShippingFeeRemaining, shipDiscount);
                            calculatedDiscount += voucherShipDiscount;
                            currentShippingFeeRemaining -= voucherShipDiscount;
                        }
                    }
                }
            }
        }
        const [userRankInfo] = await conn.query('SELECT member_tier FROM users WHERE id = ?', [id_user]);
        const userTier = userRankInfo[0]?.member_tier || 'NONE';
        const [activePromos] = await conn.query(`
            SELECT p.*
            FROM member_promotions p JOIN promotion_tiers pt ON p.id = pt.promotion_id
            WHERE pt.tier = ? AND p.is_active = 1 AND (p.branch_id = ? OR p.branch_id IS NULL)
            GROUP BY p.id
        `, [userTier, finalBranchId]);
        let memberPercentDiscount = 0;
        let memberAmountDiscount = 0;
        let freeItems = [];        
        const totalCartQuantity = processedCartItems.reduce((acc, item) => acc + Number(item.quantity), 0);
        for (const promo of activePromos) {
            if (promo.discount_percent && Number(promo.discount_percent) > memberPercentDiscount) {
                memberPercentDiscount = Number(promo.discount_percent);
            }
            if (promo.discount_amount) {
                memberAmountDiscount += Number(promo.discount_amount);
            }
            if (promo.free_shipping === 1) {
                if (currentShippingFeeRemaining > 0) {
                calculatedDiscount += currentShippingFeeRemaining;
                currentShippingFeeRemaining = 0;
                }
            }
            if (promo.gift_food_ids) {
                const foodIds = promo.gift_food_ids.split(',');
                for (const fId of foodIds) {
                    if (fId.trim()) {
                        freeItems.push({ id: Number(fId.trim()), note: promo.name });
                    }
                }
            }
            if (promo.buy_qty && promo.get_food_id) {
                if (totalCartQuantity >= Number(promo.buy_qty)) {
                    freeItems.push({ id: Number(promo.get_food_id), note: `${promo.name} (Mua ${promo.buy_qty} tặng 1)` });
                }
            }
        }
        
        // --- CAMPAIGN AUTO GIFTS ---
        const [activeCampaigns] = await conn.query(`
            SELECT c.*
            FROM campaigns c
            LEFT JOIN membership_tiers_config mtc ON c.min_tier = mtc.tier
            WHERE c.status = 'RUNNING' 
              AND c.start_time <= NOW() AND c.end_time >= NOW()
              AND (c.gift_food_ids IS NOT NULL OR (c.buy_qty IS NOT NULL AND c.get_food_id IS NOT NULL) OR c.discount_percent > 0 OR c.discount_amount > 0)
              AND (
                  c.target_scope = 'ALL' 
                  OR EXISTS (SELECT 1 FROM campaign_branches cb WHERE cb.campaign_id = c.id AND cb.branch_id = ?)
              )
              AND (
                  c.min_tier IS NULL OR 
                  (SELECT min_spent FROM membership_tiers_config WHERE tier = ?) >= mtc.min_spent
              )
        `, [finalBranchId, userTier]);

        for (const camp of activeCampaigns) {
            if (camp.discount_percent && Number(camp.discount_percent) > memberPercentDiscount) {
                memberPercentDiscount = Number(camp.discount_percent);
            }
            if (camp.discount_amount) {
                memberAmountDiscount += Number(camp.discount_amount);
            }
            if (camp.gift_food_ids) {
                const foodIds = camp.gift_food_ids.split(',');
                for (const fId of foodIds) {
                    if (fId.trim()) {
                        freeItems.push({ id: Number(fId.trim()), note: camp.name });
                    }
                }
            }
            if (camp.buy_qty && camp.get_food_id) {
                if (totalCartQuantity >= Number(camp.buy_qty)) {
                    freeItems.push({ id: Number(camp.get_food_id), note: `${camp.name} (Mua ${camp.buy_qty} tặng 1)` });
                }
            }
        }

        let totalMemberDiscount = ((calculatedSubTotal * memberPercentDiscount) / 100) + memberAmountDiscount;
        calculatedDiscount += totalMemberDiscount;
        // 4. CHỐT TỔNG TIỀN VÀ THỜI GIAN GIAO HÀNG
        let finalTotalAmount = 0;
        let isTableOnly = false;
        let depositAmount = order_type === 'DINE_IN' ? (guest_count || 1) * 10000 : 0;

        if (order_type === 'DINE_IN' && processedCartItems.length === 0) {
            finalTotalAmount = depositAmount;
            isTableOnly = true;
        } else {
            finalTotalAmount = Math.max(0, calculatedSubTotal + shippingFee + depositAmount - calculatedDiscount);
        }

        let max_cooking_time = 10; 
        if (id_cart) {
            const [foodDurations] = await conn.query(
                `SELECT COALESCE(MAX(f.cooking_time), 10) as max_time FROM cart_items ci JOIN foods f ON ci.food_id = f.id WHERE ci.cart_id = ?`, [id_cart]
            );
            if (foodDurations.length > 0) max_cooking_time = foodDurations[0].max_time;
        }

        // Đồng bộ thời gian di chuyển từ Frontend gửi qua
        let transit_time = delivery_duration ? Number(delivery_duration) : (distanceKm * 3);
        const total_duration = max_cooking_time + transit_time + 5;
        const estimated_arrival_time = new Date();
        estimated_arrival_time.setMinutes(estimated_arrival_time.getMinutes() + total_duration);
        // Debug logs removed for production
        // 5. LƯU ĐƠN HÀNG
        const orderAddress = order_type === 'PICKUP' ? 'Nhận tại quầy' : (order_type === 'DINE_IN' ? 'Ăn tại quán' : (address || 'Nhận tại cửa hàng'));
        
        let dbDepositAmount = 0;
        let dbRemainingAmount = finalTotalAmount;
        if (paymentMethod === 'VNPAY') {
            dbDepositAmount = finalTotalAmount;
            dbRemainingAmount = 0;
        } else if (paymentMethod === 'VNPAY_DEPOSIT') {
            dbDepositAmount = depositAmount;
            dbRemainingAmount = Math.max(0, finalTotalAmount - depositAmount);
        }

        // --- VNPAY RETRY ARCHITECTURE ---
        let initialPaymentStatus = 'UNPAID';
        let initialDepositStatus = 'UNPAID';
        let transDate = null;

        const [orderResult] = await conn.query(
            `INSERT INTO orders (user_id, name, phone, branch_id, total_amount, shipping_fee, discount_amount, voucher_id, shipping_address, shipping_lat, shipping_lng, distance_km, status, payment_method, payment_status, note, cancel_reason, order_type, reservation_time, guest_count, estimated_arrival_time, deposit_amount, remaining_amount, deposit_status, vnpay_trans_date)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id_user, name, phone, finalBranchId, finalTotalAmount, shippingFee, calculatedDiscount, voucher_id || null, orderAddress, shipping_lat || null, shipping_lng || null, distanceKm, paymentMethod || 'COD', initialPaymentStatus, note || null, order_type || 'DELIVERY', reservation_time || null, guest_count || null, estimated_arrival_time, dbDepositAmount, dbRemainingAmount, initialDepositStatus, transDate]
        );
        const id_order = orderResult.insertId;

        if (processedCartItems.length > 0) {
            for (let item of processedCartItems) {
                await conn.query(
                    `INSERT INTO order_items (order_id, food_id, food_name, quantity, price, topping_notes) VALUES (?, ?, ?, ?, ?, ?)`,
                    [id_order, item.food_id, item.food_name, item.quantity, item.finalUnitPrice, item.toppingNotesStr] 
                );
            }
            if (id_cart) {
                await conn.query('DELETE FROM cart_items WHERE cart_id = ?', [id_cart]);
                await conn.query('UPDATE carts SET branch_id = NULL WHERE id = ?', [id_cart]);
            }
        }
        if (freeItems.length > 0) {
            for (const freeItem of freeItems) {
                const [foodData] = await conn.query('SELECT name FROM foods WHERE id = ?', [freeItem.id]);
                if (foodData.length > 0) {
                    await conn.query(
                        `INSERT INTO order_items (order_id, food_id, food_name, quantity, price, topping_notes) VALUES (?, ?, ?, 1, 0, ?)`,
                        [id_order, freeItem.id, `[Quà VIP] ${foodData[0].name}`, `{"options":[],"note":"${freeItem.note}"}`]
                    );
                }
            }
        }
        if (voucher_id) await conn.query('UPDATE user_vouchers SET is_used = TRUE, used_date = NOW(), order_id = ? WHERE user_id = ? AND voucher_id = ?', [id_order, id_user, voucher_id]);

        const [notifResult] = await conn.query(`INSERT INTO notifications (user_id, title, message, type, target_id, is_read, created_at) VALUES (?, ?, ?, 'ORDER', ?, FALSE, NOW())`, [id_user, 'Chờ xác nhận', `Đơn hàng #${id_order} của bạn đang chờ xác nhận.`, id_order]);
        await conn.commit(); 

        const io = req.app.get('io');
        if (io) {
            io.emit('new_order_admin', { title: 'Đơn hàng mới!', message: `Có đơn hàng #${id_order} mới`, orderId: id_order, branchId: finalBranchId });
            io.to(`user_${id_user}`).emit('new_notification', { id: notifResult.insertId, title: 'Chờ xác nhận', message: `Đơn hàng #${id_order} của bạn đang chờ xác nhận.`, is_read: false, created_at: new Date() });
        }

        let paymentUrl = null;
        if (paymentMethod === 'VNPAY' || paymentMethod === 'VNPAY_DEPOSIT') {
            let amountToCharge = paymentMethod === 'VNPAY_DEPOSIT' ? dbDepositAmount : finalTotalAmount;
            const paymentDesc = `Thanh toan don hang ${id_order}`;
            paymentUrl = createVNPayUrl(req, id_order, amountToCharge, paymentDesc);
        }
        res.status(200).json({ success: true, message: isTableOnly ? 'Tạo yêu cầu đặt bàn thành công!' : 'Đặt hàng thành công!', orderId: id_order, branchId: finalBranchId, distanceKm: distanceKm, paymentUrl });

    } catch (error) {
        await conn.rollback(); 
        res.status(500).json({ success: false, message: error.message || 'Lỗi server' });
    } finally {
        conn.release();
    }
};

const vnpayReturn = async (req, res) => {
    try {
        let vnp_Params = req.query;
        const secureHash = vnp_Params['vnp_SecureHash'];
        delete vnp_Params['vnp_SecureHash'];
        delete vnp_Params['vnp_SecureHashType'];
        vnp_Params = sortObject(vnp_Params);

        const secretKey = process.env.VNP_HASHSECRET;
        const signData = qs.stringify(vnp_Params, { encode: false });
        const crypto = require("crypto");     
        const hmac = crypto.createHmac("sha512", secretKey);
        const signed = hmac.update(Buffer.from(signData, 'utf-8')).digest("hex");     

        if (secureHash === signed) {
            const orderId = vnp_Params['vnp_TxnRef'];
            const responseCode = vnp_Params['vnp_ResponseCode'];
            const transDate = vnp_Params['vnp_PayDate'];

            const [orders] = await db.query('SELECT user_id, payment_method FROM orders WHERE id = ?', [orderId]);
            if (orders.length === 0) return res.status(404).json({ success: false, message: 'Đơn hàng không tồn tại' });
            
            const userId = orders[0].user_id;

            if (responseCode === '00') {
                if (orders[0].payment_method === 'VNPAY_DEPOSIT') {
                    await db.query("UPDATE orders SET deposit_status = 'PAID', vnpay_trans_date = ? WHERE id = ?", [transDate, orderId]);
                    // Nếu deposit = total_amount thì payment_status cũng thành PAID (đặt bàn không món)
                    await db.query("UPDATE orders SET payment_status = 'PAID' WHERE id = ? AND deposit_amount >= total_amount", [orderId]);
                } else {
                    await db.query("UPDATE orders SET payment_status = 'PAID', vnpay_trans_date = ? WHERE id = ?", [transDate, orderId]);
                    // Nếu thanh toán toàn bộ (VNPAY) thì deposit_status cũng mặc nhiên được xem là PAID
                    await db.query("UPDATE orders SET deposit_status = 'PAID' WHERE id = ? AND order_type = 'DINE_IN'", [orderId]);
                }

                // Thành công: Xóa giỏ hàng của user
                const [carts] = await db.query('SELECT id FROM carts WHERE user_id = ?', [userId]);
                if (carts.length > 0) {
                    await db.query('DELETE FROM cart_items WHERE cart_id = ?', [carts[0].id]);
                    await db.query('UPDATE carts SET branch_id = NULL WHERE id = ?', [carts[0].id]);
                }

                return res.status(200).json({ success: true, message: 'Thanh toán thành công' });
            } else {
                // Thất bại/Hủy: KHÔNG XÓA DB nữa. Giữ nguyên đơn UNPAID để có thể Thanh toán lại.
                return res.status(400).json({ success: false, message: 'Thanh toán thất bại hoặc bị hủy' });
            }
        } else {
            return res.status(400).json({ success: false, message: 'Chữ ký không hợp lệ' });
        }
    } catch (error) {
        console.error("Lỗi vnpayReturn:", error);
        res.status(500).json({ success: false, message: 'Lỗi server: ' + (error.message || error) });
    }
};

const retryPayment = async (req, res) => {
    try {
        const orderId = req.params.id;
        const userId = req.user.id;
        const [orders] = await db.query('SELECT * FROM orders WHERE id = ? AND user_id = ?', [orderId, userId]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        const order = orders[0];
        
        if (order.status !== 'PENDING') return res.status(400).json({ success: false, message: 'Không thể thanh toán lại đơn hàng này.' });
        if (order.payment_status === 'PAID' || order.deposit_status === 'PAID') return res.status(400).json({ success: false, message: 'Đơn hàng đã được thanh toán.' });
        
        // Check 15 minutes limit
        const orderTime = new Date(order.created_at).getTime();
        const now = new Date().getTime();
        const diffMinutes = (now - orderTime) / (1000 * 60);
        if (diffMinutes > 15) {
            return res.status(400).json({ success: false, message: 'Đơn hàng đã quá hạn 15 phút, vui lòng đặt lại đơn mới.' });
        }
        
        let amountToCharge = order.payment_method === 'VNPAY_DEPOSIT' ? order.deposit_amount : order.total_amount;
        const paymentDesc = `Thanh toan lai don hang ${orderId}`;
        const paymentUrl = createVNPayUrl(req, orderId, amountToCharge, paymentDesc);
        
        res.status(200).json({ success: true, paymentUrl });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

const getMyOrders = async (req, res) => { 
    try {
        const id_user = req.user.id;
        const query = `
            SELECT o.*, c.image_evidence, c.status as ComplaintStatus, c.resolution
            FROM orders o
            LEFT JOIN complaints c ON o.id = c.order_id
            WHERE o.user_id = ? 
            ORDER BY o.created_at DESC
        `;
        const [orders] = await db.query(query, [id_user]);
        res.status(200).json(orders);
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server khi lấy lịch sử đơn hàng' }); }
};

const getAllOrders = async (req, res) => {
    try {
        const role = req.user.role;
        const branchId = req.user.branch_id;        
        let query = 'SELECT * FROM orders ';
        let queryParams = [];
        if (role !== 'ADMIN') {
            if (!branchId) return res.status(403).json({ success: false, message: 'Tài khoản chưa được gán vào chi nhánh nào.' });
            query += 'WHERE branch_id = ? ';
            queryParams.push(branchId);
        }
        query += 'ORDER BY created_at DESC';
        const [orders] = await db.query(query, queryParams);
        res.status(200).json(orders); 
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

const updateOrderStatus = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        let { status, payment_status } = req.body; 
        
        const [oldOrderInfo] = await conn.query('SELECT status, user_id, branch_id, total_amount FROM orders WHERE id = ?', [id]);
        if (oldOrderInfo.length === 0) throw new Error('Không tìm thấy đơn hàng');        
        
        const oldStatus = oldOrderInfo[0].status;
        const branchId = oldOrderInfo[0].branch_id;
        const customerId = oldOrderInfo[0].user_id;
        const finalAmount = oldOrderInfo[0].total_amount;
        
        let updateQuery = 'UPDATE orders SET ';
        let queryParams = [];
        let setClauses = [];
        
        if (status) {
            status = status.toUpperCase(); 
            const statusMapToEnglish = { 'ĐANG CHUẨN BỊ': 'PREPARING', 'ĐANG GIAO': 'DELIVERING', 'HOÀN THÀNH': 'COMPLETED', 'ĐÃ HỦY': 'CANCELLED', 'CHỜ XÁC NHẬN': 'PENDING' };
            status = statusMapToEnglish[status] || status; 
            setClauses.push('status = ?');
            queryParams.push(status);
        }
        if (status === 'COMPLETED' && (!payment_status || payment_status !== 'PAID')) {
            payment_status = 'PAID';
        }
        if (payment_status) {
            payment_status = payment_status.toUpperCase();
            setClauses.push('payment_status = ?');
            queryParams.push(payment_status);
        }        
        
        updateQuery += setClauses.join(', ') + ' WHERE id = ?';
        queryParams.push(id);
        await conn.query(updateQuery, queryParams);
        
        if (oldStatus === 'PENDING' && status === 'PREPARING') {
            const [orderItems] = await conn.query(`SELECT food_id, quantity, topping_notes FROM order_items WHERE order_id = ?`, [id]);
            await deductInventoryForOrder(conn, branchId, orderItems);
        }
        
        if (oldStatus !== 'COMPLETED' && status === 'COMPLETED') {
            const [userInfo] = await conn.query('SELECT reward_points, total_spent, member_tier FROM users WHERE id = ?', [customerId]);
            let currentTier = userInfo[0].member_tier || 'NONE';
            const newTotalSpent = Number(userInfo[0].total_spent) + Number(finalAmount);
            
            const [tierConfigs] = await conn.query('SELECT * FROM membership_tiers_config ORDER BY min_spent DESC');
            
            // Tìm cấu hình của hạng hiện tại để lấy hệ số điểm
            const currentTierConfig = tierConfigs.find(t => t.tier === currentTier) || { point_multiplier: 0.01 };
            const pointMultiplier = Number(currentTierConfig.point_multiplier);
            const earnedPoints = Math.floor(finalAmount * pointMultiplier); 
            
            // Tìm hạng mới dựa trên newTotalSpent
            let newTier = 'NONE';
            for (const config of tierConfigs) {
                if (newTotalSpent >= Number(config.min_spent)) {
                    newTier = config.tier;
                    break;
                }
            }

            await conn.query('UPDATE users SET reward_points = reward_points + ?, total_spent = ?, member_tier = ? WHERE id = ?', [earnedPoints, newTotalSpent, newTier, customerId]);            
            
            // Nếu khách lên hạng, tự động phát quà & báo tin
            if (newTier !== currentTier && newTier !== 'NONE') {
                const tierNames = { 'BRONZE': 'ĐỒNG', 'SILVER': 'BẠC', 'GOLD': 'VÀNG', 'DIAMOND': 'KIM CƯƠNG' };
                
                // Tìm Gói Ưu Đãi Thành Viên tương ứng với hạng mới này để phát Voucher
                try {
                    const [promoRows] = await conn.query(`
                        SELECT p.reward_voucher_id 
                        FROM member_promotions p
                        JOIN promotion_tiers pt ON p.id = pt.promotion_id
                        WHERE pt.tier = ? AND p.is_active = 1 AND p.reward_voucher_id IS NOT NULL 
                          AND (p.branch_id = ? OR p.branch_id IS NULL)
                        ORDER BY p.id DESC LIMIT 1
                    `, [newTier, branchId]);

                    if (promoRows.length > 0 && promoRows[0].reward_voucher_id) {
                        const vId = promoRows[0].reward_voucher_id;
                        // Kiểm tra voucher còn hạn/số lượng không
                        const [checkV] = await conn.query(`SELECT id, quantity FROM vouchers WHERE id = ? AND is_active = 1 AND (quantity IS NULL OR quantity > 0) AND (end_date IS NULL OR end_date >= NOW())`, [vId]);
                        if (checkV.length > 0) {
                            await conn.query(`INSERT INTO user_vouchers (user_id, voucher_id, is_used) VALUES (?, ?, FALSE)`, [customerId, vId]);
                            if (checkV[0].quantity !== null) {
                                await conn.query('UPDATE vouchers SET quantity = quantity - 1 WHERE id = ?', [vId]);
                            }
                        }
                    }
                } catch (e) { console.error("Lỗi tặng voucher thăng hạng:", e); }
                
                const notifMsg = `Chúc mừng! Bạn đã thăng lên hạng ${tierNames[newTier]}. Hệ thống đã gửi tặng 1 phần Quà đặc biệt vào ví Voucher của bạn!`;
                await conn.query(`INSERT INTO notifications (user_id, title, message, type, is_read, created_at) VALUES (?, 'Thăng hạng thành viên', ?, 'SYSTEM', FALSE, NOW())`, [customerId, notifMsg]);

                const io = req.app.get('io');
                if (io) {
                    io.to(`user_${customerId}`).emit('new_notification', { title: 'Tích điểm thành công', message: `Bạn vừa nhận được ${earnedPoints} điểm thưởng từ đơn hàng #${id}`, is_read: false, created_at: new Date() });
                    io.to(`user_${customerId}`).emit('new_notification', { title: 'Thăng hạng thành viên', message: notifMsg, is_read: false, created_at: new Date() });
                    io.to(`user_${customerId}`).emit('rank_up', { newTier: newTier }); 
                }
            } else {
                const io = req.app.get('io');
                if (io) {
                    io.to(`user_${customerId}`).emit('new_notification', { title: 'Tích điểm thành công', message: `Bạn vừa nhận được ${earnedPoints} điểm thưởng từ đơn hàng #${id}`, is_read: false, created_at: new Date() });
                }
            }
        }        
        // INSERT notification TRƯỚC commit để đảm bảo nhất quán dữ liệu
        const statusMap = { 'PENDING': 'Chờ xác nhận', 'PREPARING': 'Đang chuẩn bị', 'DELIVERING': 'Đang giao', 'COMPLETED': 'Hoàn thành', 'CANCELLED': 'Đã hủy' };
        const StatusText = statusMap[status] || status;
        const [notifResult] = await conn.query(`INSERT INTO notifications (user_id, title, message, type, target_id, is_read, created_at) VALUES (?, ?, ?, 'ORDER', ?, FALSE, NOW())`, [customerId, 'Cập nhật đơn hàng', `Đơn hàng #${id} của bạn vừa chuyển sang trạng thái: ${StatusText}`, id]);        

        await conn.commit();
        
        const io = req.app.get('io');
        if (io) {
            io.to(`user_${customerId}`).emit('new_notification', { id: notifResult.insertId, title: 'Cập nhật đơn hàng', message: `Đơn hàng #${id} của bạn vừa chuyển sang trạng thái: ${StatusText}`, is_read: false, created_at: new Date() });
            io.to(`user_${customerId}`).emit('order_status_updated', { orderId: id, status: status, payment_status: payment_status });
        }        
        
        res.status(200).json({ success: true, message: 'Cập nhật trạng thái thành công!' });
    } catch (error) {
        await conn.rollback();
        res.status(500).json({ success: false, message: error.message || 'Lỗi server' });
    } finally {
        conn.release();
    }
};

const getOrderDetails = async (req, res) => {
    try {
        const { id } = req.params; 
        const id_user = req.user.id;

        const [orders] = await db.query(`SELECT *, name AS User_name, phone AS User_phone FROM orders WHERE id = ? AND user_id = ?`, [id, id_user]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        
        const [orderItems] = await db.query(`
            SELECT oi.id as Id_order_item, oi.food_id, oi.quantity, oi.price, oi.topping_notes, oi.food_name, f.image_url as food_img
            FROM order_items oi JOIN foods f ON oi.food_id = f.id WHERE oi.order_id = ?
        `, [id]);

        const formattedItems = orderItems.map(item => {
            let parsedTopping = { options: [], note: '' };
            try {
                let rawParsed = typeof item.topping_notes === 'string' ? JSON.parse(item.topping_notes) : item.topping_notes;                
                parsedTopping = rawParsed || { options: [], note: '' };
                if (Array.isArray(parsedTopping)) parsedTopping = { options: parsedTopping, note: '' };
            } catch (e) {}
            return { ...item, options: parsedTopping.options || [], note: parsedTopping.note || '' };
        });

        res.status(200).json({ success: true, order: orders[0], items: formattedItems });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

const getAdminOrderDetails = async (req, res) => {
    try {
        const { id } = req.params; 
        const role = req.user.role;
        const branchId = req.user.branch_id;

        let query = `SELECT *, name AS User_name, phone AS User_phone FROM orders WHERE id = ?`;
        let params = [id];

        if (role !== 'ADMIN') {
            query += ` AND branch_id = ?`;
            params.push(branchId);
        }
        const [orders] = await db.query(query, params);        
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng.' });        
        
        const [orderItems] = await db.query(`
            SELECT oi.id as Id_order_item, oi.id, oi.food_id, oi.quantity, oi.price, oi.topping_notes, oi.food_name, f.image_url as food_img
            FROM order_items oi JOIN foods f ON oi.food_id = f.id WHERE oi.order_id = ?
        `, [id]);

        const formattedItems = orderItems.map(item => {
            let parsedTopping = { options: [], note: '' };
            try {
                let rawParsed = typeof item.topping_notes === 'string' ? JSON.parse(item.topping_notes) : item.topping_notes;                
                parsedTopping = rawParsed || { options: [], note: '' };
                if (Array.isArray(parsedTopping)) parsedTopping = { options: parsedTopping, note: '' };
            } catch (e) {}
            return { ...item, options: parsedTopping.options || [], note: parsedTopping.note || '' };
        });

        res.status(200).json({ success: true, order: orders[0], items: formattedItems });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

const cancelOrder = async (req, res) => {
    const conn = await db.getConnection();
    try {
        const { id } = req.params;
        const id_user = req.user.id;
        
        const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? AND user_id = ?', [id, id_user]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        
        const order = orders[0];
        if ((order.status === 'PREPARING' || order.status === 'DELIVERING') && order.payment_method === 'COD') {
             return res.status(400).json({ success: false, message: 'Đơn hàng đang được xử lý, không thể hủy.' });
        }
        if (order.status === 'COMPLETED' || order.status === 'CANCELLED') {
            return res.status(400).json({ success: false, message: 'Không thể hủy đơn hàng ở trạng thái này.' });
        }

        await conn.beginTransaction();

        let isLateCancellation = false;
        let depositAmount = 0;
        
        if (order.order_type === 'DINE_IN') {
            const timeDiffHours = (new Date(order.reservation_time) - new Date()) / (1000 * 60 * 60);
            isLateCancellation = timeDiffHours < 2;
            depositAmount = (order.guest_count || 1) * 10000;
        }

        await conn.query("UPDATE orders SET status = 'CANCELLED', cancelled_by = 'CUSTOMER', cancel_reason = 'Khách hàng tự hủy' WHERE id = ?", [id]);

        if (order.voucher_id) {
            await conn.query(`UPDATE user_vouchers SET is_used = FALSE, used_date = NULL, order_id = NULL WHERE user_id = ? AND voucher_id = ? AND order_id = ?`, [order.user_id, order.voucher_id, id]);
        }

        if (order.order_type === 'DINE_IN') {
            if (order.payment_method === 'VNPAY_DEPOSIT') {
                if (isLateCancellation) {
                    await conn.query("UPDATE orders SET deposit_status = 'FORFEITED' WHERE id = ?", [id]);
                } else {
                    const refundResult = await refundVNPay(id, depositAmount, order.vnpay_trans_date);
                    if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền cọc VNPAY: ' + refundResult.vnp_Message);
                    await conn.query("UPDATE orders SET deposit_status = 'REFUNDED', payment_status = 'REFUNDED' WHERE id = ?", [id]);
                }
            } else if (order.payment_method === 'VNPAY' && order.payment_status === 'PAID') {
                if (isLateCancellation) {
                    const refundAmount = Number(order.total_amount) - depositAmount;
                    if (refundAmount > 0) {
                        const refundResult = await refundVNPay(id, refundAmount, order.vnpay_trans_date, '03'); // Partial
                        if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền VNPAY: ' + refundResult.vnp_Message);
                    }
                    await conn.query("UPDATE orders SET deposit_status = 'FORFEITED', payment_status = 'REFUNDED' WHERE id = ?", [id]);
                } else {
                    const refundResult = await refundVNPay(id, order.total_amount, order.vnpay_trans_date);
                    if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền VNPAY: ' + refundResult.vnp_Message);
                    await conn.query("UPDATE orders SET deposit_status = 'REFUNDED', payment_status = 'REFUNDED' WHERE id = ?", [id]);
                }
            }
        } else {
            if (order.payment_method === 'VNPAY' && order.payment_status === 'PAID') {
                const refundResult = await refundVNPay(id, order.total_amount, order.vnpay_trans_date);
                if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền VNPAY: ' + refundResult.vnp_Message);
                await conn.query("UPDATE orders SET payment_status = 'REFUNDED' WHERE id = ?", [id]);
            }
        }

        // Hoàn kho nếu đơn đã được xác nhận chế biến (PREPARING hoặc DELIVERING đều đã trừ kho)
        if (order.status === 'PREPARING' || order.status === 'DELIVERING') {
            const [orderItems] = await conn.query(`SELECT food_id, quantity, topping_notes FROM order_items WHERE order_id = ?`, [id]);
            await restoreInventoryForOrder(conn, order.branch_id, orderItems);
        }

        await conn.commit();
        const io = req.app.get('io');
        if (io) {
            io.emit('order_cancelled_admin', { title: 'Đơn hàng bị hủy!', message: `Khách hàng vừa hủy đơn #${id}`, orderId: id });
        }
        
        // Smart Alert check sau khi commit
        await checkCancelAlert(db, order.branch_id);
        
        let cancelMessage = 'Hủy đơn hàng thành công!';
        if (order.order_type === 'DINE_IN' && isLateCancellation && (order.payment_method === 'VNPAY' || order.payment_method === 'VNPAY_DEPOSIT')) {
            cancelMessage = 'Đơn hàng đã hủy. Lưu ý: Do bạn hủy sát giờ (dưới 2 tiếng), toàn bộ tiền cọc giữ bàn đã bị mất theo chính sách của nhà hàng.';
        }
        res.status(200).json({ success: true, message: cancelMessage });

    } catch (error) {
        await conn.rollback();
        res.status(500).json({ success: false, message: error.message || 'Lỗi server' });
    } finally { conn.release(); }
};

const cancelOrderAdmin = async (req, res) => {
    const conn = await db.getConnection();
    try {
        const { id } = req.params;
        const { Cancel_Reason } = req.body;

        if (!Cancel_Reason) return res.status(400).json({ success: false, message: 'Vui lòng cung cấp lý do hủy.' });

        const [orders] = await conn.query('SELECT * FROM orders WHERE id = ?', [id]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn' });
        const order = orders[0];

        if (order.status === 'COMPLETED' || order.status === 'CANCELLED') return res.status(400).json({ success: false, message: 'Đơn hàng đã hoàn tất hoặc đã hủy.' });

        await conn.beginTransaction();

        let isLateCancellation = false;
        let depositAmount = 0;
        
        if (order.order_type === 'DINE_IN') {
            const timeDiffHours = (new Date(order.reservation_time) - new Date()) / (1000 * 60 * 60);
            isLateCancellation = timeDiffHours < 2;
            depositAmount = (order.guest_count || 1) * 10000;
        }

        await conn.query("UPDATE orders SET status = 'CANCELLED', cancelled_by = 'STAFF', cancel_reason = ? WHERE id = ?", [Cancel_Reason, id]);
        
        if (order.voucher_id) {
            await conn.query(`UPDATE user_vouchers SET is_used = FALSE, used_date = NULL, order_id = NULL WHERE user_id = ? AND voucher_id = ? AND order_id = ?`, [order.user_id, order.voucher_id, id]);
        }

        if (order.order_type === 'DINE_IN') {
            if (order.payment_method === 'VNPAY_DEPOSIT') {
                if (isLateCancellation) {
                    await conn.query("UPDATE orders SET deposit_status = 'FORFEITED' WHERE id = ?", [id]);
                } else {
                    const refundResult = await refundVNPay(id, depositAmount, order.vnpay_trans_date);
                    if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền cọc VNPAY: ' + refundResult.vnp_Message);
                    await conn.query("UPDATE orders SET deposit_status = 'REFUNDED', payment_status = 'REFUNDED' WHERE id = ?", [id]);
                }
            } else if (order.payment_method === 'VNPAY' && order.payment_status === 'PAID') {
                if (isLateCancellation) {
                    const refundAmount = Number(order.total_amount) - depositAmount;
                    if (refundAmount > 0) {
                        const refundResult = await refundVNPay(id, refundAmount, order.vnpay_trans_date, '03'); // Partial
                        if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền VNPAY: ' + refundResult.vnp_Message);
                    }
                    await conn.query("UPDATE orders SET deposit_status = 'FORFEITED', payment_status = 'REFUNDED' WHERE id = ?", [id]);
                } else {
                    const refundResult = await refundVNPay(id, order.total_amount, order.vnpay_trans_date);
                    if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền VNPAY: ' + refundResult.vnp_Message);
                    await conn.query("UPDATE orders SET deposit_status = 'REFUNDED', payment_status = 'REFUNDED' WHERE id = ?", [id]);
                }
            }
        } else {
            if (order.payment_method === 'VNPAY' && order.payment_status === 'PAID') {
                const refundResult = await refundVNPay(id, order.total_amount, order.vnpay_trans_date);
                if (refundResult.vnp_ResponseCode !== '00') throw new Error('Lỗi hoàn tiền VNPAY: ' + refundResult.vnp_Message);
                await conn.query("UPDATE orders SET payment_status = 'REFUNDED' WHERE id = ?", [id]);
            }
        }

        if (order.status === 'PREPARING' || order.status === 'DELIVERING') {
            const [orderItems] = await conn.query(`SELECT food_id, quantity, topping_notes FROM order_items WHERE order_id = ?`, [id]);
            await restoreInventoryForOrder(conn, order.branch_id, orderItems);
        }

        // Tặng voucher đền bù: tìm voucher is_compensation=TRUE đang active
        try {
            const [compensationVouchers] = await conn.query(
                `SELECT id FROM vouchers WHERE is_active = TRUE AND is_compensation = TRUE AND (quantity IS NULL OR quantity > 0) AND (end_date IS NULL OR end_date >= NOW()) LIMIT 1`
            );
            if (compensationVouchers.length > 0) {
                await conn.query(`INSERT INTO user_vouchers (user_id, voucher_id, is_used) VALUES (?, ?, FALSE)`, [order.user_id, compensationVouchers[0].id]);
                if (compensationVouchers[0].quantity !== null) {
                    await conn.query('UPDATE vouchers SET quantity = quantity - 1 WHERE id = ?', [compensationVouchers[0].id]);
                }
            }
        } catch (e) { /* Lỗi tặng voucher không rollback hủy đơn */ }
        
        const title = 'Đơn hàng bị hủy & Hoàn tiền';
        const message = `Đơn #${id} đã hủy do: ${Cancel_Reason}. Bạn đã được hoàn tiền và nhận được 1 Voucher xin lỗi.`;
        const [notif] = await conn.query(`INSERT INTO notifications (user_id, title, message, type, target_id, is_read, created_at) VALUES (?, ?, ?, 'ORDER', ?, FALSE, NOW())`, [order.user_id, title, message, id]);
        
        await conn.commit();

        const io = req.app.get('io');
        if (io) {
            io.to(`user_${order.user_id}`).emit('new_notification', { id: notif.insertId, title, message, is_read: false, created_at: new Date() });
            io.to(`user_${order.user_id}`).emit('order_status_updated', { orderId: id, status: 'CANCELLED' });
        }
        
        // Smart Alert check sau khi commit
        await checkCancelAlert(db, order.branch_id);

        res.status(200).json({ success: true, message: 'Hủy đơn, hoàn tiền và đền bù thành công!' });
    } catch (error) {
        await conn.rollback();
        res.status(500).json({ success: false, message: error.message || 'Lỗi server' });
    } finally { conn.release(); }
};

const getOrdersForCurrentBranch = async (req, res) => {
    try {
        const branchId = req.user.branch_id;
        if (!branchId) return res.status(403).json({ success: false, message: 'Tài khoản chưa được gán vào chi nhánh nào.' });

        const [orders] = await db.query(
            `SELECT id, name, phone, total_amount, status, payment_method, payment_status, created_at, note, order_type, reservation_time, guest_count, deposit_status, deposit_amount, remaining_amount 
             FROM orders 
             WHERE branch_id = ? AND status IN ('PENDING', 'PREPARING', 'DELIVERING', 'CONFIRMED', 'CHECKED_IN')
             ORDER BY created_at ASC`,
            [branchId]
        );

        const orderIds = orders.map(o => o.id);
        let orderItems = [];
        
        if (orderIds.length > 0) {
            const [items] = await db.query(`SELECT order_id, food_name, quantity, topping_notes FROM order_items WHERE order_id IN (?)`, [orderIds]);
            orderItems = items;
        }

        const pending = [], cooking = [], delivering = [], confirmed = [], checked_in = [];

        orders.forEach(order => {
            order.items = orderItems.filter(item => item.order_id === order.id);
            if (order.status === 'PENDING') pending.push(order);
            else if (order.status === 'PREPARING') cooking.push(order);
            else if (order.status === 'DELIVERING') delivering.push(order);
            else if (order.status === 'CONFIRMED') confirmed.push(order);
            else if (order.status === 'CHECKED_IN') checked_in.push(order);
        });

        const [branchInfo] = await db.query('SELECT opening_time, closing_time FROM branches WHERE id = ?', [branchId]);

        res.status(200).json({ 
            success: true, 
            data: { 
                orders: { pending, cooking, delivering, confirmed, checked_in },
                branchInfo: branchInfo[0] || null
            } 
        });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

const submitReview = async (req, res) => {
    const conn = await db.getConnection();
    try {
        const { id } = req.params; 
        const id_user = req.user.id;
        const { reviews } = req.body;

        if (!reviews || !Array.isArray(reviews) || reviews.length === 0) return res.status(400).json({ success: false, message: 'Dữ liệu đánh giá không hợp lệ' });

        const [orders] = await conn.query('SELECT status, branch_id FROM orders WHERE id = ? AND user_id = ?', [id, id_user]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        if (orders[0].status !== 'COMPLETED') return res.status(400).json({ success: false, message: 'Chỉ có thể đánh giá đơn hàng đã hoàn thành' });

        const [existing] = await conn.query('SELECT id FROM reviews WHERE order_id = ? LIMIT 1', [id]);
        if (existing.length > 0) return res.status(400).json({ success: false, message: 'Đơn hàng này đã được đánh giá rồi!' });

        await conn.beginTransaction();
        for (const rv of reviews) {
            await conn.query(
                'INSERT INTO reviews (user_id, order_id, branch_id, food_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, NOW())',
                [id_user, id, orders[0].branch_id, rv.food_id, rv.rating, rv.comment || '']
            );
        }
        await conn.query('UPDATE orders SET is_reviewed = 1 WHERE id = ?', [id]);
        await conn.commit();
        res.status(200).json({ success: true, message: 'Cảm ơn bạn đã đánh giá món ăn!' });
    } catch (error) {
        await conn.rollback();
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally { conn.release(); }
};

const rescheduleDineIn = async (req, res) => {
    try {
        const orderId = req.params.id;
        const { newTime } = req.body;
        if (!newTime) return res.status(400).json({ success: false, message: 'Vui lòng cung cấp giờ mới.' });

        const [orders] = await db.query("SELECT id, branch_id, order_type, guest_count FROM orders WHERE id = ?", [orderId]);
        if (orders.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        
        const order = orders[0];
        if (order.order_type !== 'DINE_IN') return res.status(400).json({ success: false, message: 'Chỉ hỗ trợ dời giờ cho đơn đặt bàn.' });

        // Lấy branch_id và kiểm tra sức chứa
        const branchId = order.branch_id;
        const [branchInfo] = await db.query('SELECT max_capacity, reservation_duration FROM branches WHERE id = ?', [branchId]);
        const maxCapacity = branchInfo[0]?.max_capacity || 50;
        const durationMinutes = branchInfo[0]?.reservation_duration || 120;

        const [capacityCheck] = await db.query(`
            SELECT SUM(guest_count) as total_guests 
            FROM orders 
            WHERE branch_id = ? 
              AND id != ?
              AND order_type = 'DINE_IN' 
              AND status IN ('PENDING', 'CONFIRMED', 'CHECKED_IN')
              AND reservation_time < DATE_ADD(?, INTERVAL ? MINUTE)
              AND DATE_ADD(reservation_time, INTERVAL reservation_duration_calc MINUTE) > ?
        `.replace('reservation_duration_calc', durationMinutes), [branchId, orderId, newTime, durationMinutes, newTime]);
        
        const currentGuests = capacityCheck[0].total_guests ? Number(capacityCheck[0].total_guests) : 0;
        if (currentGuests + order.guest_count > maxCapacity) {
            return res.status(400).json({ success: false, message: 'Chi nhánh đã hết chỗ trong khung giờ mới này. Không thể dời.' });
        }

        await db.query("UPDATE orders SET reservation_time = ? WHERE id = ?", [newTime, orderId]);
        res.status(200).json({ success: true, message: 'Đã dời giờ thành công' });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

module.exports = { createOrder, getMyOrders, getAllOrders, updateOrderStatus, getOrderDetails, getAdminOrderDetails, cancelOrder, cancelOrderAdmin, vnpayReturn, retryPayment, getOrdersForCurrentBranch, submitReview, rescheduleDineIn };