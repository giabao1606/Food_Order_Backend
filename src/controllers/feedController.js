const db = require('../config/db');
const aiController = require('./aiController');

// Helper function to award points
const awardPoints = async (userId, action, pointsToAward, referenceType, referenceId, connection) => {
    // Check if user already got rewarded for this exact action on this item
    const [existingLog] = await connection.query(`
        SELECT id FROM user_points_log 
        WHERE user_id = ? AND action = ? AND reference_type = ? AND reference_id = ?
    `, [userId, action, referenceType, referenceId]);
    
    if (existingLog.length > 0) return 0;

    // Check points earned today from feed actions
    const [rows] = await connection.query(`
        SELECT IFNULL(SUM(points_earned), 0) as total_today 
        FROM user_points_log 
        WHERE user_id = ? 
        AND action IN ('LIKE_POST', 'COMMENT_POST', 'SHARE_POST')
        AND DATE(created_at) = CURDATE()
    `, [userId]);

    const totalToday = parseInt(rows[0].total_today);
    
    let actualPoints = 0;
    if (totalToday < 50) {
        actualPoints = Math.min(pointsToAward, 50 - totalToday);
        if (actualPoints > 0) {
            await connection.query(`
                INSERT INTO user_points_log (user_id, action, points_earned, reference_type, reference_id)
                VALUES (?, ?, ?, ?, ?)
            `, [userId, action, actualPoints, referenceType, referenceId]);
            
            await connection.query(`
                UPDATE users SET reward_points = reward_points + ? WHERE id = ?
            `, [actualPoints, userId]);
        }
    }
    return actualPoints;
};

// ================= USER APIs =================

