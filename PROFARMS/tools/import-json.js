// tools/import-json.js
// ---------------------------------------------------------------------------
// One-time move of the old JSON-file data into PostgreSQL + file storage.
//
//   npm run import-json                     # reads data/db.json + uploads/
//   npm run import-json -- path/to/db.json  # another file
//   npm run import-json -- --dry-run        # report only, change nothing
//   npm run import-json -- --uploads=old/uploads   # where the old photos are
//
// Uses whatever DATABASE_URL / STORAGE_DRIVER are configured, so the same
// command imports into the local dev database or into production.
//
// * Ids are preserved, so every relationship (seller -> listing -> order ->
//   rider, messages, notifications) stays intact.
// * Rows already present (same id) are skipped: safe to run more than once.
// * Photos referenced by listings/orders are copied into the configured
//   storage; references to photos that no longer exist are cleared.
// * Password hashes are copied as-is (users keep their passwords).
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const config = require("../config");
const db = require("../db");
const storage = require("../lib/storage");
const { sniffImage } = require("../middleware/upload");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const jsonPath = path.resolve(args.find((a) => !a.startsWith("--")) || path.join(__dirname, "..", "data", "db.json"));
const uploadsArg = args.find((a) => a.startsWith("--uploads="));
const legacyUploads = uploadsArg ? path.resolve(uploadsArg.slice("--uploads=".length)) : path.join(__dirname, "..", "uploads");

const idOk = (v) => /^[1-9]\d{0,17}$/.test(String(v ?? ""));
const ts = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v) : new Date());
const numOr = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : fallback);
const STATUSES = ["pending", "accepted", "ready_for_pickup", "out_for_delivery", "delivered", "declined", "cancelled"];

