// Vercel serverless entry point. Secrets and database access stay in backend code.
try {
    module.exports = require("../backend/server");
} catch (error) {
    console.error("SixTechX API initialization failed:", error.code || error.name || "unknown error");
    const databaseNotConfigured = String(error.message || "").includes("Set SIXTECHX_DB_USER and SIXTECHX_DB_PASSWORD");
    module.exports = (_request, response) => {
        response.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        response.end(JSON.stringify({ error: databaseNotConfigured
            ? "Database credentials are missing from the deployment. Add SIXTECHX_DB_HOST, SIXTECHX_DB_PORT, SIXTECHX_DB_USER, SIXTECHX_DB_PASSWORD, and SIXTECHX_DB_NAME in Vercel Environment Variables."
            : "The backend could not start. Check the Vercel Function runtime logs." }));
    };
}
