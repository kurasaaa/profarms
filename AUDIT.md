# ProFarms — Pre-production Audit (Phase 1)

Audit of the repository **as it was before the production work** (2026-09-30).
Everything below was read from source; nothing is inferred from the older docs.

## 1. Frontend (as found)

- One file: `PROFARMS/public/index.html` (~155 KB: CSS + HTML + one inline `<script>`). No bundler, no framework.
- Screens are `<section class="screen ...">` elements toggled by `showScreen()`; a per-role class list
  (`buyer seller rider`) guards which screens a role may open. Back navigation is an in-memory `navStack`.
- API configuration: `SERVER_ORIGIN` = `?server=` query override → `location.origin` → hard-coded
  `http://localhost:4001`. `API_BASE = SERVER_ORIGIN + '/api'`.
  - Inside a Capacitor WebView `location.origin` is `https://localhost`, so the app would call itself — **Android blocker**.
  - The `?server=` override lets a crafted link point the login form at any server — **credential-phishing risk** on the web build.
- Session: `localStorage['profarms.userId']` stores **only the user id**. `restoreSession()` **is invoked** (via
  `startApp()` → `loadMeta()` → `restoreSession()`), the splash stays up until it resolves, 4xx clears the session,
  network/5xx shows a retry. Flow is correct; the credential it restores (a bare id) is not.
- Escaping: `escapeHtml`, `attr`, `cssUrl` used consistently for user data. Kept.
- Prototype UI (header, role switch, tab strip, phone bezel, backend badge, npm/localhost instructions): **none present**. The only
  remaining localhost string was the `SERVER_ORIGIN` fallback.
- Cart is client-side; checkout creates one `POST /api/orders` per cart line and keeps failed lines in the cart.
- Features present: auth, guest browse, marketplace search/category, product detail, cart, checkout, order list, tracking (4 s poll),
  cancel, buy requests (post/close), seller dashboard/stats, listings (create/delete — **no edit UI** although the API supports it),
  seller order actions, rider available/grab/active/deliver with proof photo, rider deliveries/wallet/earnings, messages (5 s poll),
  notifications.

## 2. Backend (as found)

- `PROFARMS/server.js`, Express 4, CommonJS, deps: `express`, `cors`, `multer`. Serves `public/` and `/uploads` statically.
- Routes: `routes/auth.js`, `listings.js`, `buyRequests.js`, `orders.js`, `messages.js`, `notifications.js`;
  plus `GET /api/health`, `GET /api/meta` in `server.js`.
- `config.js`: only `PORT` came from the environment; paths, fees, roles, upload limits, order state machine were constants.
- `app.listen(PORT, "0.0.0.0")` — fine for a host; start-up banner prints LAN URLs (dev only).
- No background jobs, no WebSockets (the client polls).

## 3. Database (as found)

- **Not a database engine**: a single JSON file `data/db.json`, read and rewritten in full, synchronously, on every request
  (`db.update(fn)` = read → mutate → write tmp → rename).
- Collections: `users, listings, buyRequests, orders, messages, notifications, _nextId` (one global id counter; ids are numeric strings).
- Names denormalised onto listings/orders/requests and kept in sync on rename.
- Current data: 1 user (`vic@gmail.com`, buyer, scrypt hash), nothing else.
- Production suitability: **not suitable.** Lives on the app server's disk (ephemeral on free tiers; lost on host replacement),
  cannot run on more than one instance, blocks the event loop, O(total data) per write, no backups.
- `lib/notify.js` truncates the **global** notification array to 200 — at scale, other users' notifications are silently deleted (bug).

## 4. File storage (as found)

- `multer.diskStorage` into `PROFARMS/uploads/`; URLs stored as `/uploads/<file>` on listings (`imageUrl`) and orders
  (`imageUrl` snapshot, `proofImageUrl`). No avatars exist in the app.
- Good: 5 MB limit, 1 file, random filenames, extension allow-list, `nosniff`.
- Weak: type check trusts the client-sent MIME type (no content sniffing).
- **Will not survive a cloud redeploy** on hosts with ephemeral disks.

