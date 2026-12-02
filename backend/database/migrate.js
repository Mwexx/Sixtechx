const fs = require("node:fs/promises");
const path = require("node:path");
const pool = require("../config/database");

const migrationKey = "json-import-v1";

function nullableNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function sourceDate(value) {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) throw new Error(`Invalid date in source data: ${value}`);
    return date;
}

async function readLegacyArray(filePath) {
    try {
        const records = JSON.parse(await fs.readFile(filePath, "utf8"));
        if (!Array.isArray(records)) throw new Error(`${path.basename(filePath)} must contain an array.`);
        return records;
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
}

async function migrate() {
    const schema = await fs.readFile(path.join(__dirname, "schema.sql"), "utf8");
    await pool.query(schema);
    await pool.query("INSERT INTO app_settings (setting_id, business_name, currency_code, locale, default_low_stock_threshold) VALUES (1, 'SixTechX Solutions', 'KES', 'en-KE', 5) ON CONFLICT (setting_id) DO NOTHING");

    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        await connection.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["sixtechx-database-migration"]);
        const done = await connection.query("SELECT migration_key FROM data_migrations WHERE migration_key = $1", [migrationKey]);
        if (done.rowCount) {
            const products = await connection.query("SELECT COUNT(*) AS count FROM products");
            const sales = await connection.query("SELECT COUNT(*) AS count FROM sales");
            await connection.query("COMMIT");
            console.log(`JSON import already completed; no records were changed. Database totals: ${products.rows[0].count} products, ${sales.rows[0].count} sales.`);
            return;
        }

        const legacyData = path.join(__dirname, "..", "..", "archive", "legacy-data");
        const products = await readLegacyArray(path.join(legacyData, "inventory.json"));
        const sales = await readLegacyArray(path.join(legacyData, "sales.json"));
        const idsByName = new Map();

        for (const product of products) {
            const name = String(product.name || "").trim();
            if (!name) throw new Error("A product is missing its name.");
            const categoryName = String(product.category || "").trim();
            let categoryId = null;
            if (categoryName) {
                const category = await connection.query(
                    "SELECT category_id FROM categories WHERE user_id IS NULL AND category_name = $1 LIMIT 1",
                    [categoryName]
                );
                if (category.rowCount) {
                    categoryId = category.rows[0].category_id;
                } else {
                    const createdCategory = await connection.query(
                        "INSERT INTO categories (category_name) VALUES ($1) RETURNING category_id",
                        [categoryName]
                    );
                    categoryId = createdCategory.rows[0].category_id;
                }
            }
            const result = await connection.query(
                `INSERT INTO products
                 (product_name, category_id, price, cost_price, quantity, low_stock_threshold, archived, added_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                 RETURNING product_id`,
                [name, categoryId, Number(product.price || 0), nullableNumber(product.costPrice), Number(product.stock || 0),
                    Number.isFinite(Number(product.lowStockThreshold)) ? Number(product.lowStockThreshold) : 5,
                    Boolean(product.archived), product.addedAt ? sourceDate(product.addedAt) : null]
            );
            const productId = result.rows[0].product_id;
            idsByName.set(name.toLowerCase(), productId);
            if (Number(product.stock || 0) > 0) {
                await connection.query(
                    "INSERT INTO inventory_transactions (product_id, transaction_type, quantity, notes) VALUES ($1, 'RESTOCK', $2, 'Opening balance imported from JSON')",
                    [productId, Number(product.stock)]
                );
            }
        }

        for (const sale of sales) {
            const name = String(sale.product || "").trim();
            const quantity = Number(sale.quantity);
            const unitPrice = Number(sale.unitPrice || 0);
            if (!name || !Number.isFinite(quantity) || quantity <= 0) throw new Error("A sales record has an invalid product or quantity.");
            const unitCost = nullableNumber(sale.unitCost ?? sale.costPrice);
            const revenue = nullableNumber(sale.revenue ?? sale.total) ?? unitPrice * quantity;
            const totalCost = nullableNumber(sale.totalCost) ?? (unitCost === null ? null : unitCost * quantity);
            const profit = nullableNumber(sale.grossProfit) ?? (totalCost === null ? null : revenue - totalCost);
            await connection.query(
                `INSERT INTO sales
                 (product_id, product_name, quantity_sold, unit_price, total_amount, unit_cost, revenue, total_cost, gross_profit, sale_date)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [idsByName.get(name.toLowerCase()) ?? null, name, quantity, unitPrice, revenue, unitCost, revenue, totalCost, profit, sourceDate(sale.date)]
            );
        }

        await connection.query("INSERT INTO data_migrations (migration_key) VALUES ($1)", [migrationKey]);
        await connection.query("COMMIT");
        const totalProducts = await pool.query("SELECT COUNT(*) AS count FROM products");
        const totalSales = await pool.query("SELECT COUNT(*) AS count FROM sales");
        console.log(`Imported ${products.length} products and ${sales.length} sales. Database totals: ${totalProducts.rows[0].count} products, ${totalSales.rows[0].count} sales. Existing JSON files were left unchanged.`);
    } catch (error) {
        try { await connection.query("ROLLBACK"); } catch {}
        throw error;
    } finally {
        connection.release();
    }
}

migrate().then(() => pool.end()).catch(async error => {
    console.error("Migration failed:", error.message);
    await pool.end();
    process.exitCode = 1;
});
