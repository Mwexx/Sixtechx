const fs = require("node:fs/promises");
const path = require("node:path");
const { ObjectId } = require("mongodb");
const db = require("../config/database");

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

async function migrateLegacyData(database) {
    const dataMigrations = database.collection("dataMigrations");
    const existing = await dataMigrations.findOne({ _id: migrationKey });
    if (existing) {
        const [productCount, saleCount] = await Promise.all([
            database.collection("products").countDocuments(),
            database.collection("sales").countDocuments()
        ]);
        console.log(`JSON import already completed; no records were changed. Database totals: ${productCount} products, ${saleCount} sales.`);
        return;
    }

    const legacyData = path.join(__dirname, "..", "..", "archive", "legacy-data");
    const products = await readLegacyArray(path.join(legacyData, "inventory.json"));
    const sales = await readLegacyArray(path.join(legacyData, "sales.json"));
    const idsByName = new Map();
    const now = new Date();
    const productDocuments = products.map(product => {
        const productName = String(product.name || "").trim();
        if (!productName) throw new Error("A product is missing its name.");
        const document = {
            _id: new ObjectId(),
            productName,
            category: String(product.category || "").trim(),
            price: Number(product.price || 0),
            costPrice: nullableNumber(product.costPrice),
            quantity: Number(product.stock || 0),
            lowStockThreshold: Number.isFinite(Number(product.lowStockThreshold)) ? Number(product.lowStockThreshold) : 5,
            archived: Boolean(product.archived),
            addedAt: product.addedAt ? sourceDate(product.addedAt) : null,
            createdAt: now,
            updatedAt: now
        };
        idsByName.set(productName.toLowerCase(), document._id);
        return document;
    });

    const saleDocuments = sales.map(sale => {
        const productName = String(sale.product || "").trim();
        const quantitySold = Number(sale.quantity);
        const unitPrice = Number(sale.unitPrice || 0);
        if (!productName || !Number.isFinite(quantitySold) || quantitySold <= 0) {
            throw new Error("A sales record has an invalid product or quantity.");
        }
        const unitCost = nullableNumber(sale.unitCost ?? sale.costPrice);
        const revenue = nullableNumber(sale.revenue ?? sale.total) ?? unitPrice * quantitySold;
        const totalCost = nullableNumber(sale.totalCost) ?? (unitCost === null ? null : unitCost * quantitySold);
        return {
            _id: new ObjectId(),
            productId: idsByName.get(productName.toLowerCase()) ?? null,
            productName,
            quantitySold,
            unitPrice,
            totalAmount: revenue,
            unitCost,
            revenue,
            totalCost,
            grossProfit: nullableNumber(sale.grossProfit) ?? (totalCost === null ? null : revenue - totalCost),
            saleDate: sourceDate(sale.date),
            imported: true
        };
    });

    await db.withTransaction(async session => {
        if (await dataMigrations.findOne({ _id: migrationKey }, { session })) return;

        if (productDocuments.length) {
            await database.collection("products").insertMany(productDocuments, { session });
        }
        const importedTransactions = productDocuments
            .filter(product => product.quantity > 0)
            .map(product => ({
                _id: new ObjectId(),
                productId: product._id,
                productName: product.productName,
                transactionType: "RESTOCK",
                movementDirection: "IN",
                quantity: product.quantity,
                transactionDate: now,
                notes: "Opening balance imported from JSON",
                imported: true
            }));
        if (importedTransactions.length) {
            await database.collection("inventoryTransactions").insertMany(importedTransactions, { session });
        }
        if (saleDocuments.length) {
            await database.collection("sales").insertMany(saleDocuments, { session });
        }
        await dataMigrations.insertOne({ _id: migrationKey, completedAt: now }, { session });
    });

    const [productCount, saleCount] = await Promise.all([
        database.collection("products").countDocuments(),
        database.collection("sales").countDocuments()
    ]);
    console.log(`Imported ${products.length} products and ${sales.length} sales. Database totals: ${productCount} products, ${saleCount} sales. Existing JSON files were left unchanged.`);
}

async function main() {
    await db.ensureSchema();
    await migrateLegacyData(db.database);
}

main().catch(error => {
    console.error("Migration failed:", error.message);
    process.exitCode = 1;
}).finally(() => db.close());
