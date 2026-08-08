const db = require('../config/db');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const genAI = process.env.GEMINI_API_KEY ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY) : null;
const axios = require('axios');
const { callCohere } = require('../services/cohereService');

// 1. Phân loại Intent (Ý định) của câu hỏi
const classifyIntent = async (message) => {
    try {
        const prompt = `Phân tích câu hỏi sau. Trả về ĐÚNG định dạng JSON hợp lệ: {"intent": "...", "keyword": "..."}
Câu hỏi: "${message}"

Quy tắc Intent:
- FOOD: Hỏi về món ăn cụ thể, giá cả, menu. (Keyword: Trích xuất các từ khóa (danh từ) trọng tâm và từ đồng nghĩa liên quan để tìm kiếm trong CSDL, phân cách bằng dấu phẩy. Ví dụ: khách hỏi "đồ chay" -> keyword: "chay, rau, nấm, đậu, salad". Hỏi "đồ uống" -> keyword: "nước, trà, cafe, sinh tố". Nếu hỏi chung chung thì để rỗng).
- PROMOTION: Hỏi về giảm giá, khuyến mãi, voucher, chiến dịch.
- GENERAL: Chào hỏi, câu hỏi khác không liên quan đến nhà hàng.

Chỉ trả về JSON, không kèm thẻ markdown.`;

        const groqKey = process.env.GROQ_API_KEY;
        if (!groqKey) throw new Error("Chưa cấu hình GROQ_API_KEY");

        const groqRes = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.3-70b-versatile',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.1,
            max_tokens: 50
        }, {
            headers: {
                'Authorization': `Bearer ${groqKey}`,
                'Content-Type': 'application/json'
            }
        });

        let text = groqRes.data.choices[0].message.content;
        text = text.replace(/```json/g, '').replace(/```/g, '').trim();
        return JSON.parse(text);
    } catch (e) {
        console.error('Lỗi classifyIntent Groq:', e.message);
        return { intent: 'GENERAL', keyword: '' };
    }
};

// 2. Tra cứu món ăn theo Keyword
const searchFoods = async (keyword) => {
    try {
        let query = `
            SELECT f.id, f.name, f.description, f.base_price as price, c.name as category_name
            FROM foods f
            LEFT JOIN categories c ON f.category_id = c.id
            WHERE f.is_active_global = 1
        `;
        const params = [];
        if (keyword && keyword.trim() !== '') {
            const kws = keyword.split(',').map(k => k.trim()).filter(k => k);
            if (kws.length > 0) {
                const conditions = kws.map(() => `f.name LIKE ? OR c.name LIKE ? OR f.description LIKE ?`).join(' OR ');
                query += ` AND (${conditions}) `;
                kws.forEach(k => {
                    params.push(`%${k}%`, `%${k}%`, `%${k}%`);
                });
            }
        }
        query += ` LIMIT 20`; // Giới hạn 20 món để tiết kiệm Token
        const [foods] = await db.query(query, params);
        return foods;
    } catch (e) {
        return [];
    }
};

// 3. Tra cứu Khuyến mãi
const getPromotions = async () => {
    try {
        const [vouchers] = await db.query(`SELECT code, discount_value, max_discount_amount, min_order_value, discount_type FROM vouchers WHERE is_active = 1 AND end_date >= CURDATE() AND is_compensation = 0 AND is_rank_up = 0 AND is_campaign_only = 0 AND required_points = 0`);
        const [campaigns] = await db.query(`SELECT name, description, type, discount_percent FROM campaigns WHERE status = 'RUNNING'`);
        return { vouchers, campaigns };
    } catch (e) {
        return { vouchers: [], campaigns: [] };
    }
};

exports.chatWithAI = async (req, res) => {

    const { message, chatHistory } = req.body;
    if (!message) {
        return res.status(400).json({ success: false, message: 'Nội dung tin nhắn không được trống' });
    }

    try {
        // Lấy setting AI
        const [settings] = await db.query('SELECT is_active, system_prompt FROM ai_settings WHERE id = 1');
        const aiSetting = settings[0];
        if (!aiSetting || !aiSetting.is_active) {
            return res.status(403).json({ success: false, message: 'Tính năng Trợ lý AI hiện đang bị vô hiệu hóa bởi Quản trị viên.' });
        }

        // BƯỚC 1: Phân loại Intent
        const { intent, keyword } = await classifyIntent(message);
        console.log(`[AI Chat] Intent: ${intent} | Keyword: ${keyword}`);

        // BƯỚC 2: RAG - Truy xuất dữ liệu theo Intent
        let contextString = '';
        if (intent === 'FOOD') {
            const foods = await searchFoods(keyword);
            const foodList = foods.map(f => `- ${f.name} (${f.category_name}): ${parseInt(f.price).toLocaleString()} VNĐ`).join('\n');
            contextString = `Dữ liệu món ăn tìm được:\n${foodList || 'Không tìm thấy món ăn nào phù hợp với yêu cầu.'}`;
        } else if (intent === 'PROMOTION') {
            const { vouchers, campaigns } = await getPromotions();
            const voucherList = vouchers.map(v => `- Mã ${v.code}: Giảm ${v.discount_value}${v.discount_type === 'PERCENT' ? '%' : 'VNĐ'}`).join('\n');
            const campaignList = campaigns.map(c => `- ${c.name}: ${c.description || ''}`).join('\n');
            contextString = `Khuyến mãi hiện có:\nVouchers:\n${voucherList || 'Không có voucher'}\nChiến dịch:\n${campaignList || 'Không có chiến dịch'}`;
        } else if (intent === 'POLICY') {
            contextString = `Chính sách: Mở cửa 08:00 - 22:00. Hỗ trợ thanh toán Tiền mặt, VNPAY. Giao hàng tận nơi.`;
        } else {
            contextString = `Không có dữ liệu đặc thù. Hãy trả lời bình thường.`;
        }

        // BƯỚC 3: Ghép Prompt siêu gọn nhẹ
        const systemPrompt = `${aiSetting.system_prompt || 'Bạn là Trợ lý AI của nhà hàng "Food Order".'}
Nguyên tắc trả lời:
1. Chỉ dựa vào [DỮ LIỆU CONTEXT] bên dưới để trả lời. Không bịa đặt giá tiền hay món ăn.
2. Trả lời thân thiện, ngắn gọn, dùng emoji.
3. Nếu Context báo "Không tìm thấy", hãy khéo léo báo cho khách biết.

[DỮ LIỆU CONTEXT]
${contextString}
[KẾT THÚC CONTEXT]`;

        // Chuẩn bị lịch sử chat cho OpenRouter
        const messages = [
            { role: 'system', content: systemPrompt }
        ];
        (chatHistory || []).forEach(msg => {
            messages.push({
                role: msg.role === 'user' ? 'user' : 'assistant',
                content: msg.content
            });
        });
        messages.push({ role: 'user', content: message });

        // BƯỚC 4: Gọi Groq sinh câu trả lời
        const groqKey = process.env.GROQ_API_KEY;
        if (!groqKey) {
            return res.status(500).json({ success: false, message: 'Chưa cấu hình GROQ_API_KEY' });
        }

        const groqRes = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.3-70b-versatile',
            messages: messages,
            temperature: 0.7,
            max_tokens: 500
        }, {
            headers: {
                'Authorization': `Bearer ${groqKey}`,
                'Content-Type': 'application/json'
            }
        });

        const responseText = groqRes.data.choices[0].message.content;

        // Ghi log
        const userId = req.user ? req.user.id : null;
        try {
            await db.query(
                'INSERT INTO ai_logs (user_id, session_id, user_message, ai_response) VALUES (?, ?, ?, ?)',
                [userId, req.ip, message, responseText]
            );
        } catch (logErr) { console.error('Lỗi ghi log AI:', logErr); }

        res.json({ success: true, reply: responseText });

    } catch (error) {
        console.error('Lỗi khi chat với AI:', error.response?.data || error.message);
        res.json({ success: true, reply: `🤖 Xin lỗi bạn, hiện tại hệ thống AI đang quá tải hoặc gặp sự cố. Bạn vui lòng thử lại sau nhé!` });
    }
};

