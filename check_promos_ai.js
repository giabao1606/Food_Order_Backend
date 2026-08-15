require('dotenv').config();
const db = require('./src/config/db');

async function checkPromos() {
    try {
        console.log("=== VOUCHERS ===");
        const [vouchers] = await db.query('SELECT * FROM vouchers');
        console.log(vouchers);

        console.log("\n=== MEMBER PROMOTIONS ===");
        const [member_promotions] = await db.query('SELECT * FROM member_promotions');
        console.log(member_promotions);

        console.log("\n=== CAMPAIGNS ===");
        const [campaigns] = await db.query('SELECT * FROM campaigns');
        console.log(campaigns);

    } catch (e) {
        console.error(e);
    } finally {
        process.exit();
    }
}
checkPromos();
