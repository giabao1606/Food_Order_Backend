const db = require('../config/db');

// 1. Lấy danh sách tất cả Topping (Dùng cho cả dropdown ở trang Thêm Món và trang Quản lý Topping)
exports.getAllToppings = async (req, res) => {
    try {
        const [toppings] = await db.query('SELECT * FROM toppings ORDER BY id DESC');
        res.status(200).json({ success: true, data: toppings });
    } catch (error) {
        console.error("Lỗi getAllToppings:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tải danh sách Topping' });
    }
};

// 2. Lấy chi tiết 1 Topping kèm nguyên liệu (Dùng khi bấm nút Sửa Topping)
exports.getToppingById = async (req, res) => {
    try {
        const { id } = req.params;
        const [toppings] = await db.query('SELECT * FROM toppings WHERE id = ?', [id]);
        
        if (toppings.length === 0) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy Topping này' });
        }

        const [ingredients] = await db.query('SELECT ingredient_id, quantity_required FROM topping_ingredients WHERE topping_id = ?', [id]);

        res.status(200).json({ 
            success: true, 
            data: { ...toppings[0], ingredients } 
        });
    } catch (error) {
        console.error("Lỗi getToppingById:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

// 3. Thêm mới Topping (Sử dụng Transaction để đảm bảo tính toàn vẹn dữ liệu)
exports.createTopping = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { name, price, is_active, ingredients, min_quantity, max_quantity } = req.body;

        // Lưu thông tin cơ bản của Topping
        const [topRes] = await conn.query(
            'INSERT INTO toppings (name, price, is_active, min_quantity, max_quantity) VALUES (?, ?, ?, ?, ?)', 
            [name, price || 0, is_active !== undefined ? is_active : 1, min_quantity || 0, max_quantity || 5]
        );
        const toppingId = topRes.insertId;

        // Lưu định lượng nguyên liệu cấu thành nên Topping đó (VD: Trân châu tốn 50gr)
        if (Array.isArray(ingredients) && ingredients.length > 0) {
            for (const ing of ingredients) {
                await conn.query(
                    'INSERT INTO topping_ingredients (topping_id, ingredient_id, quantity_required) VALUES (?, ?, ?)', 
                    [toppingId, ing.ingredient_id, ing.quantity_required]
                );
            }
        }

        await conn.commit();
        res.status(201).json({ success: true, message: 'Tạo Topping thành công!', id: toppingId });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi createTopping:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tạo Topping' });
    } finally {
        conn.release();
    }
};

// 4. Cập nhật Topping
exports.updateTopping = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        const { name, price, is_active, ingredients, min_quantity, max_quantity } = req.body;

        // Cập nhật thông tin cơ bản
        await conn.query(
            'UPDATE toppings SET name = ?, price = ?, is_active = ?, min_quantity = ?, max_quantity = ? WHERE id = ?', 
            [name, price, is_active, min_quantity || 0, max_quantity || 5, id]
        );

        // Xóa nguyên liệu cũ đi và thêm nguyên liệu mới vào
        await conn.query('DELETE FROM topping_ingredients WHERE topping_id = ?', [id]);
        if (Array.isArray(ingredients) && ingredients.length > 0) {
            for (const ing of ingredients) {
                await conn.query(
                    'INSERT INTO topping_ingredients (topping_id, ingredient_id, quantity_required) VALUES (?, ?, ?)', 
                    [id, ing.ingredient_id, ing.quantity_required]
                );
            }
        }

        await conn.commit();
        res.status(200).json({ success: true, message: 'Cập nhật Topping thành công!' });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi updateTopping:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi cập nhật Topping' });
    } finally {
        conn.release();
    }
};

// 5. Xóa Topping
exports.deleteTopping = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;

        // Xóa sạch mọi dữ liệu liên quan để tránh rác Database
        await conn.query('DELETE FROM topping_ingredients WHERE topping_id = ?', [id]);
        await conn.query('DELETE FROM food_toppings WHERE topping_id = ?', [id]); // Gỡ Topping này khỏi tất cả các món ăn đang gán
        await conn.query('DELETE FROM toppings WHERE id = ?', [id]);

        await conn.commit();
        res.status(200).json({ success: true, message: 'Xóa Topping thành công!' });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi deleteTopping:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi xóa Topping' });
    } finally {
        conn.release();
    }
};