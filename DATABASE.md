# ProFarms Database & Storage

Status: **as built** (2026-09-30). Everything here is read from the source:
`PROFARMS/db.js`, `PROFARMS/db/migrations/001_init.sql`, `PROFARMS/lib/storage.js`.

## 1. What existed before

A single JSON file, `PROFARMS/data/db.json`, read and rewritten in full on every
request. Collections: `users, listings, buyRequests, orders, messages,
notifications` plus one global id counter `_nextId`. See `AUDIT.md` §3.

**Why it was replaced (not "because the docs said PostgreSQL"):**

| Requirement | JSON file |
|---|---|
| Survive redeploy / host replacement | ✗ lives on the app server's disk; free hosts' disks are wiped on every deploy |
| More than one server process | ✗ two processes would overwrite each other's writes |
| Performance as data grows | ✗ whole file parsed + rewritten per request, blocking the event loop |
| Backups / point-in-time restore | ✗ none |
| Concurrency guarantees (stock, grabs) | only by accident of single-threaded sync code |

## 2. Engine

**PostgreSQL** (tested against PostgreSQL 18 locally; any 13+ works; UTF-8 required).

| Environment | `DATABASE_URL` | Engine |
|---|---|---|
| Production | `postgresql://…?sslmode=require` | managed PostgreSQL via `pg` pool |
| Local dev | *(unset)* | embedded PostgreSQL (PGlite, WASM) in `PROFARMS/data/pglite/` — no install |
| Tests | `memory` | PGlite in memory |

The same SQL runs in all three. The server refuses to start in production
without a `postgres://` URL, and refuses any database whose encoding is not
UTF8 (found during testing: a WIN1252 database rejects the emoji used in
notifications, which made order creation fail).

## 3. Schema

One shared sequence `profarms_id_seq` supplies ids to every table (same as the old
global counter), so imported ids keep their values. Ids are `BIGINT` in SQL and
strings in the API.

| Table | Key columns | Relationships / rules |
|---|---|---|
| `users` | `id, name, email (unique, lower-cased), password_hash, role, phone, address, created_at` | `role ∈ {buyer, seller, rider}` |
| `sessions` | `token_hash (PK), user_id, created_at, last_used_at, expires_at, user_agent` | `user_id → users ON DELETE CASCADE`; SHA-256 of token only |
| `listings` | `id, seller_id, name, category, price NUMERIC(12,2), qty NUMERIC(12,3), unit, freshness, description, delivery_available, image_url, active, created_at, updated_at` | `seller_id → users`; `price ≥ 0`, `qty ≥ 0`; `active=false` = soft delete |
| `buy_requests` | `id, buyer_id, product, qty, budget, location, deadline (free text), status, created_at, closed_at` | `buyer_id → users`; `status ∈ {open, closed}` |
| `orders` | `id, buyer_id, seller_id, listing_id, product_name, image_url, qty INT, unit, unit_price, subtotal, delivery_fee, total, rider_fee (NUMERIC(12,2)), status, rider_id, proof_image_url, note, timeline JSONB, idempotency_key, created_at, updated_at, delivered_at` | `buyer_id, seller_id, rider_id → users`; `listing_id → listings ON DELETE SET NULL`; `qty > 0`; status CHECK; `UNIQUE(buyer_id, idempotency_key)` |
| `messages` | `id, thread_key, from_user_id, to_user_id, order_id, text, read, created_at` | users FKs; `order_id → orders ON DELETE SET NULL`; `thread_key` = sorted ids joined by `|` |
| `notifications` | `id, user_id, icon, title, body, order_id, read, created_at` | `user_id → users ON DELETE CASCADE`; `order_id → orders ON DELETE SET NULL` |
| `schema_migrations` | `name, applied_at` | migration bookkeeping |

Indexes: every foreign key used for lookups, `(active, created_at)` on listings,
`(status, created_at)` on buy requests, per-role `(…_id, created_at)` on orders,
a partial index for the rider "available" feed, `(thread_key, created_at)` on
messages, `(user_id, created_at)` on notifications.

**Names** (`sellerName`, `buyerName`, `riderName`, `fromName`…) are no longer
copied onto rows; they are joined from `users` at read time (see
`lib/mappers.js`), so a rename can never leave stale copies. Order fields that
*should* be a snapshot (`product_name`, `image_url`, `unit_price`, money) are
still stored on the order.

**API shape is unchanged**: `lib/mappers.js` turns rows back into the exact JSON
the frontend always received (camelCase, string ids, numeric money).

## 4. Integrity rules enforced by the server

