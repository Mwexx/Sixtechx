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
    const connection = await db.connect();
    try {
        await connection.query("BEGIN");
        const existingResult = await connection.query("SELECT user_id, display_name FROM users WHERE email = $1 FOR UPDATE", [email]);
        const existing = existingResult.rows[0];
        let userId;
        if (existing) {
            userId = existing.user_id;
            await connection.query("UPDATE users SET password_hash = $1, role = 'admin', status = 'active' WHERE user_id = $2", [passwordHash, userId]);
        } else {
            const created = await connection.query(
                "INSERT INTO users (email, display_name, password_hash, role, status) VALUES ($1, 'SixTechX Administrator', $2, 'admin', 'active') RETURNING user_id",
                [email, passwordHash]
            );
            userId = created.rows[0].user_id;
        }

        await connection.query(
            `INSERT INTO user_settings (user_id, business_name, currency_code, locale, default_low_stock_threshold)
             SELECT $1, business_name, currency_code, locale, default_low_stock_threshold FROM app_settings WHERE setting_id = 1
             ON CONFLICT (user_id) DO NOTHING`, [userId]
        );
        await connection.query("INSERT INTO user_settings (user_id, business_name) VALUES ($1, 'SixTechX Solutions') ON CONFLICT (user_id) DO NOTHING", [userId]);
        const claimed = {};
        for (const table of ["categories", "products", "sales", "inventory_transactions"]) {
            const result = await connection.query(`UPDATE ${table} SET user_id = $1 WHERE user_id IS NULL`, [userId]);
            claimed[table] = result.rowCount;
        }
        await connection.query("DELETE FROM user_sessions WHERE user_id = $1", [userId]);
        await connection.query("COMMIT");
        console.log(`Administrator account ready for ${email}. Sign in with the password you just set.`);
        console.log(`Assigned legacy records: ${claimed.products} products, ${claimed.sales} sales.`);
    } catch (error) {
        try { await connection.query("ROLLBACK"); } catch {}
        throw error;
    } finally {
        connection.release();
        await db.end();
    }
}

main().catch(async error => {
    console.error(error.message);
    await db.end();
    process.exitCode = 1;
});
