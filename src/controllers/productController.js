const db = require('../config/db');

exports.getAllProducts = async (req, res) => {
    try {
        const branch_id = req.query.branch_id;
        const isAdmin = req.query.admin === 'true'; 
        const activeCondition = isAdmin ? "" : "WHERE f.is_active_global = 1";
        let foodsQuery = `
            SELECT f.*, 
                   COALESCE(AVG(r.rating), 0) AS avg_rating,
                   COUNT(r.id) AS review_count
            FROM foods f
            LEFT JOIN reviews r ON f.id = r.food_id
            ${activeCondition} 
            GROUP BY f.id
            ORDER BY f.id DESC
        `;
        let foodsParams = [];
        if (branch_id) {
            foodsQuery = `
                SELECT f.*, COALESCE(bf.is_available, 0) as is_available_local,
                       COALESCE(AVG(r.rating), 0) AS avg_rating,
                       COUNT(r.id) AS review_count
                FROM foods f
                LEFT JOIN branch_foods bf ON f.id = bf.food_id AND bf.branch_id = ?
                LEFT JOIN reviews r ON f.id = r.food_id
                ${activeCondition}
                GROUP BY f.id, bf.is_available
                ORDER BY f.id DESC
            `;
            foodsParams = [branch_id];
        }
        const [foods] = await db.query(foodsQuery, foodsParams);
        const [allSizes] = await db.query('SELECT * FROM food_sizes');
        const [allFoodToppings] = await db.query(`
            SELECT ft.food_id, t.id as topping_id, t.name, t.price, t.min_quantity, t.max_quantity
            FROM food_toppings ft
            JOIN toppings t ON ft.topping_id = t.id
            WHERE t.is_active = 1
        `);
        const [allComboGroups] = await db.query('SELECT * FROM combo_groups');
        const [allComboItems] = await db.query(`
            SELECT cgi.*, f.name as food_name, f.base_price, f.image_url 
            FROM combo_group_items cgi
            JOIN foods f ON cgi.food_id = f.id
        `);
        const products = foods.map(food => {
            const sizesForFood = allSizes.filter(s => s.food_id === food.id);
            const toppingsForFood = allFoodToppings.filter(t => t.food_id === food.id);
            const comboGroupsForFood = allComboGroups
                .filter(g => g.combo_id === food.id)
                .map(g => {
                    const itemsForGroup = allComboItems.filter(i => i.combo_group_id === g.id);
                    return {
                        id: g.id,
                        name: g.name,
                        quantity_required: g.quantity_required,
                        items: itemsForGroup
                    };
                });
            const finalStatus = branch_id 
                ? (food.is_available_local === 1 ? 'Available' : 'Out_of_stock')
                : (food.is_active_global === 1 ? 'Available' : 'Out_of_stock');
            return { 
                ...food, 
                sizes: sizesForFood, 
                toppings: toppingsForFood,
                combo_groups: comboGroupsForFood, // Trả dữ liệu mượt mà về UI
                Status: finalStatus 
            };
        });        
        res.status(200).json(products);
    } catch (error) {
        console.error("Lỗi getAllProducts:", error);
        res.status(500).json({ success: false, message: "Lỗi máy chủ hệ thống" });
    }
};

