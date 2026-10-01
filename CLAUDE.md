# ProFarms --- Online Backend + Android Implementation

## Mission

Turn ProFarms into an internet-accessible application that can be
packaged as an Android APK/AAB. The Android app is the client;
Node.js/Express is the server.

Users must NOT need Node.js, npm, the developer's laptop, or the
developer's Wi-Fi.

## Target

``` text
ProFarms APK
    | HTTPS
    v
Production Node.js/Express API
    |--- Production database
    `--- Persistent file/object storage
```

## Required workflow

Before changing code, inspect the complete repository: - frontend and
backend - package.json and server entrypoint - API routes -
authentication and authorization - database/models/migrations - uploads
and image serving - environment variables - CORS - sessions/tokens -
static files - realtime/background jobs if present

Do not invent the existing backend schema. Document what actually
exists.

## Environments

``` text
Development:  http://localhost:4001
LAN testing:  http://<LAN-IP>:4001
Production:   https://api.<production-domain>
```

The production APK must never depend on localhost or the developer's LAN
IP.

## Frontend

The existing frontend uses SERVER_ORIGIN/API_BASE. Refactor this
configuration cleanly so development, LAN testing, and production use
separate configuration.

Preserve existing Buyer, Seller, Rider, authentication, listings,
orders, checkout, tracking, messages, notifications, buy requests,
uploads, and rider functionality.

Do not restore prototype UI: - prototype header - global role switch -
prototype tab strip - phone bezel/notch - developer/backend status
messages - localhost/npm instructions

## Session

Verify that restoreSession() is actually invoked during startup. Valid
sessions must open the correct role home; stale sessions must be
cleared; backend failure must produce user-friendly errors.

## API

Audit all frontend calls against the actual backend, including: -
/api/health - /api/meta - /api/auth/login - /api/auth/register -
/api/auth/users/:id - listings - orders - buy requests - messages -
notifications - rider operations

Do not assume routes exist without verifying the backend.

## Database

First identify the existing database engine and schema.

If the backend uses a local file database such as SQLite, assess
persistence, concurrency, backups, and migration needs before
production. PostgreSQL may be appropriate for production, but do not
migrate blindly.

Production data must survive restart, redeploy, crash, and host
replacement.

## File storage

Audit product images, avatars, delivery proof, and other uploads.
Production uploads must use persistent storage; do not rely on an
ephemeral server filesystem.

## Security

Before production: - HTTPS - secure password hashing - server-side
validation - server-side authorization - parameterized queries - upload
limits/type validation - environment variables for secrets - no
committed .env - appropriate CORS - sensible rate limiting - safe
production errors - preserve frontend escaping such as escapeHtml/cssUrl

Never trust a client-supplied role or ownership ID.

## GitHub

GitHub is source control/CI deployment source, not automatically the
Node.js runtime.

Never commit: - .env - production credentials - database passwords -
JWT/session secrets - private keys - Android signing keystores

Provide .env.example.

## Android

Use Capacitor if appropriate for this web frontend unless an existing
Android architecture says otherwise. Do not rewrite the application into
Kotlin/Java without a real requirement.

Production APK/AAB must use the HTTPS production API.

Test: - install - register/login - session restore -
Buyer/Seller/Rider - listings/images - cart/checkout - orders/tracking -
messages/notifications - rider flows - uploads - Android back button -
network loss/recovery - app restart

## Acceptance

-   Backend deploys and has stable HTTPS.
-   Database persists.
-   Uploads persist.
-   Secrets are not in source.
-   APK has no localhost dependency.
-   Full online flow works.
-   Existing business logic is preserved.

## Final report

Report actual files changed, discovered backend/database/storage
architecture, environment variables, production API configuration,
Android configuration, tests actually run, and remaining blockers. Never
claim a test was performed if it was not.

## As built (2026-09-30)

The backend has been inspected and the sections above implemented. Facts
below replace earlier guesses; details are in the linked documents.

-   **Layout:** repo root = this folder. Backend + web frontend in
    `PROFARMS/`; Capacitor Android project in `PROFARMS/mobile/`. Audit of
    the original state: `AUDIT.md`.
-   **Backend:** Express 4, `PROFARMS/server.js` → `app.js`. Env-driven
    config (`config.js`, `.env.example`). helmet, CORS allow-list
    (`https://localhost` = the Android app), rate limits, JSON-only errors,
    graceful shutdown, `GET /api/health` checks the DB.
-   **Auth:** random session tokens (`Authorization: Bearer`), stored as
    SHA-256 in `sessions`; `requireAuth`/`requireRole` in `lib/auth.js`.
    Identity and role come only from the token — client-sent ids are
    ignored or rejected. scrypt passwords, min length 8.
-   **Database:** was a JSON file (`data/db.json`); now PostgreSQL
    (`db.js`, `db/migrations/`), embedded PGlite for local dev/tests.
    Row-locked transactions for stock, grabs and status changes;
    idempotent checkout. See `DATABASE.md`.
-   **Storage:** was local `uploads/`; now `lib/storage.js` with
    `STORAGE_DRIVER=s3` (any S3-compatible bucket) in production. DB keeps
    `/uploads/<key>` references.
-   **Frontend:** `public/index.html` reads its API origin from
    `runtime-config.js` (web: same origin; Android: generated per build).
    `restoreSession()` is invoked by `startApp()` and validates the token via
    `GET /api/auth/me`. No prototype UI.
-   **Android:** `cd PROFARMS/mobile && npm run build:<emulator|lan|production>
    && npx cap sync android && npm run apk:debug|apk:release|aab:release`.
    Production builds are refused unless the API is public HTTPS. See
    `ANDROID.md`.
-   **Deploy:** `render.yaml` (Render, root `PROFARMS`, `npm ci --omit=dev`,
    `npm start`), Neon/Supabase PostgreSQL, R2/Supabase/B2 storage. CI in
    `.github/workflows/ci.yml`. See `DEPLOYMENT.md`, `README_DEPLOYMENT.md`.
-   **Tests:** `cd PROFARMS && npm test` (embedded PostgreSQL);
    `TEST_DATABASE_URL=postgres://… node --test tests/api.test.js` for a real
    server.
-   **Target chosen (2026-09-30):** Render web service + Render PostgreSQL
    (created by `render.yaml`, paid `basic-256mb`) + Cloudflare R2; signed APK
    sideloaded (no Play Store yet). Phone-side offline cache of GET responses in
    `public/index.html` (`tests/offline-cache.test.js`).
-   **Toolchain:** Git, OpenJDK 21, Android cmdline-tools/SDK 36 installed on the
    dev PC; debug APK builds from `C:\dev\profarms` (outside OneDrive).
-   **Open items:** GitHub push, Render/R2 accounts + deploy, release keystore,
    production APK, and physical-device testing.
