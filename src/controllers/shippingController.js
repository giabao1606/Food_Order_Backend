const db = require('../config/db');
const axios = require('axios');
const { findNearestBranch } = require('../services/branchService');

exports.checkDistance = async (req, res) => {
    try {
        const { lat, lng, branch_id } = req.body; 
        if (!lat || !lng) return res.status(400).json({ success: false, message: 'Thiếu tọa độ giao hàng' });
        let targetBranch = null;
        let distance_km = 0;
        let duration_mins = 0;
        if (branch_id) {
            const [branches] = await db.query('SELECT * FROM branches WHERE id = ? AND is_active = TRUE', [branch_id]);
            if (branches.length === 0) return res.status(404).json({ success: false, message: 'Chi nhánh này hiện không hoạt động.' });            
            const branch = branches[0];
            try {
                const TRACKASIA_API_KEY = process.env.TRACKASIA_API_KEY;
                const url = `https://maps.track-asia.com/distance-matrix/v1/moto/${lng},${lat};${branch.longitude},${branch.latitude}?annotations=distance,duration&key=${TRACKASIA_API_KEY}`;                
                const response = await axios.get(url);
                const data = response.data;                
                if (data && data.code === 'Ok' && data.distances && data.durations) {
                    distance_km = parseFloat((data.distances[0][1] / 1000).toFixed(2));
                    duration_mins = Math.ceil(data.durations[0][1] / 60);
                } else { throw new Error("API Matrix lỗi"); }
            } catch (error) {
                const R = 6371;
                const dLat = (branch.latitude - lat) * (Math.PI / 180);
                const dLon = (branch.longitude - lng) * (Math.PI / 180);
                const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat * (Math.PI / 180)) * Math.cos(branch.latitude * (Math.PI / 180)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
                distance_km = parseFloat((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
                duration_mins = Math.ceil(distance_km * 3);
            }            
            targetBranch = {
                branch_id: branch.id, branch_name: branch.name, branch_address: branch.address,
                distance_km: distance_km, duration_mins: duration_mins, base_shipping_fee: branch.base_shipping_fee || 15000
            };
        } else {
            const nearest = await findNearestBranch(lat, lng);
            if (!nearest) return res.status(404).json({ success: false, message: 'Hệ thống chưa có chi nhánh hoạt động.' });
            targetBranch = nearest; targetBranch.base_shipping_fee = 15000; targetBranch.duration_mins = Math.ceil(nearest.distance_km * 3);
        }
        if (targetBranch.distance_km > 10) {
            return res.status(200).json({ success: false, distance: targetBranch.distance_km, message: 'Vị trí của bạn nằm ngoài phạm vi giao hàng (Tối đa 10km).' });
        }
        let shippingFee = Number(targetBranch.base_shipping_fee);
        if (targetBranch.distance_km > 3) {
            shippingFee += Math.ceil(targetBranch.distance_km - 3) * 5000;
        }
        res.status(200).json({
            success: true,
            branch_id: targetBranch.branch_id || targetBranch.id,
            branch_name: targetBranch.branch_name || targetBranch.name,
            branch_address: targetBranch.branch_address || targetBranch.address,
            distance: targetBranch.distance_km,
            duration: targetBranch.duration_mins, // Trả thời gian thật về cho Frontend
            fee: shippingFee 
        });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};

exports.suggestBranches = async (req, res) => {
    try {
        const { lat, lng, cartItems } = req.body;
        if (!lat || !lng || !cartItems || cartItems.length === 0) return res.status(400).json({ success: false, message: 'Dữ liệu không hợp lệ.' });

        const [branches] = await db.query('SELECT id, name, address, latitude, longitude, base_shipping_fee FROM branches WHERE is_active = TRUE');
        if (branches.length === 0) return res.status(404).json({ success: false, message: 'Không có chi nhánh hoạt động.' });

        const rawFoodIds = cartItems.map(item => item.food_id || item.product_id || item.id || item.Id_food);
        const uniqueFoodIds = [...new Set(rawFoodIds)]; 
        const placeholders = uniqueFoodIds.map(() => '?').join(',');
        let coordsString = `${lng},${lat}`;
        let sourcesArray = []; 
        branches.forEach((branch, index) => {
            coordsString += `;${branch.longitude},${branch.latitude}`;
            sourcesArray.push(index + 1);
        });
        const TRACKASIA_API_KEY = process.env.TRACKASIA_API_KEY;
        const matrixUrl = `https://maps.track-asia.com/distance-matrix/v1/moto/${coordsString}?sources=${sourcesArray.join(';')}&destinations=0&annotations=distance,duration&key=${TRACKASIA_API_KEY}`;        
        let matrixDistances = null;
        let matrixDurations = null;
        try {
            const matrixRes = await axios.get(matrixUrl);
            if (matrixRes.data && matrixRes.data.code === 'Ok') {
                matrixDistances = matrixRes.data.distances; // Trả về mảng 2 chiều [[dist_branch1_to_user], [dist_branch2_to_user], ...]
                matrixDurations = matrixRes.data.durations; 
            }
        } catch (apiErr) { console.warn("Lỗi gọi Matrix API, sẽ dùng công thức dự phòng"); }
        const branchScores = await Promise.all(branches.map(async (branch, index) => {
            let availableCount = 0;
            let disabledFoodIds = []; 
            if (uniqueFoodIds.length > 0) {
                const [disabledFoods] = await db.query(
                    `SELECT food_id FROM branch_foods WHERE branch_id = ? AND food_id IN (${placeholders}) AND is_available = 0`,
                    [branch.id, ...uniqueFoodIds]
                );
                disabledFoodIds = disabledFoods.map(f => f.food_id);
            }
            for (const item of cartItems) {
                const foodId = item.food_id || item.product_id || item.id || item.Id_food;
                if (!disabledFoodIds.includes(foodId)) availableCount++;
            }
            let distance_km = 0;
            let duration_mins = 0;
            if (matrixDistances && matrixDurations && matrixDistances[index] && matrixDurations[index]) {
                distance_km = parseFloat((matrixDistances[index][0] / 1000).toFixed(2));
                duration_mins = Math.ceil(matrixDurations[index][0] / 60);
            } 
            else {
                const R = 6371;
                const dLat = (branch.latitude - lat) * (Math.PI / 180);
                const dLon = (branch.longitude - lng) * (Math.PI / 180);
                const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat * (Math.PI / 180)) * Math.cos(branch.latitude * (Math.PI / 180)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
                distance_km = parseFloat((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
                duration_mins = Math.ceil(distance_km * 3);
            }
            return { ...branch, distance_km, duration_mins, availableCount, totalItems: cartItems.length };
        }));
        branchScores.sort((a, b) => {
            if (b.availableCount !== a.availableCount) return b.availableCount - a.availableCount; 
            return a.distance_km - b.distance_km; 
        });
        const bestBranch = branchScores[0];
        let shippingFee = Number(bestBranch.base_shipping_fee) || 15000;
        if (bestBranch.distance_km > 3) shippingFee += Math.ceil(bestBranch.distance_km - 3) * 5000; 

        res.status(200).json({
            success: true,
            bestBranch: bestBranch,
            allBranches: branchScores,
            fee: shippingFee
        });
    } catch (error) { res.status(500).json({ success: false, message: 'Lỗi server' }); }
};