const admin = require("firebase-admin");
// Khai báo biến môi trường chứa chứng chỉ
let serviceAccount;

try {
  if (process.env.FIREBASE_CREDENTIALS) {
    // Lấy chuỗi JSON từ biến môi trường của Render và ép kiểu nó về dạng Object
    serviceAccount = JSON.parse(process.env.FIREBASE_CREDENTIALS);
  } else {
    // Dự phòng khi chạy local trên máy tính
    serviceAccount = require("../../serviceAccountKey.json");
  }
} catch (error) {
  console.error("Lỗi khi đọc chứng chỉ Firebase:", error);
}

// Khởi tạo Firebase
if (serviceAccount) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    storageBucket: "food-ordering-system-8938b.firebasestorage.app"
  });
}

module.exports = admin;