async function main() {
  if (!fs.existsSync(jsonPath)) throw new Error(`No such file: ${jsonPath}`);
  const data = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
  const warn = [];

  await db.connect();
  await db.migrate();
  const store = storage.init();
  console.log(`Importing ${jsonPath}\n  into database: ${db.kind()}\n  photos into  : ${store.describe()}${dryRun ? "\n  (dry run)" : ""}`);

  // --- photos -------------------------------------------------------------
  const photoMap = new Map(); // old "/uploads/x" -> new "/uploads/y" or null
  async function photo(url, prefix) {
    if (!url) return null;
    if (photoMap.has(url)) return photoMap.get(url);
    const name = path.basename(String(url));
    const file = path.join(legacyUploads, name);
    let result = null;
    if (!fs.existsSync(file)) {
      warn.push(`photo missing on disk, reference cleared: ${url}`);
    } else {
      const buf = fs.readFileSync(file);
      const ext = sniffImage(buf);
      if (!ext) {
        warn.push(`not a valid image, reference cleared: ${url}`);
      } else {
        // Names the new server would not accept (e.g. old ".jpeg") get a new
        // name derived from the content, so re-running the import reuses it.
        const stamp = (/_(\d+)_/.exec(name) || [])[1] || "0";
        const digest = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
        const key = storage.isValidKey(name) ? name : `${prefix}_${stamp}_${digest}.${ext}`;
        if (!dryRun && !(await store.exists(key))) await store.put(key, buf);
        result = `/uploads/${key}`;
      }
    }
    photoMap.set(url, result);
    return result;
  }

  // Resolve photos before the transaction (network uploads can be slow).
  for (const l of data.listings || []) l._img = await photo(l.imageUrl, "listing");
  for (const o of data.orders || []) {
    o._img = await photo(o.imageUrl, "listing");
    o._proof = await photo(o.proofImageUrl, "proof");
  }

  const counts = {};
  const bump = (k, n) => { counts[k] = (counts[k] || 0) + n; };

  const run = async (q) => {
    const exists = async (table, id) => (await q.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length > 0;
    const userIds = new Set();

    const seenEmails = new Set();
    for (const u of data.users || []) {
      const email = String(u.email || "").trim().toLowerCase();
      if (!idOk(u.id) || !email || !["buyer", "seller", "rider"].includes(u.role)) { warn.push(`user skipped (invalid): ${u.id}`); continue; }
      if (seenEmails.has(email)) { warn.push(`user ${u.id} skipped: duplicate email ${email}`); continue; }
      seenEmails.add(email);
      const r = await q.query(
        `INSERT INTO users (id, name, email, password_hash, role, phone, address, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [u.id, String(u.name || email).slice(0, 80), email, u.passwordHash || u.password || "!", u.role,
          u.phone || "", u.address || "", ts(u.createdAt)]
      );
      bump("users", r.rowCount);
    }
    for (const row of (await q.query("SELECT id FROM users")).rows) userIds.add(String(row.id));

    for (const l of data.listings || []) {
      if (!idOk(l.id) || !userIds.has(String(l.sellerId))) { warn.push(`listing ${l.id} skipped: unknown seller`); continue; }
      const r = await q.query(
        `INSERT INTO listings (id, seller_id, name, category, price, qty, unit, freshness, description,
                               delivery_available, image_url, active, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING`,
        [l.id, l.sellerId, l.name || "Untitled", l.category || "Uncategorized", Math.max(0, numOr(l.price, 0)),
          Math.max(0, numOr(l.qty, 0)), l.unit || "kg", l.freshness || "", l.description || "",
          l.deliveryAvailable !== false, l._img, l.active !== false, ts(l.createdAt), ts(l.updatedAt || l.createdAt)]
      );
      bump("listings", r.rowCount);
    }

    for (const b of data.buyRequests || []) {
      if (!idOk(b.id) || !userIds.has(String(b.buyerId))) { warn.push(`buy request ${b.id} skipped: unknown buyer`); continue; }
      const r = await q.query(
        `INSERT INTO buy_requests (id, buyer_id, product, qty, budget, location, deadline, status, created_at, closed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
        [b.id, b.buyerId, b.product || "", String(b.qty ?? ""), String(b.budget ?? ""), b.location || "",
          b.deadline || "", b.status === "closed" ? "closed" : "open", ts(b.createdAt), b.closedAt ? ts(b.closedAt) : null]
      );
      bump("buyRequests", r.rowCount);
    }

    for (const o of data.orders || []) {
      if (!idOk(o.id) || !userIds.has(String(o.buyerId)) || !userIds.has(String(o.sellerId))) {
        warn.push(`order ${o.id} skipped: unknown buyer/seller`); continue;
      }
      const qty = Math.max(1, Math.round(numOr(o.qty, 1)));
      const unitPrice = numOr(o.unitPrice, 0);
      const subtotal = numOr(o.subtotal, numOr(o.total, qty * unitPrice));
      const deliveryFee = numOr(o.deliveryFee, 0);
      const listingId = idOk(o.listingId) && (await exists("listings", o.listingId)) ? o.listingId : null;
      const riderId = idOk(o.riderId) && userIds.has(String(o.riderId)) ? o.riderId : null;
      const r = await q.query(
        `INSERT INTO orders (id, buyer_id, seller_id, listing_id, product_name, image_url, qty, unit, unit_price,
                             subtotal, delivery_fee, total, rider_fee, status, rider_id, proof_image_url, note,
                             timeline, created_at, updated_at, delivered_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $21)
         ON CONFLICT DO NOTHING`,
        [o.id, o.buyerId, o.sellerId, listingId, o.productName || "Product", o._img, qty, o.unit || "", unitPrice,
          subtotal, deliveryFee, numOr(o.total, subtotal + deliveryFee), numOr(o.riderFee, config.RIDER_FEE),
          STATUSES.includes(o.status) ? o.status : "pending", riderId, o._proof, o.note || "",
          JSON.stringify(Array.isArray(o.timeline) ? o.timeline : []), ts(o.createdAt), ts(o.updatedAt || o.createdAt),
          o.deliveredAt ? ts(o.deliveredAt) : null]
      );
      bump("orders", r.rowCount);
    }

    for (const m of data.messages || []) {
      if (!idOk(m.id) || !userIds.has(String(m.fromUserId)) || !userIds.has(String(m.toUserId))) {
        warn.push(`message ${m.id} skipped: unknown user`); continue;
      }
      const orderId = idOk(m.orderId) && (await exists("orders", m.orderId)) ? m.orderId : null;
      const r = await q.query(
        `INSERT INTO messages (id, thread_key, from_user_id, to_user_id, order_id, text, read, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [m.id, [String(m.fromUserId), String(m.toUserId)].sort().join("|"), m.fromUserId, m.toUserId, orderId,
          String(m.text || ""), Boolean(m.read), ts(m.createdAt)]
      );
      bump("messages", r.rowCount);
    }

    for (const n of data.notifications || []) {
      if (!idOk(n.id) || !userIds.has(String(n.userId))) { warn.push(`notification ${n.id} skipped: unknown user`); continue; }
      const orderId = idOk(n.orderId) && (await exists("orders", n.orderId)) ? n.orderId : null;
      const r = await q.query(
        `INSERT INTO notifications (id, user_id, icon, title, body, order_id, read, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [n.id, n.userId, n.icon || "", n.title || "", n.body || "", orderId, Boolean(n.read), ts(n.createdAt)]
      );
      bump("notifications", r.rowCount);
    }

    // New rows must get ids above everything imported (and above the old counter).
    await q.query(
      `SELECT setval('profarms_id_seq', GREATEST(
         $1::bigint,
         (SELECT COALESCE(MAX(id), 0) + 1 FROM (
            SELECT id FROM users UNION ALL SELECT id FROM listings UNION ALL SELECT id FROM buy_requests
            UNION ALL SELECT id FROM orders UNION ALL SELECT id FROM messages UNION ALL SELECT id FROM notifications) all_ids)
       ), false)`,
      [Math.max(1, Math.floor(numOr(data._nextId, 1)))]
    );

    if (dryRun) throw Object.assign(new Error("dry run"), { dryRun: true });
  };

  try {
    await db.tx(run);
  } catch (err) {
    if (!err.dryRun) throw err;
  }

  console.log(`\n${dryRun ? "Would import" : "Imported"}:`, counts);
  if (warn.length) console.log(`\nWarnings (${warn.length}):\n  - ${warn.join("\n  - ")}`);
  await db.close();
}

main().catch(async (err) => {
  console.error("Import failed (nothing was committed):", err.message);
  await db.close();
  process.exit(1);
});
