const db = require('../config/db');

exports.getAllIngredients = async (req, res) => {
    try {
        const [ingredients] = await db.query('SELECT * FROM ingredients ORDER BY id DESC');
        res.status(200).json({ success: true, data: ingredients });
    } catch (error) {
        console.error("Lỗi lấy danh sách nguyên liệu:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getIngredientById = async (req, res) => {
    try {
        const { id } = req.params;
        const [ingredients] = await db.query('SELECT * FROM ingredients WHERE id = ?', [id]);
        if (ingredients.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy nguyên liệu' });
        res.status(200).json({ success: true, data: ingredients[0] });
    } catch (error) {
        console.error("Lỗi lấy chi tiết nguyên liệu:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.createIngredient = async (req, res) => {
    try {
        const { name, unit, description, type } = req.body;
        if (!name || !unit) return res.status(400).json({ success: false, message: 'Thiếu tên hoặc đơn vị tính' });

        const [result] = await db.query(
            'INSERT INTO ingredients (name, unit, description, type) VALUES (?, ?, ?, ?)',
            [name, unit, description || '', type || 'RAW']
        );
        res.status(201).json({ success: true, message: 'Thêm nguyên liệu thành công', id: result.insertId });
    } catch (error) {
        console.error("Lỗi thêm nguyên liệu:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.createBulkIngredients = async (req, res) => {
    try {
        const { ingredients } = req.body;
        if (!ingredients || !Array.isArray(ingredients) || ingredients.length === 0) {
            return res.status(400).json({ success: false, message: 'Danh sách nguyên liệu rỗng' });
        }
        const [existingIngredients] = await db.query('SELECT name FROM ingredients');
        
        const existingNames = existingIngredients.map(i => i.name.toLowerCase().trim());

        const newIngredients = ingredients.filter(i => 
            !existingNames.includes(i.name.toLowerCase().trim())
        );
        if (newIngredients.length === 0) {
            return res.status(400).json({ 
                success: false, 
                message: 'Tất cả nguyên liệu trong file đều đã tồn tại trong hệ thống! Không có dữ liệu mới được thêm.' 
            });
        }
        const values = newIngredients.map(i => [
            i.name, i.unit, i.description || '', i.type || 'RAW'
        ]);

        const [result] = await db.query(
            'INSERT INTO ingredients (name, unit, description, type) VALUES ?',
            [values]
        );
        res.status(201).json({ 
            success: true, 
            message: `Thêm thành công ${result.affectedRows} nguyên liệu mới. (Đã tự động bỏ qua ${ingredients.length - result.affectedRows} nguyên liệu bị trùng lặp)` 
        });

    } catch (error) {
        console.error("Lỗi thêm bulk nguyên liệu:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi thêm hàng loạt' });
    }
};

exports.updateIngredient = async (req, res) => {
    try {
        const { id } = req.params;
        const { name, unit, description, type } = req.body;
        const [result] = await db.query(
            'UPDATE ingredients SET name = ?, unit = ?, description = ?, type = ? WHERE id = ?',
            [name, unit, description, type || 'RAW', id]
        );
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy nguyên liệu' });
        res.status(200).json({ success: true, message: 'Cập nhật thành công' });
    } catch (error) {
        console.error("Lỗi cập nhật nguyên liệu:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.deleteIngredient = async (req, res) => {
    try {
        const { id } = req.params;
        const [recipes] = await db.query('SELECT food_id FROM recipes WHERE ingredient_id = ? LIMIT 1', [id]);
        if (recipes.length > 0) {
            return res.status(400).json({ success: false, message: 'Nguyên liệu đang được sử dụng trong Công thức món ăn, không thể xóa.'});
        }
        const [boms] = await db.query('SELECT id FROM ingredient_bom WHERE semi_finished_id = ? OR raw_ingredient_id = ? LIMIT 1', [id, id]);
        if (boms.length > 0) {
            return res.status(400).json({ success: false, message: 'Vật tư đang được dùng trong Định mức Nấu mẻ (BOM), không thể xóa.'});
        }
        const [stocks] = await db.query('SELECT branch_id FROM branch_inventory WHERE ingredient_id = ? AND stock_quantity > 0 LIMIT 1', [id]);
        if (stocks.length > 0) {
            return res.status(400).json({ success: false, message: 'Vật tư này đang còn tồn kho tại chi nhánh, không thể xóa.'});
        }
        const [result] = await db.query('DELETE FROM ingredients WHERE id = ?', [id]);
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy nguyên liệu' });
        
        res.status(200).json({ success: true, message: 'Xóa thành công' });
    } catch (error) {
        console.error("Lỗi xóa nguyên liệu:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.getConversions = async (req, res) => {
    try {
        const [conversions] = await db.query('SELECT * FROM ingredient_conversions');
        res.status(200).json({ success: true, data: conversions });
    } catch (error) {
        console.error("Lỗi lấy danh sách quy đổi tổng:", error);
        res.status(500).json({ success: false, message: 'Lỗi lấy danh sách quy đổi' });
    }
};

exports.getConversionsByIngredient = async (req, res) => {
    try {
        const { id } = req.params;
        const [conversions] = await db.query('SELECT * FROM ingredient_conversions WHERE ingredient_id = ?', [id]);
        res.status(200).json({ success: true, data: conversions });
    } catch (error) {
        console.error("Lỗi lấy quy đổi theo vật tư:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

exports.updateConversions = async (req, res) => {
    const connection = await db.getConnection();
    try {
        const { id } = req.params;
        const { conversions } = req.body;        
        await connection.beginTransaction();
        await connection.query('DELETE FROM ingredient_conversions WHERE ingredient_id = ?', [id]);        
        if (conversions && conversions.length > 0) {
            for (let conv of conversions) {
                await connection.query(
                    'INSERT INTO ingredient_conversions (ingredient_id, unit_name, conversion_rate) VALUES (?, ?, ?)',
                    [id, conv.unit_name, conv.conversion_rate]
                );
            }
        }        
        await connection.commit();
        res.status(200).json({ success: true, message: 'Cập nhật quy đổi thành công' });
    } catch (error) {
        await connection.rollback();
        console.error("Lỗi cập nhật quy đổi:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

exports.getIngredientBOM = async (req, res) => {
    try {
        const { id } = req.params; // ID của Bán thành phẩm
        const [boms] = await db.query(`
            SELECT b.id, b.raw_ingredient_id as ingredient_id, b.quantity_required, i.name, i.unit
            FROM ingredient_bom b
            JOIN ingredients i ON b.raw_ingredient_id = i.id
            WHERE b.semi_finished_id = ?
        `, [id]);
        res.status(200).json({ success: true, data: boms });
    } catch (error) {
        console.error("Lỗi lấy công thức BOM:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi lấy BOM' });
    }
};

exports.updateIngredientBOM = async (req, res) => {
    const connection = await db.getConnection();
    try {
        const { id } = req.params;
        const { boms } = req.body;

        await connection.beginTransaction();
        await connection.query('DELETE FROM ingredient_bom WHERE semi_finished_id = ?', [id]);
        if (boms && boms.length > 0) {
            for (let bom of boms) {
                await connection.query(
                    'INSERT INTO ingredient_bom (semi_finished_id, raw_ingredient_id, quantity_required) VALUES (?, ?, ?)',
                    [id, bom.ingredient_id, bom.quantity_required]
                );
            }
        }
        await connection.commit();
        res.status(200).json({ success: true, message: 'Cập nhật định mức Bán thành phẩm thành công!' });
    } catch (error) {
        await connection.rollback();
        console.error("Lỗi cập nhật BOM:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi cập nhật BOM' });
    } finally {
        connection.release();
    }
};