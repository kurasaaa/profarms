// tests/offline-cache.test.js
// The phone-side offline cache in public/index.html. The session/cache/api()
// section of the page's script is run in a sandbox with a fake fetch and
// localStorage, so this tests the code that actually ships in the APK.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf-8");
const start = html.indexOf("  const SESSION_KEY = ");
const end = html.indexOf("  // Random id for \"this exact request\"");
assert.ok(start > 0 && end > start, "could not find the session/api section in index.html");
const section = html.slice(start, end);

function memoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map)
  };
}

function makePage() {
  const page = {
    localStorage: memoryStorage(),
    toasts: [],
    entered: [],
    ended: [],
    online: true,
    responses: {} // path -> { status, body }
  };
  const context = {
    console: { warn() {}, log() {}, error() {} },
    JSON, Date, Error, Number, String, Object, Array, URLSearchParams,
    AbortSignal: { timeout: () => undefined },
    navigator: { onLine: true },
    localStorage: page.localStorage,
    fetch: async (url) => {
      if (!page.online) throw new TypeError("Failed to fetch");
      const p = url.replace("https://api.test/api", "");
      const r = page.responses[p] || { status: 404, body: { error: "Not found" } };
      return { ok: r.status < 400, status: r.status, json: async () => r.body };
    },
    API_BASE: "https://api.test/api",
    STARTUP_TIMEOUT: 1000,
    OFFLINE_ERROR: "offline",
    NETWORK_ERROR: "network",
    SERVER_ERROR: "server",
    SESSION_EXPIRED: "expired",
    homeByRole: { buyer: "buyer-home", seller: "seller-dash", rider: "rider-home" },
    toast: (m) => page.toasts.push(m),
    formatDate: (iso) => iso,
    refreshNotificationBadge() {},
    endSession: (m) => page.ended.push(m)
  };
  vm.createContext(context);
  vm.runInContext(
    `var currentUser = null;
     function enterApp(user, token){ currentUser = user; saveSession(token); rememberUser(user); __entered(user); }
     ${section}
     this.page = { api, restoreSession, clearSession, enterApp, setUser: (u) => { currentUser = u; } };`,
    Object.assign(context, { __entered: (u) => page.entered.push(u) })
  );
  return Object.assign(page, context.page);
}

const buyer = { id: 7, name: "Ana", role: "buyer" };

test("GET responses are saved and returned when the network is down", async () => {
  const page = makePage();
  page.setUser(buyer);
  page.responses["/orders"] = { status: 200, body: { orders: [{ id: 1 }] } };
  assert.deepEqual(await page.api("/orders"), { orders: [{ id: 1 }] });

  page.online = false;
  assert.deepEqual(await page.api("/orders"), { orders: [{ id: 1 }] });
  assert.equal(page.toasts.length, 1, "user is told the data is a saved copy");

  // Never-fetched paths still fail normally.
  await assert.rejects(page.api("/notifications"), (e) => e.network === true);
});

test("server restarts (502-504) fall back to the saved copy; other errors do not", async () => {
  const page = makePage();
  page.setUser(buyer);
  page.responses["/listings"] = { status: 200, body: { listings: [1, 2] } };
  await page.api("/listings");

  page.responses["/listings"] = { status: 503, body: {} };
  assert.deepEqual(await page.api("/listings"), { listings: [1, 2] });

  page.responses["/listings"] = { status: 403, body: { error: "Forbidden" } };
  await assert.rejects(page.api("/listings"), (e) => e.status === 403);
});

test("changes are never answered from the cache", async () => {
  const page = makePage();
  page.setUser(buyer);
  page.responses["/orders"] = { status: 200, body: { orders: [] } };
  await page.api("/orders");
  page.online = false;
  await assert.rejects(page.api("/orders", { method: "POST", body: "{}" }), (e) => e.network === true);
});

test("each user only sees their own saved data", async () => {
  const page = makePage();
  page.setUser(buyer);
  page.responses["/orders"] = { status: 200, body: { orders: ["ana's"] } };
  await page.api("/orders");

  page.setUser({ id: 8, name: "Ben", role: "buyer" });
  page.online = false;
  await assert.rejects(page.api("/orders"), (e) => e.network === true);
});

test("logging out wipes the saved data and the remembered user", async () => {
  const page = makePage();
  page.enterApp(buyer, "tok");
  page.responses["/orders"] = { status: 200, body: { orders: [1] } };
  await page.api("/orders");
  assert.ok(Object.keys(page.localStorage.dump()).some((k) => k.startsWith("profarms.cache.")));

  page.clearSession();
  assert.deepEqual(page.localStorage.dump(), {});
});

test("app restart without internet opens the saved user's home", async () => {
  const page = makePage();
  page.enterApp(buyer, "tok");
  page.entered.length = 0;

  page.online = false;
  assert.equal(await page.restoreSession(), "restored");
  assert.deepEqual(page.entered.map((u) => u.id), [7]);
});

test("an expired session is still cleared, not opened from the cache", async () => {
  const page = makePage();
  page.enterApp(buyer, "tok");
  page.entered.length = 0;

  page.responses["/auth/me"] = { status: 401, body: { error: "expired" } };
  assert.equal(await page.restoreSession(), "none");
  assert.equal(page.entered.length, 0);
  assert.deepEqual(page.localStorage.dump(), {});
});

test("offline with no saved user still reports 'unavailable'", async () => {
  const page = makePage();
  page.localStorage.setItem("profarms.session", "tok");
  page.online = false;
  assert.equal(await page.restoreSession(), "unavailable");
});
