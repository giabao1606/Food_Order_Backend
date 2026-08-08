const db = require('../config/db');

exports.getAllCategories = async (req, res) => {
    try {
        const [categories] = await db.query('SELECT * FROM categories ORDER BY id DESC');
        res.status(200).json(categories);
    } catch (error) {
        res.status(500).json({ message: "Lỗi server" });
    }
};

exports.createCategory = async (req, res) => {
    try {
        const { name, status } = req.body;
        const [result] = await db.query('INSERT INTO categories (name, status) VALUES (?, ?)', [name, status]);
        res.status(201).json({ id: result.insertId, name, status });
    } catch (error) {
        res.status(400).json({ message: "Lỗi thêm danh mục" });
    }
};

exports.updateCategory = async (req, res) => {
    try {
        const { name, status } = req.body;
        await db.query('UPDATE categories SET name = ?, status = ? WHERE id = ?', [name, status, req.params.id]);
        res.status(200).json({ success: true, name, status });
    } catch (error) {
        res.status(500).json({ message: "Lỗi cập nhật" });
    }
};

exports.deleteCategory = async (req, res) => {
    try {
        await db.query('DELETE FROM categories WHERE id = ?', [req.params.id]);
        res.status(200).json({ success: true });
    } catch (error) {
        res.status(500).json({ message: "Lỗi xóa" });
    }
};

exports.getCategoryById = async (req, res) => {
    try {
        const [categories] = await db.query('SELECT * FROM categories WHERE id = ?', [req.params.id]);
        res.status(200).json(categories[0] || {});
    } catch (error) {
        res.status(500).json({ message: "Lỗi server" });
    }
};