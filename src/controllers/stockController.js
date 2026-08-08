const db = require('../config/db');
const { checkAndDisableOutOfStockFoods, checkAndEnableInStockFoods } = require('../services/inventoryHelper');

// Lấy tồn kho của một chi nhánh (CHUẨN HÓA LẠI THEO DB)
exports.getInventory = async (req, res) => {
    try {
        const branchId = req.user.branch_id || req.params.branch_id;
        
        const [inventory] = await db.query(`
            SELECT bi.ingredient_id, bi.stock_quantity, bi.min_stock_level, bi.last_updated,
                   i.name, i.unit, i.type 
            FROM branch_inventory bi
            JOIN ingredients i ON bi.ingredient_id = i.id
            WHERE bi.branch_id = ?
        `, [branchId]);
        
        // Tính toán trạng thái tồn kho
        const formattedInventory = inventory.map(item => {
            let status = 'IN_STOCK'; 
            const currentStock = Number(item.stock_quantity);
            const minStock = Number(item.min_stock_level || 0); 

            if (currentStock <= 0) {
                status = 'OUT_OF_STOCK'; // Đỏ
            } else if (currentStock <= minStock) {
                status = 'LOW_STOCK';    // Vàng
            }

            return { 
                ...item, 
                status: status,
                final_min_stock: minStock 
            };
        });

        res.status(200).json({ success: true, data: formattedInventory });
    } catch (error) {
        console.error("Lỗi lấy tồn kho:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi lấy tồn kho' });
    }
};

// Tạo phiếu xuất/nhập/hủy kho (Transaction)
exports.createTransaction = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const { branch_id, transaction_type, total_amount, note, details } = req.body;
        const user_id = req.user.id;

        if (!['IMPORT', 'EXPORT', 'DAMAGE', 'RETURN', 'MANUFACTURE'].includes(transaction_type)) {
    return res.status(400).json({ success: false, message: 'Loại giao dịch không hợp lệ' });
}

        // Tự động tính total_amount từ details nếu không truyền (chỉ áp dụng IMPORT)
        let finalTotalAmount = total_amount || 0;
        if (!total_amount && details && details.length > 0 && transaction_type === 'IMPORT') {
            finalTotalAmount = details.reduce((sum, item) => {
                return sum + (Number(item.quantity || 0) * Number(item.unit_price || 0));
            }, 0);
        }

        // 1. Tạo bản ghi giao dịch gốc
        const [transResult] = await connection.query(
            'INSERT INTO stock_transactions (branch_id, user_id, transaction_type, total_amount, note) VALUES (?, ?, ?, ?, ?)',
            [branch_id, user_id, transaction_type, finalTotalAmount, note || '']
        );
        const transactionId = transResult.insertId;

        // 2. Xử lý từng vật tư trong phiếu
        if (details && details.length > 0) {
            for (let item of details) {
                const { ingredient_id, quantity, unit_price } = item;
                if (!ingredient_id || quantity <= 0) continue;

                // Lưu vào chi tiết phiếu
                await connection.query(
                    'INSERT INTO stock_transaction_details (transaction_id, ingredient_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
                    [transactionId, ingredient_id, quantity, unit_price || 0]
                );

                // Cộng/Trừ tồn kho chính
                const [existingInv] = await connection.query(
                    'SELECT stock_quantity FROM branch_inventory WHERE branch_id = ? AND ingredient_id = ? FOR UPDATE',
                    [branch_id, ingredient_id]
                );

                let qtyChange = (['IMPORT', 'RETURN', 'MANUFACTURE'].includes(transaction_type)) ? Number(quantity) : -Number(quantity);

                if (existingInv.length > 0) {
                    await connection.query('UPDATE branch_inventory SET stock_quantity = stock_quantity + ? WHERE branch_id = ? AND ingredient_id = ?', [qtyChange, branch_id, ingredient_id]);
                } else {
                    await connection.query('INSERT INTO branch_inventory (branch_id, ingredient_id, stock_quantity, min_stock_level) VALUES (?, ?, ?, 0)', [branch_id, ingredient_id, qtyChange]);
                }

                // =========================================================================
                // TÍNH NĂNG ĐỘC QUYỀN: BACKFLUSH (TỰ ĐỘNG TRỪ KHO NGUYÊN LIỆU THÔ KHI NẤU MẺ)
                // =========================================================================
                if (transaction_type === 'IMPORT' || transaction_type === 'MANUFACTURE') {
                    const [boms] = await connection.query('SELECT raw_ingredient_id, quantity_required FROM ingredient_bom WHERE semi_finished_id = ?', [ingredient_id]);
                    
                    if (boms.length > 0) {
                        for (let bom of boms) {
                            // Tính toán lượng hao hụt: Số lượng nhập * Định mức 1 đơn vị
                            const rawDeductionQty = Number(quantity) * Number(bom.quantity_required);

                            const [rawInv] = await connection.query('SELECT stock_quantity FROM branch_inventory WHERE branch_id = ? AND ingredient_id = ? FOR UPDATE', [branch_id, bom.raw_ingredient_id]);

                            if (rawInv.length > 0) {
                                // Trừ thẳng vào nguyên liệu thô
                                await connection.query('UPDATE branch_inventory SET stock_quantity = stock_quantity - ? WHERE branch_id = ? AND ingredient_id = ?', [rawDeductionQty, branch_id, bom.raw_ingredient_id]);
                            } else {
                                // Kho rỗng nhưng bếp vẫn khai báo nấu thành công -> Trừ âm kho để Cảnh báo Quản lý
                                await connection.query('INSERT INTO branch_inventory (branch_id, ingredient_id, stock_quantity, min_stock_level) VALUES (?, ?, ?, 0)', [branch_id, bom.raw_ingredient_id, -rawDeductionQty]);
                            }

                            // Nếu nguyên liệu thô bị tụt về 0, kích hoạt tự động khóa các món liên quan trên Menu
                            await checkAndDisableOutOfStockFoods(connection, branch_id, bom.raw_ingredient_id);
                        }
                    }
                }
                // =========================================================================

                if (qtyChange < 0) {
                    await checkAndDisableOutOfStockFoods(connection, branch_id, ingredient_id);
                } else if (qtyChange > 0) {
                    await checkAndEnableInStockFoods(connection, branch_id, ingredient_id);
                }
            }
        }

        await connection.commit();
        res.status(201).json({ success: true, message: 'Tạo phiếu giao dịch thành công' });
    } catch (error) {
        await connection.rollback();
        console.error("Lỗi tạo giao dịch kho:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

// Lấy danh sách phiếu giao dịch (Lịch sử)
exports.getTransactions = async (req, res) => {
    try {
        const branchId = req.user.branch_id || req.params.branch_id;
        const [transactions] = await db.query(`
            SELECT st.*, u.email as user_email
            FROM stock_transactions st
            LEFT JOIN users u ON st.user_id = u.id
            WHERE st.branch_id = ?
            ORDER BY st.created_at DESC
        `, [branchId]);
        
        res.status(200).json({ success: true, data: transactions });
    } catch (error) {
        console.error("Lỗi lấy lịch sử giao dịch:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// Lấy chi tiết 1 phiếu giao dịch
exports.getTransactionDetails = async (req, res) => {
    try {
        const { transaction_id } = req.params;
        const [details] = await db.query(`
            SELECT std.*, i.name as ingredient_name, i.unit
            FROM stock_transaction_details std
            JOIN ingredients i ON std.ingredient_id = i.id
            WHERE std.transaction_id = ?
        `, [transaction_id]);
        
        res.status(200).json({ success: true, data: details });
    } catch (error) {
        console.error("Lỗi lấy chi tiết giao dịch:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.updateMinStock = async (req, res) => {
    try {
        const { branch_id, ingredient_id, min_stock_level } = req.body;

        if (!branch_id || !ingredient_id || min_stock_level === undefined) {
            return res.status(400).json({ success: false, message: 'Thiếu thông tin bắt buộc' });
        }

        const [result] = await db.query(
            'UPDATE branch_inventory SET min_stock_level = ? WHERE branch_id = ? AND ingredient_id = ?',
            [min_stock_level, branch_id, ingredient_id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Nguyên liệu này chưa từng được nhập vào kho chi nhánh!' });
        }

        res.status(200).json({ success: true, message: 'Cập nhật định mức cảnh báo thành công!' });
    } catch (error) {
        console.error("Lỗi updateMinStock:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi cập nhật định mức' });
    }
};

// Thống kê tiền nhập kho (cho Dashboard Manager)
exports.getImportStats = async (req, res) => {
    try {
        const role = req.user.role;
        const branchId = req.user.branch_id;
        const { filter = 'today', branch_id: queryBranchId } = req.query;

        const targetBranchId = role === 'ADMIN' ? (queryBranchId || null) : branchId;
        if (role !== 'ADMIN' && !targetBranchId) {
            return res.status(403).json({ success: false, message: 'Tài khoản chưa được gán chi nhánh.' });
        }

        let dateFilter = '';
        if (filter === 'today') dateFilter = 'AND DATE(st.created_at) = CURDATE()';
        else if (filter === 'week') dateFilter = 'AND st.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)';
        else if (filter === 'month') dateFilter = 'AND MONTH(st.created_at) = MONTH(NOW()) AND YEAR(st.created_at) = YEAR(NOW())';

        const branchFilter = targetBranchId ? 'AND st.branch_id = ?' : '';
        const params = targetBranchId ? [targetBranchId] : [];

        const [result] = await db.query(
            `SELECT 
                COALESCE(SUM(CASE WHEN transaction_type = 'IMPORT' THEN total_amount ELSE 0 END), 0) AS total_import_cost,
                COUNT(CASE WHEN transaction_type = 'IMPORT' THEN 1 END) AS import_count,
                COALESCE(SUM(CASE WHEN transaction_type IN ('EXPORT','DAMAGE') THEN total_amount ELSE 0 END), 0) AS total_export_cost,
                COUNT(CASE WHEN transaction_type IN ('EXPORT','DAMAGE') THEN 1 END) AS export_count
             FROM stock_transactions st
             WHERE 1=1 ${branchFilter} ${dateFilter}`,
            params
        );

        res.status(200).json({ success: true, data: result[0] });
    } catch (error) {
        console.error("Lỗi getImportStats:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi lấy thống kê kho' });
    }
};