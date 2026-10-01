// tests/import.test.js
// ---------------------------------------------------------------------------
// tools/import-json.js: a legacy data/db.json (+ uploads folder) is imported
// into PostgreSQL with ids, relationships, passwords and photos intact, and
// running it twice changes nothing.
// ---------------------------------------------------------------------------

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

test("legacy db.json import preserves data and is repeatable", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "profarms-import-"));
  const legacyUploads = path.join(work, "old-uploads");
  const newUploads = path.join(work, "uploads");
  fs.mkdirSync(legacyUploads);
  // Old versions allowed ".jpeg" names; the bytes here are really a PNG.
  fs.writeFileSync(path.join(legacyUploads, "listing_1700000000000_abcd1234.jpeg"), PNG);

  const t = "2026-09-01T02:00:00.000Z";
  const legacy = {
    users: [
      { id: "1", name: "Ana", email: "Ana@Example.com", passwordHash: "plain-old-pass", role: "buyer", phone: "", address: "Cebu", createdAt: t },
      { id: "2", name: "Nena", email: "nena@example.com", passwordHash: "scrypt$00$00", role: "seller", phone: "", address: "", createdAt: t },
      { id: "3", name: "Marco", email: "marco@example.com", passwordHash: "x", role: "rider", phone: "", address: "", createdAt: t }
    ],
    listings: [
      { id: "4", sellerId: "2", sellerName: "Nena", name: "Bangus", category: "Isda", price: 180, qty: 5, unit: "kg",
        freshness: "", description: "", deliveryAvailable: true, imageUrl: "/uploads/listing_1700000000000_abcd1234.jpeg",
        active: true, createdAt: t, updatedAt: t }
    ],
    buyRequests: [{ id: "5", buyerId: "1", buyerName: "Ana", product: "Talong", qty: "5kg", budget: "", location: "", deadline: "", status: "open", createdAt: t }],
    orders: [
      { id: "6", buyerId: "1", buyerName: "Ana", sellerId: "2", sellerName: "Nena", listingId: "4", productName: "Bangus",
        imageUrl: "/uploads/listing_1700000000000_abcd1234.jpeg", qty: 2, unit: "kg", unitPrice: 180, subtotal: 360,
        deliveryFee: 65, total: 425, riderFee: 50, status: "delivered", riderId: "3", riderName: "Marco",
        proofImageUrl: "/uploads/proof_missing.jpg", timeline: [{ status: "pending", note: "", at: t }], createdAt: t, updatedAt: t },
      { id: "7", buyerId: "99", sellerId: "2", listingId: "4", productName: "Orphan", qty: 1, status: "pending", createdAt: t }
    ],
    messages: [{ id: "8", threadKey: "1|2", fromUserId: "1", fromName: "Ana", toUserId: "2", toName: "Nena", orderId: "6", text: "Salamat!", read: false, createdAt: t }],
    notifications: [{ id: "9", userId: "2", icon: "🧾", title: "New order received", body: "", orderId: "6", read: false, createdAt: t }],
    _nextId: 10
  };
  const jsonPath = path.join(work, "db.json");
  fs.writeFileSync(jsonPath, JSON.stringify(legacy));

  const env = {
    ...process.env,
    NODE_ENV: "development",
    DATABASE_URL: "",
    DATA_DIR: path.join(work, "data"),
    STORAGE_DRIVER: "local",
    UPLOADS_DIR: newUploads
  };
  const runImport = () => execFileSync(process.execPath, ["tools/import-json.js", jsonPath, `--uploads=${legacyUploads}`], { cwd: root, env, encoding: "utf-8" });

  const out1 = runImport();
  assert.match(out1, /"users": 3|users: 3/);
  assert.match(out1, /order 7 skipped: unknown buyer\/seller/);
  assert.match(out1, /photo missing on disk, reference cleared: \/uploads\/proof_missing\.jpg/);
  const out2 = runImport();
  assert.doesNotMatch(out2, /users: [1-9]|"users": [1-9]/, "second run imports nothing new");

  // Photo was re-keyed with its real type and copied to the new storage.
  const stored = fs.readdirSync(newUploads);
  assert.equal(stored.length, 1);
  assert.match(stored[0], /^listing_\d+_[a-f0-9]{16}\.png$/);

  // Start the real app on the imported database and look at it over HTTP.
  Object.assign(process.env, env, { LOG_REQUESTS: "false", RATE_LIMIT_API: "100000" });
  for (const k of Object.keys(require.cache)) if (k.startsWith(root) && !k.includes("node_modules")) delete require.cache[k];
  const { start } = require("../app");
  const server = await start({ port: 0, host: "127.0.0.1", log: () => {} });
  try {
    const post = (url, body, token) => fetch(server.url + url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body)
    }).then((r) => r.json().then((b) => ({ status: r.status, body: b })));
    const get = (url, token) => fetch(server.url + url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.json().then((b) => ({ status: r.status, body: b })));

    // Legacy plaintext password still works (and is upgraded to a hash).
    const login = await post("/api/auth/login", { email: "ana@example.com", password: "plain-old-pass" });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.id, "1");

    const orders = await get("/api/orders", login.body.token);
    assert.equal(orders.body.orders.length, 1);
    const o = orders.body.orders[0];
    assert.equal(o.id, "6");
    assert.equal(o.sellerName, "Nena");
    assert.equal(o.riderName, "Marco");
    assert.equal(o.total, 425);
    assert.equal(o.proofImageUrl, null);
    assert.equal(o.imageUrl, `/uploads/${stored[0]}`);
    const img = await fetch(server.url + o.imageUrl);
    assert.equal(img.headers.get("content-type"), "image/png");

    const listing = await get("/api/listings/4");
    assert.equal(listing.body.listing.sellerName, "Nena");
    const thread = await get("/api/messages?withUserId=2", login.body.token);
    assert.equal(thread.body.messages[0].text, "Salamat!");

    // New rows continue after the old id counter.
    const reg = await post("/api/auth/register", { name: "New", email: "new@example.com", password: "long-enough-1", role: "buyer" });
    assert.ok(Number(reg.body.user.id) >= 10, `new id ${reg.body.user.id} must not collide with imported ids`);
  } finally {
    await server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});
