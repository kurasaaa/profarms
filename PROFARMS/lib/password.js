// lib/password.js
// ---------------------------------------------------------------------------
// Passwords are hashed with scrypt, which ships inside Node itself.
//
// We never store the password, only a salted fingerprint of it. To check a
// login we fingerprint what the user typed and compare the two in constant
// time.
//
// Stored format:   scrypt$<salt-in-hex>$<hash-in-hex>
//
// The async version of scrypt is used so hashing (tens of milliseconds) does
// not freeze every other request on the server while it runs.
// ---------------------------------------------------------------------------

const crypto = require("crypto");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);
const PREFIX = "scrypt";
const KEY_LENGTH = 32;

async function hash(plainPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scrypt(plainPassword, salt, KEY_LENGTH);
  return `${PREFIX}$${salt}$${derived.toString("hex")}`;
}

async function verify(plainPassword, stored) {
  if (typeof stored !== "string" || stored.length === 0) return false;

  // Databases created by the very first version of this project stored the
  // password as plain text. Those users can still log in once; auth.js then
  // replaces it with a real hash.
  if (!stored.startsWith(`${PREFIX}$`)) {
    const a = Buffer.from(String(plainPassword));
    const b = Buffer.from(stored);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  const [, salt, expected] = stored.split("$");
  if (!salt || !expected) return false;

  const actual = await scrypt(plainPassword, salt, KEY_LENGTH);
  const b = Buffer.from(expected, "hex");
  if (actual.length !== b.length) return false;
  return crypto.timingSafeEqual(actual, b);
}

// True when the stored value is still plain text and should be re-hashed.
function needsUpgrade(stored) {
  return typeof stored === "string" && !stored.startsWith(`${PREFIX}$`);
}

// Burns the same time as a real check. Used when the email is unknown, so the
// response time does not reveal which emails have accounts.
const DUMMY_HASH = `${PREFIX}$${"0".repeat(32)}$${"0".repeat(64)}`;
async function verifyDummy(plainPassword) {
  await verify(String(plainPassword || ""), DUMMY_HASH);
  return false;
}

module.exports = { hash, verify, needsUpgrade, verifyDummy };
