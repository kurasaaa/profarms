# ProFarms Architecture

Status: **as built** (2026-09-30).

## Production

```text
                         INTERNET
                            |
        +-------------------+-------------------+
        |                                       |
  ProFarms APK/AAB                     Browser (optional web version,
  (Capacitor WebView,                   served by the API itself)
   page origin https://localhost,
   frontend bundled inside the APK)
        |                                       |
        +------------------ HTTPS --------------+
                            |
                            v
              Node.js / Express API  (one process, e.g. Render web service)
              PROFARMS/server.js -> app.js
                 |                          |
                 v                          v
        Managed PostgreSQL           S3-compatible object storage
        (users, sessions, listings,  (product photos, delivery proof)
         orders, messages, ...)
```

The APK never runs Node.js, never contains a database or secrets, and needs
neither the developer's laptop nor their Wi-Fi.

## Development

```text
Developer laptop: npm start  (PROFARMS/)
  |-- API + web frontend on :4001
  |-- embedded PostgreSQL (PGlite) in data/pglite
  `-- photos in uploads/
        |
   localhost / Wi-Fi LAN (http)
        |
  Browser, Android emulator (10.0.2.2:4001), or phone with a DEBUG APK (LAN IP:4001)
```

## Components

| Part | Where | Responsibility |
|---|---|---|
| Frontend | `PROFARMS/public/index.html` (+ `runtime-config.js`) | all UI; screens per role; client cart; polling for tracking/chat |
| Android shell | `PROFARMS/mobile/` (Capacitor 8) | packages the frontend; Back button; per-environment API URL |
| API | `PROFARMS/app.js`, `routes/*` | authentication, authorization, validation, business rules |
| Database layer | `PROFARMS/db.js`, `db/migrations/` | pooled PostgreSQL, transactions, migrations |
| Storage | `PROFARMS/lib/storage.js` | photos on S3-compatible storage (or local disk in dev) |

## Request path and security layers (in order)

1. HTTPS terminated by the host; `trust proxy` set so client IPs are real.
2. `helmet`: HSTS (production), CSP for the web page, `nosniff`,
   `Cross-Origin-Resource-Policy: cross-origin` (lets the app show API photos).
3. CORS allow-list (`CORS_ORIGINS`, default `https://localhost` = the Android app).
4. Rate limits: whole API per IP; login/register per IP; failed logins per IP+email.
5. JSON body limit 100 KB; upload limit 5 MB, signature-checked.
6. `requireAuth` / `requireRole` resolve the user from `Authorization: Bearer <token>`.
7. Route: validation + ownership checks + parameterized SQL in transactions.
8. Error handler: JSON only; 500s never include internals.

## Authentication & session flow

```text
register/login --> server creates random token, stores SHA-256(token) + expiry
               --> app stores token in localStorage ("profarms.session")
every request  --> Authorization: Bearer <token> --> req.user (id, role)
logout         --> server deletes the session row; app clears storage
401 mid-use    --> app clears session, returns to Login with "Your session has ended"
```

Client-supplied ids (`buyerId`, `sellerId`, `riderId`, `userId`, `fromUserId`)
are ignored or rejected: identity and role come only from the token.

## App startup

```text
App starts (splash visible from the first paint)
   -> GET /api/meta            (up to 45 s: a sleeping free-tier server can take ~1 min;
                                "Still connecting…" appears after 6 s)
   -> saved token?  no  -> "Get Started" (login/onboarding)
                    yes -> GET /api/auth/me
                           200 -> open that role's home directly (no login flash)
                           401 -> forget token -> onboarding
                           network/5xx -> keep token, show "couldn't connect" + Try again
```

## Reliability behaviour

- Offline: toast "You're offline…"; failed loads show a friendly retry block.
- Back online / app resumed after >30 s: data screens reload; forms are never reset.
- Checkout: one order per cart line, each with an idempotency key; failed lines
  stay in the cart; retries never duplicate.
- Server shutdown (deploy): SIGTERM → finish requests → close DB pool.
- Health: `GET /api/health` checks the database (`SELECT 1`) → 200 or 503; no details exposed.

## Android specifics

- Back button: walks the in-app screen history; on a top-level tab goes to the
  role home; on home minimizes the app (session kept).
- Release builds: HTTPS only (`usesCleartextTraffic=false`), no mixed content,
  no cloud backup of app data (`allowBackup=false`), CSP meta tag limiting
  network access to the configured API.
- Debug builds (emulator/LAN testing only): plain http allowed.

## Scaling notes (current limits)

- Single API instance assumed: rate-limit counters are in process memory. Running
  several instances needs a shared store (e.g. Redis) for accurate limits;
  everything else (sessions, data, photos) is already external and shared.
- Real-time updates are polling (tracking every 4 s, chat every 5 s). Fine for
  early use; push notifications/WebSockets would be the next step.
