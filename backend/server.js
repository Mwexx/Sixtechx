const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const nodemailer = require("nodemailer");
const { OAuth2Client } = require("google-auth-library");
const db = require("./config/database");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const SESSION_COOKIE = "sixtechx_session";
const SESSION_DAYS = 7;
const scrypt = promisify(crypto.scrypt);
const dummyPasswordHash = `scrypt$16384$8$1$${"00".repeat(16)}$${"00".repeat(64)}`;
const projectDirectory = path.join(__dirname, "..");
const publicDirectory = path.join(projectDirectory, "frontend");
let lastRateLimitCleanup = 0;
const mimeTypes = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8", ".svg": "image/svg+xml"
};

function sendJSON(response, status, data) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(data));
}

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function safeUser(user) {
    return { id: Number(user.user_id), email: user.email, displayName: user.display_name, role: user.role };
}

function clientIp(request) {
    if (process.env.VERCEL === "1") {
        const forwarded = request.headers["x-forwarded-for"];
        if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
    }
    return request.socket.remoteAddress || "unknown";
}

async function allowAuthAttempt(request, scope, limit, windowMs) {
    const now = Date.now();
    const windowSeconds = Math.ceil(windowMs / 1000);
    const ipHash = crypto.createHmac("sha256", process.env.RATE_LIMIT_HASH_SECRET || process.env.SIXTECHX_DB_PASSWORD)
        .update(clientIp(request)).digest("hex");
    const connection = await db.getConnection();
    let allowed = false;
    try {
        await connection.beginTransaction();
        await connection.execute(
            "INSERT IGNORE INTO auth_rate_limits (scope, key_hash, attempts, window_started_at, expires_at) VALUES (?, ?, 0, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))",
            [scope, ipHash, windowSeconds]
        );
        const [[record]] = await connection.execute(
            "SELECT attempts, TIMESTAMPDIFF(SECOND, window_started_at, UTC_TIMESTAMP()) >= ? AS expired FROM auth_rate_limits WHERE scope = ? AND key_hash = ? FOR UPDATE",
            [windowSeconds, scope, ipHash]
        );
        if (Number(record.expired)) {
            await connection.execute(
                "UPDATE auth_rate_limits SET attempts = 1, window_started_at = UTC_TIMESTAMP(), expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND) WHERE scope = ? AND key_hash = ?",
                [windowSeconds, scope, ipHash]
            );
            allowed = true;
        } else if (Number(record.attempts) < limit) {
            await connection.execute("UPDATE auth_rate_limits SET attempts = attempts + 1 WHERE scope = ? AND key_hash = ?", [scope, ipHash]);
            allowed = true;
        }
        await connection.commit();
    } catch (error) {
        try { await connection.rollback(); } catch {}
        throw error;
    } finally { connection.release(); }

    if (now - lastRateLimitCleanup > 30 * 60 * 1000) {
        lastRateLimitCleanup = now;
        db.execute("DELETE FROM auth_rate_limits WHERE expires_at <= UTC_TIMESTAMP() LIMIT 1000").catch(() => {});
    }
    return allowed;
}

function normalizeEmail(value) {
    const email = String(value || "").trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
    return email;
}

async function hashPassword(password) {
    if (typeof password !== "string" || Buffer.byteLength(password, "utf8") < 12 || Buffer.byteLength(password, "utf8") > 128) {
        throw new HttpError(400, "Password must be 12 to 128 bytes long.");
    }
    const salt = crypto.randomBytes(16);
    const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return `scrypt$16384$8$1$${salt.toString("hex")}$${derived.toString("hex")}`;
}

