const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { ObjectId } = require("mongodb");
const nodemailer = require("nodemailer");
const { OAuth2Client } = require("google-auth-library");
const db = require("./config/database");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const SESSION_COOKIE = "sixtechx_session";
const SESSION_DAYS = 7;
const MAX_PRODUCT_PRICE = 99999999.99;
const MAX_SALE_AMOUNT = 9999999999.99;
const MAX_INTEGER = 2147483647;
const scrypt = promisify(crypto.scrypt);
const dummyPasswordHash = `scrypt$16384$8$1$${"00".repeat(16)}$${"00".repeat(64)}`;
const projectDirectory = path.join(__dirname, "..");
const publicDirectory = path.join(projectDirectory, "frontend");
const defaultSettings = {
    businessName: "SixTechX Solutions",
    currencyCode: "KES",
    locale: "en-KE",
    defaultLowStockThreshold: 5
};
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
    return { id: user._id.toString(), email: user.email, displayName: user.displayName, role: user.role };
}

function clientIp(request) {
    if (process.env.VERCEL === "1") {
        const forwarded = request.headers["x-forwarded-for"];
        if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
    }
    return request.socket.remoteAddress || "unknown";
}

async function allowAuthAttempt(request, scope, limit, windowMs) {
    const ipHash = crypto.createHmac("sha256", process.env.RATE_LIMIT_HASH_SECRET || process.env.MONGODB_URI)
        .update(clientIp(request)).digest("hex");
    const resetWindow = {
        $or: [
            { $eq: [{ $type: "$windowStartedAt" }, "missing"] },
            { $lte: ["$expiresAt", "$$NOW"] }
        ]
    };
    const collection = db.database.collection("authRateLimits");
    const update = [{
            $set: {
                scope,
                keyHash: ipHash,
                attempts: { $cond: [resetWindow, 1, { $add: ["$attempts", 1] }] },
                windowStartedAt: { $cond: [resetWindow, "$$NOW", "$windowStartedAt"] },
                expiresAt: { $cond: [resetWindow, { $add: ["$$NOW", windowMs] }, "$expiresAt"] }
            }
        }];
    let record;
    try {
        record = await collection.findOneAndUpdate(
            { scope, keyHash: ipHash },
            update,
            { upsert: true, returnDocument: "after" }
        );
    } catch (error) {
        if (error.code !== 11000) throw error;
        record = await collection.findOneAndUpdate(
            { scope, keyHash: ipHash },
            update,
            { returnDocument: "after" }
        );
    }
    if (!record) throw new Error("Could not update the authentication rate limit.");
    return record.attempts <= limit;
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
    await db.database.collection("userSessions").insertOne({
        _id: tokenHash,
        userId,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
    });
    setSessionCookie(request, response, token);
}

async function authenticatedUser(request) {
    const token = cookieValue(request, SESSION_COOKIE);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const database = db.database;
    const session = await database.collection("userSessions").findOne({ _id: tokenHash, expiresAt: { $gt: new Date() } });
    if (!session) return null;
    const user = await database.collection("users").findOne({
        _id: session.userId,
        status: "active"
    }, { projection: { email: 1, displayName: 1, role: 1 } });
    return user || null;
}

