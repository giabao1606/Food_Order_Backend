const axios = require('axios');

async function callCohere(prompt, maxTokens = 300, temperature = 0.4) {
    const cohereKey = process.env.COHERE_API_KEY;
    if (!cohereKey) return null;
    
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error('TIMEOUT')), 15000)
            );

            const cohereCall = axios.post('https://api.cohere.com/v2/chat', {
                model: 'command-a-03-2025',
                messages: [{ role: 'user', content: prompt }],
                temperature: temperature,
                max_tokens: maxTokens
            }, {
                headers: {
                    'Authorization': `Bearer ${cohereKey}`,
                    'Content-Type': 'application/json'
                }
            });

            const cohereRes = await Promise.race([cohereCall, timeoutPromise]);
            // Cohere v2 response format
            return cohereRes.data.message.content[0].text.trim();
        } catch (err) {
            console.error(`[Cohere Service] Lần thử ${attempt} thất bại:`, err.response?.data || err.message);
            lastErr = err;
            if (err.response && err.response.status === 402) {
                break; // Không retry nếu lỗi thiếu tiền
            }
            if (attempt < 3) {
                await new Promise(r => setTimeout(r, 2000));
            }
        }
    }
    
    if (lastErr && lastErr.response && lastErr.response.status === 402) {
        const error = new Error('PAYMENT_REQUIRED');
        error.isPaymentRequired = true;
        throw error;
    }
    
    return null;
}

module.exports = { callCohere };