async function verifyPassword(password, encoded) {
    const parts = String(encoded || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt" || parts[1] !== "16384" || parts[2] !== "8" || parts[3] !== "1" || !/^[a-f0-9]{32}$/i.test(parts[4]) || !/^[a-f0-9]{128}$/i.test(parts[5])) return false;
    const expected = Buffer.from(parts[5], "hex");
    const actual = await scrypt(String(password || ""), Buffer.from(parts[4], "hex"), expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return crypto.timingSafeEqual(actual, expected);
}

function cookieValue(request, name) {
    const entry = (request.headers.cookie || "").split(";").map(value => value.trim()).find(value => value.startsWith(`${name}=`));
    return entry ? entry.slice(name.length + 1) : "";
}

function setSessionCookie(request, response, token, maxAge = SESSION_DAYS * 24 * 60 * 60) {
    const secure = request.socket.encrypted || process.env.NODE_ENV === "production" ? "; Secure" : "";
    appendSetCookie(response, `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

function appendSetCookie(response, cookie) {
    const current = response.getHeader("Set-Cookie");
    response.setHeader("Set-Cookie", current ? [...(Array.isArray(current) ? current : [current]), cookie] : cookie);
}

function setOAuthStateCookie(request, response, token, maxAge = 600) {
    const secure = request.socket.encrypted || process.env.NODE_ENV === "production" ? "; Secure" : "";
    appendSetCookie(response, `sixtechx_oauth_state=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

function isGoogleConfigured() {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return false;
    try { applicationBaseUrl(); googleRedirectUri(); return true; } catch { return false; }
}

function applicationBaseUrl() {
    const configured = process.env.APP_BASE_URL || (process.env.NODE_ENV === "production" ? "" : "http://127.0.0.1:3000");
    let url;
    try { url = new URL(configured); } catch { throw new HttpError(503, "Set APP_BASE_URL to the deployed application URL."); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new HttpError(503, "APP_BASE_URL must be a valid public web address.");
    if (process.env.NODE_ENV === "production" && url.protocol !== "https:") throw new HttpError(503, "Production sign-in and reset links require an HTTPS APP_BASE_URL.");
    return url.origin;
}

function googleRedirectUri() {
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || `${applicationBaseUrl()}/api/auth/google/callback`;
    let url;
    try { url = new URL(redirectUri); } catch { throw new HttpError(503, "Set a valid GOOGLE_REDIRECT_URI."); }
    if (process.env.NODE_ENV === "production" && url.protocol !== "https:") throw new HttpError(503, "Google sign-in requires an HTTPS redirect URL in production.");
    return url.toString();
}

function googleOAuthClient() {
    return new OAuth2Client(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, googleRedirectUri());
}

function isResetEmailConfigured() {
    if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD || !process.env.SMTP_FROM) return false;
    try { applicationBaseUrl(); return true; } catch { return false; }
}

function sendPasswordResetEmail(address, link) {
    const port = Number(process.env.SMTP_PORT || 587);
    const transport = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: String(process.env.SMTP_SECURE || (port === 465)).toLowerCase() === "true",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
        tls: { minVersion: "TLSv1.2" },
        disableFileAccess: true,
        disableUrlAccess: true,
        pool: true,
        maxConnections: 2,
        maxMessages: 100
    });
    return transport.sendMail({
        from: process.env.SMTP_FROM,
        to: address,
        subject: "Reset your SixTechX Inventory password",
        text: `Use this link to reset your password. It expires in 30 minutes and can only be used once:\n\n${link}\n\nIf you did not request a reset, ignore this email.`,
        html: `<p>Use the button below to reset your SixTechX Inventory password. The link expires in 30 minutes and can only be used once.</p><p><a href="${link}">Reset password</a></p><p>If you did not request a reset, ignore this email.</p>`
    }).finally(() => transport.close());
}

async function createSession(request, response, userId) {
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await db.execute("INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY))", [tokenHash, userId, SESSION_DAYS]);
    setSessionCookie(request, response, token);
}

async function authenticatedUser(request) {
    const token = cookieValue(request, SESSION_COOKIE);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const [[user]] = await db.execute(
        `SELECT u.user_id, u.email, u.display_name, u.role FROM user_sessions s
         JOIN users u ON u.user_id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND u.status = 'active'`, [tokenHash]
    );
    return user || null;
}

async function register(request, response) {
    if (!await allowAuthAttempt(request, "register", 50, 60 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many sign-up attempts. Try again later." });
    const body = await readBody(request);
    const email = normalizeEmail(body.email);
    const displayName = String(body.displayName || "").trim();
    if (!displayName || displayName.length > 120) return sendJSON(response, 400, { error: "Name must be between 1 and 120 characters." });
    const passwordHash = await hashPassword(body.password);
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [result] = await connection.execute("INSERT INTO users (email, display_name, password_hash) VALUES (?, ?, ?)", [email, displayName, passwordHash]);
        const businessName = `${displayName}'s business`.slice(0, 120);
        await connection.execute("INSERT INTO user_settings (user_id, business_name) VALUES (?, ?)", [result.insertId, businessName]);
        await connection.commit();
        await createSession(request, response, result.insertId);
        const [[user]] = await db.execute("SELECT user_id, email, display_name, role FROM users WHERE user_id = ?", [result.insertId]);
        return sendJSON(response, 201, { user: safeUser(user) });
    } catch (error) {
        try { await connection.rollback(); } catch {}
        if (error.code === "ER_DUP_ENTRY") return sendJSON(response, 409, { error: "An account with this email already exists." });
        throw error;
    } finally { connection.release(); }
}

async function login(request, response) {
    if (!await allowAuthAttempt(request, "login", 300, 15 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many sign-in attempts. Try again later." });
    const body = await readBody(request);
    let email;
    try { email = normalizeEmail(body.email); } catch { email = ""; }
    const [[user]] = email ? await db.execute("SELECT user_id, email, display_name, password_hash, role, status FROM users WHERE email = ?", [email]) : [[]];
    const valid = await verifyPassword(body.password, user?.password_hash || dummyPasswordHash);
    if (!user || !valid || user.status !== "active") return sendJSON(response, 401, { error: "Email or password is incorrect." });
    await db.execute("UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE user_id = ?", [user.user_id]);
    await createSession(request, response, user.user_id);
    return sendJSON(response, 200, { user: safeUser(user) });
}

async function logout(request, response) {
    const token = cookieValue(request, SESSION_COOKIE);
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
        const hash = crypto.createHash("sha256").update(token).digest("hex");
        await db.execute("DELETE FROM user_sessions WHERE token_hash = ?", [hash]);
    }
    setSessionCookie(request, response, "", 0);
    return sendJSON(response, 200, { message: "Signed out." });
}

async function authProviders(response) {
    try {
        await db.query("SELECT 1");
        await db.query("SELECT user_id FROM users LIMIT 0");
        await db.query("SELECT scope FROM auth_rate_limits LIMIT 0");
    } catch (error) {
        if (error.code === "ER_NO_SUCH_TABLE" || error.code === "ER_BAD_TABLE_ERROR") {
            return sendJSON(response, 503, { error: "The database schema is not ready. Run npm run migrate against this database, then redeploy." });
        }
        console.error("Database provider check failed:", error.code || error.name || "unknown error");
        return sendJSON(response, 503, { error: "The application cannot reach its database. Check the hosted database host, port, credentials, and TLS settings." });
    }
    return sendJSON(response, 200, { googleEnabled: isGoogleConfigured(), passwordResetEnabled: isResetEmailConfigured() });
}

async function requestPasswordReset(request, response) {
    if (!isResetEmailConfigured()) return sendJSON(response, 503, { error: "Password reset email is not configured. Contact the administrator." });
    if (!await allowAuthAttempt(request, "password-reset", 10, 60 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many requests. Try again later." });
    const body = await readBody(request);
    let email = "";
    try { email = normalizeEmail(body.email); } catch {}
    if (email) {
        const [[user]] = await db.execute("SELECT user_id, email, status FROM users WHERE email = ?", [email]);
        if (user && user.status === "active") {
            const token = crypto.randomBytes(32).toString("base64url");
            const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
            await db.execute("DELETE FROM password_reset_tokens WHERE user_id = ?", [user.user_id]);
            await db.execute("INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 MINUTE))", [tokenHash, user.user_id]);
            const resetUrl = new URL("/", applicationBaseUrl());
            resetUrl.searchParams.set("reset", token);
            try {
                sendPasswordResetEmail(user.email, resetUrl.toString()).catch(async error => {
                    await db.execute("DELETE FROM password_reset_tokens WHERE token_hash = ?", [tokenHash]).catch(() => {});
                    console.error("Password reset email delivery failed:", error.code || "SMTP error");
                });
            } catch (error) {
                await db.execute("DELETE FROM password_reset_tokens WHERE token_hash = ?", [tokenHash]).catch(() => {});
                console.error("Password reset email delivery failed:", error.code || "SMTP error");
            }
        }
    }
    return sendJSON(response, 200, { message: "If an active account uses that email, a password reset link will be sent shortly." });
}

async function resetPassword(request, response) {
    if (!await allowAuthAttempt(request, "password-reset-complete", 20, 15 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many reset attempts. Try again later." });
    const body = await readBody(request);
    const token = String(body.token || "");
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return sendJSON(response, 400, { error: "This reset link is invalid or expired." });
    let passwordHash;
    try { passwordHash = await hashPassword(body.password); }
    catch (error) { return sendJSON(response, error.status || 400, { error: error.message }); }
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[reset]] = await connection.execute(
            "SELECT user_id FROM password_reset_tokens WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP() FOR UPDATE", [tokenHash]
        );
        if (!reset) { await connection.rollback(); return sendJSON(response, 400, { error: "This reset link is invalid or expired." }); }
        await connection.execute("UPDATE users SET password_hash = ? WHERE user_id = ? AND status = 'active'", [passwordHash, reset.user_id]);
        await connection.execute("DELETE FROM password_reset_tokens WHERE user_id = ?", [reset.user_id]);
        await connection.execute("DELETE FROM user_sessions WHERE user_id = ?", [reset.user_id]);
        await connection.commit();
        return sendJSON(response, 200, { message: "Password reset. Sign in with your new password." });
    } catch (error) {
        try { await connection.rollback(); } catch {}
        throw error;
    } finally { connection.release(); }
}

function redirectGoogleResult(response, result) {
    appendSetCookie(response, "sixtechx_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" + (process.env.NODE_ENV === "production" ? "; Secure" : ""));
    response.writeHead(302, { Location: `/?google=${encodeURIComponent(result)}`, "Cache-Control": "no-store" });
    response.end();
}

async function startGoogleSignIn(request, response) {
    if (!isGoogleConfigured()) return sendJSON(response, 503, { error: "Google sign-in is not configured yet." });
    if (!await allowAuthAttempt(request, "google-start", 100, 60 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many sign-in attempts. Try again later." });
    const state = crypto.randomBytes(32).toString("base64url");
    const stateHash = crypto.createHash("sha256").update(state).digest("hex");
    const nonce = crypto.randomBytes(32).toString("base64url");
    const nonceHash = crypto.createHash("sha256").update(nonce).digest("hex");
    const oauth = googleOAuthClient();
    const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
    await db.execute("INSERT INTO oauth_attempts (state_hash, code_verifier, nonce_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE))", [stateHash, codeVerifier, nonceHash]);
    setOAuthStateCookie(request, response, state);
    const authUrl = oauth.generateAuthUrl({
        response_type: "code",
        scope: ["openid", "email", "profile"],
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        prompt: "select_account"
    });
    response.writeHead(302, { Location: authUrl, "Cache-Control": "no-store" });
    response.end();
}

async function finishGoogleSignIn(request, response, url) {
    if (!isGoogleConfigured()) return redirectGoogleResult(response, "unavailable");
    if (url.searchParams.has("error")) return redirectGoogleResult(response, "cancelled");
    const state = String(url.searchParams.get("state") || "");
    const stateCookie = cookieValue(request, "sixtechx_oauth_state");
    if (!state || state.length !== stateCookie.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(stateCookie))) return redirectGoogleResult(response, "failed");

    const stateHash = crypto.createHash("sha256").update(state).digest("hex");
    const connection = await db.getConnection();
    let attempt;
    try {
        await connection.beginTransaction();
        const [[row]] = await connection.execute("SELECT code_verifier, nonce_hash FROM oauth_attempts WHERE state_hash = ? AND expires_at > UTC_TIMESTAMP() FOR UPDATE", [stateHash]);
        if (!row) { await connection.rollback(); return redirectGoogleResult(response, "failed"); }
        attempt = row;
        await connection.execute("DELETE FROM oauth_attempts WHERE state_hash = ?", [stateHash]);
        await connection.commit();
    } catch (error) {
        try { await connection.rollback(); } catch {}
        throw error;
    } finally { connection.release(); }

    try {
        const code = url.searchParams.get("code");
        if (!code || code.length > 2048) return redirectGoogleResult(response, "failed");
        const oauth = googleOAuthClient();
        const { tokens } = await oauth.getToken({ code, codeVerifier: attempt.code_verifier });
        if (!tokens.id_token) return redirectGoogleResult(response, "failed");
        const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID });
        const profile = ticket.getPayload();
        const nonceHash = profile?.nonce ? crypto.createHash("sha256").update(profile.nonce).digest("hex") : "";
        if (!profile?.sub || !profile.email || profile.email_verified !== true || nonceHash !== attempt.nonce_hash) return redirectGoogleResult(response, "failed");
        const email = normalizeEmail(profile.email);
        const connection = await db.getConnection();
        let user;
        try {
            await connection.beginTransaction();
            const [[bySubject]] = await connection.execute("SELECT user_id, email, display_name, role, status FROM users WHERE google_sub = ? FOR UPDATE", [profile.sub]);
            if (bySubject) {
                if (bySubject.status !== "active") { await connection.rollback(); return redirectGoogleResult(response, "failed"); }
                user = bySubject;
            } else {
                const [[byEmail]] = await connection.execute("SELECT user_id, email, display_name, role, status, google_sub FROM users WHERE email = ? FOR UPDATE", [email]);
                if (byEmail) {
                    if (byEmail.status !== "active" || (byEmail.google_sub && byEmail.google_sub !== profile.sub)) { await connection.rollback(); return redirectGoogleResult(response, "failed"); }
                    await connection.execute("UPDATE users SET google_sub = ? WHERE user_id = ?", [profile.sub, byEmail.user_id]);
                    user = byEmail;
                } else {
                    const displayName = String(profile.name || email.split("@")[0]).trim().slice(0, 120) || email;
                    const [created] = await connection.execute("INSERT INTO users (email, display_name, password_hash, google_sub) VALUES (?, ?, NULL, ?)", [email, displayName, profile.sub]);
                    user = { user_id: created.insertId, email, display_name: displayName, role: "user", status: "active" };
                    await connection.execute("INSERT INTO user_settings (user_id, business_name) VALUES (?, ?)", [created.insertId, `${displayName}'s business`.slice(0, 120)]);
                }
            }
            await connection.execute("UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE user_id = ?", [user.user_id]);
            await connection.commit();
        } catch (error) {
            try { await connection.rollback(); } catch {}
            if (error.code === "ER_DUP_ENTRY") return redirectGoogleResult(response, "failed");
            throw error;
        } finally { connection.release(); }

        appendSetCookie(response, `sixtechx_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
        await createSession(request, response, user.user_id);
        response.writeHead(302, { Location: "/?google=success", "Cache-Control": "no-store" });
        response.end();
    } catch (error) {
        console.error("Google sign-in failed:", error.code || "OAuth error");
        return redirectGoogleResult(response, "failed");
    }
}

async function listUsers(request, response, url) {
    const requestedPage = Number(url.searchParams.get("page") || 1);
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, 1000000) : 1;
    const allowedSizes = [10, 25, 50, 100];
    const requestedSize = Number(url.searchParams.get("pageSize") || 25);
    const pageSize = allowedSizes.includes(requestedSize) ? requestedSize : 25;
    const search = String(url.searchParams.get("search") || "").trim().slice(0, 100);
    const where = search ? "WHERE email LIKE ? OR display_name LIKE ?" : "";
    const params = search ? [`%${search}%`, `%${search}%`] : [];
    const [users] = await db.execute(
        `SELECT user_id, email, display_name, role, status, created_at, last_login_at
         FROM users ${where} ORDER BY created_at DESC, user_id DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize]
    );
    const [[filtered]] = await db.execute(`SELECT COUNT(*) AS count FROM users ${where}`, params);
    const [[totals]] = await db.query("SELECT COUNT(*) AS total, SUM(status = 'active') AS active, SUM(status = 'disabled') AS disabled FROM users");
    return sendJSON(response, 200, {
        users: users.map(user => ({ id: Number(user.user_id), email: user.email, displayName: user.display_name, role: user.role, status: user.status, createdAt: user.created_at, lastLoginAt: user.last_login_at })),
        page, pageSize, filteredCount: Number(filtered.count), totalUsers: Number(totals.total), activeUsers: Number(totals.active || 0), disabledUsers: Number(totals.disabled || 0)
    });
}

async function updateUser(request, response, targetId) {
    const body = await readBody(request);
    if (body.role === undefined && body.status === undefined) return sendJSON(response, 400, { error: "Choose a role or account status to update." });
    if (body.role !== undefined && !["admin", "user"].includes(body.role)) return sendJSON(response, 400, { error: "Role must be admin or user." });
    if (body.status !== undefined && !["active", "disabled"].includes(body.status)) return sendJSON(response, 400, { error: "Status must be active or disabled." });

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[target]] = await connection.execute("SELECT user_id, role, status FROM users WHERE user_id = ? FOR UPDATE", [targetId]);
        if (!target) { await connection.rollback(); return sendJSON(response, 404, { error: "User not found." }); }
        const nextRole = body.role ?? target.role;
        const nextStatus = body.status ?? target.status;
        if (target.role === "admin" && target.status === "active" && (nextRole !== "admin" || nextStatus !== "active")) {
            const [admins] = await connection.query("SELECT user_id FROM users WHERE role = 'admin' AND status = 'active' FOR UPDATE");
            if (admins.length <= 1) { await connection.rollback(); return sendJSON(response, 409, { error: "The last active administrator cannot be disabled or changed to a standard user." }); }
        }
        await connection.execute("UPDATE users SET role = ?, status = ? WHERE user_id = ?", [nextRole, nextStatus, targetId]);
        if (nextStatus === "disabled") await connection.execute("DELETE FROM user_sessions WHERE user_id = ?", [targetId]);
        await connection.commit();
        const [[updated]] = await db.execute("SELECT user_id, email, display_name, role, status, created_at, last_login_at FROM users WHERE user_id = ?", [targetId]);
        return sendJSON(response, 200, { user: { id: Number(updated.user_id), email: updated.email, displayName: updated.display_name, role: updated.role, status: updated.status, createdAt: updated.created_at, lastLoginAt: updated.last_login_at } });
    } catch (error) {
        try { await connection.rollback(); } catch {}
        throw error;
    } finally { connection.release(); }
}

function readBody(request) {
    // Vercel pre-parses JSON request bodies and exposes them as `request.body`.
    // Local Node HTTP requests still use the bounded streaming parser below.
    if ("body" in request) {
        try {
            let body = request.body;
            if (Buffer.isBuffer(body)) body = body.toString("utf8");
            if (typeof body === "string") body = body ? JSON.parse(body) : {};
            if (body == null) body = {};
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected an object.");
            if (Buffer.byteLength(JSON.stringify(body), "utf8") > 1_000_000) throw new HttpError(413, "Request body is too large.");
            return Promise.resolve(body);
        } catch (error) {
            return Promise.reject(error instanceof HttpError ? error : new HttpError(400, "Request must contain a valid JSON object."));
        }
    }
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        request.on("data", chunk => {
            if (tooLarge) return;
            size += chunk.length;
            if (size > 1_000_000) {
                tooLarge = true;
                chunks.length = 0;
                reject(new HttpError(413, "Request body is too large."));
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => {
            if (tooLarge) return;
            try {
                const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
                if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected an object.");
                resolve(body);
            } catch { reject(new HttpError(400, "Request must contain a valid JSON object.")); }
        });
        request.on("error", reject);
    });
}

function mapProduct(row) {
    return {
        id: row.product_id, name: row.product_name, category: row.category || "",
        price: Number(row.price), costPrice: row.cost_price === null ? null : Number(row.cost_price),
        stock: Number(row.quantity), lowStockThreshold: Number(row.low_stock_threshold ?? 5),
        archived: Boolean(row.archived), addedAt: row.added_at ? new Date(row.added_at).toISOString() : null
    };
}

function mapSale(row) {
    return {
        id: row.sale_id, product: row.product_name || row.product_label || "Deleted product",
        quantity: Number(row.quantity_sold), unitPrice: Number(row.unit_price),
        unitCost: row.unit_cost === null ? undefined : Number(row.unit_cost),
        revenue: Number(row.revenue ?? row.total_amount ?? 0), total: Number(row.total_amount ?? row.revenue ?? 0),
        totalCost: row.total_cost === null ? undefined : Number(row.total_cost),
        grossProfit: row.gross_profit === null ? undefined : Number(row.gross_profit),
        date: new Date(row.sale_date).toISOString()
    };
}

async function getProducts(connection = db, userId) {
    const [rows] = await connection.query(
        `SELECT p.*, c.category_name AS category FROM products p
         LEFT JOIN categories c ON c.category_id = p.category_id AND c.user_id = p.user_id
         WHERE p.user_id = ? ORDER BY p.product_id`, [userId]
    );
    return rows.map(mapProduct);
}

async function getSales(connection = db, userId) {
    const [rows] = await connection.query(
        `SELECT s.*, p.product_name AS product_label FROM sales s
         LEFT JOIN products p ON p.product_id = s.product_id WHERE s.user_id = ? ORDER BY s.sale_date DESC, s.sale_id DESC`, [userId]
    );
    return rows.map(mapSale);
}

async function getSettings(connection = db, userId) {
    const [[row]] = await connection.execute("SELECT business_name, currency_code, locale, default_low_stock_threshold FROM user_settings WHERE user_id = ?", [userId]);
    if (!row) return { businessName: "SixTechX Solutions", currencyCode: "KES", locale: "en-KE", defaultLowStockThreshold: 5 };
    return { businessName: row.business_name, currencyCode: row.currency_code, locale: row.locale, defaultLowStockThreshold: Number(row.default_low_stock_threshold) };
}

async function saveSettings(request, response) {
    const body = await readBody(request);
    const businessName = String(body.businessName || "").trim();
    const currencyCode = String(body.currencyCode || "").trim().toUpperCase();
    const locale = String(body.locale || "").trim();
    const threshold = Number(body.defaultLowStockThreshold);
    if (!businessName || businessName.length > 120) return sendJSON(response, 400, { error: "Business name must be between 1 and 120 characters." });
    if (!/^[A-Z]{3}$/.test(currencyCode)) return sendJSON(response, 400, { error: "Use a three-letter currency code, such as KES." });
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 1000000) return sendJSON(response, 400, { error: "Default low-stock threshold must be a whole number from 0 to 1,000,000." });
    try { new Intl.NumberFormat(locale, { style: "currency", currency: currencyCode }); }
    catch { return sendJSON(response, 400, { error: "Choose a valid locale and currency combination." }); }
    await db.execute(
        `INSERT INTO user_settings (user_id, business_name, currency_code, locale, default_low_stock_threshold)
         VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE business_name = VALUES(business_name), currency_code = VALUES(currency_code), locale = VALUES(locale), default_low_stock_threshold = VALUES(default_low_stock_threshold)`,
        [request.user.user_id, businessName, currencyCode, locale, threshold]
    );
    return sendJSON(response, 200, { message: "Settings saved.", settings: await getSettings(db, request.user.user_id) });
}

async function categoryId(connection, userId, category) {
    const name = String(category || "").trim();
    if (!name) return null;
    await connection.execute("INSERT INTO categories (user_id, category_name) VALUES (?, ?) ON DUPLICATE KEY UPDATE category_name = VALUES(category_name)", [userId, name]);
    const [[row]] = await connection.execute("SELECT category_id FROM categories WHERE user_id = ? AND category_name = ?", [userId, name]);
    return row.category_id;
}

function validProduct(body, partial = false) {
    const result = {};
    if (!partial || body.name !== undefined) {
        result.name = String(body.name || "").trim();
        if (!result.name || result.name.length > 150) throw new Error("Product name must be between 1 and 150 characters.");
    }
    for (const [field, label, minimum] of [["price", "selling price", 0.01], ["costPrice", "cost price", 0], ["stock", "stock quantity", 0], ["lowStockThreshold", "low-stock threshold", 0]]) {
        if (body[field] === undefined && partial) continue;
        const value = Number(body[field] ?? (field === "lowStockThreshold" ? 5 : NaN));
        if (!Number.isFinite(value) || value < minimum || (field !== "price" && !Number.isInteger(value))) throw new Error(`Valid ${label} required.`);
        result[field] = value;
    }
    if (!partial || body.category !== undefined) {
        result.category = String(body.category || "").trim();
        if (result.category.length > 100) throw new Error("Category must be 100 characters or fewer.");
    }
    if (body.archived !== undefined) result.archived = Boolean(body.archived);
    return result;
}

async function addProduct(request, response, user) {
    const body = await readBody(request);
    let p;
    try { p = validProduct(body); } catch (e) { return sendJSON(response, 400, { error: e.message }); }
    const connection = await db.getConnection();
    try {
        const cat = await categoryId(connection, user.user_id, p.category);
        const [result] = await connection.execute(
            `INSERT INTO products (user_id, product_name, category_id, price, cost_price, quantity, low_stock_threshold, archived, added_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, FALSE, CURRENT_TIMESTAMP(3))`,
            [user.user_id, p.name, cat, p.price, p.costPrice, p.stock, p.lowStockThreshold]
        );
        const [rows] = await connection.execute("SELECT p.*, c.category_name AS category FROM products p LEFT JOIN categories c ON c.category_id = p.category_id AND c.user_id = p.user_id WHERE p.product_id = ? AND p.user_id = ?", [result.insertId, user.user_id]);
        return sendJSON(response, 201, { message: "Product added.", product: mapProduct(rows[0]) });
    } catch (e) {
        if (e.code === "ER_DUP_ENTRY") return sendJSON(response, 409, { error: `Product "${p.name}" already exists.` });
        throw e;
    } finally { connection.release(); }
}

async function updateProduct(request, response, id, user) {
    const body = await readBody(request);
    let p;
    try { p = validProduct(body, true); } catch (e) { return sendJSON(response, 400, { error: e.message }); }
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[existing]] = await connection.execute("SELECT product_id, quantity FROM products WHERE product_id = ? AND user_id = ? FOR UPDATE", [id, user.user_id]);
        if (!existing) { await connection.rollback(); return sendJSON(response, 404, { error: "Product not found." }); }
        const fields = [], values = [];
        if (p.name !== undefined) { fields.push("product_name = ?"); values.push(p.name); }
        if (p.category !== undefined) { fields.push("category_id = ?"); values.push(await categoryId(connection, user.user_id, p.category)); }
        if (p.price !== undefined) { fields.push("price = ?"); values.push(p.price); }
        if (p.costPrice !== undefined) { fields.push("cost_price = ?"); values.push(p.costPrice); }
        if (p.stock !== undefined) { fields.push("quantity = ?"); values.push(p.stock); }
        if (p.lowStockThreshold !== undefined) { fields.push("low_stock_threshold = ?"); values.push(p.lowStockThreshold); }
        if (p.archived !== undefined) { fields.push("archived = ?"); values.push(p.archived); }
        if (fields.length) await connection.execute(`UPDATE products SET ${fields.join(", ")} WHERE product_id = ? AND user_id = ?`, [...values, id, user.user_id]);
        if (p.stock !== undefined && p.stock !== Number(existing.quantity)) {
            const delta = Math.abs(p.stock - Number(existing.quantity));
            const type = p.stock > Number(existing.quantity) ? "RESTOCK" : "ADJUSTMENT";
            await connection.execute(
                "INSERT INTO inventory_transactions (user_id, product_id, transaction_type, quantity, notes) VALUES (?, ?, ?, ?, 'Stock quantity changed from dashboard')",
                [user.user_id, id, type, delta]
            );
        }
        const [rows] = await connection.execute("SELECT p.*, c.category_name AS category FROM products p LEFT JOIN categories c ON c.category_id = p.category_id AND c.user_id = p.user_id WHERE p.product_id = ? AND p.user_id = ?", [id, user.user_id]);
        await connection.commit();
        return sendJSON(response, 200, { message: "Product updated.", product: mapProduct(rows[0]) });
    } catch (e) {
        try { await connection.rollback(); } catch {}
        if (e.code === "ER_DUP_ENTRY") return sendJSON(response, 409, { error: "Product name already exists." });
        throw e;
    } finally { connection.release(); }
}

