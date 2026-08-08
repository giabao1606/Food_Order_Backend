const db = require('../config/db');

// HÀM TRỢ THỦ: GOM NHÓM VÀ TÍNH TỔNG NHU CẦU NGUYÊN LIỆU CHO ĐƠN HÀNG
const getIngredientNeedsForItems = async (connection, items) => {
    const ingredientNeeds = {};

    for (const item of items) {
        // Hỗ trợ tự động đọc song song cả bảng food_recipes (mới) và recipes (cũ)
        let recipes = [];
        try {
            const [res] = await connection.query(`SELECT ingredient_id, quantity_required FROM food_recipes WHERE food_id = ?`, [item.food_id]);
            if (res.length > 0) recipes = res;
            else {
                const [resOld] = await connection.query(`SELECT ingredient_id, quantity_required FROM recipes WHERE food_id = ?`, [item.food_id]);
                recipes = resOld;
            }
        } catch(e) {
            const [resOld] = await connection.query(`SELECT ingredient_id, quantity_required FROM recipes WHERE food_id = ?`, [item.food_id]);
            recipes = resOld;
        }

        for (const recipe of recipes) {
            const ingId = recipe.ingredient_id;
            const totalNeeded = Number(recipe.quantity_required) * Number(item.quantity);
            ingredientNeeds[ingId] = (ingredientNeeds[ingId] || 0) + totalNeeded;
        }

        // TÍNH NGUYÊN LIỆU CHO CÁC TÙY CHỌN (OPTIONS / COMBO / TOPPING)
        let parsedToppings = [];
        try {
            const parsed = typeof item.topping_notes === 'string' ? JSON.parse(item.topping_notes) : item.topping_notes;
            if (parsed && parsed.options) parsedToppings = parsed.options; 
        } catch(e) {}

        if (Array.isArray(parsedToppings)) {
            for (const top of parsedToppings) {
                if (!top.id) continue;
                const optIdStr = String(top.id);
                const topQty = Number(top.quantity) || 1;
                const multiplier = topQty * Number(item.quantity);

                if (optIdStr.startsWith('size_') && optIdStr !== 'size_standard') {
                    const sizeId = optIdStr.replace('size_', '');
                    try {
                        const [sizeIngs] = await connection.query(`SELECT ingredient_id, quantity_add as quantity_required FROM food_size_ingredients WHERE size_id = ?`, [sizeId]);
                        for (const ing of sizeIngs) {
                            ingredientNeeds[ing.ingredient_id] = (ingredientNeeds[ing.ingredient_id] || 0) + (Number(ing.quantity_required) * multiplier);
                        }
                    } catch(e) {}
                } else if (optIdStr.startsWith('combo_item_')) {
                    const childId = optIdStr.replace('combo_item_', '');
                    try {
                        const [childRecipes] = await connection.query(`SELECT ingredient_id, quantity_required FROM food_recipes WHERE food_id = ?`, [childId]);
                        for (const recipe of childRecipes) {
                            ingredientNeeds[recipe.ingredient_id] = (ingredientNeeds[recipe.ingredient_id] || 0) + (Number(recipe.quantity_required) * multiplier);
                        }
                    } catch(e) {}
                } else if (optIdStr.startsWith('topping_')) {
                    const toppingId = optIdStr.replace('topping_', '');
                    try {
                        const [toppingIngs] = await connection.query(`SELECT ingredient_id, quantity_required FROM topping_ingredients WHERE topping_id = ?`, [toppingId]);
                        for (const ing of toppingIngs) {
                            ingredientNeeds[ing.ingredient_id] = (ingredientNeeds[ing.ingredient_id] || 0) + (Number(ing.quantity_required) * multiplier);
                        }
                    } catch(e) {}
                } else {
                    let topIngredients = top.ingredients || [];
                    if (topIngredients.length === 0) {
                        try {
                            const [optData] = await connection.query(`SELECT linked_ingredient_id, ingredient_quantity FROM options WHERE id = ?`, [top.id]);
                            if (optData.length > 0 && optData[0].linked_ingredient_id) {
                                topIngredients.push({ ingredient_id: optData[0].linked_ingredient_id, quantity_required: optData[0].ingredient_quantity });
                            }
                            const [newIngs] = await connection.query(`SELECT ingredient_id, quantity_required FROM option_ingredients WHERE option_id = ?`, [top.id]);
                            topIngredients = topIngredients.concat(newIngs);
                        } catch(e){}
                    }
                    for (const ing of topIngredients) {
                        const ingId = ing.ingredient_id || ing.linked_ingredient_id;
                        const ingQty = ing.quantity_required || ing.ingredient_quantity;
                        if (ingId && Number(ingQty) > 0) {
                            ingredientNeeds[ingId] = (ingredientNeeds[ingId] || 0) + (Number(ingQty) * multiplier);
                        }
                    }
                }
            }
        }
    }
    return ingredientNeeds;
};

