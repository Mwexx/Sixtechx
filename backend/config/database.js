const mysql = require("mysql2/promise");
const fs = require("node:fs");
const path = require("node:path");

// Keep local credentials out of source control. Process environment variables
// take precedence over the optional project-root .env file.
const envPath = path.join(__dirname, "..", "..", ".env");
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (match && process.env[match[1]] === undefined) {
            process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
        }
    }
}

if (!process.env.SIXTECHX_DB_USER || !process.env.SIXTECHX_DB_PASSWORD) {
    throw new Error("Set SIXTECHX_DB_USER and SIXTECHX_DB_PASSWORD in .env or the process environment.");
}

const pool = mysql.createPool({
    host: process.env.SIXTECHX_DB_HOST || "localhost",
    port: Number(process.env.SIXTECHX_DB_PORT || 3306),
    user: process.env.SIXTECHX_DB_USER,
    password: process.env.SIXTECHX_DB_PASSWORD,
    database: process.env.SIXTECHX_DB_NAME || "sixtechx_inventory",
    waitForConnections: true,
    connectionLimit: Math.min(10, Math.max(1, Number(process.env.SIXTECHX_DB_POOL_SIZE) || 5)),
    maxIdle: 1,
    idleTimeout: 30000,
    queueLimit: 100,
    decimalNumbers: true,
    dateStrings: false,
    ...(process.env.NODE_ENV === "production" || String(process.env.SIXTECHX_DB_TLS).toLowerCase() === "true" ? {
        ssl: {
            minVersion: "TLSv1.2",
            rejectUnauthorized: true,
            ...(process.env.SIXTECHX_DB_SSL_CA ? { ca: process.env.SIXTECHX_DB_SSL_CA.replace(/\\n/g, "\n") } : {})
        }
    } : {})
});

module.exports = pool;
