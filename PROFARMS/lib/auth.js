// lib/auth.js
// ---------------------------------------------------------------------------
// Login sessions.
//
// Logging in (or registering) creates a random 256-bit token. The app keeps
// it and sends it on every request as
//
//     Authorization: Bearer <token>
//
// The server stores only a SHA-256 of the token, with an expiry. Every route
// that needs to know "who is this?" gets the answer from req.user, which is
// looked up from the token here -- never from an id the client sends. That is
// what stops one user from acting as another.
//
// Tokens (not cookies) are used because the Android app runs at
// https://localhost and talks to the API on a different domain, where cookies
// are unreliable inside a WebView.
// ---------------------------------------------------------------------------

const crypto = require("crypto");
const db = require("../db");
const map = require("./mappers");
const { SESSION_TTL_DAYS } = require("../config");

const DAY_MS = 24 * 60 * 60 * 1000;
// Refresh last_used/expiry at most this often, not on every request.
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function createSession(userId, req) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * DAY_MS);
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, user_agent)
     VALUES ($1, $2, $3, $4)`,
    [hashToken(token), userId, expiresAt, String(req.get("user-agent") || "").slice(0, 200)]
  );
  return token;
}

function tokenFrom(req) {
  const header = req.get("authorization") || "";
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(header.trim());
  return match ? match[1] : null;
}

async function userForToken(token) {
  const tokenHash = hashToken(token);
  const { rows } = await db.query(
    `SELECT u.*, s.last_used_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash]
  );
  if (!rows.length) return null;

  // Sliding expiry: an app that is used regularly stays logged in.
  if (Date.now() - new Date(rows[0].last_used_at).getTime() > TOUCH_INTERVAL_MS) {
    db.query(
      "UPDATE sessions SET last_used_at = now(), expires_at = $2 WHERE token_hash = $1",
      [tokenHash, new Date(Date.now() + SESSION_TTL_DAYS * DAY_MS)]
    ).catch((err) => console.error("[auth] could not refresh session:", err.message));
  }
  return { user: map.user(rows[0]), tokenHash };
}

// Attaches req.user when a valid token is present; otherwise leaves it null.
// Used on routes that guests may also call (e.g. browsing listings).
async function optionalAuth(req, res, next) {
  try {
    req.user = null;
    const token = tokenFrom(req);
    if (token) {
      const found = await userForToken(token);
      if (found) {
        req.user = found.user;
        req.sessionTokenHash = found.tokenHash;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

// 401 unless the request carries a valid, unexpired token.
function requireAuth(req, res, next) {
  optionalAuth(req, res, (err) => {
    if (err) return next(err);
    if (!req.user) {
      return res.status(401).json({ error: "Please log in again.", code: "auth_required" });
    }
    next();
  });
}

// requireRole("seller") -> 401 when logged out, 403 for other roles.
function requireRole(...roles) {
  return (req, res, next) => {
    requireAuth(req, res, (err) => {
      if (err) return next(err);
      if (!roles.includes(req.user.role)) {
        return res.status(403).json({ error: `Only ${roles.join(" or ")} accounts can do that.` });
      }
      next();
    });
  };
}

async function destroySession(tokenHash) {
  if (tokenHash) await db.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
}

// Housekeeping: drop sessions that expired more than a day ago.
async function purgeExpiredSessions() {
  const { rowCount } = await db.query("DELETE FROM sessions WHERE expires_at < now() - interval '1 day'");
  return rowCount;
}

module.exports = {
  createSession, destroySession, purgeExpiredSessions,
  optionalAuth, requireAuth, requireRole, hashToken
};
