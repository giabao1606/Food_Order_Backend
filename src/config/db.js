const mysql = require('mysql2/promise'); // Dùng bản promise để xài được async/await
require('dotenv').config();

// Tạo pool kết nối (giúp xử lý nhiều request cùng lúc hiệu quả hơn)
const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    timezone: '+07:00',
    dateStrings: true
});

// Đảm bảo mọi kết nối đều sử dụng múi giờ Việt Nam
pool.on('connection', function (connection) {
    connection.query('SET time_zone = "+07:00";');
});

module.exports = pool;