// tests/api.test.js
// ---------------------------------------------------------------------------
// End-to-end API tests: real HTTP requests against the real app, backed by an
// in-memory PostgreSQL (PGlite) and a temporary uploads folder.
//
//   npm test
//
// To run the same tests against a real, EMPTY PostgreSQL database:
//   TEST_DATABASE_URL=postgres://user:pass@host:5432/profarms_test npm test
// ---------------------------------------------------------------------------

const os = require("os");
const fs = require("fs");
const path = require("path");

const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "profarms-test-uploads-"));
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: process.env.TEST_DATABASE_URL || "memory",
  STORAGE_DRIVER: "local",
  UPLOADS_DIR: uploadsDir,
  RATE_LIMIT_API: "100000",
  RATE_LIMIT_AUTH: "100000",
  RATE_LIMIT_LOGIN_FAILURES: "10",
  LOG_REQUESTS: "false",
  CORS_ORIGINS: "https://localhost"
});

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { start } = require("../app");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

let server;
let base;

async function call(method, url, { token, body, form, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  if (form) {
    opts.body = form;
  } else if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await fetch(base + url, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { status: res.status, body: json, headers: res.headers, text };
}

function imageForm(fields, fileField, buffer, filename = "photo.png", type = "image/png") {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  if (buffer) fd.append(fileField, new Blob([buffer], { type }), filename);
  return fd;
}

const users = {};
async function register(key, role, extra = {}) {
  const r = await call("POST", "/api/auth/register", {
    body: { name: `${key} name`, email: `${key}@example.com`, password: "correct-horse", role, ...extra }
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.token);
  assert.equal(r.body.user.passwordHash, undefined);
  users[key] = { ...r.body.user, token: r.body.token };
  return users[key];
}

before(async () => {
  server = await start({ port: 0, host: "127.0.0.1", log: () => {} });
  base = server.url;
});
after(async () => {
  await server.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

test("health, meta, 404s and malformed JSON", async () => {
  const h = await call("GET", "/api/health");
  assert.equal(h.status, 200);
  assert.equal(h.body.status, "ok");
  assert.equal(h.headers.get("cross-origin-resource-policy"), "cross-origin");

  const m = await call("GET", "/api/meta");
  assert.equal(m.body.deliveryFee, 65);
  assert.equal(m.body.riderFee, 50);
  assert.equal(m.body.minPasswordLength, 8);

  const nf = await call("GET", "/api/nope");
  assert.equal(nf.status, 404);
  assert.equal(nf.body.error, "Not found");

  const bad = await call("POST", "/api/auth/login", { body: "{not json" });
  assert.equal(bad.status, 400);
});

test("CORS allows the Android app origin only", async () => {
  const ok = await fetch(`${base}/api/health`, { headers: { Origin: "https://localhost" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://localhost");
  const other = await fetch(`${base}/api/health`, { headers: { Origin: "https://evil.example" } });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});

test("registration validation and login", async () => {
  await register("buyer", "buyer", { address: "Brgy. Uno, Cebu" });
  await register("buyer2", "buyer");
  await register("seller", "seller");
  await register("seller2", "seller");
  await register("rider", "rider");
  await register("rider2", "rider");

  let r = await call("POST", "/api/auth/register", { body: { name: "x", email: "BUYER@example.com", password: "long-enough", role: "buyer" } });
  assert.equal(r.status, 409, "email uniqueness is case-insensitive");
  r = await call("POST", "/api/auth/register", { body: { name: "x", email: "short@example.com", password: "1234", role: "buyer" } });
  assert.equal(r.status, 400);
  r = await call("POST", "/api/auth/register", { body: { name: "x", email: "admin@example.com", password: "long-enough", role: "admin" } });
  assert.equal(r.status, 400, "cannot self-assign an unknown role");

  r = await call("POST", "/api/auth/login", { body: { email: "buyer@example.com", password: "wrong-password" } });
  assert.equal(r.status, 401);
  r = await call("POST", "/api/auth/login", { body: { email: "nobody@example.com", password: "wrong-password" } });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, "Incorrect email or password");

  r = await call("POST", "/api/auth/login", { body: { email: "Buyer@Example.com", password: "correct-horse" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, "buyer");
  const me = await call("GET", "/api/auth/me", { token: r.body.token });
  assert.equal(me.body.user.id, users.buyer.id);
});

test("tokens are required and cannot be forged", async () => {
  assert.equal((await call("GET", "/api/auth/me")).status, 401);
  assert.equal((await call("GET", "/api/auth/me", { token: "x".repeat(43) })).status, 401);
  assert.equal((await call("GET", "/api/orders")).status, 401);
  assert.equal((await call("GET", "/api/notifications")).status, 401);
  assert.equal((await call("GET", "/api/messages/threads")).status, 401);
});

test("users can only read and edit their own account", async () => {
  const { buyer, seller } = users;
  assert.equal((await call("GET", `/api/auth/users/${seller.id}`, { token: buyer.token })).status, 403);
  assert.equal((await call("PATCH", `/api/auth/users/${seller.id}`, { token: buyer.token, body: { name: "Hacked" } })).status, 403);
  const own = await call("PATCH", `/api/auth/users/${buyer.id}`, { token: buyer.token, body: { phone: "0917 000 0000" } });
  assert.equal(own.status, 200);
  assert.equal(own.body.user.phone, "0917 000 0000");
  const self = await call("GET", `/api/auth/users/${buyer.id}`, { token: buyer.token });
  assert.equal(self.status, 200);
});

let listing;
test("listings: only sellers create, only owners edit/delete, images are validated", async () => {
  const { buyer, seller, seller2 } = users;
  const fields = { name: "Sariwang Bangus", category: "Isda", price: "180", qty: "10", unit: "kg", sellerId: seller2.id };

  assert.equal((await call("POST", "/api/listings", { form: imageForm(fields) })).status, 401);
  assert.equal((await call("POST", "/api/listings", { token: buyer.token, form: imageForm(fields) })).status, 403);

  // A text file claiming to be a PNG is rejected, and nothing is stored.
  const before = fs.readdirSync(uploadsDir).length;
  const fake = await call("POST", "/api/listings", {
    token: seller.token, form: imageForm(fields, "image", Buffer.from("<script>alert(1)</script>".repeat(4)), "x.png")
  });
  assert.equal(fake.status, 400);
  assert.equal(fs.readdirSync(uploadsDir).length, before);

  // Wrong declared type is rejected before reading the file.
  const html = await call("POST", "/api/listings", {
    token: seller.token, form: imageForm(fields, "image", PNG, "x.html", "text/html")
  });
  assert.equal(html.status, 400);

  const r = await call("POST", "/api/listings", { token: seller.token, form: imageForm(fields, "image", PNG) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  listing = r.body.listing;
  assert.equal(listing.sellerId, seller.id, "seller comes from the token, not the body");
  assert.equal(listing.sellerName, "seller name");
  assert.equal(listing.price, 180);
  assert.equal(listing.qty, 10);
  assert.match(listing.imageUrl, /^\/uploads\/listing_\d+_[a-f0-9]+\.png$/);

  const img = await fetch(base + listing.imageUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(img.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
  assert.equal((await fetch(`${base}/uploads/..%2Fpackage.json`)).status, 404);

  assert.equal((await call("PATCH", `/api/listings/${listing.id}`, { token: seller2.token, form: imageForm({ price: "1" }) })).status, 403);
  assert.equal((await call("DELETE", `/api/listings/${listing.id}`, { token: seller2.token })).status, 403);

  const edit = await call("PATCH", `/api/listings/${listing.id}`, { token: seller.token, form: imageForm({ price: "175.5", description: "Fresh" }) });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.listing.price, 175.5);
  assert.equal(edit.body.listing.imageUrl, listing.imageUrl, "photo kept when not replaced");
  listing = edit.body.listing;

  const pub = await call("GET", "/api/listings");
  assert.ok(pub.body.listings.some((l) => l.id === listing.id));
  assert.equal((await call("GET", "/api/listings?q=bangus")).body.listings.length, 1);
  assert.equal((await call("GET", "/api/listings?q=100%25")).body.listings.length, 0, "% is matched literally");
  assert.equal((await call("GET", "/api/listings?category=isda")).body.listings.length, 1);
  assert.deepEqual((await call("GET", "/api/listings/categories")).body.categories, ["Isda"]);
  assert.equal((await call("GET", "/api/listings/abc")).status, 404);
  assert.equal((await call("GET", `/api/listings/${listing.id}`)).body.listing.name, "Sariwang Bangus");
});

let order;
test("orders: stock, idempotency and ownership", async () => {
  const { buyer, buyer2, seller } = users;
  assert.equal((await call("POST", "/api/orders", { body: { listingId: listing.id, qty: 1 } })).status, 401);
  assert.equal((await call("POST", "/api/orders", { token: seller.token, body: { listingId: listing.id, qty: 1 } })).status, 403);

  let r = await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 11 } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "Only 10 left in stock");
  r = await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 1.5 } });
  assert.equal(r.status, 400);

  const key = "checkout-line-0001";
  r = await call("POST", "/api/orders", {
    token: buyer.token,
    body: { listingId: listing.id, qty: 2, note: "Brgy. Uno", idempotencyKey: key, buyerId: buyer2.id }
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  order = r.body.order;
  assert.equal(order.buyerId, buyer.id, "buyer comes from the token, not the body");
  assert.equal(order.subtotal, 351);
  assert.equal(order.deliveryFee, 65);
  assert.equal(order.total, 416);
  assert.equal(order.riderFee, 50);
  assert.equal(order.status, "pending");
  assert.equal(order.timeline.length, 1);

  // Retry after a "timeout": same key -> same order, stock untouched.
  const again = await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 2, idempotencyKey: key } });
  assert.equal(again.status, 200);
  assert.equal(again.body.order.id, order.id);
  assert.equal((await call("GET", `/api/listings/${listing.id}`)).body.listing.qty, 8);

  // Other users cannot see it.
  assert.equal((await call("GET", `/api/orders/${order.id}`, { token: buyer2.token })).status, 404);
  assert.equal((await call("GET", `/api/orders?buyerId=${buyer.id}`, { token: buyer2.token })).status, 403);
  assert.equal((await call("GET", "/api/orders?status=pending", { token: buyer2.token })).body.orders.length, 0);
  assert.equal((await call("GET", `/api/orders/${order.id}`, { token: users.rider.token })).status, 404, "riders see an order only once it is ready");

  const mine = await call("GET", `/api/orders?buyerId=${buyer.id}`, { token: buyer.token });
  assert.deepEqual(mine.body.orders.map((o) => o.id), [order.id]);
  const sellerView = await call("GET", `/api/orders?sellerId=${seller.id}`, { token: seller.token });
  assert.equal(sellerView.body.orders[0].buyerName, "buyer name");
});

test("orders: concurrent purchases can never oversell", async () => {
  const { seller, buyer, buyer2 } = users;
  const l = (await call("POST", "/api/listings", { token: seller.token, form: imageForm({ name: "Last kilo", price: "10", qty: "3" }) })).body.listing;
  const attempts = await Promise.all(
    Array.from({ length: 6 }, (_, i) => call("POST", "/api/orders", { token: i % 2 ? buyer.token : buyer2.token, body: { listingId: l.id, qty: 1 } }))
  );
  assert.equal(attempts.filter((a) => a.status === 201).length, 3);
  assert.equal(attempts.filter((a) => a.status === 409).length, 3);
  assert.equal((await call("GET", `/api/listings/${l.id}`)).body.listing.qty, 0);
  assert.ok(!(await call("GET", "/api/listings")).body.listings.some((x) => x.id === l.id), "sold-out hidden from marketplace");
});

test("order lifecycle: seller -> rider -> delivered, with role and ownership checks", async () => {
  const { buyer, seller, seller2, rider, rider2 } = users;
  const accept = `/api/orders/${order.id}/accept`;
  assert.equal((await call("PATCH", accept, { token: seller2.token, body: {} })).status, 403);
  assert.equal((await call("PATCH", accept, { token: buyer.token, body: {} })).status, 403);
  // Omitting the actor id used to bypass the ownership check entirely.
  assert.equal((await call("PATCH", accept, { token: seller.token })).status, 200);
  assert.equal((await call("PATCH", accept, { token: seller.token })).status, 409, "cannot accept twice");

  assert.equal((await call("GET", "/api/orders/available", { token: rider.token })).body.orders.length, 0);
  assert.equal((await call("PATCH", `/api/orders/${order.id}/grab`, { token: rider.token })).status, 409, "not ready yet");
  assert.equal((await call("PATCH", `/api/orders/${order.id}/ready`, { token: seller.token })).status, 200);
  assert.equal((await call("GET", "/api/orders/available", { token: buyer.token })).status, 403);

  const avail = await call("GET", "/api/orders/available", { token: rider.token });
  assert.deepEqual(avail.body.orders.map((o) => o.id), [order.id]);
  assert.equal((await call("GET", `/api/orders/${order.id}`, { token: rider2.token })).status, 200, "any rider may preview a ready order");

  const [g1, g2] = await Promise.all([
    call("PATCH", `/api/orders/${order.id}/grab`, { token: rider.token }),
    call("PATCH", `/api/orders/${order.id}/grab`, { token: rider2.token })
  ]);
  const winner = g1.status === 200 ? rider : rider2;
  const loser = winner === rider ? rider2 : rider;
  assert.deepEqual([g1.status, g2.status].sort(), [200, 409]);

  assert.equal((await call("GET", `/api/orders/${order.id}`, { token: loser.token })).status, 404);
  assert.equal((await call("PATCH", `/api/orders/${order.id}/deliver`, { token: loser.token, form: imageForm({}) })).status, 403);
  const before = fs.readdirSync(uploadsDir).length;
  const rejected = await call("PATCH", `/api/orders/${order.id}/deliver`, { token: loser.token, form: imageForm({}, "proof", PNG) });
  assert.equal(rejected.status, 403);
  assert.equal(fs.readdirSync(uploadsDir).length, before, "rejected delivery stores no photo");

  const done = await call("PATCH", `/api/orders/${order.id}/deliver`, { token: winner.token, form: imageForm({}, "proof", PNG) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.order.status, "delivered");
  assert.equal(done.body.order.riderName, `${winner === rider ? "rider" : "rider2"} name`);
  assert.match(done.body.order.proofImageUrl, /^\/uploads\/proof_/);
  assert.ok(done.body.order.deliveredAt);
  assert.deepEqual(done.body.order.timeline.map((t) => t.status), ["pending", "accepted", "ready_for_pickup", "out_for_delivery", "delivered"]);

  const tracked = await call("GET", `/api/orders/${order.id}`, { token: buyer.token });
  assert.equal(tracked.body.order.status, "delivered");

  const s = await call("GET", `/api/orders/stats/seller/${seller.id}`, { token: seller.token });
  assert.equal(s.status, 200);
  assert.equal(s.body.revenue, 351);
  assert.equal(s.body.bestSellers[0].name, "Sariwang Bangus");
  assert.equal(Object.keys(s.body.daily).length, 7);
  assert.equal(Object.values(s.body.daily).reduce((a, b) => a + b, 0), 351);
  assert.equal((await call("GET", `/api/orders/stats/seller/${seller.id}`, { token: seller2.token })).status, 403);

  const rs = await call("GET", `/api/orders/stats/rider/${winner.id}`, { token: winner.token });
  assert.equal(rs.body.completedTrips, 1);
  assert.equal(rs.body.earnings, 50);
  assert.equal(rs.body.recent[0].id, order.id);
  assert.equal((await call("GET", `/api/orders/stats/rider/${winner.id}`, { token: loser.token })).status, 403);
});

test("live tracking: only the assigned rider shares, only during the trip, erased on delivery", async () => {
  const { buyer, buyer2, seller, rider, rider2 } = users;
  const bad = await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 1, dropoffLat: 95, dropoffLng: 120 } });
  assert.equal(bad.status, 400, "latitude out of range");

  const created = await call("POST", "/api/orders", {
    token: buyer.token, body: { listingId: listing.id, qty: 1, dropoffLat: 10.3157, dropoffLng: 123.8854 }
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const o = created.body.order;
  assert.deepEqual(o.dropoff, { lat: 10.3157, lng: 123.8854 });
  assert.equal(o.riderLocation, null);

  const loc = (who, body = { lat: 10.31, lng: 123.89 }) => call("PATCH", `/api/orders/${o.id}/location`, { token: who.token, body });
  assert.equal((await loc(rider)).status, 409, "no rider yet");
  await call("PATCH", `/api/orders/${o.id}/accept`, { token: seller.token });
  await call("PATCH", `/api/orders/${o.id}/ready`, { token: seller.token });
  assert.equal((await call("PATCH", `/api/orders/${o.id}/grab`, { token: rider.token })).status, 200);

  assert.equal((await loc(buyer)).status, 403, "buyers cannot post a rider position");
  assert.equal((await loc(rider2)).status, 409, "another rider's delivery");
  assert.equal((await loc(rider, { lat: "abc", lng: 1 })).status, 400);
  assert.equal((await loc(rider, { lat: 10.31 })).status, 400, "lng missing");
  assert.equal((await loc(rider)).status, 200);

  const seen = (await call("GET", `/api/orders/${o.id}`, { token: buyer.token })).body.order;
  assert.equal(seen.riderLocation.lat, 10.31);
  assert.equal(seen.riderLocation.lng, 123.89);
  assert.ok(seen.riderLocation.at);
  assert.equal((await call("GET", `/api/orders/${o.id}`, { token: buyer2.token })).status, 404, "other buyers see nothing");

  const done = await call("PATCH", `/api/orders/${o.id}/deliver`, { token: rider.token, form: imageForm({}) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.order.riderLocation, null, "position erased on delivery");
  assert.equal((await loc(rider)).status, 409, "no sharing after delivery");
});

test("cancel and decline give the stock back", async () => {
  const { buyer, buyer2, seller } = users;
  const stock = async () => (await call("GET", `/api/listings/${listing.id}`)).body.listing.qty;
  const start = await stock();

  const o1 = (await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 3 } })).body.order;
  assert.equal(await stock(), start - 3);
  assert.equal((await call("PATCH", `/api/orders/${o1.id}/cancel`, { token: buyer2.token })).status, 403);
  const c = await call("PATCH", `/api/orders/${o1.id}/cancel`, { token: buyer.token });
  assert.equal(c.body.order.status, "cancelled");
  assert.equal(await stock(), start);

  const o2 = (await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 2 } })).body.order;
  assert.equal((await call("PATCH", `/api/orders/${o2.id}/decline`, { token: seller.token })).body.order.status, "declined");
  assert.equal(await stock(), start);
  assert.equal((await call("PATCH", `/api/orders/${o2.id}/cancel`, { token: buyer.token })).status, 409);
});

test("buy requests", async () => {
  const { buyer, buyer2, seller, rider } = users;
  const r = await call("POST", "/api/buy-requests", { token: buyer.token, body: { product: "Bangus", qty: "30 kg", budget: "P5,000", buyerId: buyer2.id } });
  assert.equal(r.status, 201);
  assert.equal(r.body.request.buyerId, buyer.id);
  assert.equal((await call("POST", "/api/buy-requests", { token: seller.token, body: { product: "x" } })).status, 403);

  assert.equal((await call("GET", "/api/buy-requests", { token: seller.token })).body.requests.length, 1);
  assert.equal((await call("GET", "/api/buy-requests", { token: buyer2.token })).body.requests.length, 0);
  assert.equal((await call("GET", `/api/buy-requests?buyerId=${buyer.id}`, { token: buyer2.token })).status, 403);
  assert.equal((await call("GET", "/api/buy-requests", { token: rider.token })).status, 403);

  const id = r.body.request.id;
  assert.equal((await call("PATCH", `/api/buy-requests/${id}/close`, { token: buyer2.token })).status, 403);
  assert.equal((await call("PATCH", `/api/buy-requests/${id}/close`, { token: buyer.token })).body.request.status, "closed");
  assert.equal((await call("GET", "/api/buy-requests", { token: seller.token })).body.requests.length, 0);
  assert.equal((await call("GET", `/api/buy-requests?buyerId=${buyer.id}`, { token: buyer.token })).body.requests.length, 1);
  assert.equal((await call("DELETE", `/api/buy-requests/${id}`, { token: buyer2.token })).status, 403);
  assert.equal((await call("DELETE", `/api/buy-requests/${id}`, { token: buyer.token })).status, 200);
});

test("messages are private to the two participants", async () => {
  const { buyer, buyer2, seller } = users;
  const sent = await call("POST", "/api/messages", { token: buyer.token, body: { toUserId: seller.id, text: "Available pa po?" } });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.message.fromUserId, buyer.id);
  assert.equal((await call("POST", "/api/messages", { token: buyer.token, body: { fromUserId: buyer2.id, toUserId: seller.id, text: "spoof" } })).status, 403);
  assert.equal((await call("POST", "/api/messages", { token: buyer.token, body: { toUserId: buyer.id, text: "me" } })).status, 400);
  assert.equal((await call("POST", "/api/messages", { token: buyer.token, body: { toUserId: "999999", text: "?" } })).status, 404);

  const threads = await call("GET", "/api/messages/threads", { token: seller.token });
  assert.equal(threads.body.threads.length, 1);
  assert.equal(threads.body.threads[0].withUserId, buyer.id);
  assert.equal(threads.body.threads[0].unread, 1);

  // A third user asking for the same pair only ever gets their own thread.
  assert.equal((await call("GET", `/api/messages?userId=${seller.id}&withUserId=${buyer.id}`, { token: buyer2.token })).status, 403);
  assert.equal((await call("GET", `/api/messages?withUserId=${seller.id}`, { token: buyer2.token })).body.messages.length, 0);
  assert.equal((await call("GET", `/api/messages/threads?userId=${seller.id}`, { token: buyer2.token })).status, 403);

  const convo = await call("GET", `/api/messages?withUserId=${buyer.id}`, { token: seller.token });
  assert.equal(convo.body.messages.length, 1);
  assert.equal((await call("GET", "/api/messages/threads", { token: seller.token })).body.threads[0].unread, 0);
});

