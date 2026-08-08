const db = require('../config/db');

const addToCart = async (req, res) => {
    try {
        const id_user = req.user.id;
        const { food_id, quantity, note, options, cartItemHash, branch_id, forceClear } = req.body; 
        
        const [carts] = await db.query('SELECT id, branch_id FROM carts WHERE user_id = ?', [id_user]);
        let id_cart;
        
        if (carts.length > 0) {
            const currentCart = carts[0];            
            if (currentCart.branch_id === null) {
                if (branch_id) {
                    await db.query('UPDATE carts SET branch_id = ? WHERE id = ?', [branch_id, currentCart.id]);
                }
                id_cart = currentCart.id;
            }
            else if (branch_id && Number(currentCart.branch_id) !== Number(branch_id)) {
                if (!forceClear) {
                    return res.status(400).json({ 
                        success: false, 
                        branch_changed: true, 
                        message: 'Vị trí của bạn đã thay đổi sang khu vực phục vụ của chi nhánh khác. Thực đơn và giỏ hàng hiện tại sẽ được làm mới để đảm bảo chất lượng phục vụ' 
                    });
                } else {
                    await db.query('DELETE FROM cart_items WHERE cart_id = ?', [currentCart.id]);
                    await db.query('UPDATE carts SET branch_id = ? WHERE id = ?', [branch_id, currentCart.id]);
                    id_cart = currentCart.id;
                }
            } 
            else {
                id_cart = currentCart.id;
            }
        } else {
            const [result] = await db.query('INSERT INTO carts (user_id, branch_id) VALUES (?, ?)', [id_user, branch_id || null]);
            id_cart = result.insertId;
        }

        // 2. Gom nhóm Topping
        const toppingData = {
            options: options || [],
            note: note || '',
            cartItemHash: cartItemHash || `${food_id}-default`
        };
        const toppingNotesStr = JSON.stringify(toppingData);
        const [existingItems] = await db.query(
            'SELECT id, quantity, topping_notes FROM cart_items WHERE cart_id = ? AND food_id = ?',
            [id_cart, food_id]
        );

        let matchedItem = null;
        for (let item of existingItems) {
            try {
                let parsed = typeof item.topping_notes === 'string' ? JSON.parse(item.topping_notes) : item.topping_notes;
                if (parsed && parsed.cartItemHash === toppingData.cartItemHash) {
                    matchedItem = item;
                    break;
                }
            } catch (e) { }
        }

        if (matchedItem) {
            const newQuantity = matchedItem.quantity + quantity;
            await db.query('UPDATE cart_items SET quantity = ? WHERE id = ?', [newQuantity, matchedItem.id]);
        } else {
            await db.query(
                'INSERT INTO cart_items (cart_id, food_id, quantity, topping_notes) VALUES (?, ?, ?, ?)',
                [id_cart, food_id, quantity, toppingNotesStr]
            );
        }

        res.status(200).json({ success: true, message: 'Thêm vào giỏ hàng thành công' });
    } catch (error) {
        console.error("Lỗi khi thêm vào giỏ hàng:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi thêm món' });
    }
};

const getCartItems = async (req, res) => {
    try {
        const id_user = req.user.id;

        const [cart] = await db.query('SELECT id, branch_id FROM carts WHERE user_id = ?', [id_user]);
        if (cart.length === 0) return res.status(200).json({ branch_id: null, items: [] });

        const id_cart = cart[0].id;
        const db_branch_id = cart[0].branch_id;

        const [cartItems] = await db.query(`
            SELECT ci.id as cart_item_id, ci.food_id, ci.quantity, ci.topping_notes, 
                   f.name, f.image_url, f.base_price
            FROM cart_items ci
            JOIN foods f ON ci.food_id = f.id
            WHERE ci.cart_id = ?
        `, [id_cart]);

        const formattedCart = cartItems.map(item => {
            let parsedNotes = { options: [], note: '', cartItemHash: '' };
            if (item.topping_notes) {
                try {
                    let rawParsed = typeof item.topping_notes === 'string' ? JSON.parse(item.topping_notes) : item.topping_notes;
                    if (Array.isArray(rawParsed)) {
                        parsedNotes = { options: rawParsed, note: '', cartItemHash: '' };
                    } else if (rawParsed && typeof rawParsed === 'object') {
                        parsedNotes = rawParsed;
                    }
                } catch (e) { }
            }

            let optionsTotalPrice = 0;
            let toppings = [];
            if (parsedNotes && Array.isArray(parsedNotes.options)) {
                parsedNotes.options.forEach(opt => {
                    optionsTotalPrice += Number(opt.Price || opt.price || 0) * Number(opt.quantity || 1);
                    toppings.push(opt.Name || opt.name); 
                });
            }

            const totalPrice = (Number(item.base_price) + optionsTotalPrice) * Number(item.quantity);

            return {
                id: item.cart_item_id,
                food_id: item.food_id,
                name: item.name,
                img: item.image_url,
                quantity: Number(item.quantity),
                toppings: toppings,
                totalPrice: totalPrice,
                base_price: Number(item.base_price || item.Base_price || 0),
                options: parsedNotes.options || [],
                note: parsedNotes.note || '',
                topping_notes: parsedNotes 
            };
        });

        res.status(200).json({ branch_id: db_branch_id, items: formattedCart });
    } catch (error) {
        console.error("Lỗi lấy giỏ hàng: ", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

const updateCartItemQuantity = async (req, res) => {
    try {
        const { id_cart_item } = req.params;
        const { quantity } = req.body;
        if (quantity <= 0) return res.status(400).json({ success: false, message: 'Số lượng > 0' });
        await db.query('UPDATE cart_items SET quantity = ? WHERE id = ?', [quantity, id_cart_item]);
        res.status(200).json({ success: true, message: 'Cập nhật thành công' });
    } catch (error) { 
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' }); 
    }
};

const removeCartItem = async (req, res) => {
    try {
        const { id_cart_item } = req.params;
        await db.query('DELETE FROM cart_items WHERE id = ?', [id_cart_item]);
        res.status(200).json({ success: true, message: 'Xoá món thành công' });
    } catch (error) { 
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' }); 
    }
};

const clearCart = async (req, res) => {
    try {
        const id_user = req.user.id;
        const [carts] = await db.query('SELECT id FROM carts WHERE user_id = ?', [id_user]);
        if (carts.length > 0) {
            await db.query('DELETE FROM cart_items WHERE cart_id = ?', [carts[0].id]);
            await db.query('DELETE FROM carts WHERE id = ?', [carts[0].id]);
        }
        res.status(200).json({ success: true, message: 'Xóa giỏ hàng thành công' });
    } catch (error) { 
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' }); 
    }
};

const getCartCount = async (req, res) => {
    try {
        const id_user = req.user.id;

        const [carts] = await db.query('SELECT id, branch_id FROM carts WHERE user_id = ?', [id_user]);
        if (carts.length === 0) return res.status(200).json({ success: true, count: 0 });

        const [items] = await db.query('SELECT SUM(quantity) as totalItems FROM cart_items WHERE cart_id = ?', [carts[0].id]);
        const count = items[0].totalItems || 0;
        
        res.status(200).json({ success: true, count: Number(count) });
    } catch (error) {
        console.error("Lỗi lấy số lượng giỏ hàng:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

const setCartBranch = async (req, res) => {
    try {
        const id_user = req.user.id;
        const { branch_id } = req.body;
        if (!branch_id) return res.status(400).json({ success: false, message: 'Thiếu chi nhánh' });

        const [carts] = await db.query('SELECT id, branch_id FROM carts WHERE user_id = ?', [id_user]);
        if (carts.length === 0) return res.status(200).json({ success: true, message: 'Cart updated' });

        const currentCart = carts[0];
        
        // KIỂM TRA TỒN KHO TẠI CHI NHÁNH MỚI
        const [cartItems] = await db.query(`
            SELECT ci.food_id, f.name
            FROM cart_items ci
            JOIN foods f ON ci.food_id = f.id
            WHERE ci.cart_id = ?
        `, [currentCart.id]);

        if (cartItems.length > 0) {
            const foodIds = cartItems.map(item => item.food_id);
            const [branchFoods] = await db.query(`
                SELECT food_id, is_available
                FROM branch_foods
                WHERE branch_id = ? AND food_id IN (?)
            `, [branch_id, foodIds]);

            const outOfStockItems = [];
            for (const item of cartItems) {
                const branchFood = branchFoods.find(bf => bf.food_id === item.food_id);
                // Nếu không có record trong branch_foods hoặc is_available = 0
                if (!branchFood || !branchFood.is_available) {
                    outOfStockItems.push(item.name);
                }
            }

            if (outOfStockItems.length > 0) {
                return res.status(400).json({ 
                    success: false, 
                    message: 'Một số món đã hết hàng',
                    outOfStockItems 
                });
            }
        }

        await db.query('UPDATE carts SET branch_id = ? WHERE id = ?', [branch_id, currentCart.id]);
        
        res.status(200).json({ success: true, message: 'Đã cập nhật chi nhánh cho giỏ hàng' });
    } catch (error) {
        console.error("Lỗi setCartBranch:", error);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ' });
    }
};

module.exports = { addToCart, getCartItems, updateCartItemQuantity, removeCartItem, clearCart, getCartCount, setCartBranch };