- **Stock**: `POST /orders` locks the listing row (`SELECT … FOR UPDATE`), checks
  `qty`, decrements it and inserts the order in one transaction. Decline/cancel
  restock in the same transaction as the status change. Verified with 6
  simultaneous orders for 3 units on real PostgreSQL: exactly 3 succeed.
- **Rider grab**: order row locked; the first rider wins, the rest get 409 (verified concurrently).
- **Status transitions**: only those in `config.js → ORDER_TRANSITIONS`, checked under the row lock.
- **Checkout retries**: optional `idempotencyKey` per cart line + `UNIQUE(buyer_id, idempotency_key)`;
  a retry returns the original order and never double-decrements stock.
- **Ownership / role**: from the session token only (see `ARCHITECTURE.md`).
- **Money**: `NUMERIC(12,2)` in the database; totals computed server-side and
  rounded to centavos; the client never sends prices.
- **Notifications**: no more global 200-row cap (it deleted other users' rows);
  the API returns each user's newest 100.

## 5. Migrations

- Files: `PROFARMS/db/migrations/NNN_description.sql`, applied in name order,
  each in its own transaction, recorded in `schema_migrations`.
- Applied automatically on server start, or manually: `npm run migrate`.
- A PostgreSQL advisory lock serialises concurrent starts.
- To change the schema: add a **new** file. Never edit one that has run in production.
- Migrations are forward-only. Take a backup (below) before deploying one.

## 6. Importing the old JSON data

```bash
cd PROFARMS
DATABASE_URL=postgresql://... STORAGE_DRIVER=s3 S3_...=... npm run import-json -- --dry-run   # report only
DATABASE_URL=postgresql://... STORAGE_DRIVER=s3 S3_...=... npm run import-json
```

Preserves ids and relationships; copies referenced photos into the configured
storage (re-naming files the new server would not accept, e.g. `.jpeg`); clears
references to photos missing on disk; skips rows that point at missing users;
re-running inserts nothing twice; password hashes are kept (legacy plaintext
passwords are upgraded on next login). Tested by `tests/import.test.js`.

The existing local `data/db.json` (1 user) has already been imported into the
local dev database (`data/pglite`). `db.json` itself was left untouched.

## 7. Photo storage

| Upload | Stored as | Referenced by |
|---|---|---|
| Product photo | `listing_<ms>_<random>.<ext>` | `listings.image_url`, snapshot in `orders.image_url` |
| Delivery proof | `proof_<ms>_<random>.<ext>` | `orders.proof_image_url` |
| Avatars | — (the app has none; initials are drawn) | — |

The database stores the stable reference `/uploads/<key>`; `GET /uploads/<key>`
on the API resolves it through the configured driver:

- `STORAGE_DRIVER=s3` (production): S3-compatible bucket (Cloudflare R2,
  Supabase Storage, Backblaze B2, AWS S3…), under `S3_PREFIX` (default `uploads/`).
  Private bucket → streamed through the API; with `S3_PUBLIC_BASE_URL` → 302 to the bucket.
- `STORAGE_DRIVER=local`: `UPLOADS_DIR`. Only for development, or a host
  with a **persistent volume** mounted at that path (the server warns in production).

Because the reference is provider-neutral, moving to another bucket later only
means copying objects and changing env vars — no database rewrite.

Validation: 5 MB max, one file, JPG/PNG/WEBP/GIF **verified by file signature**
(client MIME type and filename are not trusted), random unguessable names,
served with `nosniff`. Nothing is stored for rejected requests. The app
downsizes photos to ≤1600 px JPEG before upload (typical 3–12 MB camera photo → ~40–300 KB).

## 8. Backups — required before real users

A free-tier database is **not** a backup strategy. Before accepting real data:

1. Check your provider's plan: automatic backups / point-in-time-restore window.
2. Add your own logical backups (from any machine with PostgreSQL client tools):
   ```bash
   pg_dump "$DATABASE_URL" --format=custom --no-owner --file=profarms-$(date +%F).dump
   ```
   Keep several days/weeks, stored somewhere other than the database provider.
3. **Test a restore** into an empty database at least once:
   ```bash
   createdb profarms_restore_test   # or create it in the provider's dashboard
   pg_restore --no-owner --dbname="postgresql://…/profarms_restore_test" profarms-YYYY-MM-DD.dump
   ```
4. Photos: enable versioning/lifecycle on the bucket if offered, or periodically
   copy it (e.g. `rclone sync <remote>:<bucket> ./photo-backup`).

Retention suggestion: daily dumps kept 14 days + weekly kept 3 months.
