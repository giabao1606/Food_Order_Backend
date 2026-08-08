const db = require('../config/db');

// Lấy công thức của một món
exports.getFoodRecipe = async (req, res) => {
    try {
        const { foodId } = req.params;
        const [recipes] = await db.query(
            `SELECT r.*, i.name as ingredient_name, i.unit 
             FROM recipes r
             JOIN ingredients i ON r.ingredient_id = i.id
             WHERE r.food_id = ?`,
            [foodId]
        );
        res.status(200).json({ success: true, data: recipes });
    } catch (error) {
        console.error('[Get Recipe Error]:', error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// Thêm 1 định lượng nguyên liệu mới
exports.addRecipe = async (req, res) => {
    const { food_id, ingredient_id, quantity_required } = req.body; 

    try {
        // Kiểm tra xem nguyên liệu này đã có trong món chưa bằng khóa kép
        const [existing] = await db.query(
            'SELECT * FROM recipes WHERE food_id = ? AND ingredient_id = ?', 
            [food_id, ingredient_id]
        );

        if (existing.length > 0) {
            // Nếu có rồi thì Update
            await db.query(
                `UPDATE recipes SET quantity_required = ? WHERE food_id = ? AND ingredient_id = ?`,
                [quantity_required, food_id, ingredient_id]
            );
        } else {
            // Chưa có thì Insert
            await db.query(
                `INSERT INTO recipes (food_id, ingredient_id, quantity_required) VALUES (?, ?, ?)`,
                [food_id, ingredient_id, quantity_required]
            );
        }
        
        res.status(200).json({ success: true, message: 'Lưu định lượng thành công.' });
    } catch (error) {
        console.error('[Add Recipe Error]:', error);
        res.status(500).json({ success: false, message: 'Lỗi khi lưu định lượng.' });
    } 
};

// Xóa 1 định lượng khỏi món ăn (Dùng khóa kép)
exports.deleteRecipe = async (req, res) => {
    const { food_id, ingredient_id } = req.params; 

    try {
        await db.query(`DELETE FROM recipes WHERE food_id = ? AND ingredient_id = ?`, [food_id, ingredient_id]);
        res.status(200).json({ success: true, message: 'Xóa nguyên liệu khỏi món thành công.' });
    } catch (error) {
        console.error('[Delete Recipe Error]:', error);
        res.status(500).json({ success: false, message: 'Lỗi khi xóa định lượng.' });
    }
};