## 5. Authentication / authorization (as found) — CRITICAL

- Passwords: scrypt with per-user salt, timing-safe compare, legacy plaintext upgrade on login. Min length **4**.
- **No session token of any kind.** Every route trusts a client-supplied id (`buyerId`, `sellerId`, `riderId`, `userId`, `fromUserId`).
  Consequences (all reproducible with curl):
  - `GET /api/auth/users/:id` returns any user's email/phone/address; `PATCH` edits anyone's profile.
  - Anyone can create listings as any seller, edit/delete any listing by sending that seller's id.
  - `PATCH /orders/:id/accept|decline|ready` — actor id is **optional**; omitting it bypasses the ownership check entirely.
  - `GET /orders/:id` and `GET /orders?status=…` return any user's orders (incl. delivery address note).
  - `GET /messages?userId=A&withUserId=B` reads (and marks read) anyone's private conversation; send as anyone.
  - `GET /notifications?userId=` reads anyone's notifications; `/:id/read` marks anyone's.
  - `GET /orders/stats/seller/:id` / `rider/:id` expose anyone's revenue/earnings.
- No rate limiting (login brute force), CORS `*`, no security headers.

## 6. API endpoints (as found; all verified against frontend calls)

`GET /api/health` · `GET /api/meta` · `POST /api/auth/register` · `POST /api/auth/login` · `GET|PATCH /api/auth/users/:id` ·
`GET|POST /api/listings` · `GET /api/listings/categories` · `GET|PATCH|DELETE /api/listings/:id` ·
`GET|POST /api/buy-requests` · `PATCH /api/buy-requests/:id/close` · `DELETE /api/buy-requests/:id` ·
`GET|POST /api/orders` · `GET /api/orders/available` · `GET /api/orders/:id` ·
`PATCH /api/orders/:id/{accept,decline,ready,cancel,grab,deliver}` · `GET /api/orders/stats/{seller,rider}/:id` ·
`POST /api/messages` · `GET /api/messages` · `GET /api/messages/threads` ·
`GET /api/notifications` · `PATCH /api/notifications/read-all` · `PATCH /api/notifications/:id/read`.
Every frontend call maps to an existing route; no dead calls found. `GET /listings/categories` and `PATCH /listings/:id` had no caller.

## 7. Environment variables (as found)

Only `PORT`. No `.env`, no `.env.example`, no `.gitignore`. No git repository.

## 8. Deployment blockers

1. JSON-file database on local disk. 2. Uploads on local disk. 3. No authentication. 4. CORS `*`. 5. No env-based config.
6. Stats bucket by server-local day — a UTC cloud host shifts Philippine sales into the wrong day.

## 9. Android blockers

1. API origin derived from `location.origin` (wrong inside Capacitor). 2. No Capacitor project. 3. No Android back-button handling
(Capacitor's default would exit the app from any screen). 4. Cross-origin image loads need `Cross-Origin-Resource-Policy: cross-origin`
once helmet-style headers are added. 5. LAN testing over `http://` needs cleartext/mixed-content allowances in debug builds only.
6. This machine has **no Android SDK, no JDK 17+ (Java 8 only), no adb, no git** — the APK cannot be compiled or device-tested here.

## 10. Security risks (summary)

Critical: impersonation/IDOR on every route (section 5). High: login brute force; phishing via `?server=`; unauthenticated stats.
Medium: MIME trust on uploads; CORS `*`; min password length 4; login timing difference reveals registered emails.
Low: no security headers; no request logging.

## 11. Bugs found

- Global 200-notification cap deletes other users' notifications.
- Seller order actions skip ownership check when the id is omitted.
- Checkout retry after a timeout (server committed, client never saw the reply) creates duplicate orders.
- Daily stats use server-local time (UTC on cloud hosts).
- Grab/stock/transition safety relies on the single-process synchronous JSON write; any real DB needs row locking.
- Listing edit exists in API but not in UI.
