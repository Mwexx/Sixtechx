// Single Vercel function entry for all /api/* requests.
let handler;
let initializationError;

try {
    handler = require("../backend/server");
} catch (error) {
    initializationError = error;
    console.error("SixTechX API initialization failed:", error.code || error.name || "unknown error");
}

module.exports = (request, response) => {
    if (initializationError) {
        const missingDatabaseCredentials = String(initializationError.message || "").includes("Set SIXTECHX_DB_USER and SIXTECHX_DB_PASSWORD");
        response.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        response.end(JSON.stringify({ error: missingDatabaseCredentials
            ? "Database credentials are missing from the deployment. Add the SIXTECHX_DB_HOST, SIXTECHX_DB_PORT, SIXTECHX_DB_USER, SIXTECHX_DB_PASSWORD, and SIXTECHX_DB_NAME variables in Vercel."
            : "The backend could not start. Check the Vercel Function runtime logs." }));
        return;
    }

    // The rewrite places the original API path in this private routing query parameter.
    // Restore the URL expected by the shared backend handler, preserving caller query values.
    const incomingUrl = new URL(request.url, `https://${request.headers.host || "localhost"}`);
    const routedPath = incomingUrl.searchParams.get("__vercel_path");
    if (routedPath !== null) {
        incomingUrl.searchParams.delete("__vercel_path");
        const safePath = routedPath.split("/").filter(Boolean).map(encodeURIComponent).join("/");
        request.url = `/api/${safePath}${incomingUrl.search}`;
    }

    return handler(request, response);
};