// 1. KIỂM TRA KHẢ DỤNG TỒN KHO TRƯỚC KHI ĐẶT HÀNG (MINH BẠCH LỖI) — truyền conn để đọc trong transaction
const checkStockAvailability = async (connectionOrBranchId, branchIdOrItems, itemsOrUndefined) => {
    // Hỗ trợ cả 2 kiểu gọi:
    // Mới: checkStockAvailability(conn, branchId, items)
    // Cũ (fallback): checkStockAvailability(branchId, items)
    let connection, branchId, cartItems;
    if (typeof connectionOrBranchId === 'object' && connectionOrBranchId !== null && typeof connectionOrBranchId.query === 'function') {
        // Gọi dạng mới: truyền connection
        connection = connectionOrBranchId;
        branchId = branchIdOrItems;
        cartItems = itemsOrUndefined;
    } else {
        // Fallback: gọi dạng cũ
        connection = db;
        branchId = connectionOrBranchId;
        cartItems = branchIdOrItems;
    }

    const ingredientNeeds = await getIngredientNeedsForItems(connection, cartItems);

    for (const [ingredientId, requiredQty] of Object.entries(ingredientNeeds)) {
        const [inventory] = await connection.query(
            `SELECT i.name as ingredient_name, IFNULL(bi.stock_quantity, 0) as stock_quantity 
             FROM ingredients i 
             LEFT JOIN branch_inventory bi ON bi.ingredient_id = i.id AND bi.branch_id = ? 
             WHERE i.id = ?`,
            [branchId, ingredientId]
        );

        if (inventory.length === 0) {
            return { isAvailable: false, message: `Lỗi công thức: Nguyên liệu có ID ${ingredientId} đã bị xóa khỏi hệ thống.` };
        }

        const stock = Number(inventory[0].stock_quantity);
        if (stock < requiredQty) {
            return { 
                isAvailable: false, 
                message: `Hết hàng: Chi nhánh hiện tại chỉ còn [${stock}] đơn vị ${inventory[0].ingredient_name}, nhưng đơn hàng cần tới [${requiredQty}] đơn vị. Vui lòng kiểm tra lại sự chênh lệch đơn vị tính (Gram/Kg) hoặc chọn chi nhánh khác!` 
            };
        }
    }
    return { isAvailable: true };
};

// 2. TRỪ KHO TỰ ĐỘNG VÀ GỬI CẢNH BÁO
const deductInventoryForOrder = async (connection, branchId, orderItems) => {
    const { sendAlertEmail } = require('./emailService');
    const ingredientNeeds = await getIngredientNeedsForItems(connection, orderItems);
    for (const [ingredientId, requiredQty] of Object.entries(ingredientNeeds)) {
        await connection.query(
            `UPDATE branch_inventory SET stock_quantity = stock_quantity - ? WHERE branch_id = ? AND ingredient_id = ? AND stock_quantity >= ?`,
            [requiredQty, branchId, ingredientId, requiredQty]
        );
        await checkAndDisableOutOfStockFoods(connection, branchId, ingredientId);

        // Smart Alert: Kiểm tra kho dưới mức tối thiểu
        const [inventory] = await connection.query(
            `SELECT bi.stock_quantity, bi.min_stock_level, i.name as ingredient_name, b.name as branch_name 
             FROM branch_inventory bi 
             JOIN ingredients i ON bi.ingredient_id = i.id 
             JOIN branches b ON bi.branch_id = b.id 
             WHERE bi.branch_id = ? AND bi.ingredient_id = ?`,
            [branchId, ingredientId]
        );
        if (inventory.length > 0) {
            const stock = inventory[0].stock_quantity;
            const minStock = inventory[0].min_stock_level || 10; // Giả định 10 nếu chưa set
            if (stock < minStock) {
                const subject = `[CẢNH BÁO KHẨN CẤP] Kho Nguyên Liệu Xuống Dưới Mức Tối Thiểu - ${inventory[0].branch_name}`;
                const content = `
                    <h2>Cảnh báo Tồn kho sắp hết</h2>
                    <p>Chào Quản lý,</p>
                    <p>Hệ thống Smart Alerts phát hiện nguyên liệu <strong>${inventory[0].ingredient_name}</strong> tại chi nhánh <strong>${inventory[0].branch_name}</strong> đã rớt xuống dưới mức tối thiểu.</p>
                    <ul>
                        <li>Số lượng hiện tại: <strong style="color:red;">${stock}</strong></li>
                        <li>Ngưỡng tối thiểu (Min Stock): <strong>${minStock}</strong></li>
                    </ul>
                    <p>Vui lòng tiến hành nhập hàng gấp để tránh gián đoạn kinh doanh.</p>
                `;
                sendAlertEmail(subject, content);
            }
        }
    }
};

