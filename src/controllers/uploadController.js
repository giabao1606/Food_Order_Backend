const admin = require('../config/firebase-admin');
const bucket = admin.storage().bucket();
const { v4: uuidv4 } = require('uuid'); // ensure uuid is installed, or we can just use Date.now()

const uploadImage = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Vui lòng chọn ảnh để tải lên.' });
        }

        const file = req.file;
        const folderName = req.body.folderName || 'general';
        const fileName = `${folderName}/${Date.now()}_${file.originalname.replace(/\s+/g, '_')}`;
        
        const blob = bucket.file(fileName);
        const blobStream = blob.createWriteStream({
            metadata: {
                contentType: file.mimetype,
            },
        });

        blobStream.on('error', (error) => {
            console.error('Lỗi khi tải ảnh lên Firebase:', error);
            res.status(500).json({ success: false, message: 'Lỗi khi tải ảnh lên Firebase.' });
        });

        blobStream.on('finish', async () => {
            // Make the file publicly accessible
            await blob.makePublic();
            const publicUrl = `https://storage.googleapis.com/${bucket.name}/${blob.name}`;
            res.status(200).json({ success: true, url: publicUrl });
        });

        blobStream.end(file.buffer);

    } catch (error) {
        console.error('Lỗi uploadController:', error);
        res.status(500).json({ success: false, message: 'Lỗi server khi tải ảnh lên.' });
    }
};

module.exports = {
    uploadImage
};
