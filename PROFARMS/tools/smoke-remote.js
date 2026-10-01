#!/usr/bin/env node
// tools/smoke-remote.js
// ---------------------------------------------------------------------------
// End-to-end check of a DEPLOYED ProFarms API, the way the Android app uses it:
//
//   node tools/smoke-remote.js https://profarms-api.onrender.com
//
// Creates three throw-away accounts (smoke-<time>-buyer/seller/rider@profarms.test),
// one listing with a photo, and one order taken all the way to "delivered"
// with a proof photo; also messages, notifications, CORS and logout. The test
// listing is deleted at the end; the accounts and the delivered order remain
// (there is no account-deletion endpoint) and are recognisable by the email.
// ---------------------------------------------------------------------------

const assert = require("node:assert/strict");

const base = (process.argv[2] || process.env.PROFARMS_API_URL || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("Usage: node tools/smoke-remote.js https://<api-host>");
  process.exit(2);
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);
const APP_ORIGIN = "https://localhost"; // the Capacitor Android WebView

async function call(method, url, { token, body, form } = {}) {
  const headers = { Origin: APP_ORIGIN };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(base + url, { method, headers, body: payload, signal: AbortSignal.timeout(90000) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
  return { status: res.status, body: json, headers: res.headers, text };
}
function form(fields, fileField, buffer) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  if (buffer) fd.append(fileField, new Blob([buffer], { type: "image/png" }), "photo.png");
  return fd;
}

let passed = 0;
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name} (${Date.now() - t} ms)`);
  } catch (err) {
    console.log(`  ✖ ${name}\n    ${err.message.split("\n").join("\n    ")}`);
    process.exitCode = 1;
    throw err;
  }
}

async function main() {
  console.log(`ProFarms smoke test against ${base}\n`);
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const u = {};
  let listing, order;

  await step("health (wakes a sleeping free instance; may take ~1 min)", async () => {
    const r = await call("GET", "/api/health");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, "ok");
    assert.ok(base.startsWith("https://") || base.includes("localhost"), "production must be HTTPS");
  });

  await step("CORS allows the Android app origin", async () => {
    const r = await call("GET", "/api/health");
    assert.equal(r.headers.get("access-control-allow-origin"), APP_ORIGIN);
  });

  await step("meta (delivery fee from the server)", async () => {
    const r = await call("GET", "/api/meta");
    assert.equal(r.status, 200);
    assert.ok(Number.isFinite(r.body.deliveryFee));
  });

  await step("register buyer, seller, rider", async () => {
    for (const role of ["buyer", "seller", "rider"]) {
      const r = await call("POST", "/api/auth/register", {
        body: { name: `Smoke ${role} ${stamp}`, email: `smoke-${stamp}-${role}@profarms.test`, password: `smoke-pass-${stamp}`, role }
      });
      assert.equal(r.status, 201, r.text);
      assert.equal(r.body.user.role, role);
      u[role] = { ...r.body.user, token: r.body.token };
    }
  });

  await step("login + session check (/auth/me)", async () => {
    const r = await call("POST", "/api/auth/login", { body: { email: `smoke-${stamp}-buyer@profarms.test`, password: `smoke-pass-${stamp}` } });
    assert.equal(r.status, 200, r.text);
    const me = await call("GET", "/api/auth/me", { token: r.body.token });
    assert.equal(me.body.user.id, u.buyer.id);
    assert.equal((await call("POST", "/api/auth/logout", { token: r.body.token })).status, 200);
    assert.equal((await call("GET", "/api/auth/me", { token: r.body.token })).status, 401, "logged-out token rejected");
  });

  await step("authorization: buyer cannot create listings", async () => {
    const r = await call("POST", "/api/listings", { token: u.buyer.token, form: form({ name: "x", price: "1", qty: "1" }) });
    assert.equal(r.status, 403);
  });

  await step("seller creates a listing WITH PHOTO (uploads to storage)", async () => {
    const r = await call("POST", "/api/listings", {
      token: u.seller.token,
      form: form({ name: `Smoke test bangus ${stamp}`, category: "Isda", price: "100", qty: "5", unit: "kg" }, "image", PNG)
    });
    assert.equal(r.status, 201, r.text);
    listing = r.body.listing;
    assert.match(listing.imageUrl, /^\/uploads\//);
  });

  await step("photo is served back from storage", async () => {
    const res = await fetch(base + listing.imageUrl, { redirect: "follow", signal: AbortSignal.timeout(60000) });
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG, "same bytes as uploaded");
  });

  await step("listing visible in the marketplace", async () => {
    const r = await call("GET", `/api/listings?q=${encodeURIComponent(stamp)}`);
    assert.ok(r.body.listings.some((l) => l.id === listing.id));
  });

  await step("buyer checks out (idempotent retry)", async () => {
    const key = `smoke-${stamp}`;
    const r = await call("POST", "/api/orders", { token: u.buyer.token, body: { listingId: listing.id, qty: 2, idempotencyKey: key } });
    assert.equal(r.status, 201, r.text);
    order = r.body.order;
    const again = await call("POST", "/api/orders", { token: u.buyer.token, body: { listingId: listing.id, qty: 2, idempotencyKey: key } });
    assert.equal(again.body.order.id, order.id, "retry returns the same order");
    assert.equal((await call("GET", `/api/listings/${listing.id}`)).body.listing.qty, 3, "stock taken once");
  });

  await step("seller accepts and marks ready", async () => {
    assert.equal((await call("PATCH", `/api/orders/${order.id}/accept`, { token: u.seller.token })).status, 200);
    assert.equal((await call("PATCH", `/api/orders/${order.id}/ready`, { token: u.seller.token })).status, 200);
  });

  await step("rider sees it, grabs it, delivers WITH PROOF PHOTO", async () => {
    const avail = await call("GET", "/api/orders/available", { token: u.rider.token });
    assert.ok(avail.body.orders.some((o) => o.id === order.id));
    assert.equal((await call("PATCH", `/api/orders/${order.id}/grab`, { token: u.rider.token })).status, 200);
    const done = await call("PATCH", `/api/orders/${order.id}/deliver`, { token: u.rider.token, form: form({}, "proof", PNG) });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.order.status, "delivered");
    const proof = await fetch(base + done.body.order.proofImageUrl, { signal: AbortSignal.timeout(60000) });
    assert.equal(proof.status, 200);
  });

  await step("buyer tracking shows the full timeline", async () => {
    const r = await call("GET", `/api/orders/${order.id}`, { token: u.buyer.token });
    assert.deepEqual(r.body.order.timeline.map((t) => t.status), ["pending", "accepted", "ready_for_pickup", "out_for_delivery", "delivered"]);
  });

  await step("rider earnings + seller stats", async () => {
    assert.equal((await call("GET", `/api/orders/stats/rider/${u.rider.id}`, { token: u.rider.token })).status, 200);
    assert.equal((await call("GET", `/api/orders/stats/seller/${u.seller.id}`, { token: u.seller.token })).status, 200);
  });

  await step("messages between buyer and seller", async () => {
    const sent = await call("POST", "/api/messages", { token: u.buyer.token, body: { toUserId: u.seller.id, text: "Smoke test: available pa po?" } });
    assert.equal(sent.status, 201, sent.text);
    const convo = await call("GET", `/api/messages?withUserId=${u.buyer.id}`, { token: u.seller.token });
    assert.ok(convo.body.messages.some((m) => m.text.startsWith("Smoke test")));
  });

  await step("notifications delivered to the seller", async () => {
    const n = await call("GET", "/api/notifications", { token: u.seller.token });
    assert.equal(n.status, 200);
    assert.ok(n.body.notifications.length > 0);
  });

  await step("buy request posted and visible to sellers", async () => {
    const r = await call("POST", "/api/buy-requests", { token: u.buyer.token, body: { product: `Smoke ${stamp}`, qty: "1 kg", budget: "P100" } });
    assert.ok([200, 201].includes(r.status), r.text);
    const id = (r.body.request || {}).id;
    const seen = await call("GET", "/api/buy-requests", { token: u.seller.token });
    assert.ok(seen.body.requests.some((x) => x.id === id));
    await call("DELETE", `/api/buy-requests/${id}`, { token: u.buyer.token });
  });

  await step("clean up: delete the test listing", async () => {
    assert.equal((await call("DELETE", `/api/listings/${listing.id}`, { token: u.seller.token })).status, 200);
  });

  console.log(`\n✔ ${passed} checks passed against ${base}`);
}

main().catch(() => {
  console.log(`\n✖ stopped after ${passed} passing checks`);
  process.exitCode = 1;
});
