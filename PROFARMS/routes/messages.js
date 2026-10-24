// routes/messages.js
// ---------------------------------------------------------------------------
// Direct messages between two users. Each message carries a threadKey (the
// two user ids sorted and joined with "|", e.g. "12|7"), so a message from 12
// to 7 and the reply from 7 to 12 land in the same conversation.
//
// The sender is always the logged-in user, and you can only read
// conversations you are part of.
// ---------------------------------------------------------------------------

const express = require("express");
const db = require("../db");
const map = require("../lib/mappers");
const notify = require("../lib/notify");
const limits = require("../middleware/rateLimit");
const { requireAuth } = require("../lib/auth");
const { ah } = require("../lib/http");
const { str, id: parseId } = require("../lib/validate");

const router = express.Router();
router.use(requireAuth);

function threadKeyFor(a, b) {
  return [String(a), String(b)].sort().join("|");
}

// The old API took ?userId= / fromUserId; they are still accepted, but only
// when they are the caller's own id.
function rejectOtherUser(req, res, value) {
  if (value !== undefined && value !== null && value !== "" && String(value) !== req.user.id) {
    res.status(403).json({ error: "You can only use your own account" });
    return true;
  }
  return false;
}

// POST /api/messages
// body: { toUserId, text, orderId? }
router.post("/", limits.messages, ah(async (req, res) => {
  if (rejectOtherUser(req, res, req.body.fromUserId)) return;
  const from = req.user;
  const toUserId = parseId(req.body.toUserId);
  const text = str(req.body.text, 1000);

  if (!toUserId || !text) return res.status(400).json({ error: "toUserId and text are required" });
  if (toUserId === from.id) return res.status(400).json({ error: "You cannot message yourself" });

  // Link to an order only if the sender is actually part of that order.
  let orderId = null;
  const requestedOrder = parseId(req.body.orderId);
  if (requestedOrder) {
    const { rows } = await db.query(
      "SELECT id FROM orders WHERE id = $1 AND $2 IN (buyer_id, seller_id, rider_id)",
      [requestedOrder, from.id]
    );
    if (rows.length) orderId = requestedOrder;
  }

  const result = await db.tx(async (q) => {
    const { rows: [recipient] } = await q.query("SELECT id FROM users WHERE id = $1", [toUserId]);
    if (!recipient) return null;
    const { rows: [inserted] } = await q.query(
      `INSERT INTO messages (thread_key, from_user_id, to_user_id, order_id, text)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [threadKeyFor(from.id, toUserId), from.id, toUserId, orderId, text]
    );
    await notify.push(q, {
      userId: toUserId,
      icon: "message",
      title: `New message from ${from.name}`,
      body: text.slice(0, 80)
    });
    const { rows: [row] } = await q.query(`${map.MESSAGE_SELECT} WHERE m.id = $1`, [inserted.id]);
    return map.message(row);
  });

  if (!result) return res.status(404).json({ error: "Recipient account not found" });
  res.status(201).json({ message: result });
}));

// GET /api/messages/threads
// One row per conversation, newest first, with the latest message as preview.
router.get("/threads", ah(async (req, res) => {
  if (rejectOtherUser(req, res, req.query.userId)) return;
  const me = req.user.id;
  const { rows } = await db.query(
    `${map.MESSAGE_SELECT} WHERE m.from_user_id = $1 OR m.to_user_id = $1 ORDER BY m.created_at, m.id`,
    [me]
  );

  const threads = {};
  rows.map(map.message).forEach((m) => {
    const otherId = m.fromUserId === me ? m.toUserId : m.fromUserId;
    const otherName = m.fromUserId === me ? m.toName : m.fromName;
    const unread = (threads[otherId] ? threads[otherId].unread : 0) + (m.toUserId === me && !m.read ? 1 : 0);
    threads[otherId] = { withUserId: otherId, withName: otherName, lastMessage: m.text, lastAt: m.createdAt, unread };
  });

  res.json({
    threads: Object.values(threads).sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt))
  });
}));

// GET /api/messages?withUserId=..
// The whole conversation, oldest first. Reading it marks the other person's
// messages to you as read.
router.get("/", ah(async (req, res) => {
  if (rejectOtherUser(req, res, req.query.userId)) return;
  const me = req.user.id;
  const withUserId = parseId(req.query.withUserId);
  if (!withUserId) return res.status(400).json({ error: "withUserId is required" });

  const key = threadKeyFor(me, withUserId);
  const messages = await db.tx(async (q) => {
    await q.query("UPDATE messages SET read = true WHERE thread_key = $1 AND to_user_id = $2 AND read = false", [key, me]);
    const { rows } = await q.query(`${map.MESSAGE_SELECT} WHERE m.thread_key = $1 ORDER BY m.created_at, m.id`, [key]);
    return rows.map(map.message);
  });
  res.json({ messages });
}));

module.exports = router;
