# SixTechX Inventory

SixTechX is a multi-user inventory application with a browser frontend, a Node.js API, and a MySQL-compatible database. The frontend and backend are separated so the app can run locally or deploy as Vercel serverless functions.

## Project layout

```text
api/                  Vercel serverless API entry point
backend/
  config/             Database connection and TLS configuration
  database/           Schema, migrations, administrator setup
  server.js           API handler and local development server
frontend/             Browser app, styles, PWA files and icons
archive/
  legacy-cli/         Earlier standalone prototypes
  legacy-data/        Local JSON import source and old PDF
  pre-mysql/          Pre-database backup
```

Archived business data and backups are excluded from Git. The deployment publishes only `frontend/` as static files; backend source and credentials are not part of the public website.

## Run locally

1. Use Node.js 22 or newer and MySQL 8 or a compatible MySQL service.
2. Copy `.env.example` to `.env`, then fill in the database credentials. The `.env` file is ignored by Git.
3. Run `npm run migrate` to create or update the database schema and import the archived JSON data once, if needed.
4. Create or promote the administrator with `npm run admin:create -- sixtechxvii@gmail.com`.
5. Run `npm start`, then open <http://127.0.0.1:3000>.

Local development uses HTTP on loopback. Production traffic must use HTTPS.

## Deploy on Vercel

The root `vercel.json` serves only `frontend/`, routes `/api/*` to the Node.js function in `api/`, sets a 60-second function limit, and applies browser security headers. Vercel provides HTTPS and managed TLS certificates for deployments and verified custom domains. Connect the GitHub repository to Vercel and set its Root Directory to the repository root.

Configure these in Vercel Project Settings → Environment Variables. Store credentials as **Secret** values and apply production secrets only to Production. Add separate test credentials to Preview if preview deployments need access to a database.

- `NODE_ENV=production`
- `SIXTECHX_DB_HOST`, `SIXTECHX_DB_PORT`, `SIXTECHX_DB_USER`, `SIXTECHX_DB_PASSWORD`, and `SIXTECHX_DB_NAME`
- `SIXTECHX_DB_TLS=true`; set `SIXTECHX_DB_SSL_CA` only if your database provider requires a custom CA certificate
- `RATE_LIMIT_HASH_SECRET` as a randomly generated secret so hashed login-rate-limit keys remain private
- `APP_BASE_URL=https://your-production-domain`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI=https://your-production-domain/api/auth/google/callback` if Google sign-in is enabled
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` if email password resets are enabled

The Google OAuth redirect URL must exactly match the URL configured with Google. Use HTTPS URLs for all production integrations. After setting or changing environment variables, redeploy the project. Never put database or OAuth credentials in `frontend/`, browser code, GitHub, or chat.

Before the first production launch, point a local copy of `.env` at the production database over TLS, run `npm run migrate`, and run `npm run admin:create -- sixtechxvii@gmail.com` once. Do not run migrations from a web request. Use a database application account with only the access the running app needs; use a separate migration account with schema-change permission.

## Hosting and availability

Vercel fits this architecture because its static CDN serves the frontend and its functions run the API without a permanently running Node process. However, Vercel Hobby is limited to personal, non-commercial use; a public business application needs a Vercel plan whose terms allow that use. A free database can work for a prototype, but free quotas and service limits do not provide a dependable 24/7 production commitment.

TiDB Cloud Starter is one MySQL-compatible option to evaluate for development: its current free quota includes 5 GiB row storage and 50 million request units each month, with a 400-connection limit. It uses a public endpoint on the Starter tier, so require TLS, use a dedicated restricted database user, and never connect to it from browser code. The free quota can stop new connections when exceeded; use a paid database plan with backups and support for a production service that must remain available.

Vercel Hobby includes serverless function usage for development and personal projects, but its function quotas and terms are not a production availability guarantee. Render's free web services sleep after 15 minutes without traffic and can take about a minute to wake, so they do not meet a no-sleep 24/7 requirement.

## Security notes

- Browser sessions use `HttpOnly`, `SameSite` cookies and gain the `Secure` flag in production. Vercel enforces HTTPS and the deployment adds HSTS.
- Production MySQL connections require TLS 1.2 or newer with certificate verification enabled.
- Passwords are stored as salted scrypt hashes; session and reset tokens are stored as hashes.
- API routes authenticate users and scope inventory, sales, and settings to the signed-in account. Administrator routes check the administrator role.
- API responses are not cached by the service worker. Only public frontend files are eligible for the offline shell cache.
- Keep `.env`, local database exports, and backup files out of Git. Rotate credentials immediately if they were ever committed or shared.

## Useful commands

- `npm start` — local development server
- `npm run migrate` — schema setup and one-time JSON import
- `npm run admin:create -- <email>` — create/promote the administrator or reset the admin password

Chart.js is loaded from jsDelivr, so charts need an internet connection. The PDF report uses the browser print dialog; Excel reports are generated in the browser.
