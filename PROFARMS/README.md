# ProFarms

A marketplace connecting **buyers**, **sellers**, and **riders**.

- **API:** Node.js/Express, PostgreSQL, S3-compatible photo storage, token sessions.
- **App:** one HTML file (`public/index.html`), served to browsers by the API and
  packaged as an Android app with Capacitor (`mobile/`).

Deployment, Android builds and the full runbook are documented one folder up:
`../README_DEPLOYMENT.md` (start there), `../DEPLOYMENT.md`, `../ANDROID.md`,
`../ENVIRONMENT.md`, `../DATABASE.md`, `../ARCHITECTURE.md`.

---

## Quick start (local development)

Requires Node.js 22+. Nothing else to install: without `DATABASE_URL`, the
server runs an embedded PostgreSQL (PGlite) stored in `data/pglite/`.

```bash
npm install
npm run seed      # optional: demo accounts + products
npm start         # http://localhost:4001  (npm run dev = auto-restart)
```

Demo logins created by `npm run seed` (password `profarms123` for all three):
`buyer@profarms.test`, `seller@profarms.test`, `rider@profarms.test`.

Phones on the same Wi-Fi can open the web version at the `same Wi-Fi` address
the server prints on startup.

| Command | Effect |
|---|---|
| `npm start` | run the server (production uses the same command) |
| `npm run dev` | run with auto-restart on file changes |
| `npm test` | API test suite (in-memory PostgreSQL) |
| `npm run migrate` | apply pending `db/migrations/*.sql` (also automatic on start) |
| `npm run seed` | add demo data (refuses in production) |
| `npm run import-json` | one-time import of a legacy `data/db.json` + `uploads/` |
| `npm run reset` | delete the local dev database, then seed |

---

## The core idea

All three roles work on **the same order row**; each role may only move it to
its own next states.

```
                 pending ──────► accepted ──────► ready_for_pickup
                    │  (seller)      │  (seller)          │
                    │                │                    │ (rider grabs)
       (seller) declined      (buyer) cancelled           ▼
                    │                │            out_for_delivery
                    ▼                ▼                    │
              [stock restored]  [stock restored]          │ (rider delivers)
                                                          ▼
                                                      delivered
```

The permitted moves live in one table — `config.js → ORDER_TRANSITIONS`.

---

## Project layout

```
PROFARMS/
├── server.js            entry point (npm start)
├── app.js               Express app: security headers, CORS, routes, health
├── config.js            all settings; environment variables + business rules
├── db.js                PostgreSQL (pg pool / embedded PGlite) + migrations
├── db/migrations/       SQL schema, applied in order
├── lib/
│   ├── auth.js          session tokens, requireAuth / requireRole
│   ├── storage.js       photo storage: local folder or S3-compatible
│   ├── mappers.js       DB rows -> API JSON
│   ├── password.js      scrypt hashing
│   ├── validate.js      input cleaning
│   ├── notify.js        notification rows
│   └── http.js          async route wrapper
├── middleware/
│   ├── upload.js        in-memory upload + image type sniffing
│   ├── rateLimit.js     login / API rate limits
│   └── errors.js        JSON errors, no internals leaked
├── routes/              auth, listings, buyRequests, orders, messages, notifications
├── public/              the app (index.html) + runtime-config.js (web build)
├── mobile/              Capacitor Android project + build scripts
├── tools/               seed, migrate, import-json
└── tests/               API + import tests (node --test)
```

---

## Authentication

`POST /api/auth/register` and `POST /api/auth/login` return `{ user, token }`.
Every other call that needs a user sends:

```
Authorization: Bearer <token>
```

The server decides who you are from the token — **never** from an id in the
request. Tokens are random 256-bit values stored only as SHA-256 hashes, expire
after `SESSION_TTL_DAYS` of inactivity (default 30), and are revoked by
`POST /api/auth/logout`.

## API reference

Base URL: `https://<api-host>/api` (locally `http://localhost:4001/api`).
Errors are always JSON: `{ "error": "message" }`. 401 = log in again,
403 = not allowed for this account, 404 = not found (also used when a record
exists but is not yours), 409 = state conflict (stock, status), 429 = rate limited.

### System (public)

| Method | Route | Notes |
|---|---|---|
| GET | `/health` | `{status:"ok"}`; 503 if the database is unreachable |
| GET | `/meta` | delivery fee, rider fee, roles, status labels, upload cap, min password length |

### Auth

