// File: src/services/vnpayService.js
const axios = require('axios');
const crypto = require('crypto');
const moment = require('moment');

const refundVNPay = async (orderId, amount, transDate, transactionType = '02') => {
    // Thông tin cấu hình (lấy từ .env)
    const tmnCode = process.env.VNP_TMNCODE;
    const secretKey = process.env.VNP_HASHSECRET;
    
    // Tạo mã giao dịch hoàn tiền
    const requestId = moment().format('HHmmss');
    const createDate = moment().format('YYYYMMDDHHmmss');
    
    // Dữ liệu cần gửi cho VNPAY
    const data = {
        vnp_RequestId: requestId,
        vnp_Version: '2.1.0',
        vnp_Command: 'refund',
        vnp_TmnCode: tmnCode,
        vnp_TransactionType: transactionType, // '02': Full Refund, '03': Partial Refund
        vnp_TxnRef: orderId,
        vnp_Amount: amount * 100, // VNPay tính bằng đơn vị nhỏ nhất
        vnp_OrderInfo: `Hoan tien don hang ${orderId}`,
        vnp_TransactionNo: '0', // Nếu không có mã giao dịch VNPay, để 0
        vnp_TransactionDate: transDate,
        vnp_CreateBy: 'AdminSystem',
        vnp_CreateDate: createDate,
        vnp_IpAddr: '127.0.0.1'
    };

    // Tạo chữ ký (Checksum)
    const signData = [
        requestId,
        '2.1.0',
        'refund',
        tmnCode,
        transactionType,
        orderId,
        amount * 100,
        '0',
        transDate,
        'AdminSystem',
        createDate,
        '127.0.0.1',
        `Hoan tien don hang ${orderId}`
    ].join('|');
    const hmac = crypto.createHmac("sha512", secretKey);
    data.vnp_SecureHash = hmac.update(Buffer.from(signData, 'utf-8')).digest("hex");

    // Gọi API VNPAY
    const response = await axios.post('https://sandbox.vnpayment.vn/merchant_webapi/api/transaction', data);
    return response.data; // Trả về { vnp_ResponseCode: '00', ... }
};

module.exports = { refundVNPay };