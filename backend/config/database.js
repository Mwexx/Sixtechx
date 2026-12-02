const { Pool } = require("pg");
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

if (!process.env.DATABASE_URL) {
    throw new Error("Set DATABASE_URL to your PostgreSQL connection string in .env or the process environment.");
}

const databaseUrl = new URL(process.env.DATABASE_URL);
if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol)) {
    throw new Error("DATABASE_URL must use the postgres:// or postgresql:// protocol.");
}
for (const parameter of ["sslmode", "ssl", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) {
    databaseUrl.searchParams.delete(parameter);
}

module.exports = new Pool({
    connectionString: databaseUrl.toString(),
    ssl: String(process.env.DATABASE_SSL).toLowerCase() === "false" && process.env.NODE_ENV !== "production"
        ? false
        : { rejectUnauthorized: true },
    max: Math.max(1, Number(process.env.PG_POOL_SIZE) || (process.env.VERCEL === "1" ? 1 : 5)),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});
