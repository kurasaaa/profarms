# ProFarms

ProFarms is a marketplace that connects **buyers**, **sellers** (farmers) and **riders** (delivery). It consists of a Node.js/Express API backed by PostgreSQL and S3-compatible photo storage, and a single-page frontend that is served on the web and packaged as an Android app with Capacitor.

- Production API: `https://profarms-api.onrender.com` (Render web service, Singapore region)
- Database: Neon PostgreSQL; photos: Cloudflare R2 (see `render.yaml`, `DEPLOYMENT.md`)

## Project Overview

All three roles work on the same order row; each role may only move it to its own next states. Features present in the code: registration/login with roles, product listings with photos, buy requests, orders with stock reservation, rider pickup and proof-of-delivery photo, live delivery tracking (map via bundled Leaflet), in-app messages, notifications, and seller/rider statistics.

## Engineering Background

_Not documented in the project files_ beyond the design notes in `AUDIT.md`, `ARCHITECTURE.md` and `DATABASE.md`. Key decisions recorded there: the original single JSON-file store was replaced by PostgreSQL (free-host disks are wiped on deploy and a JSON file cannot be shared by several processes), and the Android app bundles the frontend so users need no laptop or local network.

## Components and Hardware

Not applicable: software-only project (no custom hardware). Infrastructure equivalent:

| Part | Purpose |
|---|---|
| Render web service (`render.yaml`) | Runs the Node API; health check `/api/health` |
| Neon PostgreSQL | Production database |
| Cloudflare R2 | Product and delivery-proof photos |
| Android phone (Capacitor APK/AAB) | Client app |

## Software and Technologies

- Server: Node.js (>= 20.12; CI uses 22), Express 4, `pg`, embedded PostgreSQL (`@electric-sql/pglite`) for development and tests, `helmet`, `cors`, `compression`, `express-rate-limit`, `multer`, `@aws-sdk/client-s3`.
- Frontend: one HTML file (`PROFARMS/public/index.html`), Leaflet (vendored).
- Android: Capacitor 8 (`@capacitor/core`, `android`, `app`).
- CI: GitHub Actions (`.github/workflows/ci.yml`): tests on PGlite and on PostgreSQL 16, plus `npm audit`.

## System Architecture

```mermaid
flowchart TD
  APK["Android app (Capacitor WebView, origin https://localhost)"] -->|HTTPS, Bearer token| API
  WEB["Browser (web build served by the API)"] -->|HTTPS| API
  API["Node.js / Express API<br/>PROFARMS/server.js, app.js, routes/*"] --> DB[("PostgreSQL<br/>Neon in production, PGlite in dev")]
  API --> S3[("S3-compatible storage<br/>Cloudflare R2, or local uploads/ in dev")]
```

More detail: [ARCHITECTURE.md](ARCHITECTURE.md), [DATABASE.md](DATABASE.md), [ENVIRONMENT.md](ENVIRONMENT.md), [DEPLOYMENT.md](DEPLOYMENT.md), [README_DEPLOYMENT.md](README_DEPLOYMENT.md), [ANDROID.md](ANDROID.md), [AUDIT.md](AUDIT.md), and the API reference in [PROFARMS/README.md](PROFARMS/README.md).

## Working Principle

1. A user registers or logs in; the server returns a random token and stores only its SHA-256 hash.
2. Every request carries `Authorization: Bearer <token>`; identity and role come only from the token.
3. A seller posts a listing (with photo). A buyer places an order, which reserves stock.
4. The seller accepts (or declines, which restocks) and marks the order ready for pickup.
5. The first rider to grab it wins (others get 409); the rider delivers, optionally uploading a proof photo.
6. Buyer, seller and rider get notifications; the buyer sees live tracking; users can message each other.

## Circuit Connections and Pin Configuration

Not applicable (no hardware).

## Control Logic and Algorithms

Order state machine (`PROFARMS/config.js`, `ORDER_TRANSITIONS`):

```js
pending: ["accepted", "declined", "cancelled"],
accepted: ["ready_for_pickup", "cancelled"],
ready_for_pickup: ["out_for_delivery"],
out_for_delivery: ["delivered"]
```

Other implemented rules (from `ARCHITECTURE.md` / `PROFARMS/README.md`): sessions expire after `SESSION_TTL_DAYS` of inactivity (default 30); minimum password length 8; upload cap 5 MB with content-signature check; rate limits per 15 min (API 3000 per IP, login/register 50 per IP, failed logins 10 per IP+email); checkout creates one order per cart line with an idempotency key so retries never duplicate; tracking polls every 4 s and chat every 5 s.

## Installation and Setup

Requires Node.js 22+. Without `DATABASE_URL` the server uses an embedded PostgreSQL.

```bash
cd PROFARMS
npm install
npm run seed      # optional demo accounts (see PROFARMS/README.md)
npm start         # http://localhost:4001
npm test
```

Configuration: copy `PROFARMS/.env.example` to `PROFARMS/.env` and fill in values (never commit `.env`). Production secrets (`DATABASE_URL`, `S3_*`) are set in the Render dashboard (`render.yaml`, `sync: false`).

Android build (see [ANDROID.md](ANDROID.md)):

```bash
cd PROFARMS/mobile
npm install
npm run build:production && npm run check:production
npm run apk:debug      # or apk:release / aab:release (needs keystore.properties, see keystore.properties.example)
```

## Testing and Validation

- `npm test` in `PROFARMS/` runs 26 tests (API, import, offline cache) against in-memory PGlite. Run during this documentation pass: 26 passed, 0 failed.
- CI additionally runs `tests/api.test.js` against PostgreSQL 16.
- `PROFARMS/tools/smoke-remote.js`: 18 live checks against the deployed API (recorded as passing in `DEPLOYMENT.md`).
- Physical-device test checklist: listed in `ANDROID.md` as still to do.

## Limitations and Future Improvements

- Single API instance assumed: rate-limit counters are in process memory (a shared store such as Redis would be needed for several instances).
- Real-time updates use polling; push notifications or WebSockets are noted as the next step.
- Render free plan sleeps after 15 minutes idle (first request can take about a minute).

## Repository Structure

```
.github/workflows/ci.yml   CI
render.yaml                Render blueprint
*.md                       ARCHITECTURE, DATABASE, DEPLOYMENT, ENVIRONMENT, ANDROID, AUDIT, README_DEPLOYMENT
PROFARMS/
  server.js app.js config.js db.js   API entry, app, settings, DB layer
  db/migrations/                     SQL schema
  routes/ lib/ middleware/           API code
  public/                            frontend + vendored Leaflet
  mobile/                            Capacitor Android project and build scripts
  tools/                             migrate, seed, import-json, smoke-remote
  tests/                             node --test suites
```
