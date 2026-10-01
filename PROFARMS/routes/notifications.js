// routes/notifications.js
// ---------------------------------------------------------------------------
// The logged-in user's notifications (written by lib/notify.js whenever an
// order changes hands or a message arrives).
// ---------------------------------------------------------------------------

const express = require("express");
const db = require("../db");
const map = require("../lib/mappers");
const { requireAuth } = require("../lib/auth");
const { ah } = require("../lib/http");
const { id: parseId } = require("../lib/validate");

const router = express.Router();
router.use(requireAuth);

function isOtherUser(req, value) {
  return value !== undefined && value !== null && value !== "" && String(value) !== req.user.id;
}

// GET /api/notifications[?unreadOnly=1]   (newest 100)
router.get("/", ah(async (req, res) => {
  if (isOtherUser(req, req.query.userId)) return res.status(403).json({ error: "You can only see your own notifications" });
  const me = req.user.id;
  const unreadOnly = req.query.unreadOnly === "1";
  const [{ rows }, { rows: [count] }] = await Promise.all([
    db.query(
      `SELECT * FROM notifications WHERE user_id = $1 ${unreadOnly ? "AND read = false" : ""}
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [me]
    ),
    db.query("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read = false", [me])
  ]);
  res.json({ notifications: rows.map(map.notification), unreadCount: Number(count.n) });
}));

// PATCH /api/notifications/read-all
router.patch("/read-all", ah(async (req, res) => {
  if (isOtherUser(req, req.body.userId)) return res.status(403).json({ error: "You can only update your own notifications" });
  const { rowCount } = await db.query("UPDATE notifications SET read = true WHERE user_id = $1 AND read = false", [req.user.id]);
  res.json({ markedRead: rowCount });
}));

// PATCH /api/notifications/:id/read
router.patch("/:id/read", ah(async (req, res) => {
  const id = parseId(req.params.id);
  const { rows: [row] } = id
    ? await db.query("UPDATE notifications SET read = true WHERE id = $1 AND user_id = $2 RETURNING *", [id, req.user.id])
    : { rows: [] };
  if (!row) return res.status(404).json({ error: "Notification not found" });
  res.json({ notification: map.notification(row) });
}));

module.exports = router;
