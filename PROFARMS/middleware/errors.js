// middleware/errors.js
// ---------------------------------------------------------------------------
// Turns every failure into JSON.
//
// The frontend always does `await res.json()`. If Express fell back to its
// built-in HTML error page, the app would report a misleading "could not
// connect" instead of the real problem.
//
// Internal details (stack traces, SQL, file paths) are logged on the server
// and never sent to the client.
// ---------------------------------------------------------------------------

const multer = require("multer");
const { MAX_UPLOAD_BYTES } = require("../config");

// Runs when no route matched the URL at all.
function notFound(req, res) {
  res.status(404).json({ error: "Not found" });
}

// Express recognises this as the error handler because it takes FOUR
// arguments. Do not remove `next`, even though it looks unused.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return;

  // 1. The body was supposed to be JSON but was malformed / too large.
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "The request body was not valid JSON" });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "The request was too large" });
  }

  // 2. Upload problems from multer (too big, too many files, wrong field name).
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      const mb = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024));
      return res.status(413).json({ error: `That image is too large. Maximum size is ${mb} MB.` });
    }
    return res.status(400).json({ error: "Upload failed. Please attach a single image." });
  }

  // 3. Errors raised on purpose with httpError(), or by CORS.
  if (err && err.expose && err.status) {
    return res.status(err.status).json({ error: err.message });
  }

  // 4. Database constraint errors that a client can legitimately trigger.
  if (err && err.code === "23505") return res.status(409).json({ error: "That already exists" });
  if (err && (err.code === "23503" || err.code === "22P02" || err.code === "23514")) {
    return res.status(400).json({ error: "Some of the submitted values are not valid" });
  }

  // 5. Anything genuinely unexpected.
  console.error(`[error] ${req.method} ${req.originalUrl.split("?")[0]}:`, err);
  res.status(500).json({ error: "Something went wrong on the server" });
}

module.exports = { notFound, errorHandler };
