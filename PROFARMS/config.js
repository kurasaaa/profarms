// config.js
// ---------------------------------------------------------------------------
// All settings in one place. Anything that differs between a laptop and the
// production server comes from environment variables (see .env.example);
// business rules that are the same everywhere stay as constants below.
//
// For local development, variables can also be put in a .env file next to
// this one. Real environment variables always win over the .env file, so the
// hosting provider's settings can never be overridden by a stray file.
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const util = require("util");

const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile) && typeof util.parseEnv === "function") {
  const parsed = util.parseEnv(fs.readFileSync(envFile, "utf-8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const env = process.env;
const NODE_ENV = env.NODE_ENV || "development";
const IS_PRODUCTION = NODE_ENV === "production";

function int(name, fallback) {
  const n = Number(env[name]);
  return Number.isFinite(n) && env[name] !== "" ? n : fallback;
}
function flag(name, fallback) {
  if (env[name] === undefined || env[name] === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(env[name]).toLowerCase());
}
function list(name, fallback) {
  if (env[name] === undefined) return fallback;
  return env[name].split(",").map((s) => s.trim()).filter(Boolean);
}

// "trust proxy" tells Express how many reverse proxies sit in front of it, so
// req.ip is the phone's address and not the load balancer's. Needed for rate
// limiting on hosts like Render/Railway. Default: 1 hop in production.
function trustProxy() {
  const raw = env.TRUST_PROXY;
  if (raw === undefined || raw === "") return IS_PRODUCTION ? 1 : false;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw; // e.g. "loopback" or a subnet list
}

// Values pasted into a hosting dashboard often carry stray spaces, quotes,
// a leading `psql` (Neon's "Connect" box) or `NAME=` (a copied .env line).
// Strip those instead of failing.
function pasted(name) {
  let v = String(env[name] || "").trim();
  v = v.replace(/^export\s+/i, "").replace(new RegExp(`^${name}\\s*=\\s*`, "i"), "").trim();
  v = v.replace(/^psql\s+/i, "").trim();
  v = v.replace(/^(['"])(.*)\1$/s, "$2").trim();
  return v;
}

const DATA_DIR = env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(__dirname, "data");

module.exports = {
  NODE_ENV,
  IS_PRODUCTION,
  IS_TEST: NODE_ENV === "test",

  // --- server ---
  PORT: int("PORT", 4001),
  HOST: env.HOST || "0.0.0.0",
  TRUST_PROXY: trustProxy(),
  // Serve the web frontend (public/) from this server. The Android app ships
  // its own copy of the frontend, so this only matters for browser access.
  SERVE_WEB: flag("SERVE_WEB", true),
  LOG_REQUESTS: flag("LOG_REQUESTS", IS_PRODUCTION),
  // Origins allowed to call the API from a browser/WebView. The Capacitor
  // Android app runs at https://localhost. The web frontend served by this
  // server is same-origin and needs no entry. "*" allows any origin.
  CORS_ORIGINS: list("CORS_ORIGINS", IS_PRODUCTION ? ["https://localhost"] : ["*"]),

  // --- database ---
  // postgres://... in production. Unset in development = an embedded
  // PostgreSQL (PGlite) stored in data/pglite. "memory" = throwaway (tests).
  DATABASE_URL: pasted("DATABASE_URL"),
  DATABASE_SSL: env.DATABASE_SSL || "", // "", "require", "no-verify", "disable"
  DATABASE_POOL_MAX: int("DATABASE_POOL_MAX", 5),
  DATA_DIR,

  // --- file storage ---
  // "local" = a folder on this server's disk (development, or a persistent
  // volume). "s3" = any S3-compatible object storage (production).
  STORAGE_DRIVER: env.STORAGE_DRIVER || (IS_PRODUCTION ? "" : "local"),
  UPLOADS_DIR: env.UPLOADS_DIR ? path.resolve(env.UPLOADS_DIR) : path.join(__dirname, "uploads"),
  S3: {
    bucket: pasted("S3_BUCKET"),
    region: pasted("S3_REGION") || "auto",
    // The endpoint is the account URL; the bucket goes in S3_BUCKET. Also
    // accepted: a ".../profarms-uploads" suffix (copied from the bucket's
    // settings page), a host without https://, or just the R2 account ID.
    endpoint: (() => {
      let e = pasted("S3_ENDPOINT").replace(/\/+$/, "");
      const b = pasted("S3_BUCKET");
      if (b && e.endsWith(`/${b}`)) e = e.slice(0, -b.length - 1);
      if (/^[a-f0-9]{32}$/i.test(e)) e = `${e}.r2.cloudflarestorage.com`;
      if (e && !/^https?:\/\//i.test(e)) e = `https://${e}`;
      return e;
    })(),
    accessKeyId: pasted("S3_ACCESS_KEY_ID"),
    secretAccessKey: pasted("S3_SECRET_ACCESS_KEY"),
    forcePathStyle: flag("S3_FORCE_PATH_STYLE", false),
    prefix: env.S3_PREFIX || "uploads/",
    // If the bucket is publicly readable, image requests are redirected there
    // instead of being streamed through this server.
    publicBaseUrl: (env.S3_PUBLIC_BASE_URL || "").replace(/\/$/, "")
  },

  // --- sessions / accounts ---
  SESSION_TTL_DAYS: int("SESSION_TTL_DAYS", 30),
  MIN_PASSWORD_LENGTH: int("MIN_PASSWORD_LENGTH", 8),
  ROLES: ["buyer", "seller", "rider"],

  // --- abuse protection (requests per 15 minutes, per client IP) ---
  RATE_LIMIT_AUTH: int("RATE_LIMIT_AUTH", 50),
  RATE_LIMIT_LOGIN_FAILURES: int("RATE_LIMIT_LOGIN_FAILURES", 10),
  // Generous on purpose: the app polls while tracking/chatting, and many
  // mobile users can share one carrier IP address (CGNAT).
  RATE_LIMIT_API: int("RATE_LIMIT_API", 3000),

  // Sales/earnings charts are bucketed by calendar day in this time zone,
  // not the server's (cloud servers usually run in UTC).
  APP_TIMEZONE: env.APP_TIMEZONE || "Asia/Manila",

  // --- business rules ---
  // Flat delivery fee the buyer pays on top of the products, per order.
  DELIVERY_FEE: 65,
  // How much of that delivery fee the rider earns per completed delivery.
  RIDER_FEE: 50,

  // --- file uploads ---
  MAX_UPLOAD_BYTES: int("MAX_UPLOAD_BYTES", 5 * 1024 * 1024),
  ALLOWED_IMAGE_MIME_TYPES: ["image/jpeg", "image/png", "image/webp", "image/gif"],

  PUBLIC_DIR: path.join(__dirname, "public"),

  // --- order lifecycle ---
  // Which status is allowed to become which. Route handlers check against
  // this table instead of each writing its own if-statement.
  ORDER_TRANSITIONS: {
    pending: ["accepted", "declined", "cancelled"],
    accepted: ["ready_for_pickup", "cancelled"],
    ready_for_pickup: ["out_for_delivery"],
    out_for_delivery: ["delivered"],
    delivered: [],
    declined: [],
    cancelled: []
  },

  // Human-readable labels, shared with the frontend via GET /api/meta.
  ORDER_STATUS_LABELS: {
    pending: "Waiting for the seller to accept",
    accepted: "Seller is preparing your order",
    ready_for_pickup: "Packed - waiting for a rider",
    out_for_delivery: "Rider is on the way",
    delivered: "Delivered",
    declined: "Declined by the seller",
    cancelled: "Cancelled by the buyer"
  }
};