// Cache trong bộ nhớ để tránh gọi API quá nhiều (vượt Quota Free Tier)
let recommendationsCache = {
    timeContext: null,
    data: null,
    lastFetch: null
};

exports.getSmartRecommendations = async (req, res) => {
    try {
        const { userId, currentTime } = req.body;
        let timeContext = "thời gian bình thường";
        const hour = currentTime ? new Date(currentTime).getHours() : new Date().getHours();
        
        if (hour >= 5 && hour < 10) timeContext = "Buổi sáng";
        else if (hour >= 10 && hour < 14) timeContext = "Buổi trưa";
        else if (hour >= 14 && hour < 18) timeContext = "Buổi chiều";
        else if (hour >= 18 && hour < 23) timeContext = "Buổi tối";

        // Trả về cache nếu đang ở cùng timeContext và chưa quá 1 tiếng
        const now = new Date().getTime();
        if (recommendationsCache.timeContext === timeContext && 
            recommendationsCache.data && 
            now - recommendationsCache.lastFetch < 3600000) {
            return res.json({ success: true, data: recommendationsCache.data, cached: true });
        }

        try {
            const [foods] = await db.query(`
                SELECT f.id, f.name, f.base_price as price, c.name as category_name
                FROM foods f
                LEFT JOIN categories c ON f.category_id = c.id
                WHERE f.is_active_global = 1
            `);
            const foodList = foods.map(f => `{"id": ${f.id}, "name": "${f.name}", "category": "${f.category_name}"}`).join(',\n');

            const prompt = `Bạn là hệ thống AI Recommendation. Thời điểm hiện tại là: ${timeContext}.
                            Hãy chọn ra đúng 3 món ăn phù hợp nhất từ danh sách sau:
                            [
                                ${foodList}
                            ]
                            Trả về kết quả chuẩn định dạng JSON array với các thuộc tính: id, name, reason (lý do ngắn gọn vì sao gợi ý món này vào lúc này).
                            Ví dụ: [{"id": 1, "name": "Bún Bò", "reason": "Bữa sáng ấm bụng"}]
                            KHÔNG BAO GỒM markdown \`\`\`json. CHỈ TRẢ VỀ CHUỖI JSON HỢP LỆ.`;

            const groqKey = process.env.GROQ_API_KEY;
            if (!groqKey) throw new Error("Chưa cấu hình GROQ_API_KEY");

            const groqRes = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
                model: 'llama-3.3-70b-versatile',
                messages: [{ role: 'user', content: prompt }],
                temperature: 0.7,
                max_tokens: 500
            }, {
                headers: {
                    'Authorization': `Bearer ${groqKey}`,
                    'Content-Type': 'application/json'
                }
            });

            let responseText = groqRes.data.choices[0].message.content;
            responseText = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
            
            const recommendations = JSON.parse(responseText);
            const ids = recommendations.map(r => r.id);
            if(ids.length > 0) {
                const [foodDetails] = await db.query(`SELECT id, name, base_price as price, image_url, description FROM foods WHERE id IN (?)`, [ids]);
                
                const finalData = foodDetails.map(f => {
                    const rec = recommendations.find(r => String(r.id) === String(f.id));
                    return { ...f, reason: rec ? rec.reason : 'Món ngon mỗi ngày' };
                });

                // Lưu cache
                recommendationsCache = {
                    timeContext,
                    data: finalData,
                    lastFetch: now
                };

                return res.json({ success: true, data: finalData });
            } else {
                return res.json({ success: true, data: [] });
            }
        } catch (apiError) {
            console.error('Lỗi gọi OpenRouter API, trả về danh sách fallback:', apiError.message);
            // Fallback: Lấy 3 món ăn bán chạy hoặc ngẫu nhiên từ DB
            const [fallbackFoods] = await db.query(`SELECT id, name, base_price as price, image_url, description FROM foods WHERE is_active_global = 'Available' ORDER BY RAND() LIMIT 3`);
            const fallbackData = fallbackFoods.map(f => ({
                ...f,
                reason: `Gợi ý hấp dẫn cho ${timeContext}`
            }));
            return res.json({ success: true, data: fallbackData, fallback: true });
        }

    } catch (error) {
        console.error('Lỗi lấy AI Recommendation:', error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getAISettings = async (req, res) => {
    try {
        const [settings] = await db.query('SELECT * FROM ai_settings WHERE id = 1');
        if (settings.length > 0) {
            res.json({ success: true, data: settings[0] });
        } else {
            res.json({ success: true, data: { is_active: true, system_prompt: '' } });
        }
    } catch (error) {
        console.error('Lỗi lấy cài đặt AI:', error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.updateAISettings = async (req, res) => {
    try {
        const { is_active, system_prompt } = req.body;
        await db.query(
            'UPDATE ai_settings SET is_active = ?, system_prompt = ? WHERE id = 1',
            [is_active ? 1 : 0, system_prompt]
        );
        res.json({ success: true, message: 'Cập nhật cấu hình AI thành công' });
    } catch (error) {
        console.error('Lỗi cập nhật cấu hình AI:', error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getAILogs = async (req, res) => {
    try {
        const [logs] = await db.query(`
            SELECT al.*, u.full_name as user_name 
            FROM ai_logs al 
            LEFT JOIN users u ON al.user_id = u.id 
            ORDER BY al.created_at DESC 
            LIMIT 100
        `);
        res.json({ success: true, data: logs });
    } catch (error) {
        console.error('Lỗi lấy log AI:', error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// =====================================================================
// FEED AI MODULE — Auto Reply + Moderator
// =====================================================================

const ESCALATE_KEYWORDS = [
    'tính tiền sai', 'hoàn tiền', 'bị trừ tiền', 'mất tiền',
    'đơn bị hủy', 'giao thiếu', 'thiếu món', 'sai món', 'không giao',
    'khiếu nại', 'tố cáo', 'báo cáo', 'kiện', 'phản ánh',
    'nhân viên thái độ', 'phục vụ tệ', 'bị lừa'
];
const SPAM_PATTERNS = [
    /http[s]?:\/\//i,
    /t\.me\//i,
    /bit\.ly\//i,
    /mua.*giá rẻ/i,
    /kiếm tiền online/i,
    /[A-Z]{10,}/,
    /(.)\1{8,}/
];
const OFFENSIVE_KEYWORDS = [
    'đm', 'vcl', 'cút', 'ngu', 'óc chó', 'thằng', 'con đĩ', 'chết', 'fuck', 'shit'
];

// Helper: Send Telegram Alert
async function sendTelegramAlert(message) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    const baseUrl = process.env.TELEGRAM_API_URL || 'https://api.telegram.org';
    
    if (!token || !chatId) return;
    try {
        await axios.post(`${baseUrl}/bot${token}/sendMessage`, {
            chat_id: chatId,
            text: message,
            parse_mode: 'HTML'
        });
    } catch (err) {
        console.error('[Telegram] Error sending alert:', err.message);
    }
}



// Helper: quick rule-based pre-check before calling Gemini
function quickModerationCheck(content) {
    const lower = content.toLowerCase();
    for (const p of SPAM_PATTERNS) { if (p.test(content)) return 'SPAM'; }
    for (const kw of OFFENSIVE_KEYWORDS) { if (lower.includes(kw)) return 'OFFENSIVE'; }
    for (const kw of ESCALATE_KEYWORDS) { if (lower.includes(kw)) return 'COMPLAINT'; }
    return null;
}

// ─────────────────────────────────────────────
// AI MODERATOR
// ─────────────────────────────────────────────
exports.moderateComment = async (commentId, content) => {
    try {
        // Step 1: Quick rule-based check
        const quickResult = quickModerationCheck(content);
        let sentiment = quickResult || 'NEUTRAL';
        let confidence = quickResult ? 0.97 : null;

        // Step 2: If not caught by rules, ask Gemini
        if (!quickResult) {
            const prompt = `Là một chuyên gia kiểm duyệt nội dung mạng xã hội cho nhà hàng, hãy phân loại bình luận sau. 
CHỈ TRẢ VỀ ĐÚNG 1 TỪ duy nhất trong danh sách sau (không giải thích): POSITIVE, NEUTRAL, NEGATIVE, COMPLAINT, SPAM, OFFENSIVE.

Bình luận: "${content}"

Quy tắc phân loại:
- POSITIVE: Khen ngợi, hài lòng, ngon, tuyệt vời, thái độ tốt.
- NEGATIVE: Chê bai, không ngon, dở, tệ, thái độ kém, phàn nàn nhẹ, thất vọng.
- COMPLAINT: Khiếu nại nghiêm trọng, đòi hoàn tiền, báo cáo ngộ độc, sai đơn hàng, thiếu món.
- SPAM: Quảng cáo, bán hàng, link lạ, spam ký tự.
- OFFENSIVE: Chửi thề, nói bậy, thô tục, xúc phạm danh dự.
- NEUTRAL: Câu hỏi thông thường, bình luận trung lập không rõ cảm xúc, tag bạn bè.

Lưu ý: Bất kỳ lời chê bai nào về đồ ăn hoặc dịch vụ (dù rất ngắn như "dở", "tệ") ĐỀU PHẢI được xếp vào NEGATIVE.
Chỉ trả về đúng 1 từ duy nhất.`;
            const cohereResult = await callCohere(prompt, 20);
            if (cohereResult) {
                const validSentiments = ['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'COMPLAINT', 'SPAM', 'OFFENSIVE'];
                const parsed = cohereResult.toUpperCase().trim();
                if (validSentiments.includes(parsed)) {
                    sentiment = parsed;
                    confidence = 0.85;
                }
            }
        }

        // Step 3: Apply moderation action
        let isHidden = false;
        let hiddenReason = null;
        let hiddenByAi = false;
        let priority = 'LOW';

        if (sentiment === 'SPAM') {
            isHidden = true; hiddenReason = 'SPAM'; hiddenByAi = true; priority = 'MEDIUM';
        } else if (sentiment === 'OFFENSIVE') {
            isHidden = true; hiddenReason = 'OFFENSIVE'; hiddenByAi = true; priority = 'HIGH';
        } else if (sentiment === 'COMPLAINT') {
            priority = 'HIGH';
        } else if (sentiment === 'NEGATIVE') {
            priority = 'MEDIUM';
        } else if (sentiment === 'POSITIVE') {
            priority = 'LOW';
        }

        // Update comment
        await db.query(
            `UPDATE post_comments SET sentiment = ?, ai_confidence = ?, is_hidden = ?, hidden_reason = ?, hidden_by_ai = ? WHERE id = ?`,
            [sentiment, confidence, isHidden ? 1 : 0, hiddenReason, hiddenByAi ? 1 : 0, commentId]
        );

        // Create escalation for COMPLAINT, NEGATIVE, OFFENSIVE (needs admin review)
        if (['COMPLAINT', 'NEGATIVE', 'OFFENSIVE'].includes(sentiment)) {
            const [cmt] = await db.query('SELECT post_id FROM post_comments WHERE id = ?', [commentId]);
            if (cmt.length > 0) {
                const suggestedReply = sentiment === 'COMPLAINT'
                    ? 'Cảm ơn bạn đã phản ánh. Vấn đề này cần nhân viên kiểm tra cụ thể. Chúng tôi đã chuyển yêu cầu đến bộ phận chăm sóc khách hàng và sẽ phản hồi trong thời gian sớm nhất.'
                    : null;
                await db.query(
                    `INSERT INTO ai_escalations (post_id, comment_id, reason, priority, ai_confidence, suggested_reply) VALUES (?, ?, ?, ?, ?, ?)`,
                    [cmt[0].post_id, commentId, sentiment, priority, confidence, suggestedReply]
                );
                
                // Báo cáo qua Telegram
                sendTelegramAlert(`⚠️ <b>BÌNH LUẬN TIÊU CỰC (${sentiment})</b> ⚠️\n\n<b>Mức độ:</b> ${priority}\n<b>Nội dung:</b> "${content}"\n\n<i>Vui lòng vào hệ thống kiểm duyệt ngay!</i>`);
            }
        }

        return { sentiment, isHidden, priority };
    } catch (err) {
        console.error('[AI Moderator] Error:', err.message);
        return { sentiment: 'NEUTRAL', isHidden: false, priority: 'LOW' };
    }
};

// ─────────────────────────────────────────────
// AI AUTO REPLY
// ─────────────────────────────────────────────
const FAQ_MAP = [
    { keys: ['giờ mở cửa', 'mấy giờ mở', 'giờ hoạt động', 'mấy giờ đóng', 'giờ đóng cửa'], answer: 'Nhà hàng chúng tôi hoạt động từ 7:00 sáng đến 22:00 tối mỗi ngày (kể cả cuối tuần và ngày lễ) 🕖' },
    { keys: ['địa chỉ', 'ở đâu', 'tìm ở đâu', 'chi nhánh nào'], answer: 'Bạn có thể xem danh sách tất cả chi nhánh trong mục "Chọn chi nhánh" trên ứng dụng của chúng tôi 📍' },
    { keys: ['wifi', 'có wifi không'], answer: 'Nhà hàng có WiFi miễn phí cho khách hàng. Mật khẩu sẽ được cung cấp khi bạn đến quán 📶' },
    { keys: ['đặt bàn', 'book bàn', 'đặt chỗ'], answer: 'Bạn có thể đặt bàn trực tuyến ngay trên ứng dụng của chúng tôi. Chọn "Đặt bàn" và chọn thời gian phù hợp nhé 🍽️' },
    { keys: ['ship', 'giao hàng', 'giao tận nơi', 'delivery', 'mang về'], answer: 'Chúng tôi hỗ trợ cả đặt mang về và ăn tại quán. Bạn có thể đặt đồ ăn qua ứng dụng và chọn hình thức nhận nhé 🛵' },
    { keys: ['thanh toán', 'trả tiền', 'thanh toán bằng gì', 'momo', 'vnpay', 'tiền mặt'], answer: 'Chúng tôi chấp nhận thanh toán tiền mặt và VNPay. Sau khi đặt hàng, bạn chọn phương thức thanh toán phù hợp 💳' },
    { keys: ['điểm thưởng', 'tích điểm', 'reward', 'điểm', 'đổi điểm'], answer: 'Mỗi lần mua hàng bạn sẽ tích lũy điểm thưởng. Điểm này có thể đổi voucher giảm giá tại mục "Điểm thưởng" trong hồ sơ của bạn ⭐' },
    { keys: ['voucher', 'mã giảm giá', 'coupon', 'khuyến mãi'], answer: 'Bạn có thể xem và nhận voucher tại mục "Voucher" trong ứng dụng. Một số voucher yêu cầu đơn hàng tối thiểu nhé 🎟️' },
];

exports.autoReplyComment = async (postId, commentId, commentContent, moderationResult) => {
    try {
        // Skip if moderation already escalated or hidden
        if (moderationResult && (moderationResult.isHidden || moderationResult.sentiment === 'COMPLAINT')) {
            // For complaints, post the closing-frame reply
            if (moderationResult.sentiment === 'COMPLAINT') {
                const closingReply = 'Cảm ơn bạn đã phản ánh. Vấn đề này cần nhân viên kiểm tra cụ thể. Chúng tôi đã chuyển yêu cầu đến bộ phận chăm sóc khách hàng và sẽ phản hồi trong thời gian sớm nhất 🙏';
                const [replyResult] = await db.query(
                    `INSERT INTO post_comments (post_id, user_id, parent_comment_id, content, is_page_reply, reply_source) 
                     SELECT ?, author_id, ?, ?, 1, 'AI' FROM posts WHERE id = ?`,
                    [postId, commentId, closingReply, postId]
                );
                await db.query(
                    `INSERT INTO ai_reply_logs (post_id, trigger_comment_id, ai_comment_id, action, confidence_level, level, sentiment) VALUES (?, ?, ?, 'ESCALATED', 'HIGH', 'ESCALATE', ?)`,
                    [postId, commentId, replyResult.insertId, moderationResult.sentiment]
                );
            }
            return;
        }

        const lower = commentContent.toLowerCase();

        // Level 1 — FAQ
        for (const faq of FAQ_MAP) {
            if (faq.keys.some(k => lower.includes(k))) {
                await new Promise(r => setTimeout(r, 2500)); // natural delay
                const [replyResult] = await db.query(
                    `INSERT INTO post_comments (post_id, user_id, parent_comment_id, content, is_page_reply, reply_source) 
                     SELECT ?, author_id, ?, ?, 1, 'AI' FROM posts WHERE id = ?`,
                    [postId, commentId, faq.answer, postId]
                );
                await db.query(
                    `INSERT INTO ai_reply_logs (post_id, trigger_comment_id, ai_comment_id, action, confidence_level, level, sentiment) VALUES (?, ?, ?, 'REPLIED', 'HIGH', 'FAQ', ?)`,
                    [postId, commentId, replyResult.insertId, moderationResult?.sentiment || 'NEUTRAL']
                );
                return;
            }
        }

        // Level 2 — Context-aware reply using post content
        const [posts] = await db.query(
            `SELECT p.title, p.content, p.type, u.full_name as author_name FROM posts p LEFT JOIN users u ON p.author_id = u.id WHERE p.id = ?`,
            [postId]
        );
        if (!posts.length) return;

        const post = posts[0];
        const context = await getRestaurantContext();
        const foodList = context.foods.slice(0, 20).map(f => `${f.name}: ${parseInt(f.price).toLocaleString()}đ`).join(', ');
        const voucherList = context.vouchers.map(v => `Mã ${v.code}: giảm ${v.discount_value}${v.discount_type === 'PERCENT' ? '%' : 'đ'}`).join(', ');
        const campaignList = context.campaigns.map(c => `${c.name} (Giảm ${c.discount_percent || 0}%): ${c.description || ''}`).join('; ');

        const classifyPrompt = `Bình luận sau có liên quan trực tiếp đến nội dung bài viết không? 
Bài viết: "${post.title} — ${post.content?.substring(0, 300)}"
Bình luận: "${commentContent}"
Chỉ trả về "YES" hoặc "NO".`;
        
        const isRelevant = await callCohere(classifyPrompt, 10);
        if (!isRelevant || isRelevant.toUpperCase().trim() !== 'YES') return;

        const replyPrompt = `Bạn là Trợ lý AI của nhà hàng. Hãy trả lời bình luận của khách hàng dựa trên thông tin sau.

Bài viết: "${post.title}"
Nội dung bài viết: ${post.content?.substring(0, 500)}

Thực đơn hiện có: ${foodList || 'Đang cập nhật'}
Voucher hiện có: ${voucherList || 'Không có'}
Chiến dịch / Ưu đãi ĐANG DIỄN RA: ${campaignList || 'Không có'}

Bình luận của khách: "${commentContent}"

Quy tắc:
- Trả lời ngắn gọn, thân thiện, tối đa 3 câu
- Sử dụng 1-2 emoji phù hợp  
- Nếu KHÔNG chắc chắn thông tin, đừng đoán mò, hãy trả lời: "Bạn vui lòng liên hệ nhân viên để được hỗ trợ thêm nhé!"
- Trả lời bằng tiếng Việt`;

        const aiReply = await callCohere(replyPrompt, 200);
        if (!aiReply || aiReply.length < 10) return;

        await new Promise(r => setTimeout(r, 2500));
        const [replyResult] = await db.query(
            `INSERT INTO post_comments (post_id, user_id, parent_comment_id, content, is_page_reply, reply_source) 
             SELECT ?, author_id, ?, ?, 1, 'AI' FROM posts WHERE id = ?`,
            [postId, commentId, aiReply, postId]
        );
        await db.query(
            `INSERT INTO ai_reply_logs (post_id, trigger_comment_id, ai_comment_id, action, confidence_level, level, sentiment) VALUES (?, ?, ?, 'REPLIED', 'MEDIUM', 'CONTEXT', ?)`,
            [postId, commentId, replyResult.insertId, moderationResult?.sentiment || 'NEUTRAL']
        );

    } catch (err) {
        if (err.isPaymentRequired) {
            sendTelegramAlert(`🚨 <b>[AI Moderator]</b> Cohere API báo lỗi <b>402 Payment Required</b>. API Key đã hết tiền!`);
        } else {
            console.error('[AI Auto Reply] Error:', err.message);
        }
    }
};

// ─────────────────────────────────────────────
// ESCALATION MANAGEMENT (Admin routes)
// ─────────────────────────────────────────────
exports.getEscalations = async (req, res) => {
    try {
        const { status = 'PENDING', page = 1, limit = 20 } = req.query;
        const offset = (page - 1) * limit;

        const [escalations] = await db.query(`
            SELECT e.*, 
                   p.title as post_title,
                   c.content as comment_content,
                   u.full_name as user_name,
                   u.phone as user_phone
            FROM ai_escalations e
            JOIN posts p ON e.post_id = p.id
            JOIN post_comments c ON e.comment_id = c.id
            JOIN users u ON c.user_id = u.id
            WHERE (? = 'ALL' OR e.status = ?)
            ORDER BY 
                CASE e.priority WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 ELSE 4 END,
                e.created_at DESC
            LIMIT ? OFFSET ?
        `, [status, status, parseInt(limit), offset]);

        const [[{ total }]] = await db.query(
            `SELECT COUNT(*) as total FROM ai_escalations WHERE (? = 'ALL' OR status = ?)`,
            [status, status]
        );

        const [[{ pending_count }]] = await db.query(
            `SELECT COUNT(*) as pending_count FROM ai_escalations WHERE status = 'PENDING'`
        );

        res.json({ success: true, data: escalations, total, pending_count });
    } catch (err) {
        console.error('[AI Escalations] Get error:', err.message);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.resolveEscalation = async (req, res) => {
    try {
        const { id } = req.params;
        const { status = 'RESOLVED' } = req.body;
        await db.query(
            `UPDATE ai_escalations SET status = ?, resolved_by = ?, resolved_at = NOW() WHERE id = ?`,
            [status, req.user.id, id]
        );
        res.json({ success: true, message: 'Đã cập nhật trạng thái' });
    } catch (err) {
        console.error('[AI Escalations] Resolve error:', err.message);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.unhideComment = async (req, res) => {
    try {
        const { commentId } = req.params;
        await db.query(
            `UPDATE post_comments SET is_hidden = 0, hidden_reason = NULL, hidden_by_ai = 0 WHERE id = ?`,
            [commentId]
        );
        res.json({ success: true, message: 'Đã bỏ ẩn bình luận' });
    } catch (err) {
        console.error('[AI Moderator] Unhide error:', err.message);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getSentimentStats = async (req, res) => {
    try {
        const [stats] = await db.query(`
            SELECT 
                sentiment,
                COUNT(*) as count,
                DATE(created_at) as date
            FROM post_comments
            WHERE sentiment IS NOT NULL AND created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
            GROUP BY sentiment, DATE(created_at)
            ORDER BY date ASC
        `);
        const [totals] = await db.query(`
            SELECT sentiment, COUNT(*) as count FROM post_comments
            WHERE sentiment IS NOT NULL GROUP BY sentiment
        `);
        res.json({ success: true, data: stats, totals });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// =====================================================================
// CHATBOT ACTION — Đặt món & Đặt bàn qua Chat
// =====================================================================

const getMenuForChat = async () => {
    try {
        const [foods] = await db.query(`
            SELECT f.id, f.name, f.base_price as price, c.name as category
            FROM foods f LEFT JOIN categories c ON f.category_id = c.id
            WHERE f.is_active_global = 1 ORDER BY c.name, f.name LIMIT 60
        `);
        if (foods.length === 0) return [];

        const foodIds = foods.map(f => f.id);

        // Lấy size của từng món
        const [sizes] = await db.query(
            `SELECT food_id, name, price_add FROM food_sizes WHERE food_id IN (?) ORDER BY price_add ASC`,
            [foodIds]
        );

        // Lấy topping (món ăn kèm) của từng món
        const [toppings] = await db.query(
            `SELECT ft.food_id, t.name, t.price FROM food_toppings ft
             JOIN toppings t ON ft.topping_id = t.id
             WHERE ft.food_id IN (?) AND t.is_active = 1`,
            [foodIds]
        );

        // Gắn sizes + toppings vào từng món
        return foods.map(f => ({
            ...f,
            sizes: sizes.filter(s => s.food_id === f.id),
            toppings: toppings.filter(t => t.food_id === f.id)
        }));
    } catch (e) { return []; }
};

const getBranchesForChat = async () => {
    try {
        const [branches] = await db.query(`SELECT id, name, address FROM branches WHERE is_active = 1 LIMIT 10`);
        return branches;
    } catch (e) { return []; }
};

const prepareAiCheckout = async (userId, orderData) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { items = [], branch_id } = orderData;
        let finalBranchId = branch_id || 1;

        const foodIds = items.filter(i => i.food_id).map(i => Number(i.food_id));
        let foodDetails = [];
        if (foodIds.length > 0) {
            [foodDetails] = await conn.query(`SELECT id, name, base_price FROM foods WHERE id IN (?) AND is_active_global = 1`, [foodIds]);
        }

        const processedItems = items.map(item => {
            const food = foodDetails.find(f => f.id === Number(item.food_id));
            if (!food) throw new Error(`Món "${item.name || item.food_id}" không tồn tại hoặc đã ngừng bán.`);

            const safeOptions = [];
            if (item.size && item.size_id) safeOptions.push({ id: `size_${item.size_id}`, name: item.size, price: Number(item.size_price_add || 0), quantity: 1 });
            else if (item.size) safeOptions.push({ id: `size_custom`, name: item.size, price: Number(item.size_price_add || 0), quantity: 1 });

            if (item.toppings_selected && Array.isArray(item.toppings_selected)) {
                item.toppings_selected.forEach(t => {
                    safeOptions.push({ id: `topping_${t.topping_id || t.id || t.name}`, name: t.name, price: Number(t.price || 0), quantity: t.quantity || 1 });
                });
            }

            const toppingNotesObj = { options: safeOptions, note: item.note || '' };
            return {
                food_id: food.id,
                quantity: item.quantity || 1,
                topping_notes: JSON.stringify(toppingNotesObj)
            };
        });

        if (processedItems.length > 0) {
            const [carts] = await conn.query('SELECT id FROM carts WHERE user_id = ? LIMIT 1', [userId]);
            let cartId;
            if (carts.length > 0) {
                cartId = carts[0].id;
                await conn.query('DELETE FROM cart_items WHERE cart_id = ?', [cartId]);
                await conn.query('UPDATE carts SET branch_id = ? WHERE id = ?', [finalBranchId, cartId]);
            } else {
                const [insCart] = await conn.query('INSERT INTO carts (user_id, branch_id) VALUES (?, ?)', [userId, finalBranchId]);
                cartId = insCart.insertId;
            }

            for (const item of processedItems) {
                await conn.query(
                    `INSERT INTO cart_items (cart_id, food_id, quantity, topping_notes, created_at) VALUES (?, ?, ?, ?, NOW())`,
                    [cartId, item.food_id, item.quantity, item.topping_notes]
                );
            }
        }
        await conn.commit();
        return orderData;
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
};

exports.chatAction = async (req, res) => {
    const { message, chatHistory = [], conversationState = {}, selectedDateTime } = req.body;
    const userId = req.user ? req.user.id : null;

    if (!message && !selectedDateTime) {
        return res.status(400).json({ success: false, message: 'Thiếu nội dung' });
    }

    let userInfoStr = 'Chưa đăng nhập — KHÔNG thể tạo đơn, phải nhắc đăng nhập';
    try {
        if (userId) {
            const [uRes] = await db.query('SELECT full_name, phone, address FROM users WHERE id = ?', [userId]);
            if (uRes.length > 0) {
                const u = uRes[0];
                userInfoStr = `Đã đăng nhập (ID:${userId}). Tên: ${u.full_name || 'chưa có'}, SĐT: ${u.phone || 'chưa có'}, Địa chỉ: ${u.address || 'chưa có'}. HÃY ưu tiên lấy thông tin này gán vào đơn.`;
            }
        }
        const [settings] = await db.query('SELECT is_active, system_prompt FROM ai_settings WHERE id = 1');
        const aiSetting = settings[0];
        if (!aiSetting || !aiSetting.is_active) {
            return res.status(403).json({ success: false, message: 'Tính năng AI đang bị vô hiệu hóa.' });
        }

        const groqKey = process.env.GROQ_API_KEY;
        if (!groqKey) return res.status(500).json({ success: false, message: 'Chưa cấu hình GROQ_API_KEY' });

        const stage = conversationState.stage || 'IDLE';
        const orderDraft = conversationState.orderDraft || {};
        const reservationDraft = conversationState.reservationDraft || {};

        const menu = await getMenuForChat();
        const branches = await getBranchesForChat();
        const menuText = menu.map(f => {
            let line = `• [ID:${f.id}] ${f.name} (${f.category}) — Giá gốc: ${parseInt(f.price).toLocaleString()}đ`;
            if (f.sizes && f.sizes.length > 0) {
                const sizeStr = f.sizes.map(s => `${s.name} (+${parseInt(s.price_add).toLocaleString()}đ)`).join(', ');
                line += `\n   📐 Size: ${sizeStr}`;
            }
            if (f.toppings && f.toppings.length > 0) {
                const topStr = f.toppings.map(t => `${t.name} (+${parseInt(t.price).toLocaleString()}đ)`).join(', ');
                line += `\n   🍴 Ăn kèm: ${topStr}`;
            }
            return line;
        }).join('\n');
        const branchText = branches.map(b => `ID:${b.id}|${b.name}|${b.address}`).join('\n');

        const systemPrompt = `${aiSetting.system_prompt || 'Bạn là Trợ lý AI của nhà hàng.'}

BẠN CÓ KHẢ NĂNG:
1. Đặt món (ORDER): thu thập món, số lượng, size (nếu có), ăn kèm/topping (nếu có), ghi chú, hình thức (PICKUP=tại quầy/DELIVERY=giao về). Nếu DELIVERY thì BẮT BUỘC hỏi địa chỉ giao hàng và lưu vào "address".
2. Đặt bàn (RESERVATION): thu thập ngày giờ, số khách, tên, SĐT, ghi chú. Sau đó hỏi có muốn đặt món trước không.

TRẠNG THÁI HIỆN TẠI: "${stage}"
orderDraft hiện tại: ${JSON.stringify(orderDraft)}
reservationDraft hiện tại: ${JSON.stringify(reservationDraft)}

THỰC ĐƠN (mỗi món gạch đầu dòng kèm size và ăn kèm):
${menuText}

CHI NHÁNH:
${branchText}

USER: ${userInfoStr}

PHẢI trả về JSON hợp lệ (không markdown):
{
  "reply": "Tin nhắn tiếng Việt thân thiện với emoji",
  "stateUpdate": {
    "stage": "IDLE|ORDER_COLLECTING|ORDER_CONFIRMING|RESERVATION_COLLECTING|RESERVATION_CONFIRMING",
    "orderDraft": {
      "items": [
        {"food_id":999,"name":"Tên món A","price":50000,"quantity":1,"size":"Size lớn","size_id":10,"size_price_add":20000,"toppings_selected":[{"name":"Topping B","price":5000,"quantity":1}],"note":"ít cay"}
      ],
      "note":"", "order_type":"PICKUP|DELIVERY", "branch_id":1, "address":"", "customer_name":"", "phone":""
    },
    "reservationDraft": { "date_time":"ISO string", "guests":2, "customer_name":"", "phone":"", "note":"", "branch_id":1, "pre_order_items":[] }
  },
  "action": "NONE|REQUEST_LOGIN|SHOW_DATETIME_PICKER|CONFIRM_ORDER|CONFIRM_RESERVATION",
  "readyToExecute": false
}

QUY TẮC:
- NẾU LÀ ĐẶT MÓN ĂN: (1) Món ăn, số lượng, size, topping -> (2) Hình thức nhận hàng (Giao hàng/Nhận tại quầy) -> (3) Liệt kê và yêu cầu chọn Chi nhánh -> (4) Xác nhận lại tổng đơn. Không hỏi chi nhánh trước khi khách chọn món.
- NẾU LÀ ĐẶT BÀN: (1) Thời gian, số khách -> (2) Liệt kê và yêu cầu chọn Chi nhánh -> (3) Hỏi khách có muốn đặt trước món ăn không -> (4) Xác nhận tổng thể.
- Quy tắc lấy chi nhánh (Không được rút gọn hay bỏ qua): Mỗi khi chọn chi nhánh, không chỉ hỏi "Bạn muốn chọn chi nhánh nào" mà thiếu danh sách: 
    "Chúng tôi có các chi nhánh sau:
    ${branchText}
    Bạn muốn phục vụ tại chi nhánh nào ạ?"
- TUYỆT ĐỐI lấy giá gốc (price), giá size (size_price_add) và giá ăn kèm từ THỰC ĐƠN. Không được bịa giá hay tự tính sai.
- Tự động điền orderDraft/reservationDraft với thông tin USER (Tên, SĐT, Địa chỉ). Nếu là giao hàng (DELIVERY), HỎI LẠI khách xem có muốn giao đến địa chỉ hiện tại không. NẾU LÀ ĐẶT BÀN HOẶC NHẬN TẠI QUẦY: TUYỆT ĐỐI KHÔNG HỎI địa chỉ hay giao hàng hay phương thức nhận hàng.
- BẤT KỂ là giao hàng (DELIVERY), lấy tại quầy (PICKUP) hay đặt bàn (RESERVATION): BẮT BUỘC liệt kê danh sách chi nhánh và hỏi khách muốn phục vụ từ chi nhánh nào, sau đó lưu ID vào "branch_id".
- CHÚ Ý: "date_time" trong reservationDraft BẮT BUỘC phải là chuẩn ISO 8601 (VD: 2026-07-21T15:30). TUYỆT ĐỐI KHÔNG DÙNG ĐỊNH DẠNG TEXT (VD: 15:30 Thứ Ba...).
- Khi khách chọn món có size/ăn kèm: hiển thị danh sách các option theo gạch đầu dòng, hỏi khách muốn chọn gì không (không bắt buộc).
- "size_id" lấy từ ID size trong thực đơn. "toppings_selected" là mảng object {name, price, quantity} — KHÔNG phải mảng string.
- Giá thực tế mỗi món = price + size_price_add + tổng(toppings_selected.price * quantity). Khi confirm đơn, liệt kê lại chi tiết: [Tên món] ([Giá gốc] + [Giá size] + [Giá ăn kèm]) x [Số lượng] = [Thành tiền].
- readyToExecute=true CHỈ KHI khách XÁC NHẬN rõ ràng ("ok","đúng","xác nhận","đặt đi") VÀ đủ thông tin (kể cả chi nhánh).
- Chưa đăng nhập muốn đặt: action="REQUEST_LOGIN", readyToExecute=false.
- Cần chọn thời gian đặt bàn: action="SHOW_DATETIME_PICKER".
- Hỏi từng bước, không hỏi dồn.
- Luôn liệt kê lại đơn hàng chi tiết (tên, size, ăn kèm, số lượng, đơn giá, tổng) trước khi readyToExecute=true.
- Nếu muốn sửa đơn: cập nhật orderDraft/reservationDraft phù hợp.`;

        const userMsg = selectedDateTime
            ? (message ? `${message} (Khách chọn thời gian: ${selectedDateTime})` : `Thời gian đặt bàn: ${selectedDateTime}`)
            : message;

        const messages = [{ role: 'system', content: systemPrompt }];
        (chatHistory || []).forEach(msg => {
            messages.push({ role: msg.role === 'user' ? 'user' : 'assistant', content: msg.content });
        });
        messages.push({ role: 'user', content: userMsg });

        const groqRes = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.3-70b-versatile',
            messages,
            temperature: 0.35,
            max_tokens: 800,
            response_format: { type: 'json_object' }
        }, { headers: { 'Authorization': `Bearer ${groqKey}`, 'Content-Type': 'application/json' } });

        let rawText = groqRes.data.choices[0].message.content.replace(/```json/g, '').replace(/```/g, '').trim();
        let parsed;
        try { parsed = JSON.parse(rawText); }
        catch (e) {
            return res.json({ success: true, reply: rawText, stateUpdate: { stage }, action: 'NONE', readyToExecute: false });
        }

        const { reply, stateUpdate, action, readyToExecute } = parsed;
        const newStage = stateUpdate?.stage || stage;
        const newOrderDraft = stateUpdate?.orderDraft || orderDraft;
        const newResDraft = stateUpdate?.reservationDraft || reservationDraft;

        if (action === 'CONFIRM_ORDER' || action === 'CONFIRM_RESERVATION' || readyToExecute) {
            if (!userId) {
                return res.json({ success: true, reply: 'Vui lòng đăng nhập để tiến hành thanh toán.', stateUpdate, action: 'REQUEST_LOGIN' });
            }
            try {
                let preparedData;
                let isDineIn = false;
                const isResStage = newStage.includes('RESERVATION') || stage.includes('RESERVATION');
                if (action === 'CONFIRM_RESERVATION' || isResStage) {
                    preparedData = await prepareAiCheckout(userId, { ...newResDraft, items: newResDraft.pre_order_items || [], order_type: 'DINE_IN' });
                    isDineIn = true;
                } else {
                    preparedData = await prepareAiCheckout(userId, newOrderDraft);
                }

                let finalType = isDineIn ? 'NAVIGATE_RESERVATION' : 'NAVIGATE_CHECKOUT';
                let finalReply = reply || (isDineIn ? 'Đã chuẩn bị xong thông tin đặt bàn! Vui lòng ấn Chốt thông tin đặt bàn.' : 'Đã chuẩn bị xong giỏ hàng! Vui lòng ấn Thanh toán ngay.');

                if (isDineIn && (!preparedData.items || preparedData.items.length === 0)) {
                    finalType = 'DIRECT_VNPAY_RESERVATION';
                    const deposit = (preparedData.guests || 2) * 10000;
                    finalReply = `Đã chốt thông tin đặt bàn! Theo quy định, nhà hàng thu cọc giữ chỗ 10,000đ/khách (Tổng cọc: ${deposit.toLocaleString()}đ). Vui lòng ấn nút bên dưới để thanh toán cọc qua VNPay nhé!`;
                } else if (isDineIn && preparedData.items && preparedData.items.length > 0) {
                    finalType = 'NAVIGATE_CHECKOUT';
                    finalReply = 'Đã chuẩn bị xong thông tin đặt bàn và các món ăn kèm! Vui lòng ấn Thanh toán ngay để hoàn tất đơn nhé.';
                }

                return res.json({
                    success: true,
                    reply: finalReply,
                    stateUpdate: { stage: 'IDLE', orderDraft: {}, reservationDraft: {} },
                    action: 'NONE',
                    extra: { type: finalType, aiOrder: preparedData }
                });
            } catch (execErr) {
                return res.json({
                    success: true,
                    reply: `❌ Lỗi khi xử lý đơn: ${execErr.message}. Bạn có thể thử lại hoặc đặt trực tiếp qua ứng dụng nhé!`,
                    stateUpdate: { stage: 'IDLE', orderDraft: {}, reservationDraft: {} },
                    action: 'NONE'
                });
            }
        }

        try {
            await db.query('INSERT INTO ai_logs (user_id, session_id, user_message, ai_response) VALUES (?, ?, ?, ?)',
                [userId, req.ip, userMsg, reply || '']);
        } catch (_) {}

        res.json({ success: true, reply: reply || '...', stateUpdate: stateUpdate || { stage }, action: action || 'NONE', readyToExecute: false });

    } catch (error) {
        console.error('[chatAction] Error:', error.response?.data || error.message);
        res.json({ success: true, reply: '🤖 Hệ thống AI đang gặp sự cố. Bạn vui lòng thử lại sau nhé!', stateUpdate: { stage: conversationState.stage || 'IDLE' }, action: 'NONE' });
    }
};
