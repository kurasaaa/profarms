// app.js
// ---------------------------------------------------------------------------
// Builds the Express application. server.js connects the database and starts
// listening; tests use start() directly on a random port.
// ---------------------------------------------------------------------------

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");

const config = require("./config");
const db = require("./db");
const storage = require("./lib/storage");
const auth = require("./lib/auth");
const limits = require("./middleware/rateLimit");
const { ah } = require("./lib/http");
const { notFound, errorHandler } = require("./middleware/errors");

const authRoutes = require("./routes/auth");
const listingsRoutes = require("./routes/listings");
const buyRequestsRoutes = require("./routes/buyRequests");
const ordersRoutes = require("./routes/orders");
const messagesRoutes = require("./routes/messages");
const notificationsRoutes = require("./routes/notifications");

function corsOptions() {
  const allowAll = config.CORS_ORIGINS.includes("*");
  return {
    origin(origin, callback) {
      // No Origin header: same-origin page, curl, health checks.
      if (!origin || allowAll || config.CORS_ORIGINS.includes(origin)) return callback(null, true);
      callback(null, false); // browser will block the response
    },
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
    maxAge: 600
  };
}

function helmetOptions() {
  // OpenStreetMap tiles for the live delivery map (public/vendor/leaflet).
  const imgSrc = ["'self'", "data:", "blob:", "https://tile.openstreetmap.org"];
  if (config.S3.publicBaseUrl) imgSrc.push(new URL(config.S3.publicBaseUrl).origin);
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        // The frontend is one HTML file with an inline <script>/<style>.
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        imgSrc,
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(config.IS_PRODUCTION ? { upgradeInsecureRequests: [] } : {})
      }
    },
    // The Android app (origin https://localhost) must be allowed to display
    // images served from the API's domain.
    crossOriginResourcePolicy: { policy: "cross-origin" },
    // HSTS only makes sense once the site is served over HTTPS.
    strictTransportSecurity: config.IS_PRODUCTION
  };
}

function requestLogger(req, res, next) {
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    // Path only: query strings and headers (tokens) are never logged.
    console.log(`${req.method} ${req.originalUrl.split("?")[0]} ${res.statusCode} ${ms.toFixed(0)}ms`);
  });
  next();
}

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY);

  if (config.LOG_REQUESTS) app.use(requestLogger);
  app.use(helmet(helmetOptions()));
  app.use(compression());
  app.use(cors(corsOptions()));
  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));

  // --- health & metadata (no auth, no rate limit: used by the host's health checks) ---
  app.get("/api/health", ah(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await db.query("SELECT 1");
      res.json({ status: "ok", time: new Date().toISOString() });
    } catch (err) {
      console.error("[health] database check failed:", err.message);
      res.status(503).json({ status: "unavailable", time: new Date().toISOString() });
    }
  }));

  // Shared constants, so the delivery fee and status labels are defined once
  // (config.js) and the app asks for them instead of keeping its own copy.
  app.get("/api/meta", (req, res) => {
    res.json({
      deliveryFee: config.DELIVERY_FEE,
      riderFee: config.RIDER_FEE,
      roles: config.ROLES,
      statusLabels: config.ORDER_STATUS_LABELS,
      maxUploadBytes: config.MAX_UPLOAD_BYTES,
      minPasswordLength: config.MIN_PASSWORD_LENGTH
    });
  });

  // --- API ---
  app.use("/api", limits.api);
  app.use("/api/auth", authRoutes);
  app.use("/api/listings", listingsRoutes);
  app.use("/api/buy-requests", buyRequestsRoutes);
  app.use("/api/orders", ordersRoutes);
  app.use("/api/messages", messagesRoutes);
  app.use("/api/notifications", notificationsRoutes);
  app.use("/api", notFound);

  // --- uploaded photos: /uploads/<key>, resolved by the storage driver ---
  app.get("/uploads/:key", ah(async (req, res) => {
    const key = req.params.key;
    if (!storage.isValidKey(key) || !(await storage.get().serve(key, res))) {
      return res.status(404).json({ error: "Not found" });
    }
  }));

  // --- web frontend (optional; the Android app bundles its own copy) ---
  if (config.SERVE_WEB) {
    app.use(express.static(config.PUBLIC_DIR, {
      index: "index.html",
      setHeaders(res, filePath) {
        // Always revalidate the app shell so a deploy is picked up at once.
        if (/\.(html|js)$/.test(filePath)) res.setHeader("Cache-Control", "no-cache");
      }
    }));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

// Connect, migrate, and listen. Returns { server, url, close }.
async function start({ port = config.PORT, host = config.HOST, log = console.log } = {}) {
  storage.init(); // validate storage settings before touching the database
  await db.connect();
  await db.migrate({ log });

  const app = createApp();
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.on("error", reject);
  });

  // Housekeeping every 6 hours; unref() so it never keeps the process alive.
  const purge = setInterval(() => {
    auth.purgeExpiredSessions().catch((err) => console.error("[auth] session purge failed:", err.message));
  }, 6 * 60 * 60 * 1000);
  purge.unref();

  const address = server.address();
  return {
    app,
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      clearInterval(purge);
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  };
}

module.exports = { createApp, start };
