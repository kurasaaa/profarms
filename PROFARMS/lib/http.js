// lib/http.js
// ---------------------------------------------------------------------------
// Express 4 does not catch errors thrown by async route handlers; without this
// wrapper a failed database query would hang the request instead of reaching
// middleware/errors.js.
// ---------------------------------------------------------------------------

function ah(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// Throw one of these from a handler to send a specific status + message.
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

module.exports = { ah, httpError };