async function register(request, response) {
    if (!await allowAuthAttempt(request, "register", 50, 60 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many sign-up attempts. Try again later." });
    const body = await readBody(request);
    const email = normalizeEmail(body.email);
    const displayName = String(body.displayName || "").trim();
    if (!displayName || displayName.length > 120) return sendJSON(response, 400, { error: "Name must be between 1 and 120 characters." });
    const passwordHash = await hashPassword(body.password);
    try {
        const now = new Date();
        const user = {
            _id: new ObjectId(),
            email,
            displayName,
            passwordHash,
            role: "user",
            status: "active",
            createdAt: now,
            lastLoginAt: null,
            settings: {
                ...defaultSettings,
                businessName: `${displayName}'s business`.slice(0, 120),
                updatedAt: now
            }
        };
        await db.withTransaction(session => db.database.collection("users").insertOne(user, { session }));
        const userId = user._id;
        await createSession(request, response, userId);
        return sendJSON(response, 201, { user: safeUser(user) });
    } catch (error) {
        if (error.code === 11000) return sendJSON(response, 409, { error: "An account with this email already exists." });
        throw error;
    }
}

async function login(request, response) {
    if (!await allowAuthAttempt(request, "login", 300, 15 * 60 * 1000)) return sendJSON(response, 429, { error: "Too many sign-in attempts. Try again later." });
    const body = await readBody(request);
    let email;
    try { email = normalizeEmail(body.email); } catch { email = ""; }
    const user = email ? await db.database.collection("users").findOne({ email }) : null;
    const valid = await verifyPassword(body.password, user?.passwordHash || dummyPasswordHash);
    if (!user || !valid || user.status !== "active") return sendJSON(response, 401, { error: "Email or password is incorrect." });
    await db.database.collection("users").updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
    await createSession(request, response, user._id);
    return sendJSON(response, 200, { user: safeUser(user) });
}

async function logout(request, response) {
    const token = cookieValue(request, SESSION_COOKIE);
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
        const hash = crypto.createHash("sha256").update(token).digest("hex");
        await db.database.collection("userSessions").deleteOne({ _id: hash });
    }
    setSessionCookie(request, response, "", 0);
    return sendJSON(response, 200, { message: "Signed out." });
}

async function authProviders(response) {
    try {
        await db.connect();
        const schema = await db.database.collection("appSettings").findOne({ _id: "schema-version" });
        if (!schema) return sendJSON(response, 503, { error: "The database is not initialized. Run npm run migrate against this MongoDB database, then redeploy." });
    } catch (error) {
        console.error("MongoDB provider check failed:", error.code || error.name || "unknown error");
        return sendJSON(response, 503, { error: "The application cannot reach its MongoDB database. Check MONGODB_URI, database access, and network access settings." });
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
        const database = db.database;
        const user = await database.collection("users").findOne({ email }, { projection: { email: 1, status: 1 } });
        if (user && user.status === "active") {
            const token = crypto.randomBytes(32).toString("base64url");
            const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
            const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
            await database.collection("passwordResetTokens").deleteMany({ userId: user._id });
            await database.collection("passwordResetTokens").insertOne({
                _id: tokenHash,
                userId: user._id,
                createdAt: new Date(),
                expiresAt
            });
            const resetUrl = new URL("/", applicationBaseUrl());
            resetUrl.searchParams.set("reset", token);
            try {
                sendPasswordResetEmail(user.email, resetUrl.toString()).catch(async error => {
                    await database.collection("passwordResetTokens").deleteOne({ _id: tokenHash })
                        .catch(cleanupError => console.error("Could not remove failed password-reset token:", cleanupError.code || cleanupError.name || "database error"));
                    console.error("Password reset email delivery failed:", error.code || "SMTP error");
                });
            } catch (error) {
                await database.collection("passwordResetTokens").deleteOne({ _id: tokenHash })
                    .catch(cleanupError => console.error("Could not remove failed password-reset token:", cleanupError.code || cleanupError.name || "database error"));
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
    const database = db.database;
    const resetCompleted = await db.withTransaction(async session => {
        const reset = await database.collection("passwordResetTokens").findOneAndDelete({
            _id: tokenHash,
            expiresAt: { $gt: new Date() }
        }, { session });
        if (!reset) return false;
        const userUpdate = await database.collection("users").updateOne(
            { _id: reset.userId, status: "active" },
            { $set: { passwordHash, updatedAt: new Date() } },
            { session }
        );
        if (!userUpdate.modifiedCount) return false;
        await database.collection("passwordResetTokens").deleteMany({ userId: reset.userId }, { session });
        await database.collection("userSessions").deleteMany({ userId: reset.userId }, { session });
        return true;
    });
    if (!resetCompleted) return sendJSON(response, 400, { error: "This reset link is invalid or expired." });
    return sendJSON(response, 200, { message: "Password reset. Sign in with your new password." });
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
    await db.database.collection("oauthAttempts").insertOne({
        _id: stateHash,
        codeVerifier,
        nonceHash,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000)
    });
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
    const attempt = await db.database.collection("oauthAttempts").findOneAndDelete({
        _id: stateHash,
        expiresAt: { $gt: new Date() }
    });
    if (!attempt) return redirectGoogleResult(response, "failed");

    try {
        const code = url.searchParams.get("code");
        if (!code || code.length > 2048) return redirectGoogleResult(response, "failed");
        const oauth = googleOAuthClient();
        const { tokens } = await oauth.getToken({ code, codeVerifier: attempt.codeVerifier });
        if (!tokens.id_token) return redirectGoogleResult(response, "failed");
        const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID });
        const profile = ticket.getPayload();
        const nonceHash = profile?.nonce ? crypto.createHash("sha256").update(profile.nonce).digest("hex") : "";
        if (!profile?.sub || !profile.email || profile.email_verified !== true || nonceHash !== attempt.nonceHash) return redirectGoogleResult(response, "failed");
        const email = normalizeEmail(profile.email);
        try {
            const user = await db.withTransaction(async session => {
                const users = db.database.collection("users");
                let account = await users.findOne({ googleSub: profile.sub }, { session });
                if (account) {
                    if (account.status !== "active") return null;
                } else {
                    account = await users.findOne({ email }, { session });
                    if (account) {
                        if (account.status !== "active" || (account.googleSub && account.googleSub !== profile.sub)) return null;
                        await users.updateOne({ _id: account._id }, { $set: { googleSub: profile.sub } }, { session });
                        account.googleSub = profile.sub;
                    } else {
                        const displayName = String(profile.name || email.split("@")[0]).trim().slice(0, 120) || email;
                        account = {
                            _id: new ObjectId(),
                            email,
                            displayName,
                            passwordHash: null,
                            googleSub: profile.sub,
                            role: "user",
                            status: "active",
                            createdAt: new Date(),
                            lastLoginAt: null,
                            settings: {
                                ...defaultSettings,
                                businessName: `${displayName}'s business`.slice(0, 120),
                                updatedAt: new Date()
                            }
                        };
                        await users.insertOne(account, { session });
                    }
                }
                account.lastLoginAt = new Date();
                await users.updateOne({ _id: account._id }, { $set: { lastLoginAt: account.lastLoginAt } }, { session });
                return account;
            });
            if (!user) return redirectGoogleResult(response, "failed");
            appendSetCookie(response, `sixtechx_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
            await createSession(request, response, user._id);
            response.writeHead(302, { Location: "/?google=success", "Cache-Control": "no-store" });
            response.end();
        } catch (error) {
            if (error.code === 11000) return redirectGoogleResult(response, "failed");
            throw error;
        }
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
    const filter = search
        ? { $or: [{ email: { $regex: escapeRegex(search), $options: "i" } }, { displayName: { $regex: escapeRegex(search), $options: "i" } }] }
        : {};
    const usersCollection = db.database.collection("users");
    const [users, filteredCount, totalUsers, activeUsers, disabledUsers] = await Promise.all([
        usersCollection.find(filter, {
            projection: { email: 1, displayName: 1, role: 1, status: 1, createdAt: 1, lastLoginAt: 1 }
        }).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
        usersCollection.countDocuments(filter),
        usersCollection.countDocuments(),
        usersCollection.countDocuments({ status: "active" }),
        usersCollection.countDocuments({ status: "disabled" })
    ]);
    return sendJSON(response, 200, {
        users: users.map(user => ({
            id: user._id.toString(), email: user.email, displayName: user.displayName,
            role: user.role, status: user.status, createdAt: user.createdAt, lastLoginAt: user.lastLoginAt
        })),
        page, pageSize, filteredCount, totalUsers, activeUsers, disabledUsers
    });
}

async function updateUser(request, response, targetId) {
    const body = await readBody(request);
    if (body.role === undefined && body.status === undefined) return sendJSON(response, 400, { error: "Choose a role or account status to update." });
    if (body.role !== undefined && !["admin", "user"].includes(body.role)) return sendJSON(response, 400, { error: "Role must be admin or user." });
    if (body.status !== undefined && !["active", "disabled"].includes(body.status)) return sendJSON(response, 400, { error: "Status must be active or disabled." });

    let id;
    try { id = parseObjectId(targetId); }
    catch (error) { return sendJSON(response, 400, { error: error.message }); }
    const database = db.database;
    try {
        const updated = await db.withTransaction(async session => {
            await database.collection("appSettings").updateOne(
                { _id: "admin-role-lock" }, { $inc: { version: 1 } }, { upsert: true, session }
            );
            const users = database.collection("users");
            const target = await users.findOne({ _id: id }, { session });
            if (!target) return null;
            const nextRole = body.role ?? target.role;
            const nextStatus = body.status ?? target.status;
            if (target.role === "admin" && target.status === "active" && (nextRole !== "admin" || nextStatus !== "active")) {
                if (await users.countDocuments({ role: "admin", status: "active" }, { session }) <= 1) {
                    throw new HttpError(409, "The last active administrator cannot be disabled or changed to a standard user.");
                }
            }
            await users.updateOne({ _id: id }, { $set: { role: nextRole, status: nextStatus } }, { session });
            if (nextStatus === "disabled") {
                await database.collection("userSessions").deleteMany({ userId: id }, { session });
            }
            return { ...target, role: nextRole, status: nextStatus };
        });
        if (!updated) return sendJSON(response, 404, { error: "User not found." });
        return sendJSON(response, 200, { user: {
            id: updated._id.toString(), email: updated.email, displayName: updated.displayName,
            role: updated.role, status: updated.status, createdAt: updated.createdAt, lastLoginAt: updated.lastLoginAt
        } });
    } catch (error) {
        if (error.status) return sendJSON(response, error.status, { error: error.message });
        throw error;
    }
}

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseObjectId(value) {
    if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
        throw new HttpError(400, "Select a valid record.");
    }
    return new ObjectId(value);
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
        id: row._id.toString(), name: row.productName, category: row.category || "",
        price: Number(row.price), costPrice: row.costPrice === null ? null : Number(row.costPrice),
        stock: Number(row.quantity), lowStockThreshold: Number(row.lowStockThreshold ?? 5),
        archived: Boolean(row.archived), addedAt: row.addedAt ? new Date(row.addedAt).toISOString() : null
    };
}

function mapSale(row) {
    return {
        id: row._id.toString(), product: row.productName || "Deleted product",
        quantity: Number(row.quantitySold), unitPrice: Number(row.unitPrice),
        unitCost: row.unitCost === null ? undefined : Number(row.unitCost),
        revenue: Number(row.revenue ?? row.totalAmount ?? 0), total: Number(row.totalAmount ?? row.revenue ?? 0),
        totalCost: row.totalCost === null ? undefined : Number(row.totalCost),
        grossProfit: row.grossProfit === null ? undefined : Number(row.grossProfit),
        date: new Date(row.saleDate).toISOString()
    };
}

async function getProducts(userId) {
    const records = await db.database.collection("products")
        .find({ userId }).sort({ _id: 1 }).toArray();
    return records.map(mapProduct);
}

async function getSales(userId) {
    const records = await db.database.collection("sales")
        .find({ userId }).sort({ saleDate: -1, _id: -1 }).toArray();
    return records.map(mapSale);
}

function localCalendarDate(year, month, day, timeZone) {
    let timestamp = Date.UTC(year, month - 1, day);
    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    });
    const target = Date.UTC(year, month - 1, day);
    for (let attempt = 0; attempt < 3; attempt++) {
        const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map(part => [part.type, part.value]));
        const represented = Date.UTC(
            Number(parts.year),
            Number(parts.month) - 1,
            Number(parts.day),
            Number(parts.hour),
            Number(parts.minute),
            Number(parts.second)
        );
        const adjustment = target - represented;
        timestamp += adjustment;
        if (adjustment === 0) break;
    }
    return new Date(timestamp);
}

function inventoryTransactionRange(requestUrl) {
    const period = requestUrl.searchParams.get("period") || "month";
    const value = requestUrl.searchParams.get("date") || "";
    const timeZone = requestUrl.searchParams.get("timeZone") || "UTC";
    let year;
    let month = 1;
    let day = 1;
    if (period === "day" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        [year, month, day] = value.split("-").map(Number);
        const selected = new Date(Date.UTC(year, month - 1, day));
        if (selected.toISOString().slice(0, 10) !== value) year = NaN;
    } else if (period === "month" && /^\d{4}-\d{2}$/.test(value)) {
        [year, month] = value.split("-").map(Number);
        if (month < 1 || month > 12) year = NaN;
    } else if (period === "year" && /^\d{4}$/.test(value)) {
        year = Number(value);
    }

    if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || !Number.isInteger(day)) {
        throw new HttpError(400, "Select a valid day, month, or year.");
    }

    try { new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date()); }
    catch { throw new HttpError(400, "Choose a valid time zone."); }

    const next = new Date(Date.UTC(year, month - 1, day));
    if (period === "day") next.setUTCDate(next.getUTCDate() + 1);
    else if (period === "month") next.setUTCMonth(next.getUTCMonth() + 1);
    else next.setUTCFullYear(next.getUTCFullYear() + 1);
    const start = localCalendarDate(year, month, day, timeZone);
    const end = localCalendarDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone);
    return { period, start, end };
}

async function getInventoryTransactions(userId, requestUrl) {
    const { start, end } = inventoryTransactionRange(requestUrl);
    const requestedDirection = requestUrl.searchParams.get("direction");
    const direction = ["IN", "OUT"].includes(requestedDirection) ? requestedDirection : null;
    const dateRange = { $gte: start, $lt: end };
    const movementCollection = db.database.collection("inventoryTransactions");
    const salesCollection = db.database.collection("sales");
    const [movementResults, importedSaleResults] = await Promise.all([
        movementCollection.aggregate([
            { $match: { userId, transactionDate: dateRange } },
            { $addFields: {
                movementDirection: {
                    $ifNull: ["$movementDirection", {
                        $switch: {
                            branches: [
                                { case: { $eq: ["$transactionType", "RESTOCK"] }, then: "IN" },
                                { case: { $eq: ["$transactionType", "SALE"] }, then: "OUT" },
                                { case: { $eq: ["$transactionType", "ADJUSTMENT"] }, then: "OUT" }
                            ],
                            default: "OTHER"
                        }
                    }]
                }
            } },
            ...(direction ? [{ $match: { movementDirection: direction } }] : []),
            { $facet: {
                summary: [{ $group: {
                    _id: null,
                    stockIn: { $sum: { $cond: [{ $eq: ["$movementDirection", "IN"] }, "$quantity", 0] } },
                    stockOut: { $sum: { $cond: [{ $eq: ["$movementDirection", "OUT"] }, "$quantity", 0] } },
                    stockInTransactions: { $sum: { $cond: [{ $eq: ["$movementDirection", "IN"] }, 1, 0] } },
                    stockOutTransactions: { $sum: { $cond: [{ $eq: ["$movementDirection", "OUT"] }, 1, 0] } },
                    transactionCount: { $sum: 1 }
                } }],
                transactions: [
                    { $sort: { transactionDate: -1, _id: -1 } },
                    { $limit: 501 },
                    { $project: {
                        _id: 1,
                        productId: 1,
                        productName: 1,
                        transactionType: 1,
                        movementDirection: 1,
                        quantity: 1,
                        transactionDate: 1,
                        notes: 1
                    } }
                ]
            } }
        ]).toArray(),
        direction === "IN" ? Promise.resolve([]) : salesCollection.aggregate([
            { $match: { userId, imported: true, saleDate: dateRange } },
            { $facet: {
                summary: [{ $group: {
                    _id: null,
                    stockOut: { $sum: "$quantitySold" },
                    stockOutTransactions: { $sum: 1 },
                    transactionCount: { $sum: 1 }
                } }],
                transactions: [
                    { $sort: { saleDate: -1, _id: -1 } },
                    { $limit: 501 },
                    { $project: {
                        _id: 1,
                        productId: 1,
                        productName: 1,
                        quantity: "$quantitySold",
                        transactionDate: "$saleDate",
                        notes: { $literal: "Imported sale" }
                    } }
                ]
            } }
        ]).toArray()
    ]);

    const movements = movementResults[0] || {};
    const importedSales = importedSaleResults[0] || {};
    const movementSummary = movements.summary?.[0] || {};
    const importedSummary = importedSales.summary?.[0] || {};
    const records = [
        ...(movements.transactions || []),
        ...(importedSales.transactions || []).map(record => ({
            ...record,
            transactionType: "SALE",
            movementDirection: "OUT"
        }))
    ].sort((a, b) => new Date(b.transactionDate) - new Date(a.transactionDate) || String(b._id).localeCompare(String(a._id)));
    const hasMore = records.length > 500;
    const visibleRecords = records.slice(0, 500);
    const productIds = [...new Map(visibleRecords
        .filter(record => !record.productName && record.productId)
        .map(record => [record.productId.toString(), record.productId])).values()];
    const productsById = productIds.length
        ? await db.database.collection("products")
            .find({ userId, _id: { $in: productIds } }, { projection: { productName: 1 } })
            .toArray()
        : [];
    const productNames = new Map(productsById.map(product => [product._id.toString(), product.productName]));

    return {
        summary: {
            stockIn: Number(movementSummary.stockIn || 0),
            stockOut: Number(movementSummary.stockOut || 0) + Number(importedSummary.stockOut || 0),
            stockInTransactions: Number(movementSummary.stockInTransactions || 0),
            stockOutTransactions: Number(movementSummary.stockOutTransactions || 0) + Number(importedSummary.stockOutTransactions || 0),
            transactionCount: Number(movementSummary.transactionCount || 0) + Number(importedSummary.transactionCount || 0)
        },
        hasMore,
        transactions: visibleRecords.map(record => ({
            id: record._id.toString(),
            product: record.productName || productNames.get(record.productId?.toString()) || "Deleted product",
            direction: record.movementDirection || "OTHER",
            type: record.transactionType || "SALE",
            quantity: Number(record.quantity),
            date: new Date(record.transactionDate).toISOString(),
            notes: record.notes || ""
        }))
    };
}

async function getSettings(userId) {
    const user = await db.database.collection("users").findOne(
        { _id: userId },
        { projection: { settings: 1 } }
    );
    if (!user?.settings) return { ...defaultSettings };
    return {
        businessName: user.settings.businessName,
        currencyCode: user.settings.currencyCode,
        locale: user.settings.locale,
        defaultLowStockThreshold: Number(user.settings.defaultLowStockThreshold)
    };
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
    await db.database.collection("users").updateOne(
        { _id: request.user._id },
        { $set: {
            "settings.businessName": businessName,
            "settings.currencyCode": currencyCode,
            "settings.locale": locale,
            "settings.defaultLowStockThreshold": threshold,
            "settings.updatedAt": new Date()
        } }
    );
    return sendJSON(response, 200, { message: "Settings saved.", settings: await getSettings(request.user._id) });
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
        if ((field === "price" || field === "costPrice") && value > MAX_PRODUCT_PRICE) {
            throw new Error(`${label[0].toUpperCase()}${label.slice(1)} must not exceed ${MAX_PRODUCT_PRICE}.`);
        }
        if ((field === "stock" || field === "lowStockThreshold") && value > MAX_INTEGER) {
            throw new Error(`${label[0].toUpperCase()}${label.slice(1)} must not exceed ${MAX_INTEGER}.`);
        }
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
    const now = new Date();
    const product = {
        _id: new ObjectId(),
        userId: user._id,
        productName: p.name,
        category: p.category,
        price: p.price,
        costPrice: p.costPrice,
        quantity: p.stock,
        lowStockThreshold: p.lowStockThreshold,
        archived: false,
        addedAt: now,
        createdAt: now,
        updatedAt: now
    };
    try {
        await db.withTransaction(async session => {
            await db.database.collection("products").insertOne(product, { session });
            if (p.stock > 0) {
                await db.database.collection("inventoryTransactions").insertOne({
                    _id: new ObjectId(),
                    userId: user._id,
                    productId: product._id,
                    productName: product.productName,
                    transactionType: "RESTOCK",
                    movementDirection: "IN",
                    quantity: p.stock,
                    transactionDate: now,
                    notes: "Opening stock recorded when product was added"
                }, { session });
            }
        });
        return sendJSON(response, 201, { message: "Product added.", product: mapProduct(product) });
    } catch (e) {
        if (e.code === 11000) return sendJSON(response, 409, { error: `Product "${p.name}" already exists.` });
        throw e;
    }
}

async function updateProduct(request, response, id, user) {
    const body = await readBody(request);
    let p;
    try { p = validProduct(body, true); } catch (e) { return sendJSON(response, 400, { error: e.message }); }
    try {
        const productId = parseObjectId(id);
        const product = await db.withTransaction(async session => {
            const productsCollection = db.database.collection("products");
            const existing = await productsCollection.findOne(
                { _id: productId, userId: user._id },
                { session }
            );
            if (!existing) return null;

            const updates = { updatedAt: new Date() };
            if (p.name !== undefined) updates.productName = p.name;
            if (p.category !== undefined) updates.category = p.category;
            if (p.price !== undefined) updates.price = p.price;
            if (p.costPrice !== undefined) updates.costPrice = p.costPrice;
            if (p.stock !== undefined) updates.quantity = p.stock;
            if (p.lowStockThreshold !== undefined) updates.lowStockThreshold = p.lowStockThreshold;
            if (p.archived !== undefined) updates.archived = p.archived;
            await productsCollection.updateOne({ _id: productId, userId: user._id }, { $set: updates }, { session });

            if (p.stock !== undefined && p.stock !== Number(existing.quantity)) {
                const stockIncreased = p.stock > Number(existing.quantity);
                await db.database.collection("inventoryTransactions").insertOne({
                    _id: new ObjectId(),
                    userId: user._id,
                    productId,
                    productName: updates.productName || existing.productName,
                    transactionType: stockIncreased ? "RESTOCK" : "ADJUSTMENT",
                    movementDirection: stockIncreased ? "IN" : "OUT",
                    quantity: Math.abs(p.stock - Number(existing.quantity)),
                    transactionDate: new Date(),
                    notes: "Stock quantity changed from dashboard"
                }, { session });
            }
            return { ...existing, ...updates };
        });
        if (!product) return sendJSON(response, 404, { error: "Product not found." });
        return sendJSON(response, 200, { message: "Product updated.", product: mapProduct(product) });
    } catch (e) {
        if (e.code === 11000) return sendJSON(response, 409, { error: "Product name already exists." });
        if (e.status) return sendJSON(response, e.status, { error: e.message });
        throw e;
    }
}

async function restockProduct(request, response, id, user) {
    const body = await readBody(request);
    const quantity = Number(body.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1) return sendJSON(response, 400, { error: "Enter a whole number of units greater than zero." });

    let productId;
    try { productId = parseObjectId(id); }
    catch (error) { return sendJSON(response, 400, { error: error.message }); }

    const outcome = await db.withTransaction(async session => {
        const product = await db.database.collection("products").findOneAndUpdate(
            { _id: productId, userId: user._id, quantity: { $lte: 2147483647 - quantity } },
            { $inc: { quantity }, $set: { updatedAt: new Date() } },
            { returnDocument: "after", session }
        );
        if (!product) {
            const exists = await db.database.collection("products").findOne(
                { _id: productId, userId: user._id },
                { projection: { _id: 1 }, session }
            );
            return { notFound: !exists, exceedsMaximum: Boolean(exists) };
        }
        await db.database.collection("inventoryTransactions").insertOne({
            _id: new ObjectId(),
            userId: user._id,
            productId,
            transactionType: "RESTOCK",
            movementDirection: "IN",
            productName: product.productName,
            quantity,
            transactionDate: new Date(),
            notes: "Stock added from dashboard"
        }, { session });
        return { stock: product.quantity };
    });
    if (outcome.notFound) return sendJSON(response, 404, { error: "Product not found." });
    if (outcome.exceedsMaximum) return sendJSON(response, 400, { error: "That addition exceeds the maximum stock value this product can hold." });
    return sendJSON(response, 200, { message: "Stock added.", quantityAdded: quantity, stock: outcome.stock });
}

async function deleteProduct(response, id, user) {
    let productId;
    try { productId = parseObjectId(id); }
    catch (error) { return sendJSON(response, 400, { error: error.message }); }
    const deleted = await db.withTransaction(async session => {
        const productsCollection = db.database.collection("products");
        const product = await productsCollection.findOne({ _id: productId, userId: user._id }, { session });
        if (!product) return false;
        const result = await productsCollection.deleteOne({ _id: productId, userId: user._id }, { session });
        if (!result.deletedCount) return false;
        if (Number(product.quantity) > 0) {
            await db.database.collection("inventoryTransactions").insertOne({
                _id: new ObjectId(),
                userId: user._id,
                productId,
                productName: product.productName,
                transactionType: "ADJUSTMENT",
                movementDirection: "OUT",
                quantity: Number(product.quantity),
                transactionDate: new Date(),
                notes: "Remaining stock removed when product was deleted"
            }, { session });
        }
        await db.database.collection("sales").updateMany(
            { userId: user._id, productId },
            { $set: { productId: null } },
            { session }
        );
        return true;
    });
    if (!deleted) return sendJSON(response, 404, { error: "Product not found." });
    return sendJSON(response, 200, { message: "Product deleted." });
}

async function recordSale(request, response, user) {
    const body = await readBody(request);
    let productId;
    try { productId = parseObjectId(body.productId); }
    catch { return sendJSON(response, 400, { error: "Select a valid product." }); }
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) return sendJSON(response, 400, { error: "Valid quantity required." });

    let outcome;
    try {
        outcome = await db.withTransaction(async session => {
        const productsCollection = db.database.collection("products");
        const product = await productsCollection.findOne(
            { _id: productId, userId: user._id, archived: false },
            { session }
        );
        if (!product) return { error: "not-found" };
        if (Number(product.quantity) < quantity) return { error: "insufficient-stock", stock: Number(product.quantity) };
        const unitPrice = body.unitPrice === undefined ? Number(product.price) : Number(body.unitPrice);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0 || unitPrice > MAX_PRODUCT_PRICE) return { error: "invalid-price" };
        const revenue = unitPrice * quantity;
        const unitCost = product.costPrice === null ? null : Number(product.costPrice);
        const totalCost = unitCost === null ? null : unitCost * quantity;
        if (revenue > MAX_SALE_AMOUNT || totalCost > MAX_SALE_AMOUNT) return { error: "amount-too-large" };
        const updated = await productsCollection.updateOne(
            { _id: productId, userId: user._id, archived: false, quantity: { $gte: quantity } },
            { $inc: { quantity: -quantity }, $set: { updatedAt: new Date() } },
            { session }
        );
        if (!updated.modifiedCount) return { error: "insufficient-stock", stock: Number(product.quantity) };
        const profit = totalCost === null ? null : revenue - totalCost;
        const saleId = new ObjectId();
        const saleDate = new Date();
        await db.database.collection("sales").insertOne({
            _id: saleId,
            userId: user._id,
            productId,
            productName: product.productName,
            quantitySold: quantity,
            unitPrice,
            totalAmount: revenue,
            unitCost,
            revenue,
            totalCost,
            grossProfit: profit,
            saleDate
        }, { session });
        await db.database.collection("inventoryTransactions").insertOne({
            _id: new ObjectId(),
            userId: user._id,
            productId,
            transactionType: "SALE",
            movementDirection: "OUT",
            productName: product.productName,
            quantity,
            transactionDate: saleDate,
            notes: `Sale #${saleId}`
        }, { session });
        return {
            id: saleId.toString(),
            product: product.productName,
            quantity,
            unitPrice,
            unitCost,
            totalCost,
            grossProfit: profit,
            revenue,
            saleDate
        };
        });
    } catch (error) {
        if (error.code === 11000) return sendJSON(response, 409, { error: "A sale with these details already exists." });
        throw error;
    }
    if (outcome.error === "not-found") return sendJSON(response, 404, { error: "Product not found." });
    if (outcome.error === "insufficient-stock") return sendJSON(response, 400, { error: `Only ${outcome.stock} units left.` });
    if (outcome.error === "invalid-price") return sendJSON(response, 400, { error: "Valid selling price required." });
    if (outcome.error === "amount-too-large") return sendJSON(response, 400, { error: "Sale amount exceeds the maximum supported value." });
    return sendJSON(response, 201, { message: "Sale recorded.", sale: {
            id: outcome.id, product: outcome.product, quantity: outcome.quantity, unitPrice: outcome.unitPrice,
            ...(outcome.unitCost === null ? {} : { unitCost: outcome.unitCost, totalCost: outcome.totalCost, grossProfit: outcome.grossProfit }),
            revenue: outcome.revenue, total: outcome.revenue, date: outcome.saleDate.toISOString()
        } });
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
        const isApiRequest = requestPath.startsWith("/api/");
        if (isApiRequest) {
            await db.connect();
            if (requestPath !== "/api/auth/providers" && !await db.isSchemaReady()) {
                return sendJSON(response, 503, { error: "The MongoDB database is not initialized. Run npm run migrate against this database, then redeploy." });
            }
        }
        const googleCallback = requestPath === "/api/auth/google/callback" && request.method === "GET";
        // External email clients open reset links as top-level navigations. The
        // browser marks that GET as cross-site, so enforce origin checks on API
        // calls and state-changing requests rather than static page navigation.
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
            const [products, sales, settings] = await Promise.all([
                getProducts(request.user._id),
                getSales(request.user._id),
                getSettings(request.user._id)
            ]);
            return sendJSON(response, 200, { products, sales, settings });
        }
        if (requestPath === "/api/inventory-transactions" && request.method === "GET") {
            return sendJSON(response, 200, await getInventoryTransactions(request.user._id, requestUrl));
        }
        if (requestPath === "/api/settings" && request.method === "GET") return sendJSON(response, 200, await getSettings(request.user._id));
        if (requestPath === "/api/settings" && request.method === "PUT") return await saveSettings(request, response);
        if (requestPath === "/api/products" && request.method === "POST") return await addProduct(request, response, request.user);
        const restockMatch = requestPath.match(/^\/api\/products\/([a-f\d]{24})\/restock$/i);
        if (restockMatch && request.method === "POST") return await restockProduct(request, response, restockMatch[1], request.user);
        const match = requestPath.match(/^\/api\/products\/([a-f\d]{24})$/i);
        if (match && request.method === "PUT") return await updateProduct(request, response, match[1], request.user);
        if (match && request.method === "DELETE") return await deleteProduct(response, match[1], request.user);
        if (requestPath === "/api/sales" && request.method === "POST") return await recordSale(request, response, request.user);
        if (requestPath === "/api/admin/users" && request.method === "GET") return await listUsers(request, response, new URL(request.url, `http://${request.headers.host}`));
        const adminUserMatch = requestPath.match(/^\/api\/admin\/users\/([a-f\d]{24})$/i);
        if (adminUserMatch && request.method === "PATCH") return await updateUser(request, response, adminUserMatch[1]);
        if (requestPath.startsWith("/api/")) return sendJSON(response, 404, { error: "API route not found." });
        if (request.method !== "GET") { response.writeHead(405); return response.end("Method not allowed"); }
        await serveStatic(response, requestPath);
    } catch (error) {
        console.error("Server error:", error.message);
        if (["MongoServerSelectionError", "MongoNetworkError", "MongoNetworkTimeoutError"].includes(error.name)
            || (error.name === "MongoServerError" && [13, 18, 8000].includes(error.code))) {
            return sendJSON(response, 503, { error: "The application cannot reach MongoDB. Check MONGODB_URI, Atlas network access, and database credentials." });
        }
        const status = error.status || (error.code === 11000 ? 409 : 500);
        sendJSON(response, status, { error: error.status ? error.message : error.code === 11000 ? "A record with these details already exists." : "Server error." });
    }
}

const server = http.createServer(handleRequest);

async function start() {
    await db.connect();
    server.listen(PORT, HOST, () => console.log(`SixTechX Inventory is ready at http://${HOST}:${PORT}`));
}

if (require.main === module) {
    start().catch(error => {
        console.error("Could not connect to MongoDB:", error.message);
        process.exitCode = 1;
    });

    process.on("SIGINT", async () => { server.close(); await db.close(); process.exit(0); });
    process.on("SIGTERM", async () => { server.close(); await db.close(); process.exit(0); });
}

module.exports = handleRequest;
