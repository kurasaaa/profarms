// lib/notify.js
// ---------------------------------------------------------------------------
// Adds a row to the notifications table whenever an order changes hands or a
// message arrives.
//
// Always call it with the transaction handle `q` of the change that caused
// it, so the notification is saved if and only if that change is saved.
//
// (The JSON-file version capped the whole notification list at 200 entries
// across ALL users, which silently deleted other people's notifications once
// the app had real traffic. The list endpoint now returns the newest 100 per
// user instead.)
// ---------------------------------------------------------------------------

async function push(q, { userId, icon, title, body, orderId = null }) {
  if (!userId) return;
  await q.query(
    `INSERT INTO notifications (user_id, icon, title, body, order_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, icon || "bell", String(title || "").slice(0, 200), String(body || "").slice(0, 500), orderId]
  );
}

module.exports = { push };