async function restockProduct(request, response, id, user) {
    const body = await readBody(request);
    const quantity = Number(body.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1) return sendJSON(response, 400, { error: "Enter a whole number of units greater than zero." });

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[product]] = await connection.execute(
            "SELECT product_id, quantity FROM products WHERE product_id = ? AND user_id = ? FOR UPDATE", [id, user.user_id]
        );
        if (!product) { await connection.rollback(); return sendJSON(response, 404, { error: "Product not found." }); }
        const newQuantity = Number(product.quantity) + quantity;
        if (newQuantity > 2147483647) {
            await connection.rollback();
            return sendJSON(response, 400, { error: "That addition exceeds the maximum stock value this product can hold." });
        }
        await connection.execute("UPDATE products SET quantity = ? WHERE product_id = ? AND user_id = ?", [newQuantity, id, user.user_id]);
        await connection.execute(
            "INSERT INTO inventory_transactions (user_id, product_id, transaction_type, quantity, notes) VALUES (?, ?, 'RESTOCK', ?, 'Stock added from dashboard')",
            [user.user_id, id, quantity]
        );
        await connection.commit();
        return sendJSON(response, 200, { message: "Stock added.", quantityAdded: quantity, stock: newQuantity });
    } catch (error) {
        try { await connection.rollback(); } catch {}
        throw error;
    } finally { connection.release(); }
}

