// lib/validate.js
// ---------------------------------------------------------------------------
// Small helpers for cleaning up whatever the browser sent us.
//
// The reason these exist: `Number("abc")` is NaN, and `JSON.stringify(NaN)` is
// `null`. So without a check, a typo in a price field silently saves a product
// whose price is null, and every total computed from it becomes null too. These
// helpers turn bad input into a clear error message instead.
// ---------------------------------------------------------------------------

// Trim a value and cap its length. Anything that is not a string becomes "".
function str(value, maxLength = 500) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

// Returns a finite number >= 0, or null if the value is not usable.
function nonNegativeNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

// Returns a whole number >= 1, or null. Used for order quantities.
function positiveInt(value) {
  const n = nonNegativeNumber(value);
  if (n === null) return null;
  if (!Number.isInteger(n) || n < 1) return null;
  return n;
}

// Deliberately loose: "something@something.something". Strict RFC email regexes
// reject addresses that are actually valid, which is worse than letting a typo
// through in a classroom app.
function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// Money is stored to 2 decimal places. Floating point maths like
// 0.1 + 0.2 === 0.30000000000000004 would otherwise leak into displayed totals.
function money(value) {
  return Math.round(Number(value) * 100) / 100;
}

// A checkbox/toggle can arrive as true, "true", "on", "1", or as a real boolean
// depending on whether the form was sent as JSON or as multipart/form-data.
function bool(value, defaultValue = false) {
  if (value === undefined || value === null || value === "") return defaultValue;
  if (typeof value === "boolean") return value;
  const v = String(value).toLowerCase();
  if (["true", "1", "yes", "on"].includes(v)) return true;
  if (["false", "0", "no", "off"].includes(v)) return false;
  return defaultValue;
}

// Ids are positive integers that travel as strings. Anything else (including
// "abc", "1.5", or a 30-digit number) is treated as "no such record" instead
// of reaching the database as a malformed value.
function id(value) {
  const s = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  return /^[1-9]\d{0,17}$/.test(s) ? s : null;
}

// A GPS point from a phone: { lat, lng } within the globe's range, or null.
function latLng(lat, lng) {
  if (lat === null || lat === undefined || lat === "" || lng === null || lng === undefined || lng === "") return null;
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lng: b };
}

// For ILIKE '%...%' searches: make % and _ typed by the user match literally.
function likeContains(value) {
  return `%${String(value).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

module.exports = { str, nonNegativeNumber, positiveInt, isEmail, money, bool, id, latLng, likeContains };