| Method | Route | Auth | Body |
|---|---|---|---|
| POST | `/auth/register` | — | `name, email, password (8+), role, phone?, address?` |
| POST | `/auth/login` | — | `email, password` |
| POST | `/auth/logout` | token | — |
| GET | `/auth/me` | token | — |
| PATCH | `/auth/me` | token | `name?, phone?, address?` |
| GET/PATCH | `/auth/users/:id` | token | own id only (kept for compatibility) |

### Listings

| Method | Route | Auth | Notes |
|---|---|---|---|
| GET | `/listings` | — | `?sellerId= ?q= ?category= ?includeSoldOut=1 ?includeInactive=1` (inactive: owner only) |
| GET | `/listings/categories` | — | distinct active categories |
| GET | `/listings/:id` | — | |
| POST | `/listings` | seller | multipart: `name, price` required; `qty, category, unit, freshness, description, deliveryAvailable`; file `image` |
| PATCH | `/listings/:id` | owner seller | multipart, any of the above |
| DELETE | `/listings/:id` | owner seller | soft delete |

### Buy requests

| Method | Route | Auth | Notes |
|---|---|---|---|
| POST | `/buy-requests` | buyer | `product` required; `qty, budget, location, deadline` |
| GET | `/buy-requests` | buyer / seller | buyer: own; seller: all open (`?includeClosed=1`) |
| PATCH | `/buy-requests/:id/close` | owner buyer | |
| DELETE | `/buy-requests/:id` | owner buyer | |

### Orders

| Method | Route | Auth | Notes |
|---|---|---|---|
| POST | `/orders` | buyer | `listingId, qty, note?, idempotencyKey?` — reserves stock |
| GET | `/orders` | any | your own orders for your role; `?status=` |
| GET | `/orders/available` | rider | ready and unclaimed |
| GET | `/orders/:id` | party to order | riders may also view ready, unclaimed orders |
| PATCH | `/orders/:id/accept` · `/decline` · `/ready` | owner seller | decline restocks |
| PATCH | `/orders/:id/cancel` | owner buyer | pending/accepted only; restocks |
| PATCH | `/orders/:id/grab` | rider | first rider wins; others get 409 |
| PATCH | `/orders/:id/deliver` | assigned rider | multipart, optional file `proof` |
| GET | `/orders/stats/seller/:id` | that seller | totals, 7-day revenue, best sellers |
| GET | `/orders/stats/rider/:id` | that rider | trips, earnings, recent |

`idempotencyKey`: 8–80 chars `[A-Za-z0-9_-]`. Re-sending the same key returns
the original order (200, `replayed: true`) instead of creating a duplicate.

### Messages

| Method | Route | Auth | Notes |
|---|---|---|---|
| POST | `/messages` | token | `toUserId, text, orderId?` (sender = you) |
| GET | `/messages/threads` | token | one row per conversation |
| GET | `/messages?withUserId=` | token | full thread; marks theirs as read |

### Notifications

| Method | Route | Auth | Notes |
|---|---|---|---|
| GET | `/notifications` | token | newest 100 + `unreadCount`; `?unreadOnly=1` |
| PATCH | `/notifications/read-all` | token | |
| PATCH | `/notifications/:id/read` | token | own only |

### Photos

`GET /uploads/<key>` — resolved by the storage driver (local file, S3 stream,
or redirect to a public bucket). Uploads: JPG/PNG/WEBP/GIF, verified by content,
max `MAX_UPLOAD_BYTES` (5 MB). The app shrinks photos to ≤1600 px before upload.

---

## Working on the code

- **Always use parameters** (`$1, $2`) in SQL; never build SQL from input.
- **Multi-step changes go in `db.tx(async (q) => …)`** and use `q`, not `db`,
  inside. Lock rows you will change with `SELECT … FOR UPDATE`.
- **Schema changes** = a new file `db/migrations/00N_description.sql`. Never
  edit a migration that has already run in production.
- **Literal routes before `/:id`** (`/orders/available`, `/orders/stats/...`,
  `/listings/categories`).
- **Business constants** live in `config.js`; expose them to the app via
  `/api/meta` rather than copying them into `index.html`.
- **Escape everything** rendered in `index.html` with `escapeHtml` / `attr` /
  `cssUrl`.

`GUIDE-EXPLANATIONS.md` and `ProFarms-Setup-Guide.docx` describe the earlier
local-only version (JSON file database, no login tokens) and are kept for
reference only.