async function deleteProduct(response, id, user) {
    const [result] = await db.execute("DELETE FROM products WHERE product_id = ? AND user_id = ?", [id, user.user_id]);
    if (!result.affectedRows) return sendJSON(response, 404, { error: "Product not found." });
    return sendJSON(response, 200, { message: "Product deleted." });
}

async function recordSale(request, response, user) {
    const body = await readBody(request);
    const id = Number(body.productId);
    const quantity = Number(body.quantity);
    if (!Number.isInteger(id) || id < 1) return sendJSON(response, 400, { error: "Select a valid product." });
    if (!Number.isInteger(quantity) || quantity <= 0) return sendJSON(response, 400, { error: "Valid quantity required." });

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [[product]] = await connection.execute("SELECT * FROM products WHERE product_id = ? AND user_id = ? AND archived = FALSE FOR UPDATE", [id, user.user_id]);
        if (!product) { await connection.rollback(); return sendJSON(response, 404, { error: "Product not found." }); }
        if (Number(product.quantity) < quantity) { await connection.rollback(); return sendJSON(response, 400, { error: `Only ${product.quantity} units left.` }); }
        const unitPrice = body.unitPrice === undefined ? Number(product.price) : Number(body.unitPrice);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) { await connection.rollback(); return sendJSON(response, 400, { error: "Valid selling price required." }); }
        const unitCost = product.cost_price === null ? null : Number(product.cost_price);
        const revenue = unitPrice * quantity;
        const totalCost = unitCost === null ? null : unitCost * quantity;
        const profit = totalCost === null ? null : revenue - totalCost;
        await connection.execute("UPDATE products SET quantity = quantity - ? WHERE product_id = ? AND user_id = ?", [quantity, id, user.user_id]);
        const [saleResult] = await connection.execute(
            `INSERT INTO sales (user_id, product_id, product_name, quantity_sold, unit_price, total_amount, unit_cost, revenue, total_cost, gross_profit, sale_date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP(3))`,
            [user.user_id, id, product.product_name, quantity, unitPrice, revenue, unitCost, revenue, totalCost, profit]
        );
        await connection.execute("INSERT INTO inventory_transactions (user_id, product_id, transaction_type, quantity, notes) VALUES (?, ?, 'SALE', ?, ?)", [user.user_id, id, quantity, `Sale #${saleResult.insertId}`]);
        await connection.commit();
        return sendJSON(response, 201, { message: "Sale recorded.", sale: {
            id: saleResult.insertId, product: product.product_name, quantity, unitPrice,
            ...(unitCost === null ? {} : { unitCost, totalCost, grossProfit: profit }),
            revenue, total: revenue, date: new Date().toISOString()
        } });
    } catch (e) {
        try { await connection.rollback(); } catch {}
        throw e;
    } finally { connection.release(); }
}