test("notifications are private and can be marked read", async () => {
  const { seller, buyer } = users;
  const n = await call("GET", "/api/notifications", { token: seller.token });
  assert.ok(n.body.notifications.length >= 3);
  assert.ok(n.body.unreadCount >= 1);
  assert.equal((await call("GET", `/api/notifications?userId=${buyer.id}`, { token: seller.token })).status, 403);

  const target = n.body.notifications[0];
  assert.equal((await call("PATCH", `/api/notifications/${target.id}/read`, { token: buyer.token })).status, 404);
  assert.equal((await call("PATCH", `/api/notifications/${target.id}/read`, { token: seller.token })).body.notification.read, true);
  await call("PATCH", "/api/notifications/read-all", { token: seller.token, body: {} });
  assert.equal((await call("GET", "/api/notifications?unreadOnly=1", { token: seller.token })).body.unreadCount, 0);
});

test("seller can soft-delete a listing; old orders still resolve", async () => {
  const { seller, buyer } = users;
  const d = await call("DELETE", `/api/listings/${listing.id}`, { token: seller.token });
  assert.equal(d.body.deleted, true);
  assert.ok(!(await call("GET", "/api/listings")).body.listings.some((l) => l.id === listing.id));
  const own = await call("GET", `/api/listings?sellerId=${seller.id}&includeInactive=1`, { token: seller.token });
  assert.ok(own.body.listings.some((l) => l.id === listing.id && l.active === false));
  const stranger = await call("GET", `/api/listings?sellerId=${seller.id}&includeInactive=1`);
  assert.ok(!stranger.body.listings.some((l) => l.id === listing.id), "only the owner sees deleted listings");
  assert.equal((await call("POST", "/api/orders", { token: buyer.token, body: { listingId: listing.id, qty: 1 } })).status, 410);
  assert.equal((await call("GET", `/api/orders/${order.id}`, { token: buyer.token })).body.order.productName, "Sariwang Bangus");
});

test("logout revokes the token", async () => {
  const login = await call("POST", "/api/auth/login", { body: { email: "rider@example.com", password: "correct-horse" } });
  const token = login.body.token;
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 200);
  assert.equal((await call("POST", "/api/auth/logout", { token })).status, 200);
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 401);
  assert.equal((await call("GET", "/api/auth/me", { token: users.rider.token })).status, 200, "other sessions unaffected");
});

test("repeated failed logins are rate limited", async () => {
  let last;
  for (let i = 0; i < 11; i++) {
    last = await call("POST", "/api/auth/login", { body: { email: "seller@example.com", password: `guess-${i}` } });
  }
  assert.equal(last.status, 429);
  const other = await call("POST", "/api/auth/login", { body: { email: "buyer@example.com", password: "correct-horse" } });
  assert.equal(other.status, 200, "other accounts are not locked out");
});
