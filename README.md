# SixTechX Inventory

SixTechX is a multi-user inventory application with a browser frontend, a Node.js API, and a PostgreSQL database hosted on Supabase. The frontend and backend are separated so the app can run locally or deploy as Vercel serverless functions.

## Project layout

```text
api/                  Vercel serverless API entry point
backend/
  config/             PostgreSQL connection pool and TLS configuration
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

1. Use Node.js 22 or newer and create a PostgreSQL project in Supabase.
2. Copy `.env.example` to `.env`. In Supabase, open **Project Settings → Database → Connection string**, choose the **Transaction pooler** option, and paste its URI into `DATABASE_URL`. URL-encode special characters in the database password. Keep `.env` out of Git.
3. Run `npm run migrate` to create the database schema and import the archived JSON data once, if needed.
4. Create or promote the administrator with `npm run admin:create -- sixtechxvii@gmail.com`.
5. Run `npm start`, then open <http://127.0.0.1:3000>.

Local development uses HTTP on loopback. Production traffic must use HTTPS.

## Deploy on Vercel

The root `vercel.json` serves only `frontend/`, routes `/api/*` to the Node.js function in `api/`, sets a 60-second function limit, and applies browser security headers. Vercel provides HTTPS and managed TLS certificates for deployments and verified custom domains. Connect the GitHub repository to Vercel and set its Root Directory to the repository root.

Configure these in Vercel Project Settings → Environment Variables. Use the Supabase **Transaction pooler** URI (port 6543) for serverless requests and set `DATABASE_URL` as a **Secret**. Store credentials as Secret values and apply production secrets only to Production. Add separate test credentials to Preview if preview deployments need access to a database.

- `NODE_ENV=production`
- `DATABASE_URL` — Supabase Transaction Pooler connection URI
- `DATABASE_SSL=true` — TLS is enabled and certificates are verified by default in production
- `PG_POOL_SIZE` — optional per-instance pool size; defaults to one connection on Vercel
- `RATE_LIMIT_HASH_SECRET` as a randomly generated secret so hashed login-rate-limit keys remain private
- `APP_BASE_URL=https://your-production-domain`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI=https://your-production-domain/api/auth/google/callback` if Google sign-in is enabled
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` if email password resets are enabled

The Google OAuth redirect URL must exactly match the URL configured with Google. Use HTTPS URLs for all production integrations. After setting or changing environment variables, redeploy the project. Never put database or OAuth credentials in `frontend/`, browser code, GitHub, or chat.

Before the first production launch, set the Supabase connection URI in a local `.env`, run `npm run migrate`, and run `npm run admin:create -- sixtechxvii@gmail.com` once. Do not run migrations from a web request. The migration command creates the PostgreSQL schema and imports archived JSON data once. It does not automatically transfer records from an existing MySQL database; export and convert those records separately before switching production traffic.

## Hosting and availability

Vercel fits this architecture because its static CDN serves the frontend and its functions run the API without a permanently running Node process. However, Vercel Hobby is limited to personal, non-commercial use; a public business application needs a Vercel plan whose terms allow that use. A free database can work for a prototype, but free quotas and service limits do not provide a dependable 24/7 production commitment.

Supabase provides managed PostgreSQL, connection pooling, backups, and operational tooling. Review its current project plan, database limits, backup and recovery options, and availability commitments before production use.

Vercel Hobby includes serverless function usage for development and personal projects, but its function quotas and terms are not a production availability guarantee. Render's free web services sleep after 15 minutes without traffic and can take about a minute to wake, so they do not meet a no-sleep 24/7 requirement.

## Security notes

- Browser sessions use `HttpOnly`, `SameSite` cookies and gain the `Secure` flag in production. Vercel enforces HTTPS and the deployment adds HSTS.
- Production PostgreSQL connections use TLS with certificate verification enabled.
- Passwords are stored as salted scrypt hashes; session and reset tokens are stored as hashes.
- API routes authenticate users and scope inventory, sales, and settings to the signed-in account. Administrator routes check the administrator role.
- API responses are not cached by the service worker. Only public frontend files are eligible for the offline shell cache.
- Keep `.env`, local database exports, and backup files out of Git. Rotate credentials immediately if they were ever committed or shared.

## Useful commands

- `npm start` — local development server
- `npm run migrate` — schema setup and one-time JSON import
- `npm run admin:create -- <email>` — create/promote the administrator or reset the admin password

Chart.js is loaded from jsDelivr, so charts need an internet connection. The PDF report uses the browser print dialog; Excel reports are generated in the browser.