async function serveStatic(response, requestPath) {
    if (requestPath === "/") requestPath = "/index.html";
    let decoded;
    try { decoded = decodeURIComponent(requestPath); } catch { throw new HttpError(400, "Invalid URL path."); }
    const filePath = path.resolve(publicDirectory, "." + decoded);
    const relativePath = path.relative(publicDirectory, filePath);
    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) throw new HttpError(403, "Forbidden.");
    try {
        const content = await fs.readFile(filePath);
        response.writeHead(200, { "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream", "Cache-Control": "no-store" });
        response.end(content);
    } catch { response.writeHead(404); response.end("File not found"); }
}

async function handleRequest(request, response) {
    try {
        if (process.env.VERCEL !== "1") {
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader("X-Frame-Options", "DENY");
            response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
            response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
            response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
        }
        let requestUrl;
        try { requestUrl = new URL(request.url, `http://${request.headers.host}`); }
        catch { throw new HttpError(400, "Invalid request path."); }
        const requestPath = requestUrl.pathname;
        const googleCallback = requestPath === "/api/auth/google/callback" && request.method === "GET";
        // External email clients open reset links as top-level navigations. The
        // browser marks that GET as cross-site, so enforce origin checks on API
        // calls and state-changing requests rather than static page navigation.
        const isApiRequest = requestPath.startsWith("/api/");
        const isStateChangingRequest = !["GET", "HEAD", "OPTIONS"].includes(request.method);
        const origin = request.headers.origin;
        if (!googleCallback && (isApiRequest || isStateChangingRequest) && origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`) {
            throw new HttpError(403, "Cross-origin requests are not allowed.");
        }
        if (!googleCallback && (isApiRequest || isStateChangingRequest) && request.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Cross-origin requests are not allowed.");
        if (requestPath === "/api/auth/providers" && request.method === "GET") return await authProviders(response);
        if (requestPath === "/api/auth/google" && request.method === "GET") return await startGoogleSignIn(request, response);
        if (requestPath === "/api/auth/google/callback" && request.method === "GET") return await finishGoogleSignIn(request, response, requestUrl);
        if (requestPath === "/api/auth/forgot-password" && request.method === "POST") return await requestPasswordReset(request, response);
        if (requestPath === "/api/auth/reset-password" && request.method === "POST") return await resetPassword(request, response);
        if (requestPath === "/api/auth/register" && request.method === "POST") return await register(request, response);
        if (requestPath === "/api/auth/login" && request.method === "POST") return await login(request, response);
        if (requestPath === "/api/auth/logout" && request.method === "POST") return await logout(request, response);
        if (requestPath === "/api/auth/me" && request.method === "GET") {
            const user = await authenticatedUser(request);
            return user ? sendJSON(response, 200, { user: safeUser(user) }) : sendJSON(response, 401, { error: "Please sign in." });
        }
        if (requestPath.startsWith("/api/")) {
            request.user = await authenticatedUser(request);
            if (!request.user) return sendJSON(response, 401, { error: "Please sign in to continue." });
            if (requestPath.startsWith("/api/admin/") && request.user.role !== "admin") return sendJSON(response, 403, { error: "Administrator access is required." });
        }
        if (requestPath === "/api/data" && request.method === "GET") {
            const [products, sales, settings] = await Promise.all([getProducts(db, request.user.user_id), getSales(db, request.user.user_id), getSettings(db, request.user.user_id)]);
            return sendJSON(response, 200, { products, sales, settings });
        }
        if (requestPath === "/api/settings" && request.method === "GET") return sendJSON(response, 200, await getSettings(db, request.user.user_id));
        if (requestPath === "/api/settings" && request.method === "PUT") return await saveSettings(request, response);
        if (requestPath === "/api/products" && request.method === "POST") return await addProduct(request, response, request.user);
        const restockMatch = requestPath.match(/^\/api\/products\/(\d+)\/restock$/);
        if (restockMatch && request.method === "POST") return await restockProduct(request, response, Number(restockMatch[1]), request.user);
        const match = requestPath.match(/^\/api\/products\/(\d+)$/);
        if (match && request.method === "PUT") return await updateProduct(request, response, Number(match[1]), request.user);
        if (match && request.method === "DELETE") return await deleteProduct(response, Number(match[1]), request.user);
        if (requestPath === "/api/sales" && request.method === "POST") return await recordSale(request, response, request.user);
        if (requestPath === "/api/admin/users" && request.method === "GET") return await listUsers(request, response, new URL(request.url, `http://${request.headers.host}`));
        const adminUserMatch = requestPath.match(/^\/api\/admin\/users\/(\d+)$/);
        if (adminUserMatch && request.method === "PATCH") return await updateUser(request, response, Number(adminUserMatch[1]));
        if (requestPath.startsWith("/api/")) return sendJSON(response, 404, { error: "API route not found." });
        if (request.method !== "GET") { response.writeHead(405); return response.end("Method not allowed"); }
        await serveStatic(response, requestPath);
    } catch (error) {
        console.error("Server error:", error.message);
        if (["ER_NO_SUCH_TABLE", "ER_BAD_TABLE_ERROR"].includes(error.code)) {
            return sendJSON(response, 503, { error: "The database schema is not ready. Run npm run migrate against this database, then redeploy." });
        }
        if (["ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "ER_ACCESS_DENIED_ERROR", "ER_BAD_DB_ERROR", "PROTOCOL_CONNECTION_LOST"].includes(error.code)) {
            return sendJSON(response, 503, { error: "The application cannot reach its database. Check the hosted database host, port, credentials, and TLS settings." });
        }
        const status = error.status || (error.code === "ER_DUP_ENTRY" ? 409 : 500);
        sendJSON(response, status, { error: error.status ? error.message : error.code === "ER_DUP_ENTRY" ? "Product name already exists." : "Server error." });
    }
}

const server = http.createServer(handleRequest);

async function start() {
    await db.query("SELECT 1");
    const sessionCleanup = setInterval(() => {
        db.query("DELETE FROM user_sessions WHERE expires_at <= UTC_TIMESTAMP() LIMIT 1000").catch(error => console.error("Session cleanup failed.", error.code || "database error"));
        db.query("DELETE FROM password_reset_tokens WHERE expires_at <= UTC_TIMESTAMP() LIMIT 1000").catch(error => console.error("Reset token cleanup failed.", error.code || "database error"));
        db.query("DELETE FROM oauth_attempts WHERE expires_at <= UTC_TIMESTAMP() LIMIT 1000").catch(error => console.error("OAuth state cleanup failed.", error.code || "database error"));
        db.query("DELETE FROM auth_rate_limits WHERE expires_at <= UTC_TIMESTAMP() LIMIT 1000").catch(error => console.error("Rate limit cleanup failed.", error.code || "database error"));
    }, 60 * 60 * 1000);
    sessionCleanup.unref();
    server.listen(PORT, HOST, () => console.log(`SixTechX Inventory is ready at http://${HOST}:${PORT}`));
}

if (require.main === module) {
    start().catch(error => {
        console.error("Could not connect to MySQL:", error.message);
        process.exitCode = 1;
    });

    process.on("SIGINT", async () => { server.close(); await db.end(); process.exit(0); });
    process.on("SIGTERM", async () => { server.close(); await db.end(); process.exit(0); });
}

module.exports = handleRequest;