// 3. HOÀN KHO KHI HỦY ĐƠN
const restoreInventoryForOrder = async (connection, branchId, orderItems) => {
    const ingredientNeeds = await getIngredientNeedsForItems(connection, orderItems);
    for (const [ingredientId, restoreQty] of Object.entries(ingredientNeeds)) {
        await connection.query(
            `UPDATE branch_inventory SET stock_quantity = stock_quantity + ? WHERE branch_id = ? AND ingredient_id = ?`,
            [restoreQty, branchId, ingredientId]
        );
    }
};

// 4. TỰ ĐỘNG KHÓA MÓN KHI KHO BẰNG 0
const checkAndDisableOutOfStockFoods = async (connection, branchId, ingredientId) => {
    const [inventory] = await connection.query(`SELECT stock_quantity FROM branch_inventory WHERE branch_id = ? AND ingredient_id = ?`, [branchId, ingredientId]);
    if (inventory.length > 0 && inventory[0].stock_quantity <= 0) {
        // Tương thích cả 2 bảng công thức để khóa món an toàn
        let foodIds = [];
        try {
            const [affectedFoods] = await connection.query(`SELECT DISTINCT food_id FROM food_recipes WHERE ingredient_id = ?`, [ingredientId]);
            foodIds = affectedFoods.map(f => f.food_id);
        } catch(e) {
            const [affectedFoods] = await connection.query(`SELECT DISTINCT food_id FROM recipes WHERE ingredient_id = ?`, [ingredientId]);
            foodIds = affectedFoods.map(f => f.food_id);
        }
        
        if (foodIds.length > 0) {
            for (const fId of foodIds) {
                await connection.query(
                    `INSERT INTO branch_foods (branch_id, food_id, is_available) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE is_available = 0`,
                    [branchId, fId]
                );
            }
        }
    }
};

// 5. TỰ ĐỘNG MỞ KHÓA MÓN KHI CÓ KHO TRỞ LẠI
const checkAndEnableInStockFoods = async (connection, branchId, ingredientId) => {
    let foodIds = [];
    try {
        const [affectedFoods] = await connection.query(`SELECT DISTINCT food_id FROM food_recipes WHERE ingredient_id = ?`, [ingredientId]);
        foodIds = affectedFoods.map(f => f.food_id);
    } catch(e) {
        return;
    }

    if (foodIds.length > 0) {
        for (const fId of foodIds) {
            // Check if ANY required ingredient for this food is still out of stock
            const [missingIngredients] = await connection.query(`
                SELECT fr.ingredient_id 
                FROM food_recipes fr
                LEFT JOIN branch_inventory bi ON fr.ingredient_id = bi.ingredient_id AND bi.branch_id = ?
                WHERE fr.food_id = ? AND (bi.stock_quantity IS NULL OR bi.stock_quantity <= 0)
            `, [branchId, fId]);
            
            // If ALL ingredients are in stock
            if (missingIngredients.length === 0) {
                await connection.query(
                    `INSERT INTO branch_foods (branch_id, food_id, is_available) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE is_available = 1`,
                    [branchId, fId]
                );
            }
        }
    }
};

module.exports = { checkStockAvailability, deductInventoryForOrder, restoreInventoryForOrder, checkAndDisableOutOfStockFoods, checkAndEnableInStockFoods };