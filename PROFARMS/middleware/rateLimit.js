// middleware/rateLimit.js
// ---------------------------------------------------------------------------
// Slows down password guessing and runaway clients. Counters live in this
// process's memory, which is correct for a single server instance; running
// several instances would need a shared store (e.g. Redis).
// ---------------------------------------------------------------------------

const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const config = require("../config");

const WINDOW_MS = 15 * 60 * 1000;

function limiter(options) {
  return rateLimit({
    windowMs: WINDOW_MS,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({ error: "Too many attempts. Please wait a few minutes and try again." });
    },
    ...options
  });
}

module.exports = {
  // Every /api request.
  api: limiter({ limit: config.RATE_LIMIT_API }),
  // Register/login, per IP.
  auth: limiter({ limit: config.RATE_LIMIT_AUTH }),
  // Failed logins per IP + email, so one account cannot be brute-forced even
  // from an IP shared with many legitimate users.
  loginFailures: limiter({
    limit: config.RATE_LIMIT_LOGIN_FAILURES,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String((req.body && req.body.email) || "").trim().toLowerCase()}`
  }),
  // Sending messages.
  messages: limiter({ limit: 300 })
};
