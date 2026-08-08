const db = require('../config/db');

exports.getAllBranches = async (req, res) => {
    try {
        const [branches] = await db.query('SELECT * FROM branches ORDER BY id DESC');
        res.status(200).json({ success: true, data: branches });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.createBranch = async (req, res) => {
    try {
        const { name, address, latitude, longitude, phone, is_active, max_capacity, reservation_duration, opening_time, closing_time } = req.body;
        await db.query(
            'INSERT INTO branches (name, address, latitude, longitude, is_active, max_capacity, reservation_duration, opening_time, closing_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [name, address, latitude, longitude, is_active ?? true, max_capacity || 50, reservation_duration || 120, opening_time || '08:00', closing_time || '22:00']
        );
        res.status(201).json({ success: true, message: 'Thêm chi nhánh thành công' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi thêm chi nhánh' });
    }
};

exports.updateBranch = async (req, res) => {
    try {
        const { id } = req.params;
        const { name, address, latitude, longitude, is_active, max_capacity, reservation_duration, opening_time, closing_time } = req.body;
        await db.query(
            'UPDATE branches SET name=?, address=?, latitude=?, longitude=?, is_active=?, max_capacity=?, reservation_duration=?, opening_time=?, closing_time=? WHERE id=?',
            [name, address, latitude, longitude, is_active, max_capacity || 50, reservation_duration || 120, opening_time || '08:00', closing_time || '22:00', id]
        );
        res.status(200).json({ success: true, message: 'Cập nhật thành công' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi cập nhật' });
    }
};

exports.deleteBranch = async (req, res) => {
    try {
        const { id } = req.params;
        // Chặn xóa nếu chi nhánh đang có đơn hàng (Chỉ nên tắt is_active = false)
        const [orders] = await db.query('SELECT id FROM orders WHERE branch_id = ? LIMIT 1', [id]);
        if (orders.length > 0) {
            return res.status(400).json({ success: false, message: 'Chi nhánh đã có đơn hàng, không thể xóa. Vui lòng tắt trạng thái hoạt động thay vì xóa!' });
        }
        await db.query('DELETE FROM branches WHERE id=?', [id]);
        res.status(200).json({ success: true, message: 'Đã xóa chi nhánh' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Lỗi xóa chi nhánh' });
    }
};
exports.getBranchById = async (req, res) => {
    try {
        const branchId = req.params.id;
        const [branches] = await db.query('SELECT * FROM branches WHERE id = ?', [branchId]);
        
        if (branches.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy chi nhánh' });
        }
        
        res.status(200).json({ success: true, data: branches[0] });
    } catch (error) {
        console.error("Lỗi lấy thông tin chi nhánh:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi lấy chi nhánh' });
    }
};