// GET /api/feed
exports.getFeed = async (req, res) => {
    try {
        const userId = req.user ? req.user.id : null;
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 10;
        const offset = (page - 1) * limit;

        // Fetch posts
        const [posts] = await db.query(`
            SELECT p.*, u.full_name as author_name,
            (SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = p.id) as like_count,
            (SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = p.id) as comment_count,
            ${userId ? `(SELECT COUNT(*) FROM post_likes pl2 WHERE pl2.post_id = p.id AND pl2.user_id = ?) as is_liked` : '0 as is_liked'}
            FROM posts p
            LEFT JOIN users u ON p.author_id = u.id
            WHERE p.status = 'ACTIVE' AND p.visibility = 'PUBLIC'
            ORDER BY p.created_at DESC
            LIMIT ? OFFSET ?
        `, userId ? [userId, limit, offset] : [limit, offset]);

        // Fetch tags for these posts
        if (posts.length > 0) {
            const postIds = posts.map(p => p.id);
            const [tags] = await db.query(`SELECT * FROM post_tags WHERE post_id IN (?)`, [postIds]);
            
            posts.forEach(post => {
                post.is_liked = post.is_liked > 0;
                post.tags = tags.filter(t => t.post_id === post.id);
            });
        }

        res.json({ success: true, data: posts, page });
    } catch (error) {
        console.error("Lỗi lấy danh sách feed:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// POST /api/feed/:id/like
exports.toggleLike = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const userId = req.user.id;
        const postId = req.params.id;

        const [likes] = await connection.query(`SELECT * FROM post_likes WHERE post_id = ? AND user_id = ?`, [postId, userId]);
        let pointsEarned = 0;
        let isLiked = false;

        if (likes.length > 0) {
            // Unlike
            await connection.query(`DELETE FROM post_likes WHERE post_id = ? AND user_id = ?`, [postId, userId]);
            isLiked = false;
        } else {
            // Like
            await connection.query(`INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)`, [postId, userId]);
            isLiked = true;
            pointsEarned = await awardPoints(userId, 'LIKE_POST', 2, 'POST', postId, connection);
        }

        await connection.commit();
        res.json({ success: true, isLiked, pointsEarned });
    } catch (error) {
        await connection.rollback();
        console.error("Lỗi thả tim:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

// POST /api/feed/:id/comment
exports.addComment = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const userId = req.user.id;
        const postId = req.params.id;
        const { content, parent_comment_id } = req.body;

        if (!content || content.trim().length === 0) {
            return res.status(400).json({ success: false, message: 'Nội dung không được rỗng' });
        }

        const [result] = await connection.query(`
            INSERT INTO post_comments (post_id, user_id, parent_comment_id, content) 
            VALUES (?, ?, ?, ?)
        `, [postId, userId, parent_comment_id || null, content]);

        let pointsEarned = 0;
        if (content.trim().length >= 10) {
            pointsEarned = await awardPoints(userId, 'COMMENT_POST', 5, 'POST', postId, connection);
        }

        await connection.commit();
        
        // Fetch new comment info
        const [newComments] = await db.query(`
            SELECT c.*, u.full_name as user_name 
            FROM post_comments c 
            JOIN users u ON c.user_id = u.id 
            WHERE c.id = ?
        `, [result.insertId]);

        res.json({ success: true, comment: newComments[0], pointsEarned });

        // Trigger AI moderation + auto reply asynchronously (non-blocking)
        if (newComments[0]) {
            const commentId = result.insertId;
            const commentContent = content.trim();
            // Check if this post has AI auto reply enabled
            db.query('SELECT ai_auto_reply FROM posts WHERE id = ?', [postId]).then(([postRows]) => {
                const aiEnabled = postRows.length > 0 && postRows[0].ai_auto_reply === 1;
                // Always moderate, only auto-reply if enabled and not a reply to another comment
                aiController.moderateComment(commentId, commentContent)
                    .then(moderationResult => {
                        // TẠM TẮT AI REPLY THEO YÊU CẦU:
                        // if (aiEnabled && !parent_comment_id) {
                        //     return aiController.autoReplyComment(postId, commentId, commentContent, moderationResult);
                        // }
                    })
                    .catch(err => console.error('[Feed AI] Pipeline error:', err.message));
            });
        }
    } catch (error) {
        await connection.rollback();
        console.error("Lỗi thêm bình luận:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

// GET /api/feed/:id/comments
exports.getComments = async (req, res) => {
    try {
        const postId = req.params.id;
        const isAdmin = req.user && (req.user.role === 'admin' || req.user.role === 'staff');
        const [comments] = await db.query(`
            SELECT c.*, u.full_name as user_name 
            FROM post_comments c 
            JOIN users u ON c.user_id = u.id 
            WHERE c.post_id = ? ${isAdmin ? '' : 'AND c.is_hidden = 0'}
            ORDER BY c.created_at ASC
        `, [postId]);
        
        // Organize into tree
        const commentMap = {};
        const rootComments = [];
        
        comments.forEach(c => {
            c.replies = [];
            commentMap[c.id] = c;
        });

        comments.forEach(c => {
            if (c.parent_comment_id && commentMap[c.parent_comment_id]) {
                commentMap[c.parent_comment_id].replies.push(c);
            } else {
                rootComments.push(c);
            }
        });

        res.json({ success: true, data: rootComments });
    } catch (error) {
        console.error("Lỗi tải bình luận:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// POST /api/feed/:id/share
exports.sharePost = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const userId = req.user.id;
        const postId = req.params.id;

        // Check if user already shared this post today
        const [shares] = await connection.query(`
            SELECT id FROM user_points_log 
            WHERE user_id = ? AND action = 'SHARE_POST' AND reference_id = ? AND DATE(created_at) = CURDATE()
        `, [userId, postId]);

        let pointsEarned = 0;
        if (shares.length === 0) {
            pointsEarned = await awardPoints(userId, 'SHARE_POST', 5, 'POST', postId, connection);
        }

        await connection.commit();
        res.json({ success: true, pointsEarned });
    } catch (error) {
        await connection.rollback();
        console.error("Lỗi share:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    } finally {
        connection.release();
    }
};

// ================= ADMIN APIs =================

// POST /api/admin/feed
exports.createPost = async (req, res) => {
    try {
        const authorId = req.user.id;
        const { type, title, content, media_url, status, visibility, tags } = req.body;

        const [result] = await db.query(`
            INSERT INTO posts (author_id, type, title, content, media_url, status, visibility, published_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
        `, [authorId, type || 'NEWS', title, content, media_url, status || 'ACTIVE', visibility || 'PUBLIC']);

        const postId = result.insertId;

        if (tags && Array.isArray(tags) && tags.length > 0) {
            const tagValues = tags.map(t => [postId, t.tag_type, t.tag_id]);
            await db.query(`INSERT INTO post_tags (post_id, tag_type, tag_id) VALUES ?`, [tagValues]);
        }

        res.json({ success: true, message: 'Đăng bài thành công', postId });
    } catch (error) {
        console.error("Lỗi tạo bài viết:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// GET /api/admin/feed
exports.getAdminFeed = async (req, res) => {
    try {
        const [posts] = await db.query(`
            SELECT p.*, u.full_name as author_name,
            (SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = p.id) as like_count,
            (SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = p.id) as comment_count
            FROM posts p
            LEFT JOIN users u ON p.author_id = u.id
            ORDER BY p.created_at DESC
        `);
        res.json({ success: true, data: posts });
    } catch (error) {
        console.error("Lỗi tải danh sách feed admin:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// DELETE /api/admin/feed/:id
exports.deletePost = async (req, res) => {
    try {
        await db.query(`DELETE FROM posts WHERE id = ?`, [req.params.id]);
        res.json({ success: true, message: 'Đã xóa bài viết' });
    } catch (error) {
        console.error("Lỗi xóa bài viết:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// PATCH /api/admin/feed/:id/status
exports.updatePostStatus = async (req, res) => {
    try {
        const { status } = req.body;
        await db.query(`UPDATE posts SET status = ? WHERE id = ?`, [status, req.params.id]);
        res.json({ success: true, message: 'Đã cập nhật trạng thái' });
    } catch (error) {
        console.error("Lỗi cập nhật trạng thái:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// PUT /api/admin/feed/:id/ai-reply
exports.toggleAiReply = async (req, res) => {
    try {
        const { id } = req.params;
        const { enabled } = req.body;
        await db.query('UPDATE posts SET ai_auto_reply = ? WHERE id = ?', [enabled ? 1 : 0, id]);
        res.json({ success: true, message: `AI Auto Reply đã ${enabled ? 'bật' : 'tắt'}` });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// GET /api/admin/feed/statsistics
exports.getFeedStatistics = async (req, res) => {
    try {
        const [stats] = await db.query(`
            SELECT 
                (SELECT COUNT(*) FROM posts WHERE DATE(created_at) = CURDATE()) as posts_today,
                (SELECT COUNT(*) FROM post_likes WHERE DATE(created_at) = CURDATE()) as likes_today,
                (SELECT COUNT(*) FROM post_comments WHERE DATE(created_at) = CURDATE()) as comments_today,
                (SELECT IFNULL(SUM(points_earned), 0) FROM user_points_log WHERE reference_type = 'POST' AND DATE(created_at) = CURDATE()) as points_given_today
        `);
        
        const [dailyStats] = await db.query(`
            SELECT DATE(created_at) as date, 
                   COUNT(DISTINCT user_id) as total_interactions 
            FROM post_likes 
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)
            GROUP BY DATE(created_at)
            ORDER BY date ASC
        `);

        res.json({ success: true, today: stats[0], dailyChart: dailyStats });
    } catch (error) {
        console.error("Lỗi thống kê feed:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};

// PUT /api/admin/feed/:id
exports.updatePost = async (req, res) => {
    try {
        const { id } = req.params;
        const { type, title, content, media_url, status, visibility } = req.body;

        await db.query(`UPDATE posts SET type = ?, title = ?, content = ?, media_url = ?, status = ?, visibility = ? WHERE id = ?`, [type, title, content, media_url, status || 'ACTIVE', visibility || 'PUBLIC', id]);

        res.json({ success: true, message: 'Cập nhật bài viết thành công' });
    } catch (error) {
        console.error("Lỗi cập nhật bài viết:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
};
