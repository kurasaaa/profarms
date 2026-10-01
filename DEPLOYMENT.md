# ProFarms Online Deployment

Status: **prepared and simulated locally; not yet deployed** (no hosting,
database, or storage accounts were available to this work). Everything below
is based on the inspected backend.

## What the backend needs from a host

| Need | Value |
|---|---|
| Runtime | Node.js 22 (`engines: >=20.12`) |
| Build | `npm ci --omit=dev` (no compile step) |
| Start | `npm start` (= `node server.js`) |
| Root directory | `PROFARMS/` |
| Port | reads `PORT` from the host |
| Health check | `GET /api/health` → 200 (503 if the DB is unreachable) |
| Disk | **none needed** — data and photos are external |
| Instances | 1 (see scaling note in `ARCHITECTURE.md`) |
| Migrations | run automatically at start (or `npm run migrate`) |
| Shutdown | handles SIGTERM gracefully |

GitHub stores the code and triggers deploys; **the host runs the Node.js API**.
GitHub Actions (`.github/workflows/ci.yml`) only runs the tests.

## Chosen setup

| Piece | Service | Notes |
|---|---|---|
| API | **Render** web service (`render.yaml`) | GitHub auto-deploy, HTTPS, Singapore. `plan: free` sleeps after ~15 min idle; the first request then takes up to ~1 min (the app waits 45 s, shows "Still connecting…", and shows its saved offline copy meanwhile). Switch to `starter` for real users. |
| Database | **Neon PostgreSQL** (free tier) | No card needed, does not expire, AWS Singapore. Scales to zero when idle (first query after a pause takes ~1 s). Limited storage and short point-in-time restore window on free — upgrade or move to Render PostgreSQL `basic-256mb` when there are real users. (Render's *free* PostgreSQL is deleted after 30 days — never use it.) |
| Photos | **Cloudflare R2** | S3-compatible; free allowance; needs a Cloudflare account (may ask for a payment method). |
| App | **Signed APK, installed directly** (sideloaded) | No Google Play needed for the first release. |

Prices and free tiers change; confirm on each provider's pricing page.
Moving later to Render PostgreSQL: add a `databases:` block to `render.yaml`,
set `DATABASE_URL` `fromDatabase`, and copy the data across with `pg_dump`/`pg_restore`.

## Step-by-step

### 1. Put the code on GitHub

The folder is not yet a git repository.

```bash
cd "C:\Users\victo\OneDrive\Documents\My Projects\PROFARMS"
git init
git add .
git status        # confirm: no .env, no data/pglite, no uploads/*, no *.jks, no node_modules
git commit -m "ProFarms: production backend, PostgreSQL, S3 storage, Android app"
git branch -M main
git remote add origin https://github.com/<you>/profarms.git
git push -u origin main
```

### 2. Create the database (Neon)

1. https://console.neon.tech → sign up (GitHub login works) → **Create project**:
   name `profarms`, PostgreSQL 17 (or newest), region **AWS Asia Pacific (Singapore)**.
2. **Connect** → turn **Connection pooling OFF** (direct connection) → copy the string, e.g.
   `postgresql://neondb_owner:PASSWORD@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
3. That is `DATABASE_URL`. Tables are created by the API's first start.

### 3. Create photo storage (Cloudflare R2)

1. R2 → Create bucket `profarms-uploads`.
2. R2 → Manage API tokens → create a token with **Object Read & Write** on that bucket.
   Note the Access Key ID, Secret Access Key, and the S3 endpoint
   `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
3. Optional: enable public access (r2.dev or custom domain) and set
   `S3_PUBLIC_BASE_URL` to it, so phones download photos directly from R2.

Env values: `S3_BUCKET=profarms-uploads`, `S3_REGION=auto`, `S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, `S3_FORCE_PATH_STYLE=false`.

(Supabase Storage: create bucket; Storage → S3 connection → endpoint
`https://<ref>.supabase.co/storage/v1/s3`, region = project region, create access keys;
set `S3_FORCE_PATH_STYLE=true`.)

### 4. Create the API on Render

1. Render → **New → Blueprint** → select the GitHub repo. It reads `render.yaml`
   and lists one free resource: `profarms-api`.
