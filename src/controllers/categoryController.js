const db = require('../config/db');

exports.getAllCategories = async (req, res) => {
    try {
        const [categories] = await db.query('SELECT * FROM categories ORDER BY id DESC');
        res.status(200).json(categories);
    } catch (error) {
        res.status(500).json({ message: "Lỗi server" });
    }
};

exports.getActiveCategories = async (req, res) => {
    try {
        const [categories] = await db.query('SELECT * FROM categories WHERE status = 1 ORDER BY id DESC');
        res.status(200).json(categories);
    } catch (error) {
        res.status(500).json({ message: "Lỗi server" });
    }
};


exports.createCategory = async (req, res) => {
    try {
        const { name, status } = req.body;
        const [result] = await db.query('INSERT INTO categories (name, status) VALUES (?, ?)', [name, status]);
        res.status(201).json({ id: result.insertId, name, status, message: "Danh mục đã được tạo" });
    } catch (error) {
        res.status(400).json({ message: "Lỗi thêm danh mục" });
    }
};

exports.updateCategory = async (req, res) => {
    try {
        const { name, status } = req.body;
        await db.query('UPDATE categories SET name = ?, status = ? WHERE id = ?', [name, status, req.params.id]);
        res.status(200).json({ success: true, message: "Danh mục đã được cập nhật", name, status });
    } catch (error) {
        res.status(500).json({ message: "Lỗi cập nhật" });
    }
};

exports.deleteCategory = async (req, res) => {
    try {
        const categoryId = req.params.id;
        const [food] = await db.query('SELECT id FROM foods WHERE category_id = ? LIMIT 1', [categoryId]);
        if (food.length > 0) {
            return res.status(400).json({ success: false, message: "Không thể xóa danh mục này vì có món ăn liên quan." });
        }
        await db.query('DELETE FROM categories WHERE id = ?', [categoryId]);
        res.status(200).json({ success: true, message: "Danh mục đã được xóa" });
    } catch (error) {
        res.status(500).json({ message: "Lỗi xóa" });
    }
};

exports.getCategoryById = async (req, res) => {
    try {
        const [categories] = await db.query('SELECT * FROM categories WHERE id = ?', [req.params.id]);
        res.status(200).json(categories[0] || { message: "Danh mục không tồn tại" });
    } catch (error) {
        res.status(500).json({ message: "Lỗi server" });
    }
};