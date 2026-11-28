const fs = require("node:fs/promises");
const path = require("node:path");
const pool = require("../config/database");

const migrationKey = "json-import-v1";

async function ensureColumn(connection, table, name, definition) {
    const [rows] = await connection.execute(
        `SELECT COUNT(*) AS found FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [table, name]
    );
    if (!rows[0].found) await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${definition}`);
}

async function ensureDeleteSetNull(connection, table, constraintName) {
    const [[column]] = await connection.execute(
        `SELECT IS_NULLABLE FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'product_id'`, [table]
    );
    if (column && column.IS_NULLABLE !== "YES") await connection.query(`ALTER TABLE \`${table}\` MODIFY product_id INT NULL`);
    const [keys] = await connection.execute(
        `SELECT k.CONSTRAINT_NAME, r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
         WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = ? AND k.COLUMN_NAME = 'product_id' AND k.REFERENCED_TABLE_NAME = 'products'`, [table]
    );
    for (const key of keys) {
        if (key.DELETE_RULE !== "SET NULL") await connection.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${key.CONSTRAINT_NAME}\``);
    }
    const [remaining] = await connection.execute(
        `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
         WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'product_id' AND REFERENCED_TABLE_NAME = 'products'`, [table]
    );
    if (!remaining.length) await connection.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${constraintName}\` FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE SET NULL`);
}

async function ensureUserForeignKey(connection, table, constraintName) {
    const [rows] = await connection.execute(
        `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
         WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'user_id' AND REFERENCED_TABLE_NAME = 'users'`,
        [table]
    );
    if (!rows.length) await connection.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${constraintName}\` FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE`);
}

async function ensureIndex(connection, table, name, definition) {
    const [rows] = await connection.execute(
        "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
        [table, name]
    );
    if (!rows.length) await connection.query(`ALTER TABLE \`${table}\` ADD ${definition}`);
}

async function removeLegacyUniqueIndex(connection, table, column) {
    const [indexes] = await connection.execute(
        `SELECT INDEX_NAME, COUNT(*) AS column_count FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY'
         GROUP BY INDEX_NAME HAVING SUM(COLUMN_NAME = ?) = 1`, [table, column]
    );
    for (const index of indexes) {
        const [[details]] = await connection.execute(
            "SELECT COUNT(*) AS column_count FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?",
            [table, index.INDEX_NAME]
        );
        if (Number(details.column_count) === 1) await connection.query(`ALTER TABLE \`${table}\` DROP INDEX \`${index.INDEX_NAME}\``);
    }
}

async function ensureSchema(connection) {
    const schema = await fs.readFile(path.join(__dirname, "schema.sql"), "utf8");
    for (const statement of schema.split(";").map(s => s.trim()).filter(Boolean)) {
        await connection.query(statement);
    }

    // The four core tables may already exist from the initial setup. Add only
    // the fields needed by the application, leaving existing rows and IDs intact.
    await ensureColumn(connection, "products", "cost_price", "DECIMAL(10,2) NULL");
    await ensureColumn(connection, "products", "low_stock_threshold", "INT NOT NULL DEFAULT 5");
    await ensureColumn(connection, "products", "archived", "BOOLEAN NOT NULL DEFAULT FALSE");
    await ensureColumn(connection, "products", "added_at", "DATETIME(3) NULL");
    await ensureColumn(connection, "sales", "product_name", "VARCHAR(150) NULL");
    await ensureColumn(connection, "sales", "total_amount", "DECIMAL(12,2) NULL");
    await ensureColumn(connection, "sales", "unit_cost", "DECIMAL(10,2) NULL");
    await ensureColumn(connection, "sales", "revenue", "DECIMAL(12,2) NULL");
    await ensureColumn(connection, "sales", "total_cost", "DECIMAL(12,2) NULL");
    await ensureColumn(connection, "sales", "gross_profit", "DECIMAL(12,2) NULL");
    for (const table of ["categories", "products", "sales", "inventory_transactions"]) {
        await ensureColumn(connection, table, "user_id", "BIGINT UNSIGNED NULL");
        await ensureUserForeignKey(connection, table, `fk_${table}_user`);
    }
    await ensureColumn(connection, "users", "google_sub", "VARCHAR(255) NULL");
    await ensureColumn(connection, "oauth_attempts", "nonce_hash", "CHAR(64) NULL");
    const [[passwordColumn]] = await connection.execute(
        "SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'password_hash'"
    );
    if (passwordColumn?.IS_NULLABLE !== "YES") await connection.query("ALTER TABLE users MODIFY password_hash VARCHAR(255) NULL");
    await ensureIndex(connection, "users", "uq_users_google_sub", "UNIQUE KEY uq_users_google_sub (google_sub)");
    await removeLegacyUniqueIndex(connection, "categories", "category_name");
    await removeLegacyUniqueIndex(connection, "products", "product_name");
    await ensureIndex(connection, "categories", "uq_categories_user_name", "UNIQUE KEY uq_categories_user_name (user_id, category_name)");
    await ensureIndex(connection, "products", "uq_products_user_name", "UNIQUE KEY uq_products_user_name (user_id, product_name)");
    await ensureIndex(connection, "sales", "idx_sales_user_date", "KEY idx_sales_user_date (user_id, sale_date)");
    await ensureIndex(connection, "inventory_transactions", "idx_transactions_user_date", "KEY idx_transactions_user_date (user_id, transaction_date)");
    await ensureDeleteSetNull(connection, "sales", "fk_sales_product");
    await ensureDeleteSetNull(connection, "inventory_transactions", "fk_transactions_product");
    await connection.execute(
        `INSERT IGNORE INTO app_settings (setting_id, business_name, currency_code, locale, default_low_stock_threshold)
         VALUES (1, 'SixTechX Solutions', 'KES', 'en-KE', 5)`
    );
}

function nullableNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function mysqlDate(value) {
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
    const connection = await pool.getConnection();
    try {
        await ensureSchema(connection);
        const [done] = await connection.execute("SELECT migration_key FROM data_migrations WHERE migration_key = ?", [migrationKey]);
        if (done.length) {
            const [[productCount]] = await connection.query("SELECT COUNT(*) AS count FROM products");
            const [[saleCount]] = await connection.query("SELECT COUNT(*) AS count FROM sales");
            console.log(`JSON import already completed; no records were changed. Database totals: ${productCount.count} products, ${saleCount.count} sales.`);
            return;
        }

        const legacyData = path.join(__dirname, "..", "..", "archive", "legacy-data");
        const products = await readLegacyArray(path.join(legacyData, "inventory.json"));
        const sales = await readLegacyArray(path.join(legacyData, "sales.json"));

        await connection.beginTransaction();
        const idsByName = new Map();
        for (const p of products) {
            const name = String(p.name || "").trim();
            if (!name) throw new Error("A product is missing its name.");
            const category = String(p.category || "").trim();
            let categoryId = null;
            if (category) {
                await connection.execute("INSERT INTO categories (category_name) VALUES (?) ON DUPLICATE KEY UPDATE category_name = VALUES(category_name)", [category]);
                const [[row]] = await connection.execute("SELECT category_id FROM categories WHERE category_name = ?", [category]);
                categoryId = row.category_id;
            }
            const [result] = await connection.execute(
                `INSERT INTO products
                 (product_name, category_id, price, cost_price, quantity, low_stock_threshold, archived, added_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)` ,
                [name, categoryId, Number(p.price || 0), nullableNumber(p.costPrice), Number(p.stock || 0),
                    Number.isFinite(Number(p.lowStockThreshold)) ? Number(p.lowStockThreshold) : 5,
                    Boolean(p.archived), p.addedAt ? mysqlDate(p.addedAt) : null]
            );
            idsByName.set(name.toLowerCase(), result.insertId);
            // JSON stock is already the current balance. Record it as the opening
            // balance once; historical sales are imported below without replaying stock.
            if (Number(p.stock || 0) > 0) {
                await connection.execute(
                    "INSERT INTO inventory_transactions (product_id, transaction_type, quantity, notes) VALUES (?, 'RESTOCK', ?, 'Opening balance imported from JSON')",
                    [result.insertId, Number(p.stock)]
                );
            }
        }

        for (const s of sales) {
            const name = String(s.product || "").trim();
            const quantity = Number(s.quantity);
            const unitPrice = Number(s.unitPrice || 0);
            if (!name || !Number.isFinite(quantity) || quantity <= 0) throw new Error("A sales record has an invalid product or quantity.");
            const unitCost = nullableNumber(s.unitCost ?? s.costPrice);
            const revenue = nullableNumber(s.revenue ?? s.total) ?? unitPrice * quantity;
            const totalCost = nullableNumber(s.totalCost) ?? (unitCost === null ? null : unitCost * quantity);
            const profit = nullableNumber(s.grossProfit) ?? (totalCost === null ? null : revenue - totalCost);
            await connection.execute(
                `INSERT INTO sales
                 (product_id, product_name, quantity_sold, unit_price, total_amount, unit_cost, revenue, total_cost, gross_profit, sale_date)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [idsByName.get(name.toLowerCase()) ?? null, name, quantity, unitPrice, revenue, unitCost, revenue, totalCost, profit, mysqlDate(s.date)]
            );
        }

        await connection.execute("INSERT INTO data_migrations (migration_key) VALUES (?)", [migrationKey]);
        await connection.commit();
        const [[productCount]] = await connection.query("SELECT COUNT(*) AS count FROM products");
        const [[saleCount]] = await connection.query("SELECT COUNT(*) AS count FROM sales");
        console.log(`Imported ${products.length} products and ${sales.length} sales. Database totals: ${productCount.count} products, ${saleCount.count} sales. Existing JSON files were left unchanged.`);
    } catch (error) {
        try { await connection.rollback(); } catch {}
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
