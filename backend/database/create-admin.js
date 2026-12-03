const crypto = require("node:crypto");
const { promisify } = require("node:util");
const db = require("../config/database");

const scrypt = promisify(crypto.scrypt);

function readHidden(prompt) {
    return new Promise((resolve, reject) => {
        const input = process.stdin;
        if (!input.isTTY || typeof input.setRawMode !== "function") return reject(new Error("Run this command in an interactive terminal."));
        process.stdout.write(prompt);
        input.setRawMode(true);
        input.setEncoding("utf8");
        input.resume();
        let value = "";
        const finish = error => {
            input.removeListener("data", onData);
            input.setRawMode(false);
            process.stdout.write("\n");
            error ? reject(error) : resolve(value);
        };
        const onData = chunk => {
            for (const char of chunk) {
                if (char === "\u0003") return finish(new Error("Cancelled."));
                if (char === "\r" || char === "\n") return finish();
                if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
                else if (char >= " " && char !== "\u007f") value += char;
            }
        };
        input.on("data", onData);
    });
}

async function hashPassword(password) {
    const size = Buffer.byteLength(password, "utf8");
    if (size < 12 || size > 128) throw new Error("Password must be 12 to 128 bytes long.");
    const salt = crypto.randomBytes(16);
    const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return `scrypt$16384$8$1$${salt.toString("hex")}$${key.toString("hex")}`;
}

async function main() {
    const email = String(process.argv[2] || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error("Usage: npm run admin:create -- admin@example.com");
    const password = await readHidden("Choose an admin password (12–128 characters): ");
    const confirmation = await readHidden("Confirm admin password: ");
    if (password !== confirmation) throw new Error("Passwords did not match.");
    const passwordHash = await hashPassword(password);
    await db.ensureSchema();
    const database = db.database;
    const now = new Date();
    const appSettings = await database.collection("appSettings").findOne({ _id: 1 });
    const { user, claimed } = await db.withTransaction(async session => {
        const account = await database.collection("users").findOneAndUpdate(
            { email },
            {
                $set: { passwordHash, role: "admin", status: "active" },
                $setOnInsert: {
                    email,
                    displayName: "SixTechX Administrator",
                    googleSub: null,
                    createdAt: now,
                    settings: {
                        businessName: appSettings.businessName,
                        currencyCode: appSettings.currencyCode,
                        locale: appSettings.locale,
                        defaultLowStockThreshold: appSettings.defaultLowStockThreshold,
                        updatedAt: now
                    }
                }
            },
            { upsert: true, returnDocument: "after", session }
        );
        const claimedRecords = {};
        for (const collectionName of ["products", "sales", "inventoryTransactions"]) {
            const result = await database.collection(collectionName).updateMany(
                { userId: { $exists: false } },
                { $set: { userId: account._id } },
                { session }
            );
            claimedRecords[collectionName] = result.modifiedCount;
        }
        await database.collection("userSessions").deleteMany({ userId: account._id }, { session });
        return { user: account, claimed: claimedRecords };
    });
    console.log(`Administrator account ready for ${email}. Sign in with the password you just set.`);
    console.log(`Assigned legacy records: ${claimed.products} products, ${claimed.sales} sales.`);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
}).finally(() => db.close());
