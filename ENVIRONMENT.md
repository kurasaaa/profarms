# ProFarms Environment Configuration

Status: **as built** (2026-09-30). Source of truth: `PROFARMS/config.js`,
`PROFARMS/.env.example`, `PROFARMS/mobile/environments.json`.

## Environments

| Environment | API URL the app uses | Backend runs on | Database | Photos |
|---|---|---|---|---|
| Development (browser) | same origin, `http://localhost:4001` | laptop, `npm start` | embedded PGlite (`data/pglite`) | `uploads/` |
| Android emulator | `http://10.0.2.2:4001` | laptop | same | same |
| Android LAN test | `http://<laptop-LAN-IP>:4001` (auto-detected) | laptop | same | same |
| **Production** | `https://<your-api-host>` | hosting provider | managed PostgreSQL | S3-compatible bucket |

Switching environments never requires editing JavaScript:

- **Backend**: environment variables (a `.env` file locally, the host's dashboard in production).
- **Web frontend**: `public/runtime-config.js` → same origin as the server that served it.
- **Android app**: `npm run build:<emulator|lan|production>` writes the API URL into
  the packaged `runtime-config.js` (from `--api`, `PROFARMS_API_URL`, or `mobile/environments.json`).

## Backend variables

Local development needs **none**. Production **requires** the ones marked ★
(the server refuses to start without them).

| Variable | Default | Purpose |
|---|---|---|
| ★ `NODE_ENV` | `development` | `production` enables HSTS, request logs, strict defaults |
| `PORT` | `4001` | injected automatically by Render/Railway/Fly |
| `HOST` | `0.0.0.0` | listen address |
| `TRUST_PROXY` | `1` in production | reverse-proxy hops (correct client IP for rate limits) |
| ★ `DATABASE_URL` | *(embedded in dev)* | `postgresql://USER:PASS@HOST/DB?sslmode=require` |
| `DATABASE_SSL` | *(from URL)* | `require`, `no-verify`, `disable` — only if the URL's `sslmode` is not enough |
| `DATABASE_POOL_MAX` | `5` | max DB connections (keep ≤ your plan's limit) |
| ★ `STORAGE_DRIVER` | `local` in dev | `s3` in production (`local` only with a persistent volume) |
| `UPLOADS_DIR` | `./uploads` | folder for `STORAGE_DRIVER=local` |
| ★ `S3_BUCKET` | — | bucket name (when `s3`) |
| ★ `S3_ACCESS_KEY_ID` / ★ `S3_SECRET_ACCESS_KEY` | — | bucket credentials (when `s3`) |
| `S3_ENDPOINT` | AWS | provider endpoint (R2, Supabase, B2, MinIO) |
| `S3_REGION` | `auto` | provider region |
| `S3_FORCE_PATH_STYLE` | `false` | `true` for Supabase / MinIO |
| `S3_PREFIX` | `uploads/` | key prefix inside the bucket |
| `S3_PUBLIC_BASE_URL` | — | public bucket URL → photos redirect there instead of streaming via the API |
| `CORS_ORIGINS` | `*` dev / `https://localhost` prod | comma list; the Android app is `https://localhost` |
| `SESSION_TTL_DAYS` | `30` | idle days before a login expires |
| `MIN_PASSWORD_LENGTH` | `8` | new accounts only |
| `RATE_LIMIT_API` | `3000` | requests / 15 min / IP |
| `RATE_LIMIT_AUTH` | `50` | login+register requests / 15 min / IP |
| `RATE_LIMIT_LOGIN_FAILURES` | `10` | failed logins / 15 min / IP+email |
| `MAX_UPLOAD_BYTES` | `5242880` | per photo |
| `APP_TIMEZONE` | `Asia/Manila` | calendar days for sales/earnings charts |
| `LOG_REQUESTS` | on in production | one line per request (method, path, status, ms — no tokens/queries) |
| `SERVE_WEB` | `true` | also serve the web frontend |
| `DATA_DIR` | `./data` | where the embedded dev database lives |

Not used (and not needed): `JWT_SECRET`, `SESSION_SECRET` — sessions are random
tokens stored hashed in the database, so there is no signing secret to leak or rotate.

## Android build configuration

| Setting | Where | Notes |
|---|---|---|
| API URL per build | `--api <url>` › `PROFARMS_API_URL` › `mobile/environments.json` | production must be `https://` on a public host; the build refuses localhost/LAN/placeholder URLs |
| App id | `mobile/capacitor.config.js`, `android/app/build.gradle` | `com.profarms.app` — change **before** the first Play Store upload if you want another |
| Version | `android/app/build.gradle` | bump `versionCode` for every distributed build |
| Signing | `android/keystore.properties` (git-ignored) or `PROFARMS_KEYSTORE_FILE`, `PROFARMS_KEYSTORE_PASSWORD`, `PROFARMS_KEY_ALIAS`, `PROFARMS_KEY_PASSWORD` | see `ANDROID.md` |

The APK contains **only** the API URL — never database credentials, storage keys,
or any server secret.

## Secrets

- Never commit `.env`, `keystore.properties`, `*.jks`/`*.keystore`, or credentials
  (`.gitignore` covers these). Only `.env.example` is committed.
- Production secrets live in the hosting dashboard (Render: `sync: false` values in `render.yaml`).
- If a secret leaks: rotate it at the provider (DB password, S3 keys), update the
  dashboard value, redeploy. To log everyone out: `DELETE FROM sessions;`.

## Validation before release

```bash
cd PROFARMS/mobile
npm run check:production   # scans www/ and the Android assets for localhost / LAN / http:// addresses
```
`npm run apk:release` / `aab:release` run the same check and refuse non-production builds.
