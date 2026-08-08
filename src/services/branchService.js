const db = require('../config/db');
const axios = require('axios');

// Lấy API Key từ biến môi trường (.env)
const TRACKASIA_API_KEY = process.env.TRACKASIA_API_KEY; 

const calculateHaversineDistance = (lat1, lon1, lat2, lon2) => {
    const R = 6371; // Bán kính Trái Đất (km)
    const dLat = (lat2 - lat1) * (Math.PI / 180);
    const dLon = (lon2 - lon1) * (Math.PI / 180);
    const a = 
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
};

const findNearestBranch = async (userLat, userLng) => {
    try {
        // 1. Lấy danh sách tất cả chi nhánh ĐANG HOẠT ĐỘNG từ Database
        const [branches] = await db.query('SELECT * FROM branches WHERE is_active = TRUE');

        if (branches.length === 0) {
            throw new Error('Hiện tại không có chi nhánh nào đang hoạt động.');
        }
        const branchesWithAirDistance = branches.map(branch => {
            return {
                ...branch,
                airDistance: calculateHaversineDistance(userLat, userLng, branch.latitude, branch.longitude)
            };
        })
        .sort((a, b) => a.airDistance - b.airDistance)
        .slice(0, 3); // Cắt lấy 3 kết quả đầu tiên

        // 3. Gọi TrackAsia Routing API để tính khoảng cách đường bộ cho TOP 3
        let nearestBranch = null;
        let minRoadDistance = Infinity;

        for (const branch of branchesWithAirDistance) {
            try {
                const url = `https://maps.track-asia.com/route/v1/moto/${userLng},${userLat};${branch.longitude},${branch.latitude}`;                
                const response = await axios.get(url, {
                    params: { 
                        key: TRACKASIA_API_KEY,
                        overview: 'false' // Không cần lấy đường vẽ (polyline) để tối ưu dung lượng JSON trả về
                    }
                });

                // Kiểm tra nếu API trả về kết quả hợp lệ
                if (response.data && response.data.code === 'Ok' && response.data.routes.length > 0) {
                    // Khoảng cách trả về tính bằng mét, đổi sang km
                    const roadDistanceKm = response.data.routes[0].distance / 1000;
                    
                    if (roadDistanceKm < minRoadDistance) {
                        minRoadDistance = roadDistanceKm;
                        nearestBranch = branch;
                    }
                }
            } catch (apiError) {
                console.error(`[Lỗi TrackAsia API - Chi nhánh ${branch.id}]:`, apiError.message);
                // Fallback: Nếu TrackAsia sập hoặc lỗi, tự động lùi về dùng khoảng cách chim bay
                if (branch.airDistance < minRoadDistance) {
                    minRoadDistance = branch.airDistance;
                    nearestBranch = branch;
                }
            }
        }

        // 4. Trả về ID chi nhánh chịu trách nhiệm và cự ly vận chuyển thực tế
        return {
            branch_name: nearestBranch.name,
            branch_address: nearestBranch.address, 
            branch_id: nearestBranch.id,
            distance_km: parseFloat(minRoadDistance.toFixed(2)) // Làm tròn 2 chữ số thập phân
        };

    } catch (error) {
        console.error('Lỗi trong tiến trình tìm chi nhánh:', error);
        throw error;
    }
};

module.exports = { findNearestBranch };