2. Fill the prompted secrets: `DATABASE_URL` (step 2), `S3_BUCKET`, `S3_ENDPOINT`,
   `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (step 3), optional `S3_PUBLIC_BASE_URL`.
   `S3_REGION=auto` and `S3_FORCE_PATH_STYLE=false` are filled in automatically.
3. Apply. The log should show:
   ```
   [db] applied migration 001_init.sql
   ProFarms API listening on 0.0.0.0:<port> (production)
     database : postgres
     uploads  : S3 bucket profarms-uploads at <endpoint host>
   ```
4. Your API URL: `https://profarms-api.onrender.com` (or whatever name Render assigns).

Manual (non-Blueprint) equivalent: New → Web Service → repo → Root Directory
`PROFARMS`, Build `npm ci --omit=dev`, Start `npm start`, Health Check Path
`/api/health`, env vars from `ENVIRONMENT.md`.

### 5. (Recommended) Custom domain `api.<your-domain>`

Render → Settings → Custom Domains → add `api.<your-domain>`, create the CNAME
it shows at your DNS provider; Render issues the HTTPS certificate. Use this URL
in the APK: if you ever change hosts, you move the DNS record instead of forcing
every user to install a new APK.

### 6. Verify the remote API

```bash
curl https://<api-host>/api/health
# {"status":"ok","time":"..."}
curl https://<api-host>/api/meta
curl -i -H "Origin: https://localhost" https://<api-host>/api/health | grep -i access-control-allow-origin
# access-control-allow-origin: https://localhost
```

Then register a throwaway account via the web version at `https://<api-host>/`,
create a listing with a photo, **trigger a manual redeploy on Render**, and confirm
the account, listing and photo are still there.

### 7. Import the old local data (optional)

Only if the data in `PROFARMS/data/db.json` should go live (currently 1 test user):

```bash
cd PROFARMS
# PowerShell: set variables for this terminal only
$env:NODE_ENV="production"; $env:DATABASE_URL="<neon url>"; $env:STORAGE_DRIVER="s3"
$env:S3_BUCKET="..."; $env:S3_REGION="auto"; $env:S3_ENDPOINT="..."; $env:S3_ACCESS_KEY_ID="..."; $env:S3_SECRET_ACCESS_KEY="..."
npm run import-json -- --dry-run
npm run import-json
```

## HTTPS, CORS, health

- HTTPS: provided by the host (Render auto-certificates). The APK refuses non-HTTPS production URLs at build time.
- CORS: `CORS_ORIGINS=https://localhost` (the Android app). Add a web origin only if you host the frontend on a different domain from the API.
- Health: `/api/health` is used by Render's health check; failing checks keep the previous version live during a deploy.

## Updating

Push to `main` → CI runs tests → Render builds and deploys automatically.
Schema changes: add `db/migrations/00N_*.sql`; **take a `pg_dump` backup first** (see `DATABASE.md` §8).

## Rollback

- **Code**: Render → the service → **Events/Deploys** → pick the last good deploy → **Rollback**.
  Or `git revert <bad-commit> && git push` (triggers a normal deploy).
- **Database**: migrations are forward-only. If a migration damaged data, restore
  the pre-deploy `pg_dump` (or use the provider's point-in-time restore) into a new
  database, point `DATABASE_URL` at it, redeploy.
- **Photos**: objects are never overwritten (unique names); old photos are kept when a listing's photo changes.
- **APK**: users keep the installed version; an API rollback must stay compatible
  with it. Do not remove API fields/routes that a released APK uses.

## Deployment checklist

- [x] backend entrypoint confirmed (`server.js` → `app.js`)
- [x] production start/build commands confirmed and simulated (`npm ci --omit=dev`, `npm start`)
- [x] environment variables documented (`ENVIRONMENT.md`, `.env.example`, `render.yaml`)
- [x] database provisioned (Neon, Singapore, pooled endpoint — no session state is used, so pooling is safe)
- [x] migrations automatic (tested on PostgreSQL 18 locally)
- [x] persistent storage bucket created (R2 `profarms-uploads`, private)
- [x] CORS configured for the app origin
- [x] HTTPS active on the real host — https://profarms-api.onrender.com (2026-10-01)
- [x] `/api/health` works remotely
- [x] authentication, listings, orders, messages, notifications, rider operations, uploads tested **against the real host**: `node tools/smoke-remote.js https://profarms-api.onrender.com` — 18/18 checks passed (2026-10-01). It leaves three `smoke-<time>-*@profarms.test` accounts and one delivered order behind.
- [ ] logs reviewed after first real traffic
- [ ] backups configured and a restore tested
