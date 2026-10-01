// routes/auth.js
// ---------------------------------------------------------------------------
// Accounts: register, log in, log out, fetch/edit your own profile.
//
// Register and login return { user, token }. The app sends the token back as
// "Authorization: Bearer <token>" (see lib/auth.js). A user can only ever
// read or edit their OWN account; the id in the URL must be theirs.
// ---------------------------------------------------------------------------

const express = require("express");
const db = require("../db");
const map = require("../lib/mappers");
const password = require("../lib/password");
const auth = require("../lib/auth");
const limits = require("../middleware/rateLimit");
const { ah } = require("../lib/http");
const { str, isEmail } = require("../lib/validate");
const { ROLES, MIN_PASSWORD_LENGTH } = require("../config");

const router = express.Router();

// POST /api/auth/register
// body: { name, email, password, role, phone?, address? }
router.post("/register", limits.auth, ah(async (req, res) => {
  const name = str(req.body.name, 80);
  // Stored lower-cased so "Karu@Mail.com" and "karu@mail.com" are one account.
  const email = str(req.body.email, 120).toLowerCase();
  const rawPassword = typeof req.body.password === "string" ? req.body.password : "";
  const role = str(req.body.role, 20);

  if (!name || !email || !rawPassword || !role) {
    return res.status(400).json({ error: "name, email, password, and role are all required" });
  }
  if (!isEmail(email)) {
    return res.status(400).json({ error: "That does not look like a valid email address" });
  }
  if (rawPassword.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  }
  if (rawPassword.length > 200) {
    return res.status(400).json({ error: "Password is too long" });
  }
  if (!ROLES.includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${ROLES.join(", ")}` });
  }

  const passwordHash = await password.hash(rawPassword);
  let row;
  try {
    ({ rows: [row] } = await db.query(
      `INSERT INTO users (name, email, password_hash, role, phone, address)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [name, email, passwordHash, role, str(req.body.phone, 40), str(req.body.address, 200)]
    ));
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "An account with that email already exists" });
    }
    throw err;
  }

  const token = await auth.createSession(row.id, req);
  res.status(201).json({ user: map.user(row), token });
}));

// POST /api/auth/login
// body: { email, password }
router.post("/login", limits.auth, limits.loginFailures, ah(async (req, res) => {
  const email = str(req.body.email, 120).toLowerCase();
  const rawPassword = typeof req.body.password === "string" ? req.body.password.slice(0, 200) : "";

  if (!email || !rawPassword) {
    return res.status(400).json({ error: "email and password are required" });
  }

  const { rows: [row] } = await db.query("SELECT * FROM users WHERE email = $1", [email]);
  const ok = row ? await password.verify(rawPassword, row.password_hash) : await password.verifyDummy(rawPassword);

  // Deliberately the same message for both cases, so a stranger cannot find
  // out which emails are registered.
  if (!ok) return res.status(401).json({ error: "Incorrect email or password" });

  // Accounts from the very first version stored plain text; fix on login.
  if (password.needsUpgrade(row.password_hash)) {
    await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [row.id, await password.hash(rawPassword)]);
  }

  const token = await auth.createSession(row.id, req);
  res.json({ user: map.user(row), token });
}));

// POST /api/auth/logout  -> ends this device's session.
router.post("/logout", auth.requireAuth, ah(async (req, res) => {
  await auth.destroySession(req.sessionTokenHash);
  res.json({ loggedOut: true });
}));

// GET /api/auth/me -> the account the token belongs to. The app calls this on
// startup to restore a saved session.
router.get("/me", auth.requireAuth, (req, res) => {
  res.json({ user: req.user });
});

function selfOnly(req, res, next) {
  if (req.params.id !== req.user.id) {
    return res.status(403).json({ error: "You can only access your own account" });
  }
  next();
}

// GET /api/auth/users/:id  (kept for compatibility; your own id only)
router.get("/users/:id", auth.requireAuth, selfOnly, (req, res) => {
  res.json({ user: req.user });
});

// PATCH /api/auth/users/:id  and  PATCH /api/auth/me
// body: { name?, phone?, address? }
async function updateProfile(req, res) {
  const sets = [];
  const params = [req.user.id];
  if (req.body.name !== undefined) {
    const name = str(req.body.name, 80);
    if (!name) return res.status(400).json({ error: "Name cannot be empty" });
    params.push(name); sets.push(`name = $${params.length}`);
  }
  if (req.body.phone !== undefined) { params.push(str(req.body.phone, 40)); sets.push(`phone = $${params.length}`); }
  if (req.body.address !== undefined) { params.push(str(req.body.address, 200)); sets.push(`address = $${params.length}`); }

  if (!sets.length) return res.json({ user: req.user });
  const { rows: [row] } = await db.query(`UPDATE users SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
  res.json({ user: map.user(row) });
}
router.patch("/users/:id", auth.requireAuth, selfOnly, ah(updateProfile));
router.patch("/me", auth.requireAuth, ah(updateProfile));

module.exports = router;
