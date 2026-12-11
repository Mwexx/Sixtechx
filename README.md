# SixTechX Inventory

SixTechX is a multi-user inventory application with a browser frontend, a Node.js API, and MongoDB storage. The frontend and backend are separated so the app can run locally or deploy as Vercel serverless functions.

## Project layout

```text
api/                  Vercel serverless API entry point
backend/
  config/             MongoDB client, connection pool and collection indexes
  database/           Collection initialization, JSON import and administrator setup
  server.js           API handler and local development server
frontend/             Browser app, styles, PWA files and icons
archive/
  legacy-cli/         Earlier standalone prototypes
  legacy-data/        Local JSON import source and old PDF
  pre-mysql/          Pre-database backup
```

Archived business data and backups are excluded from Git. The deployment publishes only `frontend/` as static files; backend source and credentials are not part of the public website.

## Run locally

1. Use Node.js 22 or newer and create a MongoDB Atlas cluster (or use another MongoDB deployment that supports multi-document transactions).
2. Copy `.env.example` to `.env`. In Atlas choose **Connect → Drivers**, copy the Node.js connection string into `MONGODB_URI`, replace the user/password placeholders, and URL-encode special characters in the password. Set `MONGODB_DB_NAME` to the database name you want. Create a database user and configure Atlas Network Access for your deployment. Keep `.env` out of Git.
3. Run `npm run migrate` to create the required collections/indexes and import archived JSON data once, if present.
4. Create or promote the administrator with `npm run admin:create -- sixtechxvii@gmail.com`.
5. Run `npm start`, then open <http://127.0.0.1:3000>.

Local development uses HTTP on loopback. Production traffic must use HTTPS.

## Deploy on Vercel

The root `vercel.json` serves only `frontend/`, routes `/api/*` to the Node.js function in `api/`, sets a 60-second function limit, and applies browser security headers. Vercel provides HTTPS and managed TLS certificates for deployments and verified custom domains. Connect the GitHub repository to Vercel and set its Root Directory to the repository root.

Configure these in Vercel Project Settings → Environment Variables. Set the Atlas connection string as a **Secret** in `MONGODB_URI`; set `MONGODB_DB_NAME` and, optionally, `MONGODB_MAX_POOL_SIZE`. Store credentials as Secret values and apply production secrets only to Production. Add separate test credentials to Preview if preview deployments need access to a database.

- `NODE_ENV=production`
- `MONGODB_URI` — MongoDB Atlas driver connection string (`mongodb+srv://...`)
- `MONGODB_DB_NAME` — optional database name; defaults to `sixtechx_inventory`
- `MONGODB_MAX_POOL_SIZE` — optional maximum connections in each warm Vercel instance; defaults to 5 with no minimum idle connections
- `RATE_LIMIT_HASH_SECRET` as a randomly generated secret so hashed login-rate-limit keys remain private
- `APP_BASE_URL=https://your-production-domain`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI=https://your-production-domain/api/auth/google/callback` if Google sign-in is enabled
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` if email password resets are enabled

The Google OAuth redirect URL must exactly match the URL configured with Google. Use HTTPS URLs for all production integrations. After setting or changing environment variables, redeploy the project. Never put database or OAuth credentials in `frontend/`, browser code, GitHub, or chat.

Before the first production launch, set the Atlas URI in a local `.env`, run `npm run migrate`, and run `npm run admin:create -- sixtechxvii@gmail.com` once. Do not run migrations from a web request. The migration command creates indexes and imports archived JSON data once. It does not automatically copy existing PostgreSQL/Supabase records; export and convert any records you need to keep before switching production traffic.

## MongoDB collections

- `users` — account credentials, role/status, OAuth identity, and embedded business settings.
- `products` — per-user inventory items with category labels, price, cost, stock, and archive state.
- `sales` — per-user sale snapshots and optional product references, so sales history remains readable if a product is removed.
- `inventoryTransactions` — stock adjustment history.
- `userSessions`, `passwordResetTokens`, and `oauthAttempts` — hashed authentication state with expiration indexes.
- `authRateLimits` — atomic per-IP request counters with expiration.
- `appSettings` and `dataMigrations` — application defaults and one-time import status.

MongoDB ObjectId values are returned as strings through the existing API. Stock changes and their audit/sale records use multi-document transactions; use a replica-set or sharded MongoDB deployment (Atlas clusters support this).

The dashboard's **Stock In/Out** report reads this movement history and supports daily, monthly, and yearly filters in the viewer's local time zone. It records opening stock when a product is added, restocks and stock increases as stock in, and sales, stock decreases, and remaining stock removed with a product as stock out. Imported sales are included in movement reports as stock out.

## Hosting and availability

Vercel fits this architecture because its static CDN serves the frontend and its functions run the API without a permanently running Node process. However, Vercel Hobby is limited to personal, non-commercial use; a public business application needs a Vercel plan whose terms allow that use. A free database can work for a prototype, but free quotas and service limits do not provide a dependable 24/7 production commitment.

MongoDB Atlas offers a free shared cluster in supported regions and accounts, subject to current eligibility and resource limits. Review the current limits, backup/recovery options, network access requirements, and availability terms before production use. This app keeps a small reusable client pool per warm Vercel function instance; total Atlas connections still grow with simultaneous instances, so monitor Atlas connection metrics as traffic grows.

Vercel Hobby includes serverless function usage for development and personal projects, but its function quotas and terms are not a production availability guarantee. Render's free web services sleep after 15 minutes without traffic and can take about a minute to wake, so they do not meet a no-sleep 24/7 requirement.

## Security notes

- Browser sessions use `HttpOnly`, `SameSite` cookies and gain the `Secure` flag in production. Vercel enforces HTTPS and the deployment adds HSTS.
- Atlas `mongodb+srv` connections use TLS by default; keep production credentials in Vercel Secrets and do not disable TLS or certificate validation.
- Passwords are stored as salted scrypt hashes; session and reset tokens are stored as hashes.
- API routes authenticate users and scope inventory, sales, and settings to the signed-in account. Administrator routes check the administrator role.
- API responses are not cached by the service worker. Only public frontend files are eligible for the offline shell cache.
- Keep `.env`, local database exports, and backup files out of Git. Rotate credentials immediately if they were ever committed or shared.

## Useful commands

- `npm start` — local development server
- `npm run migrate` — schema setup and one-time JSON import
- `npm run admin:create -- <email>` — create/promote the administrator or reset the admin password

Chart.js is loaded from jsDelivr, so charts need an internet connection. The PDF report uses the browser print dialog; Excel reports are generated in the browser.
