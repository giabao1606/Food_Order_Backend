const fs = require('fs');
const path = require('path');
function searchDir(dir) {
    fs.readdirSync(dir).forEach(file => {
        const fullPath = path.join(dir, file);
        if (fs.statSync(fullPath).isDirectory()) {
            searchDir(fullPath);
        } else if (fullPath.endsWith('.js')) {
            const content = fs.readFileSync(fullPath, 'utf8');
            const lines = content.split('\n');
            lines.forEach((line, index) => {
                if (line.includes('db.query') || line.includes('conn.query')) {
                    // Match single quote or backtick strings containing double quotes
                    if (line.match(/['`][^'`]*"[^'`]*['`]/)) {
                        console.log('File:', fullPath, 'Line:', index + 1);
                        console.log(line.trim());
                    }
                }
            });
        }
    });
}
searchDir('c:/Users/anhty/Downloads/food-order-project/backend/src');