exports.getProductById = async (req, res) => {
    try {
        const { id } = req.params;        
        const [foods] = await db.query(`SELECT * FROM foods WHERE id = ?`, [id]);
        if (foods.length === 0) return res.status(404).json({ success: false, message: 'Không tìm thấy món ăn' });
        const food = foods[0];
        
        const [base_recipe] = await db.query(`SELECT ingredient_id, quantity_required FROM food_recipes WHERE food_id = ?`, [id]);
        
        const [sizesDb] = await db.query(`SELECT id, name, price_add FROM food_sizes WHERE food_id = ?`, [id]);
        const sizes = [];
        for (const size of sizesDb) {
            const [sizeIngs] = await db.query(`SELECT ingredient_id, quantity_add FROM food_size_ingredients WHERE size_id = ?`, [size.id]);
            sizes.push({
                name: size.name, price_add: size.price_add, ingredients: sizeIngs
            });
        }        
        const [toppings] = await db.query(`SELECT topping_id FROM food_toppings WHERE food_id = ?`, [id]);
        const topping_ids = toppings.map(t => t.topping_id);
        const [groupsDb] = await db.query(`SELECT id, name, quantity_required FROM combo_groups WHERE combo_id = ?`, [id]);
        const combo_groups = [];
        for (const group of groupsDb) {
            const [itemsDb] = await db.query(`SELECT food_id, default_selected, extra_price FROM combo_group_items WHERE combo_group_id = ?`, [group.id]);
            combo_groups.push({ name: group.name, quantity_required: group.quantity_required, items: itemsDb });
        }
        res.status(200).json({
            success: true,
            data: { ...food, base_recipe, sizes, topping_ids, combo_groups }
        });
    } catch (error) {
        console.error("Lỗi getProductById:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

exports.createProduct = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { Name, Description, Price, Category_id, Image_url, is_active, is_combo, cooking_time, base_recipe, sizes, topping_ids, combo_groups, min_toppings, max_toppings } = req.body;       
        const [foodRes] = await conn.query(
            `INSERT INTO foods (name, description, base_price, category_id, image_url, is_active_global, is_combo, cooking_time, min_toppings, max_toppings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [Name, Description || '', Price || 0, Category_id, Image_url || '', is_active !== undefined ? is_active : 1, is_combo ? 1 : 0, cooking_time || 10, min_toppings || 0, max_toppings || 10]
        );
        const foodId = foodRes.insertId;
        if (is_combo) {
            if (Array.isArray(combo_groups) && combo_groups.length > 0) {
                for (const group of combo_groups) {
                    const [groupRes] = await conn.query(`INSERT INTO combo_groups (combo_id, name, quantity_required) VALUES (?, ?, ?)`, [foodId, group.name, group.quantity_required || 1]);
                    const groupId = groupRes.insertId;
                    if (Array.isArray(group.items) && group.items.length > 0) {
                        for (const item of group.items) {
                            await conn.query(`INSERT INTO combo_group_items (combo_group_id, food_id, default_selected, extra_price) VALUES (?, ?, ?, ?)`, [groupId, item.food_id, item.default_selected ? 1 : 0, item.extra_price || 0]);
                        }
                    }
                }
            }
        } else {
            if (Array.isArray(base_recipe) && base_recipe.length > 0) {
                for (const item of base_recipe) {
                    await conn.query(`INSERT INTO food_recipes (food_id, ingredient_id, quantity_required) VALUES (?, ?, ?)`, [foodId, item.ingredient_id, item.quantity_required]);
                }
            }
            if (Array.isArray(sizes) && sizes.length > 0) {
                for (const size of sizes) {
                    const [sizeRes] = await conn.query(`INSERT INTO food_sizes (food_id, name, price_add) VALUES (?, ?, ?)`, [foodId, size.name, size.price_add || 0]);
                    const sizeId = sizeRes.insertId;
                    if (Array.isArray(size.ingredients) && size.ingredients.length > 0) {
                        for (const ing of size.ingredients) {
                            await conn.query(`INSERT INTO food_size_ingredients (size_id, ingredient_id, quantity_add) VALUES (?, ?, ?)`, [sizeId, ing.ingredient_id, ing.quantity_add]);
                        }
                    }
                }
            }
        }
        if (Array.isArray(topping_ids) && topping_ids.length > 0) {
            for (const toppingId of topping_ids) {
                await conn.query(`INSERT INTO food_toppings (food_id, topping_id) VALUES (?, ?)`, [foodId, toppingId]);
            }
        }
        await conn.commit();
        res.status(201).json({ success: true, message: 'Tạo thành công!', id: foodId });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi createProduct:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tạo món' });
    } finally {
        conn.release();
    }
};

exports.updateProduct = async (req, res) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const { id } = req.params;
        const { Name, Description, Price, Category_id, Image_url, is_active, is_combo, cooking_time, base_recipe, sizes, topping_ids, combo_groups, min_toppings, max_toppings } = req.body;        
        await conn.query(
            `UPDATE foods SET name=?, description=?, base_price=?, category_id=?, image_url=?, is_active_global=?, is_combo=?, cooking_time=?, min_toppings=?, max_toppings=? WHERE id=?`,
            [Name, Description, Price, Category_id, Image_url, is_active, is_combo ? 1 : 0, cooking_time || 10, min_toppings || 0, max_toppings || 10, id]
        );
        const [oldGroups] = await conn.query(`SELECT id FROM combo_groups WHERE combo_id = ?`, [id]);
        if (oldGroups.length > 0) {
            const oldGroupIds = oldGroups.map(g => g.id);
            await conn.query(`DELETE FROM combo_group_items WHERE combo_group_id IN (?)`, [oldGroupIds]);
            await conn.query(`DELETE FROM combo_groups WHERE combo_id = ?`, [id]);
        }
        await conn.query(`DELETE FROM food_recipes WHERE food_id = ?`, [id]);
        const [oldSizes] = await conn.query(`SELECT id FROM food_sizes WHERE food_id = ?`, [id]);
        if (oldSizes.length > 0) {
            const oldSizeIds = oldSizes.map(s => s.id);
            await conn.query(`DELETE FROM food_size_ingredients WHERE size_id IN (?)`, [oldSizeIds]);
            await conn.query(`DELETE FROM food_sizes WHERE food_id = ?`, [id]);
        }
        await conn.query(`DELETE FROM food_toppings WHERE food_id = ?`, [id]);
        if (is_combo) {
            if (Array.isArray(combo_groups) && combo_groups.length > 0) {
                for (const group of combo_groups) {
                    const [groupRes] = await conn.query(`INSERT INTO combo_groups (combo_id, name, quantity_required) VALUES (?, ?, ?)`, [id, group.name, group.quantity_required || 1]);
                    const groupId = groupRes.insertId;
                    if (Array.isArray(group.items) && group.items.length > 0) {
                        for (const item of group.items) {
                            await conn.query(`INSERT INTO combo_group_items (combo_group_id, food_id, default_selected, extra_price) VALUES (?, ?, ?, ?)`, [groupId, item.food_id, item.default_selected ? 1 : 0, item.extra_price || 0]);
                        }
                    }
                }
            }
        } else {
            if (Array.isArray(base_recipe) && base_recipe.length > 0) {
                for (const item of base_recipe) {
                    await conn.query(`INSERT INTO food_recipes (food_id, ingredient_id, quantity_required) VALUES (?, ?, ?)`, [id, item.ingredient_id, item.quantity_required]);
                }
            }
            if (Array.isArray(sizes) && sizes.length > 0) {
                for (const size of sizes) {
                    const [sizeRes] = await conn.query(`INSERT INTO food_sizes (food_id, name, price_add) VALUES (?, ?, ?)`, [id, size.name, size.price_add || 0]);
                    const sizeId = sizeRes.insertId;
                    if (Array.isArray(size.ingredients) && size.ingredients.length > 0) {
                        for (const ing of size.ingredients) {
                            await conn.query(`INSERT INTO food_size_ingredients (size_id, ingredient_id, quantity_add) VALUES (?, ?, ?)`, [sizeId, ing.ingredient_id, ing.quantity_add]);
                        }
                    }
                }
            }
        }
        if (Array.isArray(topping_ids) && topping_ids.length > 0) {
            for (const toppingId of topping_ids) {
                await conn.query(`INSERT INTO food_toppings (food_id, topping_id) VALUES (?, ?)`, [id, toppingId]);
            }
        }

        await conn.commit();
        res.status(200).json({ success: true, message: 'Cập nhật thành công!' });
    } catch (error) {
        await conn.rollback();
        console.error("Lỗi updateProduct:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi cập nhật' });
    } finally {
        conn.release();
    }
};

exports.deleteProduct = async (req, res) => {
    try {
        const { id } = req.params;
        await db.query('DELETE FROM foods WHERE id = ?', [id]);
        res.status(200).json({ success: true, message: "Xóa thành công!" });
    } catch (error) {
        res.status(500).json({ message: "Lỗi khi xóa", error });
    }
};

exports.updateBranchStatus = async (req, res) => {
    try {
        const foodId = req.params.id; 
        const { status, branch_id } = req.body;
        if (!branch_id) return res.status(400).json({ success: false, message: "Thiếu ID chi nhánh (branch_id)" });
        
        const [existing] = await db.query('SELECT * FROM branch_foods WHERE branch_id = ? AND food_id = ?', [branch_id, foodId]);
        if (existing.length > 0) {
            await db.query('UPDATE branch_foods SET is_available = ? WHERE branch_id = ? AND food_id = ?', [status, branch_id, foodId]);
        } else {
            await db.query('INSERT INTO branch_foods (branch_id, food_id, is_available) VALUES (?, ?, ?)', [branch_id, foodId, status]);
        }
        res.status(200).json({ success: true, message: "Cập nhật trạng thái món ăn tại chi nhánh thành công!" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Lỗi hệ thống", error });
    }
};

exports.toggleGlobalStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { is_active } = req.body;
        await db.query('UPDATE foods SET is_active_global = ? WHERE id = ?', [is_active ? 1 : 0, id]);
        res.status(200).json({ success: true, message: 'Cập nhật trạng thái thành công!' });
    } catch (error) {
        console.error("Lỗi toggleGlobalStatus:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// exports.getProductReviews = async (req, res) => {
//     try{
//         const { id }= req.params;
//         const [ reviews ] = await db.query(`
//             SELECT r.comment, r.rating, r.created_at, u.full_name, f.name
//             FROM reviews r JOIN users u ON r.user_id = u.id
//             JOIN foods f ON r.food_id = f.id
//             WHERE r.food_id = ?
//             ORDER BY r.created_at DESC
//         `, [id]);
//         res.status(200).json({ success: true, reviews });
//     }catch(error){
//         console.error("Lỗi lấy bình luận sản phẩm:", error);
//         res.status(500).json({ success: false, message: 'Lỗi server' });
//     }
// }