const { MongoClient } = require("mongodb");
const fs = require("node:fs");
const path = require("node:path");

const envPath = path.join(__dirname, "..", "..", ".env");
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (match && process.env[match[1]] === undefined) {
            process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
        }
    }
}

if (!process.env.MONGODB_URI) {
    throw new Error("Set MONGODB_URI to your MongoDB connection string in .env or the process environment.");
}
if (!/^mongodb(?:\+srv)?:\/\//i.test(process.env.MONGODB_URI)) {
    throw new Error("MONGODB_URI must use the mongodb:// or mongodb+srv:// protocol.");
}

const databaseName = process.env.MONGODB_DB_NAME || "sixtechx_inventory";
const configuredPoolSize = process.env.MONGODB_MAX_POOL_SIZE;
const maxPoolSize = configuredPoolSize === undefined ? 5 : Number(configuredPoolSize);
if (!Number.isSafeInteger(maxPoolSize) || maxPoolSize < 1) {
    throw new Error("MONGODB_MAX_POOL_SIZE must be a positive whole number.");
}

// Keep one small, reusable pool per warm Vercel instance; Atlas connection use
// grows with the number of active function instances.
const client = new MongoClient(process.env.MONGODB_URI, {
    maxPoolSize,
    minPoolSize: 0,
    maxIdleTimeMS: 30000
});

let connectionPromise;
let schemaPromise;
const database = client.db(databaseName);

async function connect() {
    if (!connectionPromise) {
        connectionPromise = client.connect()
            .then(() => database.command({ ping: 1 }))
            .then(() => database)
            .catch(error => {
                connectionPromise = undefined;
                throw error;
            });
    }
    return connectionPromise;
}

async function ensureSchema() {
    await connect();
    if (!schemaPromise) {
        schemaPromise = Promise.all([
            database.collection("users").createIndexes([
                { key: { email: 1 }, name: "uq_users_email", unique: true },
                {
                    key: { googleSub: 1 },
                    name: "uq_users_google_sub",
                    unique: true,
                    partialFilterExpression: { googleSub: { $type: "string" } }
                },
                { key: { status: 1, createdAt: -1 }, name: "idx_users_status_created" }
            ]),
            database.collection("products").createIndexes([
                {
                    key: { userId: 1, productName: 1 },
                    name: "uq_products_user_name",
                    unique: true,
                    partialFilterExpression: { userId: { $type: "objectId" } }
                },
                { key: { userId: 1, archived: 1 }, name: "idx_products_user_archived" }
            ]),
            database.collection("sales").createIndex(
                { userId: 1, saleDate: -1, _id: -1 },
                { name: "idx_sales_user_date" }
            ),
            database.collection("inventoryTransactions").createIndex(
                { userId: 1, transactionDate: -1 },
                { name: "idx_transactions_user_date" }
            ),
            database.collection("userSessions").createIndexes([
                { key: { userId: 1, expiresAt: 1 }, name: "idx_sessions_user_expiry" },
                { key: { expiresAt: 1 }, name: "ttl_sessions_expiry", expireAfterSeconds: 0 }
            ]),
            database.collection("passwordResetTokens").createIndexes([
                { key: { userId: 1, expiresAt: 1 }, name: "idx_password_reset_user_expiry" },
                { key: { expiresAt: 1 }, name: "ttl_password_reset_expiry", expireAfterSeconds: 0 }
            ]),
            database.collection("oauthAttempts").createIndex(
                { expiresAt: 1 },
                { name: "ttl_oauth_attempt_expiry", expireAfterSeconds: 0 }
            ),
            database.collection("authRateLimits").createIndexes([
                { key: { scope: 1, keyHash: 1 }, name: "uq_auth_rate_key", unique: true },
                { key: { expiresAt: 1 }, name: "ttl_auth_rate_expiry", expireAfterSeconds: 0 }
            ])
        ]).then(async () => {
            await database.collection("appSettings").updateOne(
                { _id: 1 },
                {
                    $setOnInsert: {
                        businessName: "SixTechX Solutions",
                        currencyCode: "KES",
                        locale: "en-KE",
                        defaultLowStockThreshold: 5,
                        updatedAt: new Date()
                    }
                },
                { upsert: true }
            );
            await database.collection("appSettings").updateOne(
                { _id: "schema-version" },
                { $set: { version: 1, updatedAt: new Date() } },
                { upsert: true }
            );
            await database.collection("appSettings").updateOne(
                { _id: "admin-role-lock" },
                { $setOnInsert: { version: 0 } },
                { upsert: true }
            );
        }).catch(error => {
            schemaPromise = undefined;
            throw error;
        });
    }
    return schemaPromise;
}

async function isSchemaReady() {
    await connect();
    return Boolean(await database.collection("appSettings").findOne({ _id: "schema-version" }));
}

async function withTransaction(operation) {
    await connect();
    const session = client.startSession();
    try {
        let result;
        await session.withTransaction(async () => {
            result = await operation(session);
        });
        return result;
    } finally {
        await session.endSession();
    }
}

async function close() {
    connectionPromise = undefined;
    schemaPromise = undefined;
    await client.close();
}

module.exports = {
    client,
    database,
    connect,
    ensureSchema,
    isSchemaReady,
    withTransaction,
